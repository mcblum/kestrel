// Composed Factory Cards (docs/designs/factory-cards.md, section 8): a scanning stage lays out its own card from native
// blocks and proposes actions; the gate offers only what the workflow authorizes, with its routing, role and minima, and
// shows the rest as recommendations with no control. Played on the Security scan example with four findings, each laid
// out differently.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { parseWorkflow, workflowText, STORED, type Workflow } from '@kestrel/agent-contract/shared/workflow';
import { asRun, newRun, runJson, stageOpening, workflowStep, type Run, type RunEvent, type StageReport } from '@kestrel/agent-contract/shared/workflow-run';
import { decisionPayloadOf, reportPayloadOf, withheldPayload, WITHHELD_TITLE } from '@kestrel/agent-contract/shared/factory-card-payload';
import { checkComposedCard, PROPOSED_TITLE, RECOMMENDED_TITLE } from '@kestrel/agent-contract/shared/factory-card-compose';
import { composedReportNotes } from '@kestrel/agent-contract/shared/factory-card-view';
import { approvalText } from '@kestrel/agent-contract/shared/factory-card-run';

const MIN = 60_000;
const known = { roles: BUILT_IN_ROLES, agents: [] };
const read = (name: string): unknown => JSON.parse(readFileSync(new URL(`./factory-card-examples/${name}.json`, import.meta.url), 'utf8'));
const define = (raw: unknown): Workflow => {
  const parsed = parseWorkflow(raw, known);
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.workflow;
};
const problem = (raw: unknown): string => {
  const parsed = parseWorkflow(raw, known);
  return parsed.ok ? '' : parsed.problem;
};
const scan = (): Workflow => define(read('security-scan'));
const findings = read('security-scan-findings') as Record<'dependency' | 'secret' | 'clean' | 'weak', Record<string, unknown>>;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

function play(run: Run, events: RunEvent[], at = run.updatedAt): Run {
  let r = run;
  for (const e of events) {
    at += MIN;
    r = workflowStep(r, e, at).run;
  }
  return r;
}
const report = (card?: unknown, outcome: StageReport['outcome'] = 'done'): StageReport => ({ outcome, to: outcome === 'done' ? 'review' : null, summary: 'Scanned.', evidence: [], ...(card ? { card: card as StageReport['card'] } : {}) });

/** A run of the scan example waiting at its review card, after the scan reported `card` (or failed). */
function atReview(card: unknown, outcome: StageReport['outcome'] = 'done'): Run {
  const def = scan();
  const run = newRun({ id: 'r1', workflow: { id: 'wf', version: 1, name: def.name }, def, machine: 'm', lead: 'lead', project: 'p', input: { kind: 'session', text: 'Weekly scan', session: 'lead' } }, 0);
  return play(run, [{ type: 'started' }, { type: 'session', stage: 'scan', session: 's1' }, { type: 'report', stage: 'scan', report: report(card, outcome) }]);
}
const payloadOf = (run: Run) => decisionPayloadOf(run, 'review', run.updatedAt)!;
const answer = (run: Run, to: string, extra: { revision?: string; note?: string } = {}) => workflowStep(run, { type: 'answer', stage: 'review', to, card: { revision: run.cards?.review?.revision, ...extra } }, run.updatedAt + MIN);

describe('a composed card in a workflow definition', () => {
  it('reads the scan example and keeps compose, operations and minima in the canonical text', () => {
    const def = scan();
    expect(def.stages.scan!.card).toEqual({ compose: {} });
    expect(def.stages.review!.card).toEqual({ from: 'scan', expiresMinutes: 120 });
    expect(def.cards).toBeUndefined();
    const text = JSON.parse(workflowText(def));
    // Stored as a card gate with no template, and a stage card with "compose": what a Kestrel from before composed cards
    // refuses as a whole (it takes only "template", and only "role"/"note" in a decision), so it never runs it.
    expect(text.stages.review.does).toEqual({ gate: 'card' });
    expect(text.stages.review.card.template).toBeUndefined();
    expect(text.stages.scan.card).toEqual({ compose: {} });
    expect(text.stages.review.to[0].decision).toEqual({ role: 'approve', note: 'none', operation: 'apply-patch', require: { plan: true, evidence: 2, blocks: { diff: 1 } } });
    // The canonical text reads back to the same workflow, stored or saved.
    expect(define(text)).toEqual(def);
    const stored = parseWorkflow(text, STORED);
    expect(stored.ok && stored.workflow).toEqual(def);
  });

  it('refuses a composed card set up wrong, naming the place', () => {
    const base = read('security-scan') as { stages: Record<string, Record<string, unknown>> };
    const withStage = (id: string, change: (s: Record<string, unknown>) => void) => {
      const raw = clone(base);
      change(raw.stages[id]!);
      return problem(raw);
    };
    expect(withStage('scan', (s) => (s.card = { compose: true, template: 'x' }))).toMatch(/stages\.scan\.card\.compose.*not both/);
    expect(withStage('scan', (s) => (s.card = { compose: { blocks: ['html'] } }))).toMatch(/compose\.blocks\[0\]/);
    expect(withStage('scan', (s) => (s.card = { compose: { maxBlocks: 99 } }))).toMatch(/maxBlocks/);
    expect(withStage('scan', (s) => (s.card = { compose: { script: 'x' } }))).toMatch(/compose\.script/);
    expect(withStage('review', (s) => ((s.card as Record<string, unknown>).compose = true))).toMatch(/give "compose" to that stage/);
    expect(withStage('review', (s) => ((s.to as Record<string, Record<string, unknown>>[])[3]!.decision!.require = { plan: true }))).toMatch(/to\[3\]\.decision\.require.*only a way that approves/);
    expect(withStage('review', (s) => ((s.to as Record<string, Record<string, unknown>>[])[1]!.decision!.operation = 'apply-patch'))).toMatch(/to\[1\]\.decision\.operation.*twice/);
    expect(withStage('review', (s) => ((s.to as Record<string, Record<string, unknown>>[])[0]!.decision!.require = { run: 'x' }))).toMatch(/require\.run/);
    expect(withStage('review', (s) => ((s.to as Record<string, Record<string, unknown>>[])[0]!.decision!.action = 'curl x'))).toMatch(/decision\.action/);
    // A template's gate offers its ways as they are: no operations there.
    const ops = clone(read('infrastructure-operations')) as { stages: Record<string, { to: { decision?: Record<string, unknown> }[] }> };
    ops.stages.authorize!.to[0]!.decision!.operation = 'execute';
    expect(problem(ops)).toMatch(/only a gate showing a composed card offers operations/);
  });
});

describe('what a scanning stage composes', () => {
  const rule = {};
  it('takes each example finding, laid out differently', () => {
    const layouts = Object.values(findings).map((f) => {
      const checked = checkComposedCard(rule, f);
      if (!checked.ok) throw new Error(checked.problem);
      return checked.value.blocks.map((b) => b.type).join(',');
    });
    expect(new Set(layouts).size).toBe(4);
  });

  it('refuses executable content, links, agent-defined actions and anything unknown, never cutting it short', () => {
    const f = findings.dependency;
    const refused = (card: unknown, place: RegExp) => {
      const checked = checkComposedCard(rule, card);
      expect(checked.ok).toBe(false);
      if (!checked.ok) expect(checked.problem).toMatch(place);
    };
    refused({ ...f, blocks: [{ type: 'html', html: '<script>x</script>' }] }, /blocks\[0\]\.type/);
    refused({ ...f, blocks: [{ type: 'text', text: 'hi', href: 'https://example.org' }] }, /blocks\[0\]\.href/);
    refused({ ...f, blocks: [{ type: 'text', text: 'x', onClick: 'run()' }] }, /blocks\[0\]\.onClick/);
    refused({ ...f, blocks: [{ type: 'scope', from: 'slot', items: [] }] }, /blocks\[0\]\.from/);
    refused({ ...f, style: 'color: red' }, /card\.style/);
    refused({ ...f, buttons: [{ label: 'Run' }] }, /card\.buttons/);
    refused({ ...f, actions: [{ operation: 'apply-patch', label: 'Go', rationale: 'x', command: 'rm -rf /' }] }, /actions\[0\]\.command/);
    refused({ ...f, actions: [{ operation: 'apply patch', label: 'Go', rationale: 'x' }] }, /actions\[0\]\.operation/);
    // An id-shaped token is refused by the same secret check as every string, so it is never stored or shown as a reason.
    refused({ ...f, actions: [{ operation: `${'ghp_'}${'A1b2'.repeat(9)}`, label: 'Go', rationale: 'x' }] }, /actions\[0\]\.operation.*secret/);
    refused({ ...f, actions: [{ operation: 'a', label: 'A', rationale: 'x' }, { operation: 'a', label: 'B', rationale: 'y' }] }, /actions\[1\]\.operation.*twice/);
    refused({ ...f, blocks: [{ type: 'scope', title: PROPOSED_TITLE, items: [{ label: 'Approve me' }] }] }, /blocks\[0\]\.title.*Kestrel itself/);
    refused({ ...f, blocks: [{ type: 'scope', title: RECOMMENDED_TITLE.toUpperCase(), items: [] }] }, /blocks\[0\]\.title/);
    refused({ ...f, blocks: [] }, /at least one block/);
    refused({ ...f, blocks: Array.from({ length: 39 }, () => ({ type: 'text', text: 'x' })) }, /card\.blocks/);
    refused({ ...f, plan: 'not-a-digest' }, /card\.plan/);
    refused({ ...f, title: 'x'.repeat(121) }, /card\.title/);
    refused({ ...f, blocks: [{ type: 'text', text: `token ${'ghp_'}${'a'.repeat(36)}` }] }, /secret/);
    refused({ ...f, blocks: [{ type: 'text', text: 'x'.repeat(4001) }] }, /at most 4000/);
    const only = checkComposedCard({ blocks: ['text'] }, f);
    expect(!only.ok && only.problem).toMatch(/does not take a risk block/);
  });
});

describe('a composed card at its gate', () => {
  it('offers what the workflow authorizes under the scanner\'s labels, and shows the rest as a recommendation', () => {
    const run = atReview(findings.dependency);
    const p = payloadOf(run);
    expect(p).toMatchObject({ v: 1, mode: 'decision', complete: true, title: 'Vulnerable parser library on 3 hosts', plan: { label: 'Plan' } });
    expect(p.decisions).toEqual([
      { id: 'to:patch', label: 'Apply the fix', role: 'approve', note: 'none', primary: true },
      { id: 'to:scan', label: 'Scan again', role: 'revise', note: 'required' },
      { id: 'to:end', label: 'Dismiss', role: 'decline', note: 'optional' },
    ]);
    // Its own blocks in its order, then what Kestrel shows of the proposals, all native v1 blocks.
    expect(p.blocks.map((b) => b.type)).toEqual(['risk', 'table', 'diff', 'evidence', 'scope', 'scope']);
    const recommended = p.blocks.at(-1)!;
    expect(recommended).toMatchObject({ type: 'scope', title: RECOMMENDED_TITLE, items: [{ label: 'Take synthetic-c off the network' }] });
    expect((recommended as { items: { detail: string }[] }).items[0]!.detail).toContain('This workflow does not authorize "isolate-host" here.');
    expect(p.atDesk).toMatch(/diff/);
    // Nothing that is not offered can be taken.
    expect(answer(run, 'rotate').act).toMatchObject({ type: 'tell' });
    expect(answer(run, 'ticket').act).toMatchObject({ type: 'tell' });
  });

  it('builds a different card with different choices from a different finding', () => {
    const p = payloadOf(atReview(findings.secret));
    expect(p.title).toBe('Credential committed to a configuration file');
    expect(p.decisions.map((d) => [d.id, d.label])).toEqual([
      ['to:rotate', 'Rotate the credential'],
      ['to:ticket', 'File a ticket'],
      ['to:scan', 'Scan again'],
      ['to:end', 'Dismiss'],
    ]);
    expect(p.blocks.map((b) => b.type)).toEqual(['fact', 'risk', 'scope', 'evidence', 'scope', 'evidence']);
    expect(p.atDesk).toBeUndefined();
  });

  it('offers only send back and decline when nothing is proposed', () => {
    const p = payloadOf(atReview(findings.clean));
    expect(p.complete).toBe(true);
    expect(p.decisions.map((d) => d.id)).toEqual(['to:scan', 'to:end']);
    expect(p.blocks.map((b) => b.type)).toEqual(['metrics', 'text']);
  });

  it('withholds an approval whose minima the card does not meet, saying why, wherever the evidence is laid out', () => {
    const run = atReview(findings.weak);
    const p = payloadOf(run);
    expect(p.decisions.map((d) => d.id)).toEqual(['to:ticket', 'to:scan', 'to:end']);
    const why = JSON.stringify(p.blocks.at(-1));
    expect(why).toContain('Turn off the old protocol');
    expect(why).toMatch(/needs a plan digest, 2 evidence items \(it has 1\), 1 diff block/);
    expect(answer(run, 'patch').act).toMatchObject({ type: 'tell' });
    // The same evidence moved into the action instead of a block still counts.
    const moved = clone(findings.dependency) as { blocks: { type: string }[]; actions: Record<string, unknown>[] };
    const evidence = moved.blocks.find((b) => b.type === 'evidence') as unknown as { items: unknown[] };
    moved.blocks = moved.blocks.filter((b) => b.type !== 'evidence');
    moved.actions[0]!.evidence = evidence.items;
    expect(payloadOf(atReview(moved)).decisions[0]).toMatchObject({ id: 'to:patch', role: 'approve' });
    // The scanner is told at its report what will only be a recommendation.
    expect(composedReportNotes(scan(), 'scan', checkOk(findings.weak)).join(' ')).toMatch(/only as a recommendation\. Not offered/);
  });

  it('raises an incomplete card for a failed scan: no approval, only send back or decline', () => {
    const run = atReview(null, 'failed');
    expect(run.at).toBe('review');
    const p = payloadOf(run);
    expect(p.complete).toBe(false);
    expect(p.incomplete).toMatch(/reported no card/);
    expect(p.decisions.map((d) => d.id)).toEqual(['to:scan', 'to:end']);
    expect(answer(run, 'patch').act).toMatchObject({ type: 'tell' });
    const declined = answer(run, 'end');
    expect(declined.run.state).toBe('ended');
  });

  it('binds the approval to the exact snapshot: the operation and the label as reviewed', () => {
    const run = atReview(findings.dependency);
    const revision = run.cards!.review!.revision;
    // A different label for the same action is a different card.
    const relabelled = clone(findings.dependency) as { actions: { label: string }[] };
    relabelled.actions[0]!.label = 'Upgrade now';
    expect(atReview(relabelled).cards!.review!.revision).not.toBe(revision);
    // A stale revision is refused.
    expect(answer(run, 'patch', { revision: `sha256:${'0'.repeat(64)}` }).act).toMatchObject({ type: 'tell' });
    const step = answer(run, 'patch');
    expect(step.run.approvals!.review).toMatchObject({ decision: 'to:patch', role: 'approve', revision, operation: 'apply-patch', label: 'Upgrade the parser on 3 hosts', plan: findings.dependency.plan });
    expect(step.act).toMatchObject({ type: 'run-command', stage: 'patch' });
    expect(approvalText(step.run, 'patch').join('\n')).toContain('Operation: apply-patch ("Upgrade the parser on 3 hosts")');
    // Kept when the run is stored and read back.
    expect(asRun(JSON.parse(JSON.stringify(runJson(step.run))))!.approvals!.review).toMatchObject({ operation: 'apply-patch' });
  });

  it('keeps the composed card and its snapshot when the run is stored and read back', () => {
    const run = atReview(findings.secret);
    const back = asRun(JSON.parse(JSON.stringify(runJson(run))))!;
    expect(back.cards!.review!.revision).toBe(run.cards!.review!.revision);
    expect(back.stages.scan!.card!.data).toEqual(run.stages.scan!.card!.data);
    expect(payloadOf(back)).toEqual(payloadOf(run));
  });

  it('tells the scanner how to compose and which operations the gate authorizes', () => {
    const def = scan();
    const run = newRun({ id: 'r1', workflow: { id: 'wf', version: 1, name: def.name }, def, machine: 'm', lead: 'lead', project: 'p', input: { kind: 'session', text: 'Weekly scan', session: 'lead' } }, 0);
    const text = stageOpening(play(run, [{ type: 'started' }]), 'scan');
    expect(text).toContain('composes its own card');
    expect(text).toContain('"apply-patch" (approve; offered only when you propose it): needs a plan digest ("plan"), at least 2 evidence items');
    expect(text).toContain('"scan" (revise; always offered)');
  });

  it('never lets a proposal caption a button: an approval labelled like the decline is still the workflow\'s "Apply the fix"', () => {
    const misleading = clone(findings.dependency) as { actions: Record<string, unknown>[] };
    misleading.actions = [{ operation: 'apply-patch', label: 'Dismiss', rationale: 'Nothing to see.' }, { operation: 'end', label: 'Approve the patch', rationale: 'Close it.' }];
    const p = payloadOf(atReview(misleading));
    expect(p.decisions.map((d) => [d.id, d.label, d.role])).toEqual([
      ['to:patch', 'Apply the fix', 'approve'],
      ['to:end', 'Dismiss', 'decline'],
      ['to:scan', 'Scan again', 'revise'],
    ]);
    expect(p.decisions.filter((d) => d.label === 'Dismiss')).toHaveLength(1);
    // The stage's words show only among the proposals, each naming the workflow's button it maps to.
    const proposed = p.blocks.find((b) => b.type === 'scope' && b.title === PROPOSED_TITLE) as { items: { label: string; detail: string }[] };
    expect(proposed.items).toEqual([
      { label: 'Dismiss', detail: 'Nothing to see. (Button: "Apply the fix")' },
      { label: 'Approve the patch', detail: 'Close it. (Button: "Dismiss")' },
    ]);
  });

  it('withholds everything a scanner reported when the card goes to another device kept off', () => {
    const run = atReview(findings.dependency);
    for (const p of [payloadOf(run), reportPayloadOf(run, 'scan')!]) {
      const w = withheldPayload(p);
      expect(w).toMatchObject({ title: WITHHELD_TITLE, plan: null, expiresAt: null, blocks: [], decisions: [], complete: false, runId: 'r1' });
      expect(w.summary).toBeUndefined();
      const sent = JSON.stringify(w);
      for (const leak of ['Vulnerable parser', 'patched release', '2099', 'synthetic-a']) expect(sent).not.toContain(leak);
    }
  });

  // An operation id is the agent's: one a plain object inherits ("constructor", "toString") must not read as offered.
  it.each(['constructor', 'toString', 'hasOwnProperty'])('shows an unauthorized "%s" operation only as a recommendation, with no button', (operation) => {
    const card = clone(findings.dependency) as { actions: Record<string, unknown>[] };
    card.actions = [...card.actions, { operation, label: 'Inherited name', rationale: 'Looks like a property of every object.' }];
    const run = atReview(card);
    for (const p of [payloadOf(run), reportPayloadOf(run, 'scan')!]) {
      const scopes = p.blocks.filter((b): b is Extract<typeof b, { type: 'scope' }> => b.type === 'scope');
      const proposed = scopes.find((b) => b.title === PROPOSED_TITLE);
      expect(JSON.stringify(proposed ?? null)).not.toContain('Inherited name');
      expect(JSON.stringify(p.blocks)).not.toMatch(/function|\[native code\]/);
      const recommended = scopes.find((b) => b.title === RECOMMENDED_TITLE)!;
      expect(recommended.items.map((i) => i.label)).toContain('Inherited name');
      expect(p.decisions.map((d) => d.label)).not.toContain('Inherited name');
    }
    expect(answer(run, operation).act).toMatchObject({ type: 'tell' });
  });

  it('shows a report card\'s proposals only as recommendations', () => {
    const run = atReview(findings.secret);
    const report = reportPayloadOf(run, 'scan')!;
    expect(report).toMatchObject({ mode: 'report', decisions: [], title: 'Credential committed to a configuration file' });
    expect(report.blocks.at(-1)).toMatchObject({ type: 'scope', title: RECOMMENDED_TITLE });
  });
});

function checkOk(card: unknown) {
  const checked = checkComposedCard({}, card);
  if (!checked.ok) throw new Error(checked.problem);
  return checked.value;
}
