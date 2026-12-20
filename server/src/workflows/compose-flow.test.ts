// Composed Factory Cards end to end through the real runtime and the scripted test agent (docs/designs/factory-cards.md,
// section 8): the Security scan example, its scan stage composing a card from what it found (a refused card first, with
// the place), the review gate raised as a `factory-card` whose decisions are the scanner's labels on the operations the
// workflow authorizes, a proposal it does not authorize shown with no control, an approval bound to the revision and the
// operation, the command stage given the approved operation; a failed scan raising an incomplete card that only sends back
// or declines; and a send-back after which a different finding draws a different card with different choices.
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import type { WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import { asCardPayload, CARD_KIND } from '@kestrel/agent-contract/shared/factory-card-payload';
import { RECOMMENDED_TITLE } from '@kestrel/agent-contract/shared/factory-card-compose';
import { FakeAgents, type Quiescent, type Turn, whenQuiet } from '../test-agent.ts';
import { makeRepoWithOrigin } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { Workspace } from '../workspace.ts';
import { turnFactoriesOn } from '../test-factories.ts';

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

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../shared/factory-card-examples/${name}.json`, import.meta.url), 'utf8'));
const example = fixture('security-scan');
const findings = fixture('security-scan-findings');

async function world() {
  const workspace = new Workspace(memoryPersistence());
  const claude = new FakeAgents();
  const codex = new FakeAgents();
  const opencode = new FakeAgents();
  quiets.push(workspace, claude, codex, opencode);
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-compose-')));
  const runtime = new SessionRuntime(workspace, { claude: claude.adapter(), codex: codex.adapter(), opencode: opencode.adapter() }, dataDir, {});
  await turnFactoriesOn(runtime);
  const project = await runtime.registerProject(makeRepoWithOrigin('scan'), 'scan');
  await runtime.factories.create({ name: 'Security', projects: ['example.org/team/scan'] });
  await runtime.whoDoesWhat.set(who);
  await runtime.workflows.save(null, example);
  const run = async () => (await runtime.workflows.view()).runs[0];
  const cards = (id: string): Suggestion[] => runtime.overlay(id)?.messages.flatMap((m) => (m.suggestion?.kind === CARD_KIND ? [m.suggestion] : [])) ?? [];
  const open = (id: string) => cards(id).find((c) => c.state === 'open' && asCardPayload(c.payload)?.mode === 'decision');
  return { runtime, project, codex, claude, run, cards, open };
}
type W = Awaited<ReturnType<typeof world>>;

/** The scan stage's agent: each visit reports what `visits` says (a finding's card, or a failure). */
function scanner(w: W, visits: (string | 'fail')[]) {
  const answers: string[] = [];
  const openings: string[] = [];
  let visit = 0;
  w.codex.script = async (turn: Turn) => {
    if (!/\(scan\) of the workflow/.test(turn.text)) return;
    openings.push(turn.text);
    const tools = turn.options.tools;
    const what = visits[visit++] ?? 'clean';
    if (what === 'fail') {
      await tools.stageReport({ outcome: 'failed', headline: 'Stage reported', summary: 'The scanner could not reach the inventory.' });
    } else {
      // First a card with something executable in it: refused with its place, and the stage reports again.
      const bad = await tools.stageReport({ outcome: 'done', to: 'review', headline: 'Stage reported', summary: 'Found.', card: { ...findings[what], blocks: [{ type: 'text', text: 'x', onClick: 'run()' }] } });
      answers.push(bad.text);
      const good = await tools.stageReport({ outcome: 'done', to: 'review', headline: 'Stage reported', summary: `Found: ${what}.`, card: findings[what] });
      answers.push(good.text);
    }
    turn.emit({ type: 'message', id: `t${turn.n}`, text: 'Reported.', delta: '', done: true });
  };
  return { answers, openings };
}

async function lead(w: W): Promise<string> {
  w.claude.script = async (turn) => {
    if (turn.n === 1) await turn.options.tools.workflowStart({ workflow: 'Security scan', text: 'Weekly scan of the synthetic fleet.' });
  };
  return (await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Run the weekly scan', permission: 'auto', byUser: true })).id;
}

describe('Composed Factory Cards through the runtime', () => {
  it('raises the card the scanner composed, offers only authorized operations, and runs the approved one', async () => {
    const w = await world();
    const script = scanner(w, ['dependency']);
    const id = await lead(w);
    await quiet(() => !!w.open(id), 'the review card');

    expect(script.openings[0]).toContain('composes its own card');
    expect(script.answers[0]).toContain('card.blocks[0].onClick');
    expect(script.answers[1]).toMatch(/Recorded: done.*"Review findings" will show "Take synthetic-c off the network" only as a recommendation/);

    const card = w.open(id)!;
    const payload = asCardPayload(card.payload)!;
    expect(card.buttons).toEqual([]);
    expect(card.title).toBe('Vulnerable parser library on 3 hosts');
    expect(payload).toMatchObject({ v: 1, mode: 'decision', complete: true, stage: 'review', title: 'Vulnerable parser library on 3 hosts' });
    expect(payload.decisions.map((d) => [d.id, d.label, d.role])).toEqual([
      ['to:patch', 'Apply the fix', 'approve'],
      ['to:scan', 'Scan again', 'revise'],
      ['to:end', 'Dismiss', 'decline'],
    ]);
    expect(payload.blocks.at(-1)).toMatchObject({ type: 'scope', title: RECOMMENDED_TITLE });

    // An operation that is not offered, a missing or stale revision: refused, the card stays open.
    await expect(w.runtime.suggestions.answer(id, card.id, 'to:rotate', undefined, undefined, undefined, { revision: payload.revision })).rejects.toThrow(/not offered|Choose/);
    await expect(w.runtime.suggestions.answer(id, card.id, 'to:patch')).rejects.toThrow(/revision/i);
    await expect(w.runtime.suggestions.answer(id, card.id, 'to:patch', undefined, undefined, undefined, { revision: `sha256:${'0'.repeat(64)}` })).rejects.toThrow(/changed|revision/i);
    expect(w.open(id)?.id).toBe(card.id);

    await w.runtime.suggestions.answer(id, card.id, 'to:patch', undefined, undefined, undefined, { revision: payload.revision });
    await quiet(async () => (await w.run())?.state === 'ended', 'the end');
    const run = (await w.run())!;
    expect(run.approvals?.review).toMatchObject({ decision: 'to:patch', role: 'approve', revision: payload.revision, operation: 'apply-patch', label: 'Upgrade the parser on 3 hosts', plan: findings.dependency.plan });
    const patched = run.history.find((h) => h.stage === 'patch');
    expect(patched?.summary ?? '').toContain(`Approved apply-patch for plan ${findings.dependency.plan}`);
    expect(run.history.some((h) => h.stage === 'rotate' || h.stage === 'ticket')).toBe(false);
  });

  it('raises an incomplete card for a failed scan, which can only be sent back or declined', async () => {
    const w = await world();
    scanner(w, ['fail']);
    const id = await lead(w);
    await quiet(() => !!w.open(id), 'the review card');
    const card = w.open(id)!;
    const payload = asCardPayload(card.payload)!;
    expect(payload).toMatchObject({ complete: false, title: 'Scan' });
    expect(payload.incomplete).toMatch(/reported no card/);
    expect(payload.decisions.map((d) => d.id)).toEqual(['to:scan', 'to:end']);
    for (const to of ['to:patch', 'to:rotate', 'to:ticket']) await expect(w.runtime.suggestions.answer(id, card.id, to, undefined, undefined, undefined, { revision: payload.revision })).rejects.toThrow();
    await w.runtime.suggestions.answer(id, card.id, 'to:end', undefined, undefined, undefined, { revision: payload.revision });
    await quiet(async () => (await w.run())?.state === 'ended', 'the end');
    const run = (await w.run())!;
    expect(run.approvals?.review).toMatchObject({ role: 'decline' });
    expect(run.history.some((h) => ['patch', 'rotate', 'ticket'].includes(h.stage))).toBe(false);
  });

  it('draws a different card with different choices after a send-back, from a different finding', async () => {
    const w = await world();
    scanner(w, ['secret', 'weak']);
    const id = await lead(w);
    await quiet(() => !!w.open(id), 'the first card');
    const first = w.open(id)!;
    const one = asCardPayload(first.payload)!;
    expect(one.decisions.map((d) => d.label)).toEqual(['Rotate the credential', 'File a ticket', 'Scan again', 'Dismiss']);
    expect(JSON.stringify(one.blocks)).toContain('Rotate the queue credential now');

    await w.runtime.suggestions.answer(id, first.id, 'to:scan', undefined, undefined, 'Check the TLS settings too.', { revision: one.revision });
    await quiet(() => !!w.open(id) && w.open(id)!.id !== first.id, 'the second card');
    const second = w.open(id)!;
    const two = asCardPayload(second.payload)!;
    expect(two.title).toBe('Possible outdated TLS settings');
    expect(two.revision).not.toBe(one.revision);
    expect(two.blocks.map((b) => b.type)).not.toEqual(one.blocks.map((b) => b.type));
    // Its fix proposal lacks the evidence the workflow asks of a patch, so only the ticket is offered to approve.
    expect(two.decisions.map((d) => d.id)).toEqual(['to:ticket', 'to:scan', 'to:end']);
    // The first card's revision decides nothing now.
    await expect(w.runtime.suggestions.answer(id, second.id, 'to:ticket', undefined, undefined, undefined, { revision: one.revision })).rejects.toThrow();
    await w.runtime.suggestions.answer(id, second.id, 'to:ticket', undefined, undefined, undefined, { revision: two.revision });
    await quiet(async () => (await w.run())?.state === 'ended', 'the end');
    const run = (await w.run())!;
    expect(run.approvals?.review).toMatchObject({ operation: 'file-ticket', label: 'Ask for a manual check', revision: two.revision });
    expect(run.history.find((h) => h.stage === 'ticket')?.summary ?? '').toContain('Approved file-ticket');
  });
});
