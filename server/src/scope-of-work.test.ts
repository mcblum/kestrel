// The Scope of Work as it really runs (design doc, "The Scope of Work"): real repositories, fake agents. A second
// writer in an orchestrator's worktree is queued instead of refused and Kestrel starts it itself when the one writing
// hands back, in the order the user left; a removed part never starts until Undo brings it back; a part that can no
// longer start says why on its row and tells the orchestrator once; a part in a worktree of its own starts at once.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from './persistence/memory.ts';
import { SessionRuntime } from './runtime.ts';
import { countLine, scopeView } from '@kestrel/agent-contract/shared/scope-of-work';
import { scopeSeenKey } from '@kestrel/agent-contract/shared/account-seen';
import { cleanWhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import { FakeAgents, type Quiescent, type Turn, until, whenQuiet } from './test-agent.ts';
import { makeRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { ScopeQueue } from './scope-of-work/queue.ts';
import { Workspace } from './workspace.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

let quiets: Quiescent[] = [];
beforeEach(() => {
  quiets = [];
});
const quiet = (check: () => boolean | Promise<boolean>, what = 'condition') => whenQuiet(check, what, ...quiets);

const GUEST = 'part of the task of the session';
type ToolText = { text: string; isError?: boolean };

/** A lead in Auto whose first turn delegates `tasks`; each guest holds until it is released by its brief. */
async function world() {
  const workspace = new Workspace(memoryPersistence());
  const agents = new FakeAgents();
  quiets.push(workspace, agents);
  const runtime = new SessionRuntime(workspace, { claude: agents.adapter() }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-scope-'))));
  const project = await runtime.registerProject(makeRepo(), 'app');
  const releases = new Map<string, () => void>();
  const ran: string[] = [];
  const leadTexts: string[] = [];
  let leadHold: Promise<void> | null = null;
  let answer: ToolText | undefined;
  let tasks: object[] = [];
  let again: object[] = [];
  let againAnswer: ToolText | undefined;
  agents.script = async (turn: Turn) => {
    if (turn.text.includes(GUEST) || turn.text.includes('You work in a worktree of your own')) {
      const brief = turn.text.split('\n').at(-1)!;
      ran.push(brief);
      await new Promise<void>((resolve) => releases.set(brief, resolve));
      return;
    }
    leadTexts.push(turn.text);
    if (turn.text === 'go') answer = (await turn.options.tools.delegate({ tasks: tasks as never })) as ToolText;
    else if (turn.text === 'again') againAnswer = (await turn.options.tools.delegate({ tasks: again as never })) as ToolText;
    else if (leadHold) await leadHold;
  };
  const lead = async (given: object[], wait = true) => {
    tasks = given;
    const started = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'go', permission: 'auto' });
    if (wait) await until(() => answer !== undefined, 'the delegate answer');
    return started.id;
  };
  /** The lead delegates again in a turn of its own; the answer comes once any card is answered. */
  const delegateAgain = (id: string, given: object[]): Promise<ToolText> => {
    again = given;
    againAnswer = undefined;
    void runtime.reply(id, 'again');
    return until(() => againAnswer !== undefined, 'the second delegate answer').then(() => againAnswer!);
  };
  const release = async (brief: string) => {
    await until(() => releases.has(brief), `${brief} at work`);
    releases.get(brief)!();
    releases.delete(brief);
  };
  const view = async (id: string) => {
    const state = await workspace.state();
    return scopeView(id, await workspace.scopes.scope(id), { sessions: state.sessions, links: state.links });
  };
  const notices = (id: string) => runtime.overlay(id)?.messages.filter((m) => m.notice).map((m) => m.text) ?? [];
  return { workspace, agents, runtime, project, ran, leadTexts, lead, delegateAgain, release, view, notices, answer: () => answer!, holdLead: (p: Promise<void> | null) => (leadHold = p) };
}

const task = (brief: string, over: object = {}) => ({ project: 'app', brief, role: 'build', title: brief, ...over });

describe('a second writer in the shared worktree', () => {
  it('is queued, not refused, and starts by itself when the one writing hands back', async () => {
    const w = await world();
    const lead = await w.lead([task('Write A'), task('Write B')]);
    expect(w.answer().isError).toBeFalsy();
    expect(w.answer().text).toMatch(/^Started 1 session/);
    expect(w.answer().text).toContain('Queued 1 part in your Scope of Work: "Write B"');
    await until(() => w.ran.length === 1, 'A at work');
    expect(w.ran).toEqual(['Write A']);
    let v = await w.view(lead);
    expect(v.rows.map((r) => [r.title, r.state, r.role])).toEqual([['Write A', 'working', 'Build']]);
    expect(v.queued.map((q) => [q.title, q.status])).toEqual([['Write B', 'After Write A']]);
    expect(countLine([...v.rows, ...v.queued])).toBe('1 working · 1 queued');

    await w.release('Write A');
    await until(() => w.ran.length === 2, 'B started by Kestrel');
    expect(w.ran).toEqual(['Write A', 'Write B']);
    // The hand-back said Kestrel starts the next part; the conversation shows the start; nothing is news.
    await until(() => w.leadTexts.some((t) => t.includes('finished the Build part ("Write A"')), 'the hand-back');
    expect(w.leadTexts.find((t) => t.includes('finished the Build part ("Write A"'))).toContain('Kestrel starts the next one itself now');
    await until(() => w.notices(lead).includes('Started the queued part "Write B" from the Scope of Work.'), 'the start line');
    v = await w.view(lead);
    expect(v.queued).toEqual([]);
    expect(v.rows.map((r) => [r.title, r.state])).toEqual([['Write A', 'handed-back'], ['Write B', 'working']]);
    await w.release('Write B');
    await quiet(async () => { const now = await w.view(lead); return countLine([...now.rows, ...now.queued]) === 'All 2 parts handed back'; }, 'all handed back');
  });

  it('shows each change of the plan as one card in the lead\'s conversation, and never a start from the queue or a hand-back', async () => {
    const w = await world();
    const lead = await w.lead([task('Write A'), task('Write B'), task('Write C')]);
    const cards = () => w.runtime.overlay(lead)?.messages.flatMap((m) => (m.scope ? [m.scope] : [])) ?? [];
    await until(() => cards().length === 1, 'the delegate call\'s card');
    const writerA = (await w.view(lead)).rows[0]!.id;
    expect(cards()[0]!.changes).toEqual([{ action: 'added', subject: 'Write A', session: writerA }, { action: 'queued', subject: 'Write B' }, { action: 'queued', subject: 'Write C' }]);
    const changedAt = (await w.workspace.scopes.scope(lead)).changedAt;
    expect(changedAt).toBe(cards()[0]!.at);

    // A person's change, as the route and a phone make it: one card, its moved part named.
    const [, c] = (await w.workspace.scopes.scope(lead)).queued;
    await w.runtime.scopeReceipt(lead, () => w.workspace.scopes.move(lead, c!.id, -1));
    expect(cards().at(-1)!.changes).toEqual([{ action: 'moved-earlier', subject: 'Write C' }]);
    // Nothing changed: no card.
    await w.runtime.scopeReceipt(lead, () => w.workspace.scopes.scope(lead));
    expect(cards()).toHaveLength(2);

    await w.release('Write A');
    await until(() => w.ran.length === 2, 'C started by Kestrel');
    await w.release('Write C');
    await until(() => w.ran.length === 3, 'B started by Kestrel');
    expect(cards()).toHaveLength(2);
    // Looked at, on the account's record: the green dot goes until the next change.
    const at = (await w.workspace.scopes.scope(lead)).changedAt!;
    await w.workspace.markScopeSeen(lead, at + 1);
    expect((await w.workspace.seen.view())[scopeSeenKey(lead)]).toBeUndefined();
    await w.workspace.markScopeSeen(lead, at);
    expect((await w.workspace.seen.view())[scopeSeenKey(lead)]).toBe(at);
    await w.release('Write B');
  });

  it('gives each of two overlapping changes only its own rows, and never a queued part that started meanwhile', async () => {
    const w = await world();
    const lead = await w.lead([task('Write A'), task('Write B'), task('Write C')]);
    const cards = () => w.runtime.overlay(lead)?.messages.flatMap((m) => (m.scope ? [m.scope] : [])) ?? [];
    await until(() => cards().length === 1, 'the delegate call\'s card');
    const [, c] = (await w.workspace.scopes.scope(lead)).queued;
    // A slow change (a delegate waiting on its card) is open while a person removes C and B starts from the queue.
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const slow = w.runtime.scopeReceipt(lead, async () => { await gate; return w.workspace.scopes.outOfScope(lead, ['Automatic merges']); });
    await w.runtime.scopeReceipt(lead, () => w.workspace.scopes.remove(lead, [c!.id]));
    expect(cards().at(-1)!.changes).toEqual([{ action: 'removed', subject: 'Write C' }]);
    await w.release('Write A');
    await until(() => w.ran.length === 2, 'B started by Kestrel');
    open();
    await slow;
    expect(cards()).toHaveLength(3);
    expect(cards().at(-1)!.changes).toEqual([{ action: 'out-of-scope', subject: 'Automatic merges' }]);
    await w.release('Write B');
  });

  it('gives each of two changes of the same lines or the same queue only what its own write did', async () => {
    const w = await world();
    const lead = await w.lead([task('Write A')]);
    const cards = () => w.runtime.overlay(lead)?.messages.flatMap((m) => (m.scope ? [m.scope] : [])) ?? [];
    await until(() => cards().length === 1, 'the delegate call\'s card');
    await w.workspace.scopes.outOfScope(lead, ['A']);
    // A save that keeps A is still running when another replaces A with B: the first changed nothing.
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const keeps = w.runtime.scopeReceipt(lead, async () => { const lines = await w.workspace.scopes.outOfScope(lead, ['A']); await gate; return lines; });
    await w.runtime.scopeReceipt(lead, () => w.workspace.scopes.outOfScope(lead, ['B']));
    expect(cards().at(-1)!.changes).toEqual([{ action: 'out-of-scope', subject: 'B' }, { action: 'back-in-scope', subject: 'A' }]);
    open();
    await keeps;
    expect(cards()).toHaveLength(2);
    // Two additions overlapping: each card names its own part.
    const part = (id: string) => ({ id, title: `Part ${id}`, role: 'build', brief: 'plain', project: 'app', at: 1 });
    let openFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => (openFirst = resolve));
    const first = w.runtime.scopeReceipt(lead, async () => { await w.workspace.scopes.queue(lead, part('x')); await firstGate; });
    await w.runtime.scopeReceipt(lead, () => w.workspace.scopes.queue(lead, part('y')));
    openFirst();
    await first;
    expect(cards().slice(-2).map((c) => c.changes)).toEqual([[{ action: 'queued', subject: 'Part y' }], [{ action: 'queued', subject: 'Part x' }]]);
    await w.release('Write A');
  });

  it('shows the card in a conversation not opened since Kestrel started, and stamps the plan only with it', async () => {
    const w = await world();
    const lead = await w.lead([task('Write A')]);
    await w.release('Write A');
    await quiet(async () => (await w.view(lead)).rows.every((r) => r.state === 'handed-back'), 'A handed back');
    // Kestrel started again: nothing has opened the lead's conversation yet.
    const again = new SessionRuntime(w.workspace, { claude: w.agents.adapter() }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-scope-'))));
    expect(again.overlay(lead)).toBeFalsy();
    await again.scopeReceipt(lead, () => w.workspace.scopes.outOfScope(lead, ['Automatic merges']));
    const card = again.overlay(lead)?.messages.find((m) => m.scope?.changes.some((ch) => ch.subject === 'Automatic merges'))?.scope;
    expect(card?.changes).toEqual([{ action: 'out-of-scope', subject: 'Automatic merges' }]);
    expect((await w.workspace.scopes.scope(lead)).changedAt).toBe(card!.at);
    // Written by the conversation's own persist, which waits out its debounce.
    await until(async () => !!(await w.workspace.storedDetail(lead))?.messages.some((m) => m.scope?.at === card!.at), 'the card stored');
  });

  it('starts the queued parts in the order the user left, and never one that was removed until Undo brings it back', async () => {
    const w = await world();
    const lead = await w.lead([task('Write A'), task('Write B'), task('Write C')]);
    expect((await w.view(lead)).queued.map((q) => q.title)).toEqual(['Write B', 'Write C']);
    const [b, c] = (await w.workspace.scopes.scope(lead)).queued;
    await w.workspace.scopes.move(lead, c!.id, -1);
    expect((await w.view(lead)).queued.map((q) => [q.title, q.status])).toEqual([['Write C', 'After Write A'], ['Write B', 'After Write C']]);
    expect(await w.workspace.scopes.remove(lead, [b!.id])).toEqual([b!.id]);

    await w.release('Write A');
    await until(() => w.ran.length === 2, 'C started');
    expect(w.ran).toEqual(['Write A', 'Write C']);
    await w.release('Write C');
    await w.runtime.scopeQueue.run();
    await quiet(() => w.ran.length === 2, 'nothing more started');
    // Undo of the removal: B is queued again, and starts since nothing writes now.
    expect(await w.workspace.scopes.restore(lead, [b!.id])).toEqual([b!.id]);
    await until(() => w.ran.length === 3, 'B started after Undo');
    expect(w.ran.at(-1)).toBe('Write B');
    await w.release('Write B');
  });

  it('says on its row why a part can no longer start, and tells the orchestrator once', async () => {
    const w = await world();
    const lead = await w.lead([task('Write A'), task('Write B')]);
    // The lead's next turn (the hand-back) holds while Kestrel tries B: the tree is then at its live-session limit.
    let releaseLead!: () => void;
    w.holdLead(new Promise<void>((r) => (releaseLead = r)));
    await w.workspace.limits.set({ ...(await w.workspace.limits.current()), maxLiveSessionsPerTree: 1 });
    await w.release('Write A');
    await until(async () => (await w.view(lead)).queued[0]?.state === 'cannot-start', 'the row says it cannot start');
    const row = (await w.view(lead)).queued[0]!;
    expect(row.status).toMatch(/^Cannot start: /);
    { const v = await w.view(lead); expect(countLine([...v.rows, ...v.queued])).toBe('1 cannot start'); }
    w.holdLead(null);
    releaseLead();
    await until(() => w.leadTexts.some((t) => t.includes('The queued part "Write B"') && t.includes('cannot start')), 'the orchestrator told');
    await w.runtime.scopeQueue.run();
    await quiet(() => w.leadTexts.filter((t) => t.includes('The queued part "Write B"')).length === 1, 'told once');
    expect(w.ran).toEqual(['Write A']);
  });
});

describe('a part in a worktree of its own', () => {
  it('starts at once beside the writer, and is never queued behind it', async () => {
    const w = await world();
    const lead = await w.lead([task('Write A'), task('Own part', { worktree: 'own' })]);
    expect(w.answer().text).toMatch(/^Started 2 sessions/);
    expect(w.answer().text).not.toContain('Queued');
    await until(() => w.ran.length === 2, 'both at work');
    expect((await w.view(lead)).queued).toEqual([]);
    expect((await w.view(lead)).rows.filter((r) => r.worktree === 'own').map((r) => r.title)).toEqual(['Own part']);
    await w.release('Write A');
    await w.release('Own part');
    await quiet(() => true, 'settled');
  });
});

describe('a queued part keeps the model the user chose for it', () => {
  const who = () => cleanWhoDoesWhat({
    presets: [
      { id: 'usual', name: 'Usual', agent: 'claude', model: 'sonnet', effort: '' },
      { id: 'quick', name: 'Quick', agent: 'claude', model: 'haiku', effort: '' },
    ],
    roles: { build: 'usual' },
    modes: { build: 'ask' },
    instruction: '',
  }, () => 'unused');
  const openCard = (w: Awaited<ReturnType<typeof world>>, id: string) => w.runtime.overlay(id)?.messages.map((m) => m.input).find((i) => i?.kestrel && !i.resolved);

  /** A lead whose role is set to Ask me first delegates A and B; B is queued behind A. The card is answered with `choice`. */
  async function asked(choice: string) {
    const w = await world();
    await w.runtime.whoDoesWhat.set(who());
    const leadId = await w.lead([task('Write A'), task('Write B')], false);
    await until(() => openCard(w, leadId) !== undefined, 'the delegation card');
    const card = openCard(w, leadId)!;
    // The card asks for the queued part too: its routes offer the presets, not only the configured one.
    expect(card.delegationTasks?.map((t) => [t.title, Object.keys(t.routes ?? {})])).toEqual([['Write A', ['allow', 'model-usual', 'model-quick']], ['Write B', ['allow', 'model-usual', 'model-quick']]]);
    await w.runtime.answer(leadId, card.id, { optionId: choice });
    await until(() => w.answer() !== undefined, 'the delegate answer');
    return { w, leadId };
  }

  it('asks for a queued part on the delegation card, keeps the preset chosen, and starts it on that preset', async () => {
    const { w, leadId } = await asked('model-quick');
    expect((await w.workspace.scopes.scope(leadId)).queued.map((p) => [p.title, p.presetId])).toEqual([['Write B', 'quick']]);
    await until(() => w.ran.length === 1, 'A at work');
    await w.release('Write A');
    await until(() => w.ran.length === 2, 'B started by Kestrel');
    // Both ran on the preset chosen on the card: A at once, B later from the queue with no card.
    const models = w.agents.starts.filter((s) => s.prompt.includes(GUEST)).map((s) => s.options.model);
    expect(models).toEqual(['haiku', 'haiku']);
    expect(openCard(w, leadId)).toBeUndefined();
    await w.release('Write B');
  });

  it('a queued-only delegation still asks: the part is queued with the choice, never started on another model unasked', async () => {
    const w = await world();
    const leadId = await w.lead([task('Write A')]);
    await until(() => w.ran.length === 1, 'A at work');
    await w.runtime.whoDoesWhat.set(who());
    // A second delegate while A writes: everything in it is queued, and the role is Ask me first.
    const second = w.delegateAgain(leadId, [task('Write B')]);
    await until(() => openCard(w, leadId) !== undefined, 'the card for a queued-only delegation');
    await w.runtime.answer(leadId, openCard(w, leadId)!.id, { optionId: 'model-quick' });
    expect((await second).text).toContain('Queued 1 part in your Scope of Work: "Write B"');
    expect((await w.workspace.scopes.scope(leadId)).queued.map((p) => p.presetId)).toEqual(['quick']);
    await w.release('Write A');
    await until(() => w.ran.length === 2, 'B started');
    expect(w.agents.starts.filter((s) => s.prompt.includes('Write B')).map((s) => s.options.model)).toEqual(['haiku']);
    await w.release('Write B');
  });

  it('does not start on another model when the chosen preset is gone: the row says why until it is removed', async () => {
    const { w, leadId } = await asked('model-quick');
    await until(() => w.ran.length === 1, 'A at work');
    // The preset is deleted before B's turn comes.
    const table = who();
    await w.runtime.whoDoesWhat.set({ ...table, presets: table.presets.filter((p) => p.id !== 'quick') });
    await w.release('Write A');
    await until(async () => (await w.view(leadId)).queued[0]?.state === 'cannot-start', 'the row says it cannot start');
    expect((await w.view(leadId)).queued[0]!.status).toContain('The model preset chosen for "Write B" is no longer available');
    expect(w.ran).toEqual(['Write A']);
  });
});

describe('a queued part is claimed from the book as it is when it starts', () => {
  const own = (id: string) => ({ id, title: `Part ${id}`, role: 'build', brief: id, project: 'app', at: 1, worktree: 'own' as const });

  /** The queue over a real book, with a start that waits at part `holdAt` until released. */
  function queueOver(holdAt: string) {
    const book = new Workspace(memoryPersistence()).scopes;
    const started: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let reached!: () => void;
    const atHold = new Promise<void>((resolve) => (reached = resolve));
    const queue = new ScopeQueue({
      book,
      isHere: async () => true,
      start: async (session, part) => {
        if (part.id === holdAt) {
          reached();
          await held;
        }
        started.push(part.id);
        await book.started(session, part, `child-${part.id}`);
        return { started: part.id };
      },
      designHold: async () => null,
      tell: async () => undefined,
      registry: null,
      settleMs: 1_000_000,
    });
    return { book, queue, started, release, atHold };
  }

  it('never starts a part removed while an earlier one was starting, and says the removal of the one starting cannot be done', async () => {
    const q = queueOver('a');
    await q.book.queue('lead', own('a'));
    await q.book.queue('lead', own('b'));
    const pass = q.queue.run();
    await q.atHold;
    // A is being started now: it is not removed, and the answer says why instead of saying it was.
    await expect(q.book.remove('lead', ['a'])).rejects.toThrow('"Part a" is starting now');
    // B is behind it and still queued: its removal is real.
    expect(await q.book.remove('lead', ['b'])).toEqual(['b']);
    q.release();
    await pass;
    expect(q.started).toEqual(['a']);
    expect((await q.book.scope('lead')).queued).toEqual([]);
    q.queue.close();
  });

  it('starts what is behind in the order the user set while an earlier one was starting', async () => {
    const q = queueOver('a');
    for (const id of ['a', 'b', 'c']) await q.book.queue('lead', own(id));
    const pass = q.queue.run();
    await q.atHold;
    // A drop two places up passes the part that is starting: refused, and nothing moves.
    await expect(q.book.move('lead', 'c', -2)).rejects.toThrow('"Part a" is starting now');
    expect((await q.book.scope('lead')).queued.map((p) => p.id)).toEqual(['a', 'b', 'c']);
    await q.book.move('lead', 'c', -1);
    // Moving a part past the one that is starting is refused: it would start out of the order just set.
    await expect(q.book.move('lead', 'c', -1)).rejects.toThrow('"Part a" is starting now');
    q.release();
    await pass;
    expect(q.started).toEqual(['a', 'c', 'b']);
    q.queue.close();
  });

  it('honours a move made as the next part is picked: the pick and the claim are one change of the book', async () => {
    const book = new Workspace(memoryPersistence()).scopes;
    for (const id of ['a', 'b', 'c']) await book.queue('lead', own(id));
    const started: string[] = [];
    const queue = new ScopeQueue({
      book,
      isHere: async () => true,
      start: async (session, part) => {
        started.push(part.id);
        await book.started(session, part, `child-${part.id}`);
        if (part.id === 'a') {
          // The book is busy with another write as A's start comes back, and the user's move of C ahead of B is queued
          // behind it: a pick that read the book outside its changes would see the old order and start B.
          let free!: () => void;
          const busy = new Promise<void>((resolve) => (free = resolve));
          void book.change(async (b) => {
            await busy;
            return { book: b, answer: undefined };
          });
          void book.move('lead', 'c', -1);
          setTimeout(free, 20);
        }
        return { started: part.id };
      },
      designHold: async () => null,
      tell: async () => undefined,
      registry: null,
      settleMs: 1_000_000,
    });
    await queue.run();
    expect(started).toEqual(['a', 'c', 'b']);
    queue.close();
  });

  it('claims a part once: a part being started is passed over by a second pick, and a released one is picked again', async () => {
    const book = new Workspace(memoryPersistence()).scopes;
    await book.queue('lead', own('a'));
    const first = await book.claimNext('lead', { looked: [], sharedBlocked: false });
    expect(first.part?.id).toBe('a');
    expect((await book.claimNext('lead', { looked: [], sharedBlocked: false })).part).toBeNull();
    book.release('a');
    expect((await book.claimNext('lead', { looked: [], sharedBlocked: false })).part?.id).toBe('a');
  });
});
