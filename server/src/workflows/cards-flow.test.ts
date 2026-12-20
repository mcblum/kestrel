// Factory Cards end to end through the real runtime and the scripted test agent (docs/designs/factory-cards.md): the
// Infrastructure Operations example as written in the docs, its dry-run stage reporting the plan card, the authorize gate
// raised as a `factory-card` with the snapshot's decisions and no buttons, answers refused for a missing or stale
// revision, a phone answer refused while the card needs the desk, a revise with its required note that sends the run back
// for a new plan and a fresh card, an approval of exactly that revision, the synthetic command stage given the approved
// plan, and the verify stage refused for reporting another plan.
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import type { WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import { asCardPayload, CARD_KIND } from '@kestrel/agent-contract/shared/factory-card-payload';
import { FakeAgents, type Quiescent, type Turn, whenQuiet } from '../test-agent.ts';
import { makeRepoWithOrigin } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { Workspace } from '../workspace.ts';
import { turnFactoriesOn } from '../test-factories.ts';
import { suggestionRoute } from '../suggestions/api.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

let quiets: Quiescent[] = [];
beforeEach(() => {
  quiets = [];
});
const quiet = (check: () => boolean | Promise<boolean>, what = 'condition') => whenQuiet(check, what, ...quiets);

const who: WhoDoesWhat = {
  presets: [{ id: 'astra', name: 'Astra', agent: 'codex', model: 'gpt-6.2-astra', effort: 'high', fast: false }],
  roles: { design: 'astra', build: 'astra', review: 'astra' },
  reviewers: ['astra'],
  instruction: '',
};

const example = JSON.parse(readFileSync(new URL('../shared/factory-card-examples/infrastructure-operations.json', import.meta.url), 'utf8'));
const PLAN_A = `sha256:${'a'.repeat(64)}`;
const PLAN_B = `sha256:${'b'.repeat(64)}`;
const planCard = (plan: string) => ({
  summary: 'Rotate logs on the synthetic fleet.',
  targets: [['synthetic-a', 'rotate', 'would rotate 3 files'], ['synthetic-b', 'rotate', 'would rotate 2 files']],
  counts: [{ label: 'Targets', value: '2' }, { label: 'Excluded', value: '1' }],
  exclusions: [{ label: 'synthetic-c', detail: 'in a freeze window' }],
  risk: { level: 'low', text: 'Log rotation only.' },
  plan,
  expiresAt: '2099-01-01T00:00:00Z',
  verification: [{ label: 'Disk usage falls on each target' }],
  recovery: [{ label: 'Nothing to undo: rotated logs are kept for 7 days' }],
});
const verifyCard = (plan: string) => ({ summary: 'All checks passed.', plan, checks: [['Disk usage', 'falls', 'fell 12%', 'pass']] });

async function world(def: unknown = example) {
  const workspace = new Workspace(memoryPersistence());
  const claude = new FakeAgents();
  const codex = new FakeAgents();
  const opencode = new FakeAgents();
  quiets.push(workspace, claude, codex, opencode);
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-cards-')));
  const runtime = new SessionRuntime(workspace, { claude: claude.adapter(), codex: codex.adapter(), opencode: opencode.adapter() }, dataDir, {});
  await turnFactoriesOn(runtime);
  const project = await runtime.registerProject(makeRepoWithOrigin('ops'), 'ops');
  await runtime.factories.create({ name: 'Ops', projects: ['example.org/team/ops'] });
  await runtime.whoDoesWhat.set(who);
  await runtime.workflows.save(null, def);
  const run = async () => (await runtime.workflows.view()).runs[0];
  const cards = (id: string): Suggestion[] => runtime.overlay(id)?.messages.flatMap((m) => (m.suggestion?.kind === CARD_KIND ? [m.suggestion] : [])) ?? [];
  const open = (id: string) => cards(id).find((c) => c.state === 'open' && asCardPayload(c.payload)?.mode === 'decision');
  return { runtime, project, codex, claude, run, cards, open };
}
type W = Awaited<ReturnType<typeof world>>;

/** The stages' agent: the plan it reports changes after a revise; verify reports `verifyPlan`. */
function stages(w: W, verifyPlan: () => string) {
  const ran: string[] = [];
  const refusals: string[] = [];
  const openings: Record<string, string> = {};
  w.codex.script = async (turn: Turn) => {
    const tools = turn.options.tools;
    const stage = /\((\w+)\) of the workflow/.exec(turn.text)?.[1];
    if (!stage) return;
    ran.push(stage);
    openings[stage] = turn.text;
    const say = () => turn.emit({ type: 'message', id: `t${turn.n}`, text: 'Reported.', delta: '', done: true });
    if (stage === 'assess') await tools.stageReport({ outcome: 'done', to: 'inspect', headline: 'Stage reported', summary: 'Two targets.' });
    if (stage === 'inspect') {
      const plan = ran.filter((s) => s === 'inspect').length === 1 ? PLAN_A : PLAN_B;
      // First a card that does not check: refused with the place, and the stage reports again.
      const bad = await tools.stageReport({ outcome: 'done', to: 'authorize', headline: 'Stage reported', summary: 'Plan.', card: { ...planCard(plan), risk: { level: 'severe', text: 'x' } } });
      if (bad.isError) refusals.push(bad.text);
      await tools.stageReport({ outcome: 'done', to: 'authorize', headline: 'Stage reported', summary: 'Plan ready.', card: planCard(plan) });
    }
    if (stage === 'verify') {
      const first = await tools.stageReport({ outcome: 'done', to: 'end', headline: 'Stage reported', summary: 'Verified.', card: verifyCard(verifyPlan()) });
      if (first.isError) {
        refusals.push(first.text);
        await tools.stageReport({ outcome: 'failed', headline: 'Stage reported', summary: 'The plan differs from the approved one.' });
      }
    }
    say();
  };
  return { ran, refusals, openings };
}

async function lead(w: W): Promise<string> {
  w.claude.script = async (turn) => {
    if (turn.n === 1) await turn.options.tools.workflowStart({ workflow: 'Infrastructure maintenance', text: 'Rotate logs on the synthetic fleet.' });
  };
  return (await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Run maintenance', permission: 'auto', byUser: true })).id;
}

describe('Factory Cards through the runtime', () => {
  it('reviews, revises and approves exactly the plan shown, and runs the approved plan only', async () => {
    const w = await world();
    const script = stages(w, () => PLAN_B);
    const id = await lead(w);
    await quiet(() => !!w.open(id), 'the authorize card');

    // The bad card was refused with its place before the good one was taken.
    expect(script.refusals[0]).toContain('card.risk.level');
    const first = w.open(id)!;
    const payload = asCardPayload(first.payload)!;
    expect(first.buttons).toEqual([]);
    expect(payload).toMatchObject({ v: 1, mode: 'decision', complete: true, stage: 'authorize', plan: { digest: PLAN_A }, decisions: [{ id: 'to:execute', role: 'approve', primary: true }, { id: 'to:inspect', role: 'revise', note: 'required' }, { id: 'to:end', role: 'decline' }] });
    expect(payload.blocks.map((b) => b.type)).toContain('table');

    // No revision, a stale one, and a revise without its note: refused, the card stays open.
    await expect(w.runtime.suggestions.answer(id, first.id, 'to:execute')).rejects.toThrow(/revision/i);
    await expect(w.runtime.suggestions.answer(id, first.id, 'to:execute', undefined, undefined, undefined, { revision: `sha256:${'0'.repeat(64)}` })).rejects.toThrow(/changed|revision/i);
    await expect(w.runtime.suggestions.answer(id, first.id, 'to:inspect', undefined, undefined, undefined, { revision: payload.revision })).rejects.toThrow(/note/i);
    expect(w.open(id)?.id).toBe(first.id);

    // Revise with a note: the run goes back for a new plan, and a fresh card shows it.
    await w.runtime.suggestions.answer(id, first.id, 'to:inspect', undefined, undefined, 'Exclude synthetic-b too.', { revision: payload.revision });
    await quiet(() => !!w.open(id) && w.open(id)!.id !== first.id, 'the second card');
    const second = w.open(id)!;
    const again = asCardPayload(second.payload)!;
    expect(again.plan?.digest).toBe(PLAN_B);
    expect(again.revision).not.toBe(payload.revision);
    expect(w.cards(id).find((c) => c.id === first.id)?.state).not.toBe('open');
    // The first card's revision approves nothing now.
    await expect(w.runtime.suggestions.answer(id, second.id, 'to:execute', undefined, undefined, undefined, { revision: payload.revision })).rejects.toThrow();

    await w.runtime.suggestions.answer(id, second.id, 'to:execute', undefined, undefined, undefined, { revision: again.revision });
    await quiet(async () => (await w.run())?.state === 'ended', 'the end');
    const run = (await w.run())!;
    expect(run.approvals?.authorize).toMatchObject({ decision: 'to:execute', role: 'approve', revision: again.revision, plan: PLAN_B });
    const executed = run.history.find((h) => h.stage === 'execute');
    expect(executed?.summary ?? '').toContain(PLAN_B);
    expect(script.openings.verify).toContain(`Approved plan: ${PLAN_B}`);
    expect(script.ran).toEqual(['assess', 'inspect', 'inspect', 'verify']);
  });

  it('refuses a verify card that reports another plan than the one approved', async () => {
    const w = await world();
    const script = stages(w, () => PLAN_B);
    const id = await lead(w);
    await quiet(() => !!w.open(id), 'the authorize card');
    const card = w.open(id)!;
    await w.runtime.suggestions.answer(id, card.id, 'to:execute', undefined, undefined, undefined, { revision: asCardPayload(card.payload)!.revision });
    await quiet(() => script.refusals.some((r) => /approved/i.test(r)), 'the verify refusal');
    const run = (await w.run())!;
    expect(script.refusals.find((r) => /approved/i.test(r))).toContain(PLAN_A);
    expect(run.history.some((h) => h.stage === 'verify' && h.outcome === 'done')).toBe(false);
  });

  it('never takes an answer from a phone on a card that needs the desk', async () => {
    const w = await world();
    stages(w, () => PLAN_A);
    // A diff in the plan makes the card one for the desk.
    const original = w.codex.script!;
    w.codex.script = async (turn: Turn) => {
      if (/\(inspect\) of the workflow/.test(turn.text)) {
        await turn.options.tools.stageReport({ outcome: 'done', to: 'authorize', headline: 'Stage reported', summary: 'Plan.', card: { ...planCard(PLAN_A), changes: { files: [{ path: 'etc/logrotate.conf', patch: '@@ -1,1 +1,1 @@\n-rotate 4\n+rotate 7' }] } } });
        turn.emit({ type: 'message', id: `t${turn.n}`, text: 'Reported.', delta: '', done: true });
        return;
      }
      await original(turn);
    };
    const id = await lead(w);
    await quiet(() => !!w.open(id), 'the authorize card');
    const card = w.open(id)!;
    const payload = asCardPayload(card.payload)!;
    expect(payload.atDesk).toContain('diff');
    await expect(w.runtime.suggestions.answer(id, card.id, 'to:execute', undefined, undefined, undefined, { revision: payload.revision, phone: true })).rejects.toThrow(/desk/i);
    expect(w.open(id)?.id).toBe(card.id);
  });

  it('takes a form\'s answers apart from the note through the suggestion route, past what one text could hold', async () => {
    const withForm = JSON.parse(JSON.stringify(example));
    withForm.stages.authorize.form = [
      { id: 'why', label: 'Why now', kind: 'text', multiline: true },
      { id: 'watch', label: 'What to watch', kind: 'text', multiline: true },
    ];
    const w = await world(withForm);
    stages(w, () => PLAN_A);
    const id = await lead(w);
    await quiet(() => !!w.open(id), 'the authorize card');
    const card = w.open(id)!;
    const revision = asCardPayload(card.payload)!.revision;
    const answers = { why: `${'a'.repeat(999)}\n${'b'.repeat(1000)}`, watch: `${'c'.repeat(999)}\n${'d'.repeat(1000)}` };
    // Packed into one text, as the card used to send it, this would pass the text's bound.
    expect(JSON.stringify({ answers }).length).toBeGreaterThan(4_000);
    const route = (body: Record<string, unknown>) => suggestionRoute(['api', 'sessions', id, 'suggestions', card.id, 'answer'], 'POST', async () => body, w.runtime.suggestions);
    // The shape is checked at the boundary: an answer past its field kind's bound is refused there.
    expect((await route({ button: 'to:execute', revision, answers: { why: 'x'.repeat(2_001) } }))?.status).toBe(400);
    expect((await route({ button: 'to:execute', revision, answers: ['not', 'an', 'object'] }))?.status).toBe(400);
    const answered = await route({ button: 'to:execute', revision, answers });
    expect(answered?.status).toBe(200);
    await quiet(async () => (await w.run())?.approvals?.authorize !== undefined, 'the approval');
    const run = (await w.run())!;
    expect(run.approvals?.authorize).toMatchObject({ role: 'approve', revision });
    expect(run.answers.authorize).toEqual(answers);
  });
});
