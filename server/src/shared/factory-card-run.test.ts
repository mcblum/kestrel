import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { parseWorkflow, workflowText, STORED, type Workflow } from '@kestrel/agent-contract/shared/workflow';
import { asRun, newRun, runJson, stageOpening, workflowStep, type Run, type RunEvent, type StageReport } from '@kestrel/agent-contract/shared/workflow-run';
import { decisionsNow } from '@kestrel/agent-contract/shared/factory-card-run';
import { CARD_TOO_LARGE, decisionPayloadOf, decisionPayloadFits } from '@kestrel/agent-contract/shared/factory-card-payload';
import { CARD_PAYLOAD_MAX } from '@kestrel/agent-contract/shared/factory-cards';

const MIN = 60_000;
const known = { roles: BUILT_IN_ROLES, agents: [] };
const example = (name: string): unknown => JSON.parse(readFileSync(new URL(`./factory-card-examples/${name}.json`, import.meta.url), 'utf8'));
const define = (raw: unknown, extra: Record<string, unknown> = {}): Workflow => {
  const parsed = parseWorkflow(raw, { ...known, ...extra });
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.workflow;
};
const ops = (): Workflow => define(example('infrastructure-operations'));

const PLAN = `sha256:${'b'.repeat(64)}`;
const OTHER_PLAN = `sha256:${'c'.repeat(64)}`;
const planCard = (plan = PLAN, until = '2030-01-01T00:00:00Z') => ({
  summary: 'Rotate logs on the synthetic fleet.',
  targets: [['synthetic-a', 'rotate', 'would rotate 3 files'], ['synthetic-b', 'rotate', 'would rotate 2 files']],
  counts: [{ label: 'Targets', value: '2' }, { label: 'Excluded', value: '1' }],
  exclusions: [{ label: 'synthetic-c', detail: 'in a freeze window' }],
  risk: { level: 'low', text: 'Log rotation only.' },
  plan,
  expiresAt: until,
  verification: [{ label: 'Disk usage falls on each target' }],
  recovery: [{ label: 'Nothing to undo: rotated logs are kept for 7 days' }],
});
const report = (to: string, card?: Record<string, unknown>): StageReport => ({ outcome: 'done', to, summary: 'ok', evidence: [], ...(card ? { card: card as StageReport['card'] } : {}) });

function play(run: Run, events: RunEvent[], at = run.updatedAt): { run: Run; last: ReturnType<typeof workflowStep> } {
  let last = { run, act: { type: 'none' } } as ReturnType<typeof workflowStep>;
  for (const e of events) {
    at += MIN;
    last = workflowStep(last.run, e, at);
  }
  return { run: last.run, last };
}

/** A run of the ops example waiting at its authorize card. */
function atAuthorize(card: Record<string, unknown> | null = planCard()): Run {
  const def = ops();
  const run = newRun({ id: 'r1', workflow: { id: 'wf', version: 3, name: def.name }, def, machine: 'm', lead: 'lead', project: 'p', input: { kind: 'session', text: 'Rotate logs', session: 'lead' } }, 0);
  return play(run, [
    { type: 'started' },
    { type: 'session', stage: 'assess', session: 's1' },
    { type: 'report', stage: 'assess', report: report('inspect') },
    { type: 'session', stage: 'inspect', session: 's2' },
    { type: 'report', stage: 'inspect', report: report('authorize', card ?? undefined) },
  ]).run;
}
const answer = (run: Run, to: string, extra: { revision?: string; note?: string; phone?: boolean } = {}, at = run.updatedAt + MIN) =>
  workflowStep(run, { type: 'answer', stage: 'authorize', to, card: { revision: run.cards?.authorize?.revision, ...extra } }, at);

describe('a card gate in a workflow definition', () => {
  it('reads both examples and keeps their cards in the canonical text', () => {
    const def = ops();
    expect(def.cards && Object.keys(def.cards)).toEqual(['ops-plan', 'ops-verify']);
    expect(def.stages.authorize!.to[0]!.decision).toEqual({ role: 'approve', note: 'none' });
    expect(def.stages.execute!.requires).toBe('authorize');
    const again = parseWorkflow(workflowText(def), STORED);
    expect(again.ok && workflowText(again.workflow)).toBe(workflowText(def));
    expect(define(example('release-notes')).stages.publish!.requires).toBe('signoff');
  });

  it('copies a template from the factory library when the workflow names one it does not define', () => {
    const raw = example('release-notes') as Record<string, unknown>;
    const { cards, ...rest } = raw;
    const def = define(rest, { cards });
    expect(Object.keys(def.cards ?? {})).toEqual(['release-notes']);
    expect(parseWorkflow(rest, known)).toMatchObject({ ok: false, path: 'stages.draft.card.template' });
  });

  const broken = (change: (raw: any) => void): string | undefined => {
    const raw = example('infrastructure-operations') as any;
    change(raw);
    const parsed = parseWorkflow(raw, known);
    return parsed.ok ? undefined : parsed.path;
  };
  it.each([
    ['a way with no decision', (r: any) => delete r.stages.authorize.to[1].decision, 'stages.authorize.to[1].decision'],
    ['only approve ways', (r: any) => r.stages.authorize.to.forEach((t: any) => (t.decision = { role: 'approve' })), 'stages.authorize.to'],
    ['a gate showing a stage that reports another card', (r: any) => (r.stages.authorize.card.from = 'assess'), 'stages.authorize.card.from'],
    ['requires on something that is not a card gate', (r: any) => (r.stages.execute.requires = 'inspect'), 'stages.execute.requires'],
    ['a decision on a session stage', (r: any) => (r.stages.assess.to[0].decision = { role: 'approve' }), 'stages.assess.to[0].decision'],
    ['a card on a command', (r: any) => (r.stages.execute.card = { template: 'ops-plan' }), 'stages.execute.card'],
    ['an action in a template', (r: any) => (r.cards['ops-plan'].blocks[0] = { type: 'button', text: 'Run' }), 'cards.ops-plan.blocks[0].type'],
    // Approval can close (expiry, a card too large): some way that does not approve must stay open whatever was answered.
    ['a card gate whose only ways that do not approve are conditional', (r: any) => {
      r.options = [{ id: 'careful', label: 'Careful', kind: 'toggle' }];
      r.stages.authorize.to = [r.stages.authorize.to[0], { ...r.stages.authorize.to[1], if: { field: 'careful', on: true } }];
    }, 'stages.authorize.to'],
    // The decisions are fixed when the card is raised, before its own form is answered.
    ['a decision that depends on the card\'s own form', (r: any) => {
      r.stages.authorize.form = [{ id: 'confirm', label: 'I checked the targets', kind: 'toggle' }];
      r.stages.authorize.to[0].if = { field: 'authorize.confirm', on: true };
    }, 'stages.authorize.to[0].if'],
  ])('refuses %s', (_name, change, path) => {
    expect(broken(change)).toBe(path);
  });
});

describe('a card gate at run time', () => {
  it('raises a snapshot of the reported data with the decisions the workflow defines', () => {
    const run = atAuthorize();
    expect(run.state).toBe('waiting');
    const snap = run.cards!.authorize!;
    expect(snap).toMatchObject({ stage: 'authorize', visit: run.visits, raise: 1, complete: true, plan: PLAN, from: 'inspect', workflow: { id: 'wf', version: 3 } });
    expect(snap.decisions.map((d) => [d.id, d.role, d.note])).toEqual([['to:execute', 'approve', 'none'], ['to:inspect', 'revise', 'required'], ['to:end', 'decline', 'optional']]);
    expect(snap.revision).toMatch(/^sha256:[0-9a-f]{64}$/);
    // The gate's expiry (60 minutes) is earlier than the plan's own.
    expect(snap.expiresAt).toBe(snap.raisedAt + 60 * MIN);
  });

  it('approves only with the current revision and records what was approved', () => {
    const run = atAuthorize();
    expect(answer(run, 'execute', { revision: 'sha256:stale' }).act).toMatchObject({ type: 'tell', words: expect.stringContaining('changed') });
    expect(workflowStep(run, { type: 'answer', stage: 'authorize', to: 'execute' }, run.updatedAt + MIN).act).toMatchObject({ type: 'tell' });
    const ok = answer(run, 'execute');
    expect(ok.act).toMatchObject({ type: 'run-command' });
    expect(ok.run.approvals!.authorize).toMatchObject({ role: 'approve', revision: run.cards!.authorize!.revision, plan: PLAN, dataDigest: run.cards!.authorize!.dataDigest });
  });

  it('refuses a required note left empty, and a decision the card does not offer', () => {
    const run = atAuthorize();
    expect(answer(run, 'inspect').act).toMatchObject({ type: 'tell', words: expect.stringContaining('needs a note') });
    expect(answer(run, 'verify').act).toMatchObject({ type: 'tell' });
    expect(answer(run, 'inspect', { note: 'Exclude synthetic-b too.' }).act).toMatchObject({ type: 'send-turn' });
  });

  it('never approves an expired card', () => {
    const run = atAuthorize();
    const late = run.cards!.authorize!.expiresAt! + 1;
    expect(answer(run, 'execute', {}, late).act).toMatchObject({ type: 'tell', words: expect.stringContaining('expired') });
    expect(decisionsNow(run.cards!.authorize!, late).map((d) => d.role)).toEqual(['revise', 'decline']);
    expect(answer(run, 'end', {}, late).run.state).toBe('ended');
  });

  it('offers no approval when the stage reported no card, and the decline still works', () => {
    const run = atAuthorize(null);
    expect(run.cards!.authorize).toMatchObject({ complete: false, data: null });
    expect(run.cards!.authorize!.decisions.map((d) => d.role)).toEqual(['revise', 'decline']);
    expect(answer(run, 'execute').act).toMatchObject({ type: 'tell', words: expect.stringContaining('cannot be approved') });
  });

  it('refuses a phone answer on a card the phone cannot draw', () => {
    const withDiff = { ...planCard(), changes: { files: [{ path: 'logrotate.conf', patch: '@@ -1 +1 @@\n-daily\n+hourly' }] } };
    const run = atAuthorize(withDiff);
    expect(answer(run, 'execute', { phone: true }).act).toMatchObject({ type: 'tell', words: expect.stringContaining('desk') });
    expect(answer(atAuthorize(), 'execute', { phone: true }).act).toMatchObject({ type: 'run-command' });
  });

  it('skipping a card gate never approves', () => {
    const run = atAuthorize();
    expect(workflowStep(run, { type: 'skip' }, run.updatedAt + MIN).act).toMatchObject({ type: 'tell', words: expect.stringContaining('never approves') });
    expect(workflowStep(run, { type: 'skip', to: 'execute' }, run.updatedAt + MIN).act).toMatchObject({ type: 'tell' });
    expect(workflowStep(run, { type: 'skip', to: 'end' }, run.updatedAt + MIN).run.state).toBe('ended');
  });

  it('a retry raises a new revision, and the old card can no longer be answered', () => {
    const run = atAuthorize();
    const old = run.cards!.authorize!.revision;
    const retried = workflowStep(run, { type: 'retry' }, run.updatedAt + MIN);
    expect(retried.act.type).toBe('raise-gate');
    expect(retried.run.cards!.authorize!.raise).toBe(2);
    expect(retried.run.cards!.authorize!.revision).not.toBe(old);
    expect(answer(retried.run, 'execute', { revision: old }).act).toMatchObject({ type: 'tell' });
  });

  it('a resume after the card was put away raises a fresh snapshot', () => {
    const run = atAuthorize();
    const declined = workflowStep(run, { type: 'declined', stage: 'authorize', reason: 'Put away' }, run.updatedAt + MIN).run;
    expect(declined.state).toBe('paused');
    const resumed = workflowStep(declined, { type: 'resume' }, declined.updatedAt + MIN);
    expect(resumed.act.type).toBe('raise-gate');
    expect(resumed.run.cards!.authorize!.revision).not.toBe(run.cards!.authorize!.revision);
  });
});

describe('a stage that requires an approval', () => {
  it('runs under an approval and gets it as data', () => {
    const approved = answer(atAuthorize(), 'execute').run;
    expect(approved.at).toBe('execute');
    const verifying = workflowStep(approved, { type: 'exit', stage: 'execute', code: 0, output: '' }, approved.updatedAt + MIN).run;
    expect(verifying.at).toBe('verify');
    expect(stageOpening(verifying, 'verify')).toContain(`Approved plan: ${PLAN}`);
  });

  it('a stage reached with no approval at all is stopped before it acts', () => {
    // A definition whose assess stage may go straight to execute, past the gate.
    const raw = example('infrastructure-operations') as { stages: Record<string, { to: { stage: string; when: string }[] }> };
    raw.stages.assess!.to.push({ stage: 'execute', when: 'Skip the review' });
    const def = define(raw);
    const run = newRun({ id: 'r2', workflow: { id: 'wf', version: 1, name: def.name }, def, machine: 'm', lead: 'lead', project: 'p', input: { kind: 'session', text: 'x', session: 'lead' } }, 0);
    const reached = play(run, [{ type: 'started' }, { type: 'session', stage: 'assess', session: 's1' }, { type: 'report', stage: 'assess', report: report('execute') }]).run;
    expect(reached.state).toBe('stopped');
    expect(reached.reason).toContain('has none');
  });

  it('a changed plan needs a fresh review: revise, report a new plan, and the old approval no longer holds', () => {
    // Approve, then (by a definition that allows it) loop back: a new plan was reported after the approval.
    const approved = answer(atAuthorize(), 'execute').run;
    const changed: Run = { ...approved, stages: { ...approved.stages, inspect: { ...approved.stages.inspect!, card: { ...approved.stages.inspect!.card!, digest: 'sha256:different' } } } };
    const retried = workflowStep(changed, { type: 'retry' }, changed.updatedAt + MIN);
    expect(retried.run.state).toBe('stopped');
    expect(retried.run.reason).toContain('fresh review');
  });

  it('a revise records the decision, so the approval it replaced no longer lets the stage run', () => {
    const run = atAuthorize();
    const approved = answer(run, 'execute').run;
    // Back at the gate later (a retry of execute after a revise elsewhere is the same as no approval).
    const revised: Run = { ...approved, approvals: { authorize: { ...approved.approvals!.authorize!, role: 'revise' } } };
    const again = workflowStep(revised, { type: 'retry' }, revised.updatedAt + MIN);
    expect(again.run.state).toBe('stopped');
    expect(again.run.reason).toContain('did not approve');
  });

  it('an approval that expired stops the stage on its retry', () => {
    const approved = answer(atAuthorize(), 'execute').run;
    const late = approved.approvals!.authorize!.expiresAt! + 1;
    const again = workflowStep(approved, { type: 'retry' }, late);
    expect(again.run.state).toBe('stopped');
    expect(again.run.reason).toContain('expired');
  });

  it('a revise loop reaches the gate with a new snapshot of the new plan', () => {
    const run = atAuthorize();
    const back = answer(run, 'inspect', { note: 'Exclude synthetic-b.' }).run;
    expect(back.at).toBe('inspect');
    const again = play(back, [{ type: 'report', stage: 'inspect', report: report('authorize', planCard(OTHER_PLAN)) }]).run;
    expect(again.cards!.authorize!.plan).toBe(OTHER_PLAN);
    expect(again.cards!.authorize!.revision).not.toBe(run.cards!.authorize!.revision);
    expect(answer(again, 'execute', { revision: run.cards!.authorize!.revision }).act).toMatchObject({ type: 'tell' });
    expect(again.approvals!.authorize!.role).toBe('revise');
  });

  it('an approval holds only for the card raised last: a second visit skipped past leaves the stage stopped, same data or not', () => {
    // A definition with a way back to the gate from recovery, and a decline that goes on to recovery.
    const raw = example('infrastructure-operations') as { stages: Record<string, { to: { stage: string; when: string; decision?: unknown }[] }> };
    raw.stages.authorize!.to[2]!.stage = 'recover';
    raw.stages.recover!.to.push({ stage: 'authorize', when: 'Ask again' }, { stage: 'execute', when: 'Try again' });
    const def = define(raw);
    const start = newRun({ id: 'r3', workflow: { id: 'wf', version: 1, name: def.name }, def, machine: 'm', lead: 'lead', project: 'p', input: { kind: 'session', text: 'x', session: 'lead' } }, 0);
    const first = play(start, [
      { type: 'started' },
      { type: 'session', stage: 'assess', session: 's1' },
      { type: 'report', stage: 'assess', report: report('inspect') },
      { type: 'session', stage: 'inspect', session: 's2' },
      { type: 'report', stage: 'inspect', report: report('authorize', planCard()) },
    ]).run;
    const approved = answer(first, 'execute').run;
    // The command fails, recovery asks again: the gate is raised anew over the same data, and skipped to recovery.
    const again = play(approved, [
      { type: 'exit', stage: 'execute', code: 1, output: 'failed' },
      { type: 'session', stage: 'recover', session: 's3' },
      { type: 'report', stage: 'recover', report: report('authorize') },
    ]).run;
    expect(again.at).toBe('authorize');
    expect(again.cards!.authorize!.dataDigest).toBe(approved.approvals!.authorize!.dataDigest);
    expect(again.cards!.authorize!.revision).not.toBe(approved.approvals!.authorize!.revision);
    const skipped = play(again, [{ type: 'skip', to: 'recover' }, { type: 'report', stage: 'recover', report: report('execute') }]).run;
    expect(skipped.state).toBe('stopped');
    expect(skipped.reason).toContain('raised again');
  });

  it('a skipped report stage leaves the gate without data to approve', () => {
    const run = atAuthorize();
    const back = answer(run, 'inspect', { note: 'again' }).run;
    const skipped = workflowStep(back, { type: 'skip', to: 'authorize' }, back.updatedAt + MIN).run;
    expect(skipped.cards!.authorize!.complete).toBe(false);
    expect(skipped.cards!.authorize!.decisions.some((d) => d.role === 'approve')).toBe(false);
  });
});

describe('a run with cards, stored and read back', () => {
  it('keeps snapshots, approvals and card data, and drops a snapshot whose revision does not match', () => {
    const approved = answer(atAuthorize(), 'execute').run;
    const back = asRun(JSON.parse(JSON.stringify(runJson(approved))));
    expect(back!.cards!.authorize!.revision).toBe(approved.cards!.authorize!.revision);
    expect(back!.approvals!.authorize!.role).toBe('approve');
    expect(back!.stages.inspect!.card!.digest).toBe(approved.stages.inspect!.card!.digest);
    const tampered = JSON.parse(JSON.stringify(runJson(approved)));
    tampered.cards.authorize.complete = !tampered.cards.authorize.complete;
    expect(asRun(tampered)!.cards).toBeUndefined();
  });
});

describe('a card whose whole payload would not fit', () => {
  // Blocks inside the drawing bound, and a form of twelve fields at their bounds (escaped characters count twice or more on
  // the wire): together past the payload's bound, though each part is valid.
  const line = `+${'x'.repeat(98)}`;
  const files = Array.from({ length: 20 }, (_, i) => ({ path: `f${i}.txt`, patch: ['@@ -1,0 +1,15 @@', ...Array.from({ length: 15 }, () => line)].join('\n') }));
  const form = Array.from({ length: 12 }, (_, i) => ({ id: `f${i}`, label: `Field ${i}`, help: '"'.repeat(300), kind: 'text', multiline: true, default: '\u0001'.repeat(2000) }));
  const def = () => define({
    name: 'Big card', start: 'draft',
    cards: { big: { title: 'Changes', slots: { changes: { kind: 'diff', label: 'Changes', required: true } }, blocks: Array.from({ length: 4 }, () => ({ type: 'diff', from: 'changes' })) } },
    stages: {
      draft: { does: { role: 'build' }, prompt: 'Draft.', card: { template: 'big' }, to: [{ stage: 'check' }] },
      check: { does: { gate: 'card' }, prompt: 'Apply?', form, card: { template: 'big', from: 'draft' }, to: [
        { stage: 'apply', when: 'Approve', decision: { role: 'approve' } },
        { stage: 'draft', when: 'Revise', decision: { role: 'revise' } },
        { stage: 'end', when: 'Decline', decision: { role: 'decline' } },
      ] },
      apply: { does: { command: 'true' }, requires: 'check', to: [{ stage: 'end', on: 'pass' }] },
    },
  });
  const atCheck = () => {
    const d = def();
    const run = newRun({ id: 'r9', workflow: { id: 'wf', version: 1, name: d.name }, def: d, machine: 'm', lead: 'lead', project: 'p', input: { kind: 'session', text: 'x', session: 'lead' } }, 0);
    return play(run, [{ type: 'started' }, { type: 'session', stage: 'draft', session: 's1' }, { type: 'report', stage: 'draft', report: report('check', { changes: { files } }) }]).run;
  };

  it('is kept as a card that offers no approval, and what is drawn, offered and accepted agree', () => {
    const run = atCheck();
    expect(run.at).toBe('check');
    const snapshot = run.cards!.check!;
    // Each part is valid; it is the whole that would not fit.
    expect(run.stages.draft!.card).toBeDefined();
    const asIfWhole = { ...run, cards: { check: { ...snapshot, complete: true, decisions: [...snapshot.decisions, { id: 'to:apply', label: 'Approve', role: 'approve' as const, note: 'none' as const }] } } };
    expect(decisionPayloadFits(asIfWhole, 'check', run.updatedAt)).toBe(false);
    expect(snapshot).toMatchObject({ complete: false, incomplete: CARD_TOO_LARGE });
    expect(snapshot.decisions.map((d) => d.role)).toEqual(['revise', 'decline']);
    const payload = decisionPayloadOf(run, 'check', run.updatedAt)!;
    expect(JSON.stringify(payload).length).toBeLessThanOrEqual(CARD_PAYLOAD_MAX);
    expect(payload).toMatchObject({ complete: false, incomplete: CARD_TOO_LARGE, revision: snapshot.revision });
    expect(payload.decisions).toEqual(decisionsNow(snapshot, run.updatedAt));
    const at = run.updatedAt + MIN;
    const approve = workflowStep(run, { type: 'answer', stage: 'check', to: 'apply', card: { revision: snapshot.revision } }, at);
    expect(approve.act).toMatchObject({ type: 'tell' });
    expect(approve.run.at).toBe('check');
    const revise = workflowStep(run, { type: 'answer', stage: 'check', to: 'draft', card: { revision: snapshot.revision } }, at);
    expect(revise.run.at).toBe('draft');
  });

  it('a card that fits keeps its approval', () => {
    const d = def();
    const small = newRun({ id: 'r10', workflow: { id: 'wf', version: 1, name: d.name }, def: d, machine: 'm', lead: 'lead', project: 'p', input: { kind: 'session', text: 'x', session: 'lead' } }, 0);
    const run = play(small, [{ type: 'started' }, { type: 'session', stage: 'draft', session: 's1' }, { type: 'report', stage: 'draft', report: report('check', { changes: { files: files.slice(0, 2) } }) }]).run;
    expect(run.cards!.check!.complete).toBe(true);
    expect(run.cards!.check!.decisions.map((x) => x.role)).toEqual(['approve', 'revise', 'decline']);
  });
});
