// A Design part's result seen before it is built on (issue 145, parts 3 to 6; design-reviews.ts): the card on the top of
// the tree, the gate on Build and what releases it, the stop after the send-backs allowed, the note as the user's own
// words, the spend, and the line a report carries while a design below is not signed off.
import { feedOf } from '@kestrel/navigation';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from './persistence/memory.ts';
import { SessionRuntime } from './runtime.ts';
import { designCardText } from './suggestions/design-kind.ts';
import { DESIGN_ANSWER, DESIGN_KIND, RENEWED_REFUSAL, designDraftId, designerIdsOf, mergedPayload, partsOfPayload, sanitizeDesignResult, sliceOf, type DesignResult } from '@kestrel/agent-contract/reviews';
import { designApprovedForStageText, REDRAW_TEXT, SHOW_WHAT_YOU_DREW } from '@kestrel/factories';
import { typedByUser, userSaidOf } from '@kestrel/agent-contract/sessions';
import type { Suggestion } from '@kestrel/agent-contract/core';
import type { WhoDoesWhat } from '@kestrel/agent-contract';
import { FakeAgents, type Quiescent, type Turn, until, whenQuiet } from './test-agent.ts';
import { makeRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { Workspace } from './workspace.ts';
import { Refused } from '@kestrel/agent-contract/core';
import { designFacts } from './shared/design-gate.ts';
import { DesignReviews, designShotBytes } from './design-reviews.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

let quiets: Quiescent[] = [];
beforeEach(() => {
  quiets = [];
});
const quiet = (check: () => boolean | Promise<boolean>, what = 'condition') => whenQuiet(check, what, ...quiets);

const who: WhoDoesWhat = {
  presets: [
    { id: 'astra', name: 'Astra', agent: 'codex', model: 'gpt-6.2-astra', effort: 'high', fast: false },
    { id: 'deep', name: 'Deep', agent: 'opencode', model: 'm-1', effort: '', fast: false },
  ],
  roles: { design: 'astra', build: 'deep', review: null },
  instruction: '',
};

type ToolText = { text: string; isError?: boolean };

/** The designer's pass: two screenshots handed over with send_file (or none), a message, and the tokens it used. */
async function draws(turn: Turn, shots = true): Promise<void> {
  if (shots) {
    for (const name of [`checkout-${turn.n}-light.png`, `checkout-${turn.n}-dark.png`]) {
      writeFileSync(join(turn.options.directory, name), Buffer.from([0x89, 0x50, 0x4e, 0x47, turn.n]));
      await turn.options.tools.sendFile({ path: name });
    }
  }
  turn.emit({ type: 'message', id: `d${turn.n}`, text: `Drew pass ${turn.n}.`, delta: '', done: true });
  turn.emit({ type: 'done', reason: 'complete', tokens: { input: 1000 * turn.n, output: 234 } });
}

async function world(opts: { who?: WhoDoesWhat; window?: { kind: 'node'; name: string } } = {}) {
  const db = memoryPersistence();
  const workspace = new Workspace(db);
  const claude = new FakeAgents();
  const codex = new FakeAgents();
  const opencode = new FakeAgents();
  quiets.push(workspace, claude, codex, opencode);
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-design-')));
  const runtime = new SessionRuntime(workspace, { claude: claude.adapter(), codex: codex.adapter(), opencode: opencode.adapter() }, dataDir, opts.window ? { window: opts.window } : {});
  const project = await runtime.registerProject(makeRepo(), 'app');
  await runtime.whoDoesWhat.set(opts.who ?? who);
  const cards = (id: string): Suggestion[] => runtime.overlay(id)?.messages.flatMap((m) => (m.suggestion?.kind === DESIGN_KIND ? [m.suggestion] : [])) ?? [];
  const sessions = async () => (await workspace.state()).sessions;
  return { db, dataDir, workspace, claude, codex, opencode, runtime, project, cards, sessions };
}
type World = Awaited<ReturnType<typeof world>>;

/**
 * The host asks for a Design guest on its first turn; each later turn of it tries to start a Build part and records what
 * the delegate tool said, with the text the turn was given, until one starts.
 */
async function withDesign(w: World, shots = true) {
  const host: { texts: string[]; build: ToolText[] } = { texts: [], build: [] };
  w.codex.script = (turn) => draws(turn, shots);
  w.opencode.script = (turn) => turn.emit({ type: 'message', id: `b${turn.n}`, text: 'Built.', delta: '', done: true });
  w.claude.script = async (turn) => {
    host.texts.push(turn.text);
    if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Draw the checkout', role: 'design' }] });
    // Once a Build part has started, the host only listens (its hand-back would otherwise start another).
    else if (!host.build.some((b) => !b.isError)) host.build.push((await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Wire the checkout in', role: 'build' }] })) as ToolText);
  };
  const session = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Make the checkout', permission: 'auto', byUser: true });
  await quiet(() => w.cards(session.id).length === 1 && host.build.length === 1, 'the card and the hand-back');
  const designer = (await w.sessions()).find((s) => s.agent === 'codex')!;
  return { host, hostId: session.id, designer, card: () => w.cards(session.id).at(-1)! };
}

describe('a Design part’s result, seen before it is built on', () => {
  it('raises one card about the designer with its screenshots and spend, tells the host to look, and holds Build until “Looks right”', async () => {
    const w = await world();
    const { host, hostId, designer, card } = await withDesign(w);
    const shown = card();
    expect(shown).toMatchObject({ kind: DESIGN_KIND, sessionId: hostId, about: designer.id, state: 'open' });
    expect(shown.buttons.map((b) => [b.id, b.primary === true])).toEqual([['approve', true], ['return', false], ['talk', false]]);
    // The card keeps its own copies of the screenshots, in its conversation's attachments, byte for byte.
    const shots = shown.payload.shots as { name: string; kind: string; sessionId: string; ref: string }[];
    expect(shots.map((s) => [s.name, s.kind, s.sessionId])).toEqual([['checkout-1-light.png', 'attachment', hostId], ['checkout-1-dark.png', 'attachment', hostId]]);
    expect(readFileSync(w.runtime.attachments.file(hostId, shots[0]!.ref)!.path)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]));
    expect(shown.payload).toMatchObject({ designer: 'Astra', starterId: hostId, spend: { pass: 1234, total: 1234 } });
    expect(shown.reason).toContain('Showing 2 screenshots the designer handed over.');
    expect(shown.reason).toContain('1,234 tokens');
    // The designer was told to end that way; the host is told to look, where the card is, and to wait.
    expect(w.codex.turns[0]!.text).toContain(SHOW_WHAT_YOU_DREW);
    const handBack = host.texts[1]!;
    expect(handBack).toContain('finished the Design part');
    expect(handBack).toMatch(/Look at what it drew before you go on: \S+checkout-1-light\.png, \S+checkout-1-dark\.png\./);
    expect(handBack).toContain('on a card in “Make the checkout”. Do not build on it until they answer');
    expect(handBack).toContain('The Design part used 1,234 tokens.');
    // The gate: the Build part is queued in the host's Scope of Work behind the design, not started and not refused.
    expect(host.build[0]!.isError).toBeFalsy();
    expect(host.build[0]!.text).toContain('Queued 1 part in your Scope of Work: "Wire the checkout in"');
    expect(host.build[0]!.text).toContain('waits until the user approves the design "Draw the checkout" ("Looks right")');
    expect(w.opencode.starts).toHaveLength(0);
    expect((await w.workspace.scopes.scope(hostId)).queued.map((p) => p.title)).toEqual(['Wire the checkout in']);

    await w.runtime.suggestions.answer(hostId, shown.id, 'approve');
    await w.runtime.suggestions.idle();
    // Kestrel starts the queued part itself, every check run again, and the host is told not to delegate it again.
    await quiet(() => w.opencode.starts.length === 1, 'the queued Build part starts');
    await quiet(() => host.texts.length >= 3, 'the host hears the answer');
    expect(host.texts[2]).toContain('answered “Looks right”: build on it.');
    expect(host.texts[2]).toContain('Kestrel now starts the part queued behind it in your Scope of Work, in order ("Wire the checkout in"): do not delegate it again.');
    expect(host.build).toHaveLength(1);
    const scope = await w.workspace.scopes.scope(hostId);
    expect(scope.queued).toEqual([]);
    expect(Object.values(scope.roles)).toEqual(['Design', 'Build']);
    expect(card()).toMatchObject({ state: 'answered', answer: 'approve', line: 'Looks right' });
    expect(w.codex.turns).toHaveLength(1);
    expect(w.runtime.recordOf(designer.id)!.queue.items).toEqual([]);
  });

  it('after “Looks right”, a designer turn that hands over nothing new raises no card; a new drawing does', async () => {
    const w = await world();
    const { hostId, designer, card } = await withDesign(w);
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    await w.runtime.suggestions.idle();
    await quiet(() => w.opencode.starts.length === 1, 'the queued Build part starts');
    const signed = card().id;
    // The user talks to the designer ("did you push?", "push it"): turns with no screenshot, as many as they like.
    w.codex.script = (turn) => draws(turn, false);
    for (const [n, text] of [[2, 'Did you push?'], [3, 'Push it to the feature branch.']] as const) {
      await w.runtime.reply(designer.id, text, {}, {});
      await quiet(() => w.codex.turns.length === n && w.runtime.recordOf(designer.id)?.queue.items.length === 0, `designer turn ${n}`);
      await whenQuiet(() => true, 'settled', ...quiets);
      expect(w.cards(hostId).filter((c) => c.state === 'open')).toEqual([]);
      expect(card()).toMatchObject({ id: signed, state: 'answered', answer: 'approve' });
    }
    // A real redraw after sign-off is a new pass, and gets its card.
    w.codex.script = (turn) => draws(turn, true);
    await w.runtime.reply(designer.id, 'Make the button bigger.', {}, {});
    await quiet(() => w.cards(hostId).some((c) => c.state === 'open'), 'the new pass’s card');
    expect(card().id).not.toBe(signed);
    expect((card().payload.shots as { name: string }[]).map((s) => s.name)).toContain('checkout-4-light.png');
  });

  it('is no result of Kestrel Feed once approved, and the designer’s next turn is one', async () => {
    const w = await world();
    const { hostId, designer, card } = await withDesign(w);
    const results = async () => {
      const state = await w.workspace.state();
      const seen = Object.fromEntries(state.sessions.filter((s) => s.id !== designer.id).map((s) => [s.id, Number.MAX_SAFE_INTEGER]));
      return feedOf({ sessions: state.sessions, seen, attention: new Map(), links: state.links, workstreams: [] }).results.flatMap((r) => r.sessionIds);
    };
    expect(await results()).toEqual([]);
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    await w.runtime.suggestions.idle();
    await quiet(() => w.opencode.starts.length === 1, 'the queued Build part starts');
    expect((await w.workspace.state()).sessions.find((s) => s.id === hostId)!.openCards!.settled!.map((s) => s.about)).toEqual([designer.id]);
    expect(await results()).toEqual([]);
    w.codex.script = (turn) => draws(turn, false);
    await w.runtime.reply(designer.id, 'Write down why you chose that.', {}, {});
    await quiet(() => w.codex.turns.length === 2 && w.runtime.recordOf(designer.id)?.queue.items.length === 0, 'the designer’s next turn');
    await whenQuiet(() => true, 'settled', ...quiets);
    expect(await results()).toEqual([designer.id]);
  });

  it('resumes the orchestrator and starts Build after approving a stored card following a restart', async () => {
    const w = await world();
    const { hostId, designer, card } = await withDesign(w);
    const open = card();
    await w.runtime.shutdown();

    const workspace = new Workspace(w.db);
    const claude = new FakeAgents();
    const build = new FakeAgents();
    quiets.push(workspace, claude, build);
    const runtime = new SessionRuntime(workspace, { claude: claude.adapter(), opencode: build.adapter() }, w.dataDir);
    await runtime.whoDoesWhat.set(who);
    await runtime.recoverAfterRestart();
    claude.script = () => undefined;

    // The Build part queued before the restart is held in the Scope of Work, and Kestrel starts it on "Looks right".
    await runtime.suggestions.answer(hostId, open.id, 'approve');
    await runtime.suggestions.idle();
    await quiet(() => build.starts.length === 1, 'the queued Build part starts after the restart');
    await quiet(() => claude.turns.length >= 1, 'the resumed orchestrator hears the answer');
    expect(claude.resumes).toHaveLength(1);
    expect(claude.turns[0]!.text).toContain('answered “Looks right”: build on it.');
    expect(claude.turns[0]!.text).toContain('do not delegate it again');
    expect(build.starts).toHaveLength(1);
    expect(runtime.recordOf(designer.id)?.queue.items ?? []).toEqual([]);
    await runtime.shutdown();
  });

  it.each(['stopped', 'waiting'] as const)('handles approval when the orchestrator is %s', async (state) => {
    const w = await world();
    const { host, hostId, designer, card } = await withDesign(w);
    const news = '[Kestrel] More news for the orchestrator.';
    const requestId = 'orchestrator-question';
    const originalScript = w.claude.script;
    w.claude.script = (turn) => {
      if (turn.text !== news) return originalScript(turn);
      if (state === 'waiting') turn.emit({
        type: 'needs-input',
        request: { id: requestId, kind: 'approval', tool: 'test', title: 'Continue?', detail: 'Confirm this step.', options: [{ id: 'allow', label: 'Allow', role: 'allow' }] },
      });
    };
    w.claude.hold = true;
    await w.runtime.delegation.deliver(hostId, news);
    await w.claude.settled();
    const turn = w.claude.turns.at(-1)!;
    expect(turn.text).toBe(news);
    if (state === 'stopped') await w.runtime.stop(hostId);
    else expect(w.runtime.recordOf(hostId)!.pendingInput.has(requestId)).toBe(true);
    await w.runtime.idle(hostId);
    const turns = w.claude.turns.length;
    w.claude.hold = false;

    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    await w.runtime.suggestions.idle();
    if (state === 'waiting') {
      expect(card().line).toBe('Looks right. The orchestrator is waiting for an answer and will receive the approval on its next turn.');
      expect(w.claude.turns).toHaveLength(turns);
      await w.runtime.answer(hostId, requestId, { optionId: 'allow' });
      turn.done();
    } else {
      expect(card().line).toBe('Looks right');
    }
    await quiet(() => host.build.some((result) => !result.isError), 'the orchestrator starts Build after approval');
    expect(w.claude.turns[turns]!.text).toContain('answered “Looks right”: build on it.');
    expect(w.opencode.starts).toHaveLength(1);
    expect(w.runtime.recordOf(designer.id)!.queue.items).toEqual([]);
  });

  it('is released by a message the user types in the session that started it, and not by one an agent sends', async () => {
    const w = await world();
    const { host, hostId } = await withDesign(w);
    await w.runtime.delegation.deliver(hostId, '[Kestrel] News from another session.', hostId);
    await quiet(() => host.texts.length === 3, 'the news turn');
    await w.runtime.scopeQueue.run();
    expect(w.opencode.starts).toHaveLength(0);
    // The user's own words release the gate: the queued Build part starts.
    await w.runtime.reply(hostId, 'Go ahead and build it as it is.');
    await quiet(() => w.opencode.starts.length === 1, 'the queued part starts after the user’s message');
    expect(host.build).toHaveLength(1);
  });

  it('refuses nothing with the check switched off, and still shows the card', async () => {
    const w = await world({ who: { ...who, checkDesigns: false } });
    const { host, hostId } = await withDesign(w);
    expect(w.cards(hostId)).toHaveLength(1);
    expect(host.texts[1]).not.toContain('Do not build on it until they answer');
    expect(host.build[0]!.text).toMatch(/^Started 1 session/);
  });

  it('is released when the designer’s session is archived: its card is withdrawn', async () => {
    const w = await world();
    const { hostId, designer, card } = await withDesign(w);
    expect(await w.runtime.designs.refusal(hostId, 'build')).not.toBeNull();
    expect(await w.runtime.archiveSession(designer.id)).toBeNull();
    await quiet(() => card().state === 'expired', 'the card withdrawn');
    expect(await w.runtime.designs.refusal(hostId, 'build')).toBeNull();
  });

  it('is released when the user cancels the design review: the card is withdrawn and the host is told', async () => {
    const w = await world();
    const { host, hostId, card } = await withDesign(w);
    expect(await w.runtime.designs.refusal(hostId, 'build')).not.toBeNull();
    const shown = card();
    // Cancel is no button of the card's list, yet every open card takes it.
    expect(shown.buttons.map((b) => b.id)).not.toContain(DESIGN_ANSWER.cancel);
    await w.runtime.suggestions.answer(hostId, shown.id, DESIGN_ANSWER.cancel);
    await w.runtime.suggestions.idle();
    expect(card()).toMatchObject({ state: 'dismissed', answer: DESIGN_ANSWER.cancel, line: 'Design review cancelled: nothing waits on it', payload: expect.objectContaining({ withdrawn: true, cancelled: true }) });
    expect(await w.runtime.designs.refusal(hostId, 'build')).toBeNull();
    await quiet(() => host.texts.some((t) => t.includes('The user cancelled the design review of')), 'the host hears it was cancelled');
  });

  it('publishes each of two feedback-driven redraws live and only offers approval and chat on the final pass', async () => {
    const w = await world();
    const { host, hostId, designer, card } = await withDesign(w);
    const published: Suggestion[] = [];
    const unsubscribe = w.runtime.onLive((id, patch) => {
      if (id !== hostId) return;
      for (const message of patch.messages ?? []) {
        if (message.suggestion?.kind === DESIGN_KIND && message.suggestion.state === 'open') published.push(message.suggestion);
      }
    });
    const note = 'Make it calmer: the total should read like a receipt.';
    await w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, note);
    await quiet(() => w.codex.turns.length === 2 && w.cards(hostId).length === 2, 'the redraw and its card');
    // The designer got Kestrel's sentence and then the user's note, which is in its conversation as theirs.
    expect(w.codex.turns[1]!.text).toBe(`${REDRAW_TEXT}\n\n${note}`);
    const typed = w.runtime.recordOf(designer.id)!.messages.filter(typedByUser).map((m) => m.text);
    expect(typed).toContain(note);
    expect(userSaidOf(null, w.runtime.recordOf(designer.id)!.messages).messages.map((m) => m.text)).toContain(note);
    // The host hears what the user said, not only that they said something.
    expect(host.texts.find((t) => t.includes('back with a note, and its designer is redrawing it'))).toContain(`It is, as it was sent:\n${note}`);
    expect(w.cards(hostId)[0]).toMatchObject({ state: 'answered', answer: 'return', payload: expect.objectContaining({ note }) });
    // The second pass: its spend says this pass and the total.
    expect(card().payload.spend).toEqual({ pass: 2234, total: 3468 });
    expect(card().reason).toContain('2,234 tokens this pass, 3,468 in all');

    await w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, 'Still too loud.');
    await quiet(() => w.cards(hostId).length === 3, 'the final redraw and its card');
    unsubscribe();
    expect(w.codex.turns).toHaveLength(3);
    expect(w.codex.turns[2]!.text).toBe(`${REDRAW_TEXT}\n\nStill too loud.`);
    expect(published.map((s) => s.id)).toEqual(w.cards(hostId).slice(1).map((s) => s.id));
    expect(published.map((s) => (s.payload.shots as { name: string }[]).map((shot) => shot.name))).toEqual([
      ['checkout-2-light.png', 'checkout-2-dark.png'], ['checkout-3-light.png', 'checkout-3-dark.png'],
    ]);
    expect(card()).toMatchObject({ state: 'open', payload: expect.objectContaining({ finalPass: true }) });
    expect(card().buttons.map(({ id, label }) => [id, label])).toEqual([['approve', 'Looks good'], ['talk', 'Chat with designer']]);
    expect(await w.runtime.designs.refusal(hostId, 'design')).toContain('2 feedback-driven redraws');
    await expect(w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, 'Try again.')).rejects.toThrow('no such answer');
    expect(w.codex.turns).toHaveLength(3);
    const talked = await w.runtime.suggestions.answer(hostId, card().id, 'talk');
    expect(talked).toMatchObject({ state: 'open', opens: designer.id });
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    expect(await w.runtime.designs.refusal(hostId, 'build')).toBeNull();
    await w.runtime.suggestions.idle();
    await quiet(() => host.texts.some((text) => text.includes('answered “Looks good”: build on it.')), 'the starter hears final approval');
    expect(w.runtime.recordOf(designer.id)!.queue.items).toEqual([]);
  });

  it('stops after the number of send-backs the setting allows', async () => {
    const w = await world();
    await w.workspace.limits.set({ maxChildrenPerDelegate: 5, maxDepth: 2, maxLiveSessionsPerTree: 10, maxDesignPasses: 1 });
    const { hostId, card } = await withDesign(w);
    await w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, 'No.');
    await quiet(() => w.cards(hostId).length === 2, 'the last permitted redraw');
    expect(w.codex.turns).toHaveLength(2);
    expect(card().payload.finalPass).toBe(true);
  });

  it('on a computer with no screen says why there is no screenshot, and offers no “Looks right”', async () => {
    const w = await world({ window: { kind: 'node', name: 'Worker node 1' } });
    const { hostId, card } = await withDesign(w, false);
    expect(card().payload.noScreen).toBe('Worker node 1 has no screen. The browser pane and the browser tools need one.');
    expect(card().reason).toContain('Worker node 1 has no screen.');
    expect(card().buttons.map((b) => [b.id, b.primary === true])).toEqual([['talk', true], ['return', false]]);
    await expect(w.runtime.suggestions.answer(hostId, card().id, 'approve')).rejects.toThrow('cannot be signed off from this card');
    expect(await w.runtime.designs.refusal(hostId, 'build')).not.toBeNull();
  });
});

describe('a design asked for again, or on its way to another computer', () => {
  /** The orchestrator that started `sessionId` is on another computer, which cannot be reached: reports for it are held. */
  const startedElsewhere = (workspace: Workspace, sessionId: string, completion?: 'record') =>
    workspace.updateElsewhere((r) => ({ ...r, parents: [...r.parents, { childId: sessionId, parentId: 'far-lead', parentTitle: 'Far lead', machine: { id: 'far', name: 'Far desk' }, depth: 0, ...(completion ? { completion } : {}) }] }));
  const held = async (workspace: Workspace) => (await workspace.elsewhere()).outbox.flatMap((r) => (r.design ?? []).map((d) => ({ toId: r.toId, as: r.as, designerId: d.designerId, shots: d.shots.map((s) => s.name) })));
  const pass = (n: number) => [`checkout-${n}-light.png`, `checkout-${n}-dark.png`];

  it.each(['wake', 'record'] as const)('here: the host that asks its designer for more gets one renewed card, is told to look, and is handed the worktree back (%s)', async (completion) => {
    const w = await world();
    const { host, hostId, designer, card } = await withDesign(w);
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    await w.runtime.suggestions.idle();
    await quiet(() => w.opencode.starts.length === 1);
    const before = host.texts.length;
    const asked = await w.runtime.delegation.hostFor(hostId).askSession({ session: designer.id, message: 'Draw the receipt too.', ...(completion === 'record' ? { completion } : {}) });
    expect(asked.isError, asked.text).not.toBe(true);
    await quiet(() => w.cards(hostId).length === 2 && host.texts.length > before, 'the second pass and its hand-back');
    expect(w.cards(hostId).filter((c) => c.state === 'open')).toHaveLength(1);
    const told = host.texts.slice(before).filter((t) => t.includes('Look at what it drew before you go on'));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('checkout-2-light.png');
    expect(told[0]).toContain('finished the Design part');
  });

  it('two hops here: what a designer drew goes on from lead to lead, and up with the report of the one started elsewhere, once', async () => {
    const w = await world();
    await w.runtime.registerProject(makeRepo(), 'site');
    await w.workspace.limits.set({ ...(await w.workspace.limits.current()), maxDepth: 3 });
    w.codex.script = (turn) => draws(turn);
    let go = () => {};
    const placed = new Promise<void>((resolve) => { go = resolve; });
    w.claude.script = async (turn) => {
      if (turn.text === 'Ship the checkout') {
        await placed;
        await turn.options.tools.delegate({ tasks: [{ project: 'site', brief: 'Lead the checkout' }] });
      } else if (turn.text.endsWith('Lead the checkout')) await turn.options.tools.delegate({ tasks: [{ project: 'site', brief: 'Draw the checkout', role: 'design' }] });
    };
    const top = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Ship the checkout', permission: 'auto' });
    await startedElsewhere(w.workspace, top.id, 'record');
    go();
    await quiet(async () => (await held(w.workspace)).length > 0, 'the design is held for the other computer');
    const designer = (await w.sessions()).find((s) => s.agent === 'codex')!;
    expect(await held(w.workspace)).toEqual([{ toId: 'far-lead', as: 'parent', designerId: designer.id, shots: pass(1) }]);
    for (const s of await w.sessions()) expect((await w.workspace.storedDetail(s.id))?.designsUp ?? []).toEqual([]);
  });

  it('what waits for a report outlives a restart, and joins the next pass once', async () => {
    const w = await world();
    w.codex.script = (turn) => draws(turn);
    const designer = await w.runtime.start({ agent: 'codex', projectId: w.project.id, prompt: 'Draw the checkout', permission: 'auto', byUser: true, roleRun: { role: 'design', brief: 'Draw the checkout', tried: [] } } as never);
    await quiet(async () => (await w.sessions())[0]!.state === 'done', 'its own first pass');
    await startedElsewhere(w.workspace, designer.id);
    await w.runtime.reply(designer.id, 'And the receipt');
    await quiet(async () => ((await w.workspace.storedDetail(designer.id))?.designsUp ?? []).length === 1, 'the pass the user asked for waits');
    expect(await held(w.workspace)).toEqual([]);
    await w.runtime.shutdown();
    const folder = (await w.sessions())[0]!.worktreePath!;
    rmSync(join(folder, 'checkout-2-light.png'));
    writeFileSync(join(folder, 'checkout-2-dark.png'), Buffer.from([99]));

    const workspace = new Workspace(w.db);
    const codex = new FakeAgents();
    quiets.push(workspace, codex);
    const runtime = new SessionRuntime(workspace, { claude: new FakeAgents().adapter(), codex: codex.adapter(), opencode: new FakeAgents().adapter() }, w.dataDir);
    await runtime.recoverAfterRestart();
    codex.script = async (turn) => {
      writeFileSync(join(turn.options.directory, 'success.png'), Buffer.from([1]));
      await turn.options.tools.sendFile({ path: 'success.png' });
    };
    await runtime.delegation.deliver(designer.id, 'News for the designer.', 'someone');
    await whenQuiet(async () => (await held(workspace)).length > 0, 'the next report carries both', workspace, codex);
    expect(await held(workspace)).toEqual([{ toId: 'far-lead', as: 'parent', designerId: designer.id, shots: [...pass(2), 'success.png'] }]);
    expect((await workspace.storedDetail(designer.id))?.designsUp ?? []).toEqual([]);
    const sent = (await workspace.elsewhere()).outbox.flatMap((r) => r.design ?? []).flatMap((x) => x.shots);
    expect(sent.map((s) => [...designShotBytes(s, runtime.attachments)!])).toEqual([[0x89, 0x50, 0x4e, 0x47, 2], [0x89, 0x50, 0x4e, 0x47, 2], [1]]);
  });

  it('a card of two designs says whose screenshots did not all arrive', () => {
    const part = (id: string, shotsLeft?: number) => {
      const shots = [{ name: `${id}.png`, sessionId: 'home', kind: 'attachment' as const, ref: id }];
      return { part: { designerId: id, starterId: 'lead', title: id, agent: 'claude' as const, designer: 'Claude', model: '', live: null, spend: null, pass: 1, ...(shotsLeft ? { shotsLeft } : {}) }, drawings: [], shots, decisions: {} };
    };
    expect(designCardText(mergedPayload([part('cart'), part('receipt', 1)])!)!.reason).toContain('1 more of “receipt” could not be brought here.');
    expect(designCardText(mergedPayload([part('cart'), part('receipt')])!)!.reason).not.toContain('could not be brought');
  });

  it('a save that fails takes only its own design back off the lead, never one kept meanwhile', async () => {
    const lead = { id: 'lead', title: 'Lead' };
    const rec = { designsUp: [] as DesignResult[] };
    const saves: { ok: () => void; fail: (error: Error) => void }[] = [];
    let stored: string[] = [];
    const designs = new DesignReviews({
      state: async () => ({ sessions: [lead], links: [{ id: 'l1', parentId: 'far-lead', childId: 'lead', kind: 'delegate' }], workstreams: [] }),
      record: async () => rec,
      saveRecord: () => new Promise<void>((resolve, reject) => {
        const ids = rec.designsUp.map((d) => d.designerId);
        saves.push({ ok: () => { stored = ids; resolve(); }, fail: reject });
      }),
    } as unknown as ConstructorParameters<typeof DesignReviews>[0]);
    const drew = (designerId: string): DesignResult => ({ designerId, starterId: 'lead', title: designerId, agent: 'claude', designer: 'Claude', model: '', shots: [], live: null, spend: null });
    const a = designs.received([drew('a')], 'lead').then(() => 'kept', () => 'failed');
    await until(() => saves.length === 1, 'the first is being stored');
    const b = designs.received([drew('b')], 'lead');
    saves[0]!.fail(new Error('disk full'));
    expect(await a).toBe('failed');
    await until(() => saves.length === 2, 'the second is being stored');
    saves[1]!.ok();
    await b;
    expect(rec.designsUp.map((d) => d.designerId)).toEqual(['b']);
    expect(stored).toEqual(['b']);
  });
});

describe('a Design part two levels down', () => {
  it('shows its card once, on the top of the tree, about the designer; the level between reports that it is not signed off', async () => {
    const w = await world();
    const site = await w.runtime.registerProject(makeRepo(), 'site');
    const top: string[] = [];
    w.codex.script = (turn) => draws(turn);
    // The top delegates the page to a lead in another project; the lead asks for its design there, as a guest.
    w.claude.script = async (turn) => {
      if (turn.text === 'Ship the checkout') {
        await turn.options.tools.delegate({ tasks: [{ project: 'site', brief: 'Lead the checkout' }] });
        return;
      }
      if (turn.text.endsWith('Lead the checkout')) {
        await turn.options.tools.delegate({ tasks: [{ project: 'site', brief: 'Draw the checkout', role: 'design' }] });
        return;
      }
      top.push(turn.text);
    };
    const root = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Ship the checkout', permission: 'auto', byUser: true });
    // The lead reports once when it has asked for the design, and again once the design is handed back to it.
    await quiet(() => top.filter((t) => t.includes('Your delegated session')).length === 2, 'the lead reports to the top twice');
    const all = await w.sessions();
    const lead = all.find((s) => s.id !== root.id && s.agent === 'claude')!;
    const designer = all.find((s) => s.agent === 'codex')!;
    expect(lead.startedIn).toBe(site.id);
    expect(w.cards(root.id)).toHaveLength(1);
    expect(w.cards(root.id)[0]).toMatchObject({ about: designer.id, payload: expect.objectContaining({ starterId: lead.id }) });
    expect(w.cards(lead.id)).toHaveLength(0);
    expect(w.cards(designer.id)).toHaveLength(0);
    // The lead's report to the top says the design under it is not signed off.
    expect(top.findLast((t) => t.includes('Your delegated session'))).toContain('Not signed off yet: the user has not answered “Looks right” on the design “');
  });

  it('a card put away, then its tree folded under another session, keeps its draft and drawings on the next pass', async () => {
    const w = await world();
    w.codex.script = (turn) => draws(turn);
    w.claude.script = async (turn) => {
      if (turn.text === 'Ship the checkout') await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Lead the checkout' }] });
      else if (turn.text.endsWith('Lead the checkout')) await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Draw the checkout', role: 'design' }] });
    };
    const root = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Ship the checkout', permission: 'auto', byUser: true });
    await quiet(() => w.cards(root.id).length === 1, 'the card on the top of the tree');
    const first = w.cards(root.id)[0]!;
    const designer = (await w.sessions()).find((s) => s.agent === 'codex')!;
    expect(typeof first.payload.draft).toBe('string');
    // Put away, then the whole tree folded under a session the user starts.
    await w.runtime.suggestions.dismiss(root.id, first.id);
    const other = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Run the shop', permission: 'auto', byUser: true });
    await w.workspace.limits.set({ ...(await w.workspace.limits.current()), maxDepth: 3 });
    await w.workspace.foldSession(other.id, root.id);
    await quiet(async () => (await w.sessions()).some((s) => s.id === root.id), 'the fold');
    // The designer is asked for more by its starter: the card goes to the new top, with the draft and drawings it had.
    const lead = first.payload.starterId as string;
    await w.runtime.reply(designer.id, 'Add the receipt too.', {}, { fromAgent: true, from: { sessionId: lead, title: 'Lead the checkout' } as never });
    await quiet(() => w.cards(other.id).length === 1, 'the card in the new top');
    const next = w.cards(other.id)[0]!;
    expect(next.payload.draft).toBe(first.payload.draft);
    expect((next.payload.drawings as unknown[]).length).toBeGreaterThanOrEqual((first.payload.drawings as unknown[]).length);
  });
});

describe('one decision per drawing (design/workflow-inputs, "Design · select drawings")', () => {
  const ALL = ['Empty', 'Filled', 'Error'];
  type Drawing = { key: string; name: string; state: string; note?: string; revisions?: number };
  const drawingsOf = (card: Suggestion) => (card.payload.drawings as Drawing[]).map((d) => [d.name, d.state]);
  const shotNames = (card: Suggestion) => (card.payload.shots as { name: string }[]).map((s) => s.name);

  /** The designer draws all three screens first; after a send-back, only those the note names beside them. */
  async function threeDrawings(w: World) {
    w.codex.script = async (turn) => {
      const asked = turn.n === 1 ? ALL : ALL.filter((name) => turn.text.includes(`- “${name}”:`));
      for (const name of asked) {
        for (const scheme of ['light', 'dark']) {
          const file = `${name.toLowerCase()}-${scheme}.png`;
          writeFileSync(join(turn.options.directory, file), Buffer.from([0x89, 0x50, 0x4e, 0x47, turn.n]));
          await turn.options.tools.sendFile({ path: file, caption: `${name} · ${scheme}` });
        }
      }
      turn.emit({ type: 'done', reason: 'complete', tokens: { input: 1000, output: 1 } });
    };
    w.claude.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Draw the form', role: 'design' }] });
    };
    const session = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Make the form', permission: 'auto', byUser: true });
    await quiet(() => w.cards(session.id).length === 1, 'the first card');
    return { hostId: session.id, card: () => w.cards(session.id).at(-1)! };
  }
  /** A send-back: these drawings to revise, every other approved with it (`approve`), as a window that decided each sends it. */
  const decide = (revise: Record<string, string>, approve = ['empty', 'filled', 'error', 'success'].filter((k) => !(k in revise))) => JSON.stringify({ revise, approve });
  /** Each screen still open approved on its own, on the open card, as the window's Approve screen does. */
  async function approveScreens(w: World, hostId: string, card: () => Suggestion): Promise<void> {
    for (const d of (card().payload.drawings as Drawing[]).filter((x) => x.state !== 'approved')) {
      await w.runtime.suggestions.answer(hostId, card().id, 'screen', undefined, undefined, JSON.stringify({ approve: d.key }));
    }
  }

  it('shows each drawing as an item waiting to be looked at', async () => {
    const w = await world();
    const { card } = await threeDrawings(w);
    expect(drawingsOf(card())).toEqual([['Empty', 'waiting'], ['Filled', 'waiting'], ['Error', 'waiting']]);
    expect(shotNames(card())).toHaveLength(6);
  });

  it('a partial send-back carries each note beside its drawing, names the approved ones, and holds Build', async () => {
    const w = await world();
    const { hostId, card } = await threeDrawings(w);
    await w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, decide({ error: 'Say what is wrong, in red.' }));
    await quiet(() => w.codex.turns.length === 2 && w.cards(hostId).length === 2, 'the redraw and its card');
    const told = w.codex.turns[1]!.text;
    expect(told).toContain(REDRAW_TEXT);
    expect(told).toContain('- “Error”: Say what is wrong, in red.');
    expect(told).toContain('Approved, and must not change: “Empty”, “Filled”.');
    expect(w.cards(hostId)[0]!.payload.decisions).toEqual({ empty: 'approved', filled: 'approved', error: { note: 'Say what is wrong, in red.' } });
    // The redraw replaced only the drawing asked for; it comes back marked revised, the approved ones carried.
    expect(drawingsOf(card())).toEqual([['Empty', 'approved'], ['Filled', 'approved'], ['Error', 'revised']]);
    expect((card().payload.drawings as Drawing[])[2]).toMatchObject({ note: 'Say what is wrong, in red.', revisions: 1 });
    expect(w.codex.turns[1]!.text).not.toContain('- “Empty”');
    expect(shotNames(card())).toEqual(['empty-light.png', 'empty-dark.png', 'filled-light.png', 'filled-dark.png', 'error-light.png', 'error-dark.png']);
    // Not signed off while one drawing waits.
    expect(await w.runtime.designs.refusal(hostId, 'build')).toContain('A design is waiting for the user');
    await approveScreens(w, hostId, card);
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    expect(card().payload.decisions).toEqual({ empty: 'approved', filled: 'approved', error: 'approved' });
    expect(await w.runtime.designs.refusal(hostId, 'build')).toBeNull();
  });

  it('answers “Looks right” only once every screen is approved', async () => {
    const w = await world();
    const { hostId, card } = await threeDrawings(w);
    await expect(w.runtime.suggestions.answer(hostId, card().id, 'approve')).rejects.toThrow('Approve each screen first: “Empty”, “Filled”, “Error” are still open.');
    await w.runtime.suggestions.answer(hostId, card().id, 'screen', undefined, undefined, JSON.stringify({ approve: 'empty' }));
    await w.runtime.suggestions.answer(hostId, card().id, 'screen', undefined, undefined, JSON.stringify({ approve: 'filled' }));
    await expect(w.runtime.suggestions.answer(hostId, card().id, 'approve')).rejects.toThrow('“Error” is still open.');
    expect(card().state).toBe('open');
    await w.runtime.suggestions.answer(hostId, card().id, 'screen', undefined, undefined, JSON.stringify({ approve: 'error' }));
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    expect(card()).toMatchObject({ state: 'answered', answer: 'approve', payload: expect.objectContaining({ decisions: { empty: 'approved', filled: 'approved', error: 'approved' } }) });
    expect(await w.runtime.designs.refusal(hostId, 'build')).toBeNull();
  });

  it('a screen approved with comments stays approved and is not redrawn: its comments go with “Looks right” to the starter, never to the designer', async () => {
    const w = await world();
    const { hostId, card } = await threeDrawings(w);
    const screen = (d: Record<string, unknown>) => w.runtime.suggestions.answer(hostId, card().id, 'screen', undefined, undefined, JSON.stringify(d));
    await screen({ approve: 'empty', comments: ['Make the run history text slightly larger.'] });
    await screen({ approve: 'filled' });
    // The comments are on the open card, so every window, a phone and a renewal see them.
    expect((card().payload.drawings as (Drawing & { comments?: string[] })[]).map((d) => [d.key, d.state, d.comments ?? []])).toEqual([
      ['empty', 'approved', ['Make the run history text slightly larger.']], ['filled', 'approved', []], ['error', 'waiting', []],
    ]);
    // Ask for revision on the last: today's per-screen send-back, its comments that drawing's note.
    await w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, JSON.stringify({ revise: { error: 'Say what is wrong, in red.' }, approve: ['empty', 'filled'] }));
    await quiet(() => w.codex.turns.length === 2 && w.cards(hostId).length === 2, 'the redraw and its card');
    const told = w.codex.turns[1]!.text;
    expect(told).toContain('- “Error”: Say what is wrong, in red.');
    expect(told).not.toContain('run history');
    // The approved screen keeps its comments on the next pass's card, and is not redrawn.
    expect((card().payload.drawings as (Drawing & { comments?: string[] })[]).map((d) => [d.key, d.state, d.comments ?? []])).toEqual([
      ['empty', 'approved', ['Make the run history text slightly larger.']], ['filled', 'approved', []], ['error', 'revised', []],
    ]);
    const turns = w.claude.turns.length;
    await screen({ approve: 'error', comments: ['Keep the red.'] });
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    await w.runtime.suggestions.idle();
    await quiet(() => w.claude.turns.length > turns, 'the starter hears the approval');
    const heard = w.claude.turns.slice(turns).map((t) => t.text).join('\n');
    expect(heard).toContain('answered “Looks right”: build on it. They approved it with these comments');
    expect(heard).toContain('- “Empty”: Make the run history text slightly larger.');
    expect(heard).toContain('- “Error”: Keep the red.');
    expect(w.codex.turns).toHaveLength(2);
  });

  it('a design stage approved with comments: they go to the run, each beside its screen, before the designer is told, and never to the designer', async () => {
    const w = await world();
    const { hostId, card } = await threeDrawings(w);
    const designerId = card().payload.designerId as string;
    const order: string[] = [];
    const kept: string[] = [];
    w.runtime.workflowRunner.isStage = (id: string) => id === designerId;
    w.runtime.workflowRunner.approvedWith = async (id: string, comments: string) => {
      order.push('approved');
      if (id === designerId) kept.push(comments);
    };
    await w.runtime.suggestions.answer(hostId, card().id, 'screen', undefined, undefined, JSON.stringify({ approve: 'empty', comments: ['Larger run history.'] }));
    for (const key of ['filled', 'error']) await w.runtime.suggestions.answer(hostId, card().id, 'screen', undefined, undefined, JSON.stringify({ approve: key }));
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    await w.runtime.suggestions.idle();
    await quiet(() => w.codex.turns.length === 2, 'the stage is told');
    order.push('told');
    expect(order).toEqual(['approved', 'told']);
    expect(kept).toEqual(['- “Empty”: Larger run history.']);
    expect(w.codex.turns[1]!.text).toBe(designApprovedForStageText);
    expect(w.codex.turns.some((t) => t.text.includes('Larger run history.'))).toBe(false);
    expect(w.claude.turns.some((t) => t.text.includes('Larger run history.'))).toBe(false);
  });

  it('a phone’s Approve all carries the comments already on the card; removing the last comment, or reopening, keeps the decision honest', async () => {
    const w = await world();
    const { hostId, card } = await threeDrawings(w);
    const screen = (d: Record<string, unknown>) => w.runtime.suggestions.answer(hostId, card().id, 'screen', undefined, undefined, JSON.stringify(d));
    await screen({ approve: 'filled', comments: ['Tighter rows.', 'Bigger title.'] });
    // One removed, then reopened: the screen is open again and keeps what is left of what was written on it.
    await screen({ approve: 'filled', comments: ['Bigger title.'] });
    await screen({ reopen: 'filled' });
    expect((card().payload.drawings as (Drawing & { comments?: string[] })[])[1]).toMatchObject({ state: 'waiting', comments: ['Bigger title.'] });
    // Too long together for one note: refused, with the reason.
    await expect(screen({ approve: 'error', comments: ['x'.repeat(2500), 'y'.repeat(2500)] })).rejects.toThrow('longer together than 4000 characters');
    const turns = w.claude.turns.length;
    await w.runtime.suggestions.answer(hostId, card().id, 'approve', undefined, undefined, undefined, { phone: true });
    await w.runtime.suggestions.idle();
    await quiet(() => w.claude.turns.length > turns, 'the starter hears the approval');
    expect(w.claude.turns.slice(turns).map((t) => t.text).join('\n')).toContain('- “Filled”: Bigger title.');
  });

  it('refuses a drawing to revise with no note, a drawing the card does not have, and decisions with nothing to revise', async () => {
    const w = await world();
    const { hostId, card } = await threeDrawings(w);
    await expect(w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, decide({ error: '  ' }))).rejects.toThrow('each drawing to revise needs its own note');
    await expect(w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, decide({ header: 'No.' }))).rejects.toThrow('no drawing "header"');
    await expect(w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, decide({}))).rejects.toThrow('Mark at least one drawing to revise');
    // A screen neither approved nor given a note holds the send-back.
    await expect(w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, JSON.stringify({ revise: { error: 'Red.' } }))).rejects.toThrow('“Empty”, “Filled” are still open: approve each or add a note on each before sending back.');
    await w.runtime.suggestions.answer(hostId, card().id, 'screen', undefined, undefined, JSON.stringify({ approve: 'empty' }));
    await expect(w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, JSON.stringify({ revise: { error: 'Red.' } }))).rejects.toThrow('“Filled” is still open');
    expect(w.codex.turns).toHaveLength(1);
  });

  it('a pass that ends before the card was answered keeps every drawing on the new card, beside what it added', async () => {
    const w = await world();
    const { hostId, card } = await threeDrawings(w);
    const first = card();
    const designerId = first.payload.designerId as string;
    // The designer is asked for one more screen before the person answered (a part under it reported, someone asked it):
    // its turn hands over only the new screen.
    w.codex.script = async (turn) => {
      for (const scheme of ['light', 'dark']) {
        const file = `success-${scheme}.png`;
        writeFileSync(join(turn.options.directory, file), Buffer.from([0x89, 0x50, 0x4e, 0x47, turn.n]));
        await turn.options.tools.sendFile({ path: file, caption: `Success · ${scheme}` });
      }
      turn.emit({ type: 'done', reason: 'complete', tokens: { input: 1000, output: 1 } });
    };
    await w.runtime.reply(designerId, 'Add the success screen too.', {}, { fromAgent: true, from: { sessionId: hostId, title: 'Make the form' } as never });
    await quiet(() => w.cards(hostId).length === 2, 'the renewed card');
    expect(w.cards(hostId)[0]).toMatchObject({ id: first.id, state: 'expired' });
    expect(drawingsOf(card())).toEqual([['Empty', 'waiting'], ['Filled', 'waiting'], ['Error', 'waiting'], ['Success', 'waiting']]);
    expect(shotNames(card())).toEqual(['empty-light.png', 'empty-dark.png', 'filled-light.png', 'filled-dark.png', 'error-light.png', 'error-dark.png', 'success-light.png', 'success-dark.png']);
    // An answer that reached the replaced card is told where to answer, not that it was already answered.
    await expect(w.runtime.suggestions.answer(hostId, first.id, 'approve')).rejects.toThrow(RENEWED_REFUSAL);
    // Every drawing can still be decided on the new card.
    await w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, decide({ filled: 'Less padding.' }));
    expect(card().payload.decisions).toEqual({ empty: 'approved', filled: { note: 'Less padding.' }, error: 'approved', success: 'approved' });
  });

  it('after a restart, a pass started by a report takes in only what it handed over: drawings approved before stay approved', async () => {
    const w = await world();
    const { hostId, card } = await threeDrawings(w);
    const designerId = card().payload.designerId as string;
    await approveScreens(w, hostId, card);
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    await w.runtime.suggestions.idle();
    // Only the designer's own record may know where its pass ended (its card can be on another computer): the card's mark is spoiled.
    w.runtime.suggestions.replace({ ...card(), payload: { ...card().payload, through: 'not-a-message' } });
    await w.runtime.shutdown();
    const workspace = new Workspace(w.db);
    const claude = new FakeAgents();
    const codex = new FakeAgents();
    const opencode = new FakeAgents();
    quiets.push(workspace, claude, codex, opencode);
    const runtime = new SessionRuntime(workspace, { claude: claude.adapter(), codex: codex.adapter(), opencode: opencode.adapter() }, w.dataDir);
    await runtime.recoverAfterRestart();
    const cards = () => runtime.overlay(hostId)?.messages.flatMap((m) => (m.suggestion?.kind === DESIGN_KIND ? [m.suggestion] : [])) ?? [];
    codex.script = async (turn) => {
      writeFileSync(join(turn.options.directory, 'success-light.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, turn.n]));
      await turn.options.tools.sendFile({ path: 'success-light.png', caption: 'Success · light' });
      turn.emit({ type: 'done', reason: 'complete', tokens: { input: 1000, output: 1 } });
    };
    claude.script = async () => undefined;
    // A report wakes the designer: no message typed to it since its first.
    await runtime.delegation.deliver(designerId, 'A part you started finished: add its success screen.', hostId);
    await runtime.delegation.drainInbox(designerId, true);
    await whenQuiet(() => cards().length === 2, 'the next pass’s card', workspace, claude, codex, opencode);
    expect((cards().at(-1)!.payload.drawings as Drawing[]).map((d) => [d.name, d.state])).toEqual([['Empty', 'approved'], ['Filled', 'approved'], ['Error', 'approved'], ['Success', 'waiting']]);
  });

  it('an approval that never reached the session to build on it is not recorded: the card is open again with why', async () => {
    const w = await world();
    const { hostId, card } = await threeDrawings(w);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    w.runtime.delegation.wakeForDesignApproval = async () => {
      throw new Refused('Mac mini did not answer.');
    };
    await approveScreens(w, hostId, card);
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    await w.runtime.suggestions.idle();
    expect(card()).toMatchObject({ state: 'open', line: expect.stringContaining('Mac mini did not answer.') });
    expect(card().answer).toBeUndefined();
    expect(await w.runtime.designs.refusal(hostId, 'build')).toContain('A design is waiting for the user');
    // Reachable again, the same card takes the answer.
    w.runtime.delegation.wakeForDesignApproval = real;
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    await w.runtime.suggestions.idle();
    expect(card()).toMatchObject({ state: 'answered', answer: 'approve' });
    expect(await w.runtime.designs.refusal(hostId, 'build')).toBeNull();
  });

  it('an approval relayed from another computer for a design stage here moves the stage, not its lead', async () => {
    const w = await world();
    const { hostId, card } = await threeDrawings(w);
    const designerId = card().payload.designerId as string;
    w.runtime.workflowRunner.isStage = (id: string) => id === designerId;
    const order: string[] = [];
    const kept: string[] = [];
    w.runtime.workflowRunner.approvedWith = async (id: string, comments: string) => {
      order.push('approved');
      if (id === designerId) kept.push(comments);
    };
    // The card on the other computer approved it with a comment: it reaches the run, for the next stage, before the stage is told.
    const comments = '- “Empty”: Larger run history.';
    expect(await w.runtime.delegation.receiveDesignApprovalFromElsewhere(hostId, { id: designerId, title: 'Draw the form', finalPass: false, comments })).toBeUndefined();
    await quiet(() => w.codex.turns.length === 2, 'the stage is told');
    order.push('told');
    expect(order).toEqual(['approved', 'told']);
    expect(kept).toEqual([comments]);
    expect(w.codex.turns.some((t) => t.text.includes('Larger run history.'))).toBe(false);
    expect(w.codex.turns[1]!.text).toContain(designApprovedForStageText);
    // The lead is not told to build on it: the run moves when the stage reports.
    expect(w.claude.turns.some((t) => t.text.includes('answered “Looks right”: build on it.'))).toBe(false);
  });

  it('a pass whose card goes to another conversation (the tree moved) still replaces the open card and carries its drawings', async () => {
    const w = await world();
    const { hostId, card } = await threeDrawings(w);
    const first = card();
    const designerId = first.payload.designerId as string;
    w.claude.script = async () => undefined;
    const other = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Lead the shop', permission: 'auto', byUser: true });
    await quiet(() => w.claude.turns.length >= 2, 'the other session’s turn');
    (w.runtime.designs as unknown as { homeOf: () => string }).homeOf = () => other.id;
    w.codex.script = async (turn) => {
      writeFileSync(join(turn.options.directory, 'success-light.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, turn.n]));
      await turn.options.tools.sendFile({ path: 'success-light.png', caption: 'Success · light' });
      turn.emit({ type: 'done', reason: 'complete', tokens: { input: 1000, output: 1 } });
    };
    await w.runtime.reply(designerId, 'Add the success screen too.', {}, { fromAgent: true, from: { sessionId: hostId, title: 'Make the form' } as never });
    await quiet(() => w.cards(other.id).length === 1, 'the card in its new home');
    expect(w.cards(hostId).find((c) => c.id === first.id)).toMatchObject({ state: 'expired' });
    expect(drawingsOf(w.cards(other.id)[0]!)).toEqual([['Empty', 'waiting'], ['Filled', 'waiting'], ['Error', 'waiting'], ['Success', 'waiting']]);
    // It keeps the first card's draft, so the window finds the comments left there, and so does the next renewal there.
    const draft = first.payload.draft;
    expect(typeof draft).toBe('string');
    expect(w.cards(other.id)[0]!.payload.draft).toBe(draft);
    await w.runtime.reply(designerId, 'And once more.', {}, { fromAgent: true, from: { sessionId: hostId, title: 'Make the form' } as never });
    await quiet(() => w.cards(other.id).length === 2, 'the second renewal');
    expect(w.cards(other.id)[1]!.payload.draft).toBe(draft);
  });

  it('a pass after the card was put away keeps its draft; a pass after a send-back starts a new one', async () => {
    const w = await world();
    const { hostId, card } = await threeDrawings(w);
    const first = card();
    const designerId = first.payload.designerId as string;
    const draft = first.payload.draft;
    expect(typeof draft).toBe('string');
    await w.runtime.suggestions.dismiss(hostId, first.id);
    expect(card()).toMatchObject({ id: first.id, state: 'dismissed' });
    w.codex.script = async (turn) => {
      writeFileSync(join(turn.options.directory, 'success-light.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, turn.n]));
      await turn.options.tools.sendFile({ path: 'success-light.png', caption: 'Success · light' });
      turn.emit({ type: 'done', reason: 'complete', tokens: { input: 1000, output: 1 } });
    };
    await w.runtime.reply(designerId, 'Add the success screen too.', {}, { fromAgent: true, from: { sessionId: hostId, title: 'Make the form' } as never });
    await quiet(() => w.cards(hostId).length === 2, 'the card after it was put away');
    expect(card().payload.draft).toBe(draft);
    // Sent back: that draft was sent, and the next pass's card starts a draft of its own.
    await approveScreens(w, hostId, card);
    await w.runtime.suggestions.answer(hostId, card().id, 'screen', undefined, undefined, JSON.stringify({ reopen: 'success' }));
    await w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, decide({ success: 'Bigger.' }, ['empty', 'filled', 'error']));
    await quiet(() => w.cards(hostId).length === 3, 'the card after the send-back');
    expect(card().payload.draft).not.toBe(draft);
  });

  it('a newer pass whose card cannot be raised leaves the open card as it was, and the next pass carries its screenshots', async () => {
    const w = await world();
    const { hostId, card } = await threeDrawings(w);
    const first = card();
    const designerId = first.payload.designerId as string;
    // The conversation its card goes to cannot take one, once (it went away after the workspace was read, say).
    const service = w.runtime.suggestions as unknown as { context: (...a: unknown[]) => Promise<unknown> };
    const context = service.context.bind(service);
    let failures = 1;
    service.context = async (...a: unknown[]) => (a[1] === designerId && failures-- > 0 ? null : context(...a));
    const screen = (name: string) => async (turn: Turn) => {
      writeFileSync(join(turn.options.directory, `${name.toLowerCase()}-light.png`), Buffer.from([0x89, 0x50, 0x4e, 0x47, turn.n]));
      await turn.options.tools.sendFile({ path: `${name.toLowerCase()}-light.png`, caption: `${name} · light` });
      turn.emit({ type: 'done', reason: 'complete', tokens: { input: 1000, output: 1 } });
    };
    const turns = w.codex.turns.length;
    w.codex.script = screen('Success');
    await w.runtime.reply(designerId, 'Add the success screen too.', {}, { fromAgent: true, from: { sessionId: hostId, title: 'Make the form' } as never });
    await quiet(() => w.codex.turns.length > turns && failures === 0, 'the pass whose card failed');
    expect(w.cards(hostId)).toHaveLength(1);
    expect(card()).toMatchObject({ id: first.id, state: 'open' });
    // The next pass is raised, with the screenshots of the one that failed.
    w.codex.script = screen('Banner');
    await w.runtime.reply(designerId, 'And a banner.', {}, { fromAgent: true, from: { sessionId: hostId, title: 'Make the form' } as never });
    await quiet(() => w.cards(hostId).length === 2, 'the retried card');
    expect(w.cards(hostId)[0]).toMatchObject({ id: first.id, state: 'expired' });
    expect(drawingsOf(card())).toEqual([['Empty', 'waiting'], ['Filled', 'waiting'], ['Error', 'waiting'], ['Success', 'waiting'], ['Banner', 'waiting']]);
  });

  it('the same pass carried again keeps the card it already has, and a newer pass still renews it', async () => {
    const w = await world();
    const { hostId, card } = await threeDrawings(w);
    const first = card();
    const again = sanitizeDesignResult(first.payload)!;
    expect(again.through).toBeTruthy();
    await w.runtime.designs.received([again], hostId);
    expect(w.cards(hostId)).toHaveLength(1);
    expect(card()).toMatchObject({ id: first.id, state: 'open' });
    await w.runtime.designs.received([{ ...again, through: 'a-later-message' }], hostId);
    expect(w.cards(hostId)).toHaveLength(2);
  });

  it('a pass carried in from another computer after “Looks right” raises no card unless it hands over something new', async () => {
    const w = await world();
    const { hostId, card } = await threeDrawings(w);
    const signed = card();
    const carried = sanitizeDesignResult(signed.payload)!;
    await approveScreens(w, hostId, card);
    await w.runtime.suggestions.answer(hostId, signed.id, 'approve');
    await w.runtime.suggestions.idle();
    expect(card()).toMatchObject({ id: signed.id, state: 'answered', answer: 'approve' });
    // The designer's computer cannot know it was signed off here: it sends every pass up, and this computer decides.
    const talked = await w.runtime.designs.received([{ ...carried, shots: [], live: null, through: 'a-turn-that-only-pushed' }], hostId);
    expect(talked).toEqual([]);
    expect(w.cards(hostId)).toHaveLength(1);
    const redrawn = await w.runtime.designs.received([{ ...carried, live: { kind: 'widget', title: 'Checkout' }, shots: [], through: 'a-new-drawing' }], hostId);
    expect(redrawn).toHaveLength(1);
    expect(w.cards(hostId)).toHaveLength(2);
    expect(card()).toMatchObject({ state: 'open' });
  });

  it('an approval that fails after a newer pass arrived leaves the newer card the one to answer, with only the screens approved one by one approved', async () => {
    const w = await world();
    const { hostId, card } = await threeDrawings(w);
    const first = card();
    const designerId = first.payload.designerId as string;
    let fail: (e: Error) => void = () => undefined;
    w.runtime.delegation.wakeForDesignApproval = () => new Promise((_, reject) => { fail = reject; });
    await approveScreens(w, hostId, () => w.cards(hostId).at(-1)!);
    await w.runtime.suggestions.answer(hostId, first.id, 'approve');
    expect(w.cards(hostId)[0]).toMatchObject({ state: 'answered', working: true });
    w.codex.script = async (turn) => {
      writeFileSync(join(turn.options.directory, 'success-light.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, turn.n]));
      await turn.options.tools.sendFile({ path: 'success-light.png', caption: 'Success · light' });
      turn.emit({ type: 'done', reason: 'complete', tokens: { input: 1000, output: 1 } });
    };
    await w.runtime.reply(designerId, 'Add the success screen too.', {}, { fromAgent: true, from: { sessionId: hostId, title: 'Make the form' } as never });
    await quiet(() => w.cards(hostId).length === 2, 'the newer pass’s card');
    // The “Looks right” was not delivered yet, so it settled nothing; the screens approved one by one stay approved
    // (an approval carries through later passes unless reopened), and the new screen waits.
    expect(drawingsOf(card())).toEqual([['Empty', 'approved'], ['Filled', 'approved'], ['Error', 'approved'], ['Success', 'waiting']]);
    fail(new Refused('Mac mini did not answer.'));
    await w.runtime.suggestions.idle();
    const [old, newer] = w.cards(hostId);
    // The newer pass of this design is the one to answer: the old card says so, and nothing is moved or reopened.
    expect(old).toMatchObject({ id: first.id, state: 'answered', line: expect.stringContaining('A newer pass of this design has come since') });
    expect(newer!.state).toBe('open');
    expect(w.cards(hostId).filter((c) => c.state === 'open')).toHaveLength(1);
  });

  it('keeps each screen’s history across three passes, with the designer’s reply on each redrawn version; a retried report adds nothing', async () => {
    const w = await world();
    await w.workspace.limits.set({ maxChildrenPerDelegate: 5, maxDepth: 2, maxLiveSessionsPerTree: 10, maxDesignPasses: 3 });
    const { hostId, card } = await threeDrawings(w);
    w.codex.script = async (turn) => {
      for (const name of ALL.filter((n) => turn.text.includes(`- “${n}”:`) || turn.text.startsWith(n))) {
        for (const scheme of ['light', 'dark']) {
          const file = `${name.toLowerCase()}-${scheme}.png`;
          writeFileSync(join(turn.options.directory, file), Buffer.from([0x89, 0x50, 0x4e, 0x47, turn.n]));
          await turn.options.tools.sendFile({ path: file, caption: `${name} · ${scheme}`, ...(scheme === 'light' ? { reply: `Pass ${turn.n}: ${name} changed.` } : {}) });
        }
      }
      turn.emit({ type: 'done', reason: 'complete', tokens: { input: 1000, output: 1 } });
    };
    await w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, decide({ error: 'Red.', filled: 'Less padding.' }));
    await quiet(() => w.cards(hostId).length === 2, 'the second card');
    expect(card().payload.pass).toBe(2);
    // The second round sends only its own words: one drawing's note, never the first round's.
    await w.runtime.suggestions.answer(hostId, card().id, 'screen', undefined, undefined, JSON.stringify({ approve: 'filled' }));
    await w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, JSON.stringify({ revise: { error: 'Darker red.' } }));
    await quiet(() => w.cards(hostId).length === 3, 'the third card');
    const told = w.codex.turns[2]!.text;
    expect(told).toContain('Darker red.');
    expect(told).not.toContain('Less padding.');
    expect(told).not.toContain('- “Error”: Red.');
    type Version = { pass: number; sent?: string; reply?: string; shots: unknown[] };
    const historyOf = (key: string) => ((card().payload.drawings as (Drawing & { versions: Version[] })[]).find((d) => d.key === key)!.versions).map((v) => [v.pass, v.sent ?? '', v.reply ?? '', v.shots.length]);
    expect(card().payload.pass).toBe(3);
    expect(historyOf('error')).toEqual([[1, 'Red.', '', 2], [2, 'Darker red.', 'Pass 2: Error changed.', 2], [3, '', 'Pass 3: Error changed.', 2]]);
    expect(historyOf('filled')).toEqual([[1, 'Less padding.', '', 2], [2, '', 'Pass 2: Filled changed.', 2]]);
    expect(drawingsOf(card())).toEqual([['Empty', 'approved'], ['Filled', 'approved'], ['Error', 'revised']]);
    // The same pass's report carried again, under a later mark (a retry after a failure): no second version, no second reply.
    const again = sanitizeDesignResult(card().payload)!;
    await w.runtime.designs.received([{ ...again, through: 'a-retried-report' }], hostId);
    expect(w.cards(hostId)).toHaveLength(4);
    expect(historyOf('error')).toHaveLength(3);
    expect(historyOf('error').filter(([, , reply]) => reply === 'Pass 3: Error changed.')).toHaveLength(1);
    expect(drawingsOf(card())).toEqual([['Empty', 'approved'], ['Filled', 'approved'], ['Error', 'revised']]);
  });

  it('a screen approved on its own is on the open card for everyone, survives a renewal and a restart, and can be reopened', async () => {
    const w = await world();
    const { hostId, card } = await threeDrawings(w);
    const designerId = card().payload.designerId as string;
    const shown = await w.runtime.suggestions.answer(hostId, card().id, 'screen', undefined, undefined, JSON.stringify({ approve: 'filled' }));
    expect(shown.state).toBe('open');
    expect(card()).toMatchObject({ state: 'open' });
    expect(drawingsOf(card())).toEqual([['Empty', 'waiting'], ['Filled', 'approved'], ['Error', 'waiting']]);
    expect((card().payload.drawings as (Drawing & { approved?: number })[])[1]!.approved).toBe(1);
    // Still not signed off: Build waits for “Looks right”.
    expect(await w.runtime.designs.refusal(hostId, 'build')).toContain('A design is waiting for the user');
    // A renewal (the designer hands over one more screen before the card was answered) keeps the approval.
    w.codex.script = async (turn) => {
      writeFileSync(join(turn.options.directory, 'success-light.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, turn.n]));
      await turn.options.tools.sendFile({ path: 'success-light.png', caption: 'Success · light' });
      turn.emit({ type: 'done', reason: 'complete', tokens: { input: 1000, output: 1 } });
    };
    await w.runtime.reply(designerId, 'Add the success screen too.', {}, { fromAgent: true, from: { sessionId: hostId, title: 'Make the form' } as never });
    await quiet(() => w.cards(hostId).length === 2, 'the renewed card');
    expect(drawingsOf(card())).toEqual([['Empty', 'waiting'], ['Filled', 'approved'], ['Error', 'waiting'], ['Success', 'waiting']]);
    // Reopen undoes it while the card is open; approving it again records it again.
    await w.runtime.suggestions.answer(hostId, card().id, 'screen', undefined, undefined, JSON.stringify({ reopen: 'filled' }));
    expect(drawingsOf(card())[1]).toEqual(['Filled', 'waiting']);
    await w.runtime.suggestions.answer(hostId, card().id, 'screen', undefined, undefined, JSON.stringify({ approve: 'filled' }));
    await w.runtime.suggestions.answer(hostId, card().id, 'screen', undefined, undefined, JSON.stringify({ approve: 'empty' }));
    await w.runtime.suggestions.idle();
    await w.runtime.shutdown();
    // After a restart the open card still holds both approvals.
    const workspace = new Workspace(w.db);
    const claude = new FakeAgents();
    const codex = new FakeAgents();
    const opencode = new FakeAgents();
    quiets.push(workspace, claude, codex, opencode);
    const runtime = new SessionRuntime(workspace, { claude: claude.adapter(), codex: codex.adapter(), opencode: opencode.adapter() }, w.dataDir);
    await runtime.recoverAfterRestart();
    claude.script = async () => undefined;
    let last: Suggestion | undefined;
    const open = () => last!;
    const read = async () => { last = (await runtime.suggestions.cardsIn(hostId)).filter((c) => c.kind === DESIGN_KIND).at(-1); };
    await read();
    expect(open().state).toBe('open');
    expect(drawingsOf(open())).toEqual([['Empty', 'approved'], ['Filled', 'approved'], ['Error', 'waiting'], ['Success', 'waiting']]);
    await expect(runtime.suggestions.answer(hostId, open().id, 'approve')).rejects.toThrow('“Error”, “Success” are still open.');
    for (const key of ['error', 'success']) await runtime.suggestions.answer(hostId, open().id, 'screen', undefined, undefined, JSON.stringify({ approve: key }));
    await runtime.suggestions.answer(hostId, open().id, 'approve');
    await read();
    expect(open()).toMatchObject({ state: 'answered', answer: 'approve' });
  });

  it('a designer that writes every pass to the same file still leaves each version its own picture', async () => {
    const w = await world();
    w.codex.script = async (turn) => {
      writeFileSync(join(turn.options.directory, 'form-light.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, turn.n]));
      await turn.options.tools.sendFile({ path: 'form-light.png', caption: 'Form · light', ...(turn.n > 1 ? { reply: 'Larger button.' } : {}) });
      turn.emit({ type: 'done', reason: 'complete', tokens: { input: 1000, output: 1 } });
    };
    w.claude.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Draw the form', role: 'design' }] });
    };
    const session = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Make the form', permission: 'auto', byUser: true });
    await quiet(() => w.cards(session.id).length === 1, 'the first card');
    await w.runtime.suggestions.answer(session.id, w.cards(session.id)[0]!.id, 'return', undefined, undefined, 'Make the button larger.');
    await quiet(() => w.cards(session.id).length === 2, 'the second pass');
    const versions = (w.cards(session.id)[1]!.payload.drawings as { versions: { shots: { kind: string; sessionId: string; ref: string }[]; reply?: string }[] }[])[0]!.versions;
    expect(versions).toHaveLength(2);
    const bytes = versions.map((v) => readFileSync(w.runtime.attachments.file(v.shots[0]!.sessionId, v.shots[0]!.ref)!.path)[4]);
    expect(bytes).toEqual([1, 2]);
    expect(versions[1]!.reply).toBe('Larger button.');
  });

  it('Looks right waits for each screen at the desk; from a phone, which has no per-screen answer yet, it signs off every screen', async () => {
    const w = await world();
    const { hostId, card } = await threeDrawings(w);
    await expect(w.runtime.suggestions.answer(hostId, card().id, 'approve')).rejects.toThrow('Approve each screen first');
    await w.runtime.suggestions.answer(hostId, card().id, 'approve', undefined, undefined, undefined, { phone: true });
    expect(card()).toMatchObject({ state: 'answered', answer: 'approve', payload: expect.objectContaining({ decisions: { empty: 'approved', filled: 'approved', error: 'approved' } }) });
  });

  it('a second send-back of the same drawing counts it once among those revised', async () => {
    const w = await world();
    await w.workspace.limits.set({ maxChildrenPerDelegate: 5, maxDepth: 2, maxLiveSessionsPerTree: 10, maxDesignPasses: 3 });
    const { hostId, card } = await threeDrawings(w);
    await w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, decide({ error: 'Red.' }));
    await quiet(() => w.cards(hostId).length === 2, 'the second card');
    await w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, decide({ error: 'Darker red.', filled: 'Less padding.' }));
    await quiet(() => w.cards(hostId).length === 3, 'the third card');
    expect(drawingsOf(card())).toEqual([['Empty', 'approved'], ['Filled', 'revised'], ['Error', 'revised']]);
    expect((card().payload.drawings as Drawing[]).map((d) => d.revisions ?? 0)).toEqual([0, 1, 2]);
  });
});

describe('one design review per conversation (Matt, 2026-12-21)', () => {
  type Drawing = { key: string; name: string; state: string; designer?: string; comments?: string[] };
  type Part = { designerId: string; title: string; through?: string };
  const SCREENS: Record<string, string[]> = { cart: ['Cart', 'Coupon'], receipt: ['Receipt', 'Refund'] };
  const drawingsOf = (card: Suggestion) => (card.payload.drawings as Drawing[]).map((d) => [d.name, d.state]);
  const partsOf = (card: Suggestion) => (card.payload.designers as Part[] | undefined) ?? [];

  /**
   * The host asks for two designs at once; each designer draws its two screens in light and dark, and after a send-back
   * only the screens its note names, or the screens a later message asks for (`- “Name”` or "Add the Name screen").
   */
  async function twoDesigners(w: World) {
    const which = new WeakMap<object, string>();
    w.codex.script = async (turn) => {
      if (turn.n === 1) which.set(turn.options, turn.text.includes('Draw the cart') ? 'cart' : 'receipt');
      const own = which.get(turn.options)!;
      const added = turn.text.match(/Add the (\w+) screen/)?.[1];
      const asked = turn.n === 1 ? SCREENS[own]! : added ? [added] : SCREENS[own]!.filter((name) => turn.text.includes(`- “${name}”:`));
      for (const name of asked) {
        for (const scheme of ['light', 'dark']) {
          const file = `${name.toLowerCase()}-${scheme}.png`;
          writeFileSync(join(turn.options.directory, file), Buffer.from([0x89, 0x50, 0x4e, 0x47, turn.n]));
          await turn.options.tools.sendFile({ path: file, caption: `${name} · ${scheme}` });
        }
      }
      turn.emit({ type: 'message', id: `${own}${turn.n}`, text: `Drew ${asked.join(', ')}.`, delta: '', done: true });
      turn.emit({ type: 'done', reason: 'complete', tokens: { input: 1000, output: 1 } });
    };
    const heard: string[] = [];
    w.claude.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Draw the cart', role: 'design' }, { project: 'app', brief: 'Draw the receipt', role: 'design' }] });
      else heard.push(turn.text);
    };
    const session = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Make the shop', permission: 'auto', byUser: true });
    const open = () => w.cards(session.id).filter((c) => c.state === 'open');
    await quiet(() => open().length === 1 && partsOf(open()[0]!).length === 2, 'one review of both designs');
    const designers = (await w.sessions()).filter((s) => s.agent === 'codex');
    const cart = designers.find((s) => s.title.includes('cart'))!;
    const receipt = designers.find((s) => s.title.includes('receipt'))!;
    return { hostId: session.id, heard, open, cart, receipt, card: () => w.cards(session.id).at(-1)! };
  }
  const keyOf = (card: Suggestion, name: string) => (card.payload.drawings as Drawing[]).find((d) => d.name === name)!.key;
  const screen = (w: World, hostId: string, card: Suggestion, decision: Record<string, unknown>) => w.runtime.suggestions.answer(hostId, card.id, 'screen', undefined, undefined, JSON.stringify(decision));
  async function approveAll(w: World, hostId: string, card: () => Suggestion, names?: string[]): Promise<void> {
    for (const d of (card().payload.drawings as Drawing[]).filter((x) => x.state !== 'approved' && (!names || names.includes(x.name)))) await screen(w, hostId, card(), { approve: d.key });
  }

  it('two designers in one conversation give one open card with both designers’ screens; a card of one design stays as it was', async () => {
    const w = await world();
    const { hostId, open, cart, receipt, card } = await twoDesigners(w);
    const all = w.cards(hostId);
    // The first designer's card came first, of one design, in the shape it always had; the second joined it, and the card
    // it replaced is kept as a stub: its facts, without the drawings and screenshots the review carries now.
    expect(all[0]!.payload.designers).toBeUndefined();
    expect(all[0]!.payload).toMatchObject({ designerId: expect.any(String), starterId: hostId, shots: [], through: expect.any(String) });
    expect(all[0]!.payload.drawings).toBeUndefined();
    expect(all.slice(0, -1).every((c) => c.state === 'expired')).toBe(true);
    expect(open()).toHaveLength(1);
    const review = card();
    const first = partsOf(review)[0]!.designerId === cart.id ? cart : receipt;
    expect(partsOf(review).map((p) => p.designerId).sort()).toEqual([cart.id, receipt.id].sort());
    expect(review.payload.designerId).toBe(first.id);
    expect(review.about).toBe(first.id);
    expect(drawingsOf(review).map(([name]) => name).sort()).toEqual(['Cart', 'Coupon', 'Receipt', 'Refund']);
    expect(drawingsOf(review).every(([, state]) => state === 'waiting')).toBe(true);
    expect((review.payload.drawings as Drawing[]).map((d) => d.designer).sort()).toEqual([cart.id, cart.id, receipt.id, receipt.id].sort());
    expect((review.payload.shots as unknown[]).length).toBe(8);
    expect(review.title).toBe(`Look at the design: ${first.title} and 1 more`);
    expect(await w.runtime.designs.refusal(hostId, 'build')).toContain('A design is waiting for the user');
  });

  it('a redraw of one design after screens of the other were approved keeps those approvals and comments', async () => {
    const w = await world();
    const { hostId, open, receipt, card } = await twoDesigners(w);
    await screen(w, hostId, card(), { approve: keyOf(card(), 'Cart'), comments: ['Keep the totals bold.'] });
    const before = card().id;
    await w.runtime.reply(receipt.id, 'Add the Tip screen.', {}, { fromAgent: true, from: { sessionId: hostId, title: 'Make the shop' } as never });
    await quiet(() => card().id !== before && open().length === 1, 'the receipt’s new pass joins the review');
    expect(w.cards(hostId).find((c) => c.id === before)).toMatchObject({ state: 'expired' });
    const review = card();
    expect(Object.fromEntries(drawingsOf(review))).toEqual({ Cart: 'approved', Coupon: 'waiting', Receipt: 'waiting', Refund: 'waiting', Tip: 'waiting' });
    expect((review.payload.drawings as Drawing[]).find((d) => d.name === 'Cart')!.comments).toEqual(['Keep the totals bold.']);
    expect(review.payload.draft).toBe(w.cards(hostId).find((c) => c.id === before)!.payload.draft);
  });

  it('a send-back with notes for one design only relays them to it and wakes the other’s starter as approved; the hold lifts once both are approved', async () => {
    const w = await world();
    const { hostId, heard, cart, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card, ['Cart', 'Receipt', 'Refund']);
    const turns = { cart: w.codex.turns.length };
    await w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, JSON.stringify({ revise: { [keyOf(card(), 'Coupon')]: 'Make the code field wider.' }, approve: [] }));
    await w.runtime.suggestions.idle();
    const answered = w.cards(hostId).find((c) => c.state === 'answered')!;
    expect(answered.payload.notes).toEqual({ [cart.id]: expect.stringContaining('- “Coupon”: Make the code field wider.') });
    expect(answered.line).toContain('being redrawn');
    await quiet(() => heard.some((t) => t.includes(`“${cart.title}” (${cart.id}) back with a note`) && t.includes('- “Coupon”: Make the code field wider.')), 'the cart’s starter hears the notes');
    // Only the cart's designer is asked to redraw; the receipt's starter hears its design was approved.
    await quiet(() => heard.some((t) => t.includes('answered “Looks right”: build on it.') && t.includes(receipt.title)), 'the receipt approved at its starter');
    await quiet(() => w.cards(hostId).filter((c) => c.state === 'open').length === 1, 'the cart’s redraw');
    const told = w.codex.turns.slice(turns.cart).map((t) => t.text);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('- “Coupon”: Make the code field wider.');
    expect(told[0]).toContain('Approved, and must not change: “Cart”.');
    expect(heard.some((t) => t.includes(`“${cart.title}” (${cart.id}) and answered “Looks right”`))).toBe(false);
    // The redraw is the cart's alone: the receipt was answered, so the review is of one design again.
    const redraw = card();
    expect(redraw.payload.designers).toBeUndefined();
    expect(redraw.payload.designerId).toBe(cart.id);
    expect(drawingsOf(redraw)).toEqual([['Cart', 'approved'], ['Coupon', 'revised']]);
    expect(await w.runtime.designs.refusal(hostId, 'build')).toContain(cart.title);
    await approveAll(w, hostId, card);
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    await w.runtime.suggestions.idle();
    expect(await w.runtime.designs.refusal(hostId, 'build')).toBeNull();
    expect(await w.runtime.designs.sentBackNote(cart.id)).toContain('Make the code field wider.');
    expect(await w.runtime.designs.sentBackNote(receipt.id)).toBeNull();
  });

  it('Looks right wakes both starters; an approval that reaches only one opens the card again for the other alone', async () => {
    const w = await world();
    const { hostId, heard, cart, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    const woken: string[] = [];
    w.runtime.delegation.wakeForDesignApproval = async (starter, design) => {
      woken.push(design.id);
      if (design.id === receipt.id) throw new Refused('Mac mini did not answer.');
      return real(starter, design);
    };
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    await w.runtime.suggestions.idle();
    expect(card()).toMatchObject({ state: 'open', line: expect.stringContaining('Mac mini did not answer.') });
    expect(partsOf(card()).find((p) => p.designerId === cart.id)).toMatchObject({ signed: true });
    expect(await w.runtime.designs.refusal(hostId, 'build')).toContain(receipt.title);
    woken.length = 0;
    w.runtime.delegation.wakeForDesignApproval = async (starter, design) => {
      woken.push(design.id);
      return real(starter, design);
    };
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    await w.runtime.suggestions.idle();
    expect(woken).toEqual([receipt.id]);
    expect(card()).toMatchObject({ state: 'answered', answer: 'approve' });
    expect(await w.runtime.designs.refusal(hostId, 'build')).toBeNull();
    await quiet(() => [cart.title, receipt.title].every((title) => heard.some((t) => t.includes('answered “Looks right”: build on it.') && t.includes(title))), 'both starters told');
  });

  // Approves the review with the receipt's starter unreachable: the cart's approval is delivered, the card opens again.
  async function cartHeardReceiptNot(w: World, d: Awaited<ReturnType<typeof twoDesigners>>) {
    await approveAll(w, d.hostId, d.card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    w.runtime.delegation.wakeForDesignApproval = async (starter, design) => {
      if (design.id === d.receipt.id) throw new Refused('Mac mini did not answer.');
      return real(starter, design);
    };
    await w.runtime.suggestions.answer(d.hostId, d.card().id, 'approve');
    await w.runtime.suggestions.idle();
    expect(partsOf(d.card()).find((p) => p.designerId === d.cart.id)).toMatchObject({ signed: true });
    await quiet(() => d.heard.some((t) => t.includes('answered “Looks right”: build on it.') && t.includes(d.cart.title)), 'the cart approved at its starter');
    expect(await w.runtime.designs.holdAmong(d.hostId, new Map([[d.cart.id, 0]]))).toBeNull();
  }

  it('putting away a review after an approval reached one starter keeps that design approved and holds only the rest', async () => {
    const w = await world();
    const d = await twoDesigners(w);
    await cartHeardReceiptNot(w, d);
    await w.runtime.suggestions.dismiss(d.hostId, d.card().id);
    await w.runtime.suggestions.idle();
    expect(d.card()).toMatchObject({ state: 'dismissed' });
    expect(await w.runtime.designs.holdAmong(d.hostId, new Map([[d.cart.id, 0]]))).toBeNull();
    expect((await w.runtime.designs.holdAmong(d.hostId, new Map([[d.receipt.id, 0]])))?.designerId).toBe(d.receipt.id);
    expect(await w.runtime.designs.refusal(d.hostId, 'build')).toContain(d.receipt.title);
  });

  it('cancelling a review after an approval reached one starter tells only the other starter it was cancelled', async () => {
    const w = await world();
    const d = await twoDesigners(w);
    await cartHeardReceiptNot(w, d);
    await w.runtime.suggestions.answer(d.hostId, d.card().id, DESIGN_ANSWER.cancel);
    await w.runtime.suggestions.idle();
    await quiet(() => d.heard.some((t) => t.includes('The user cancelled the design review of') && t.includes(d.receipt.title)), 'the receipt’s starter told');
    expect(d.heard.some((t) => t.includes('The user cancelled the design review of') && t.includes(d.cart.title))).toBe(false);
    // Stored, the cancelled card keeps the delivered approval: the cart approved, the receipt withdrawn.
    expect(d.card()).toMatchObject({ state: 'dismissed', payload: expect.objectContaining({ withdrawn: true, cancelled: true }) });
    expect(designFacts([d.card()]).map((f) => [f.designerId, f.state])).toEqual([[d.cart.id, 'approved'], [d.receipt.id, 'withdrawn']]);
    expect(await w.runtime.designs.holdAmong(d.hostId, new Map([[d.cart.id, 0]]))).toBeNull();
    // The cart's designer archived afterwards: its approval is withdrawn with it.
    expect(await w.runtime.archiveSession(d.cart.id)).toBeNull();
    await quiet(() => designFacts([d.card()]).find((f) => f.designerId === d.cart.id)?.state === 'withdrawn', 'the cart withdrawn');
    expect(designFacts([d.card()]).map((f) => [f.designerId, f.state])).toEqual([[d.cart.id, 'withdrawn'], [d.receipt.id, 'withdrawn']]);
  });

  it('withdrawing one designer keeps the other’s screens on the open review and releases only its hold', async () => {
    const w = await world();
    const { hostId, open, cart, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card, ['Receipt', 'Refund']);
    expect(await w.runtime.archiveSession(cart.id)).toBeNull();
    await quiet(() => card().payload.designers === undefined, 'the cart taken off the review');
    expect(open()).toHaveLength(1);
    expect(card().payload.designerId).toBe(receipt.id);
    expect(drawingsOf(card())).toEqual([['Receipt', 'approved'], ['Refund', 'approved']]);
    expect(card().title).toBe(`Look at the design: ${receipt.title}`);
    // The receipt still holds Build until it is answered; the cart holds nothing.
    expect(await w.runtime.designs.refusal(hostId, 'build')).toContain(receipt.title);
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    await w.runtime.suggestions.idle();
    expect(await w.runtime.designs.refusal(hostId, 'build')).toBeNull();
  });

  it('a report carried again from another computer is a no-op on the review; a newer pass of it joins it', async () => {
    const w = await world();
    const { hostId, open, cart, receipt, card } = await twoDesigners(w);
    const review = card();
    // The second designer's pass: the card's own fields are the first's, so only its part says which pass it shows.
    const part = partsOf(review)[1]!;
    expect(part.designerId).not.toBe(review.payload.designerId);
    expect(part.through).toBeTruthy();
    const carried = { ...sanitizeDesignResult({ ...part, shots: [] })!, machine: 'Mac mini' };
    const count = w.cards(hostId).length;
    expect(await w.runtime.designs.received([carried], hostId)).toEqual([{ result: carried, home: { id: hostId, title: 'Make the shop' } }]);
    expect(w.cards(hostId)).toHaveLength(count);
    expect(card().id).toBe(review.id);
    await w.runtime.designs.received([{ ...carried, through: 'a-later-message', live: { kind: 'widget', title: 'Cart' } }], hostId);
    expect(card().id).not.toBe(review.id);
    expect(open()).toHaveLength(1);
    expect(partsOf(card()).map((p) => p.designerId).sort()).toEqual([cart.id, receipt.id].sort());
    expect(drawingsOf(card()).map(([name]) => name).sort()).toEqual(['Cart', 'Coupon', 'Receipt', 'Refund']);
  });

  it('cancelling the review tells both starters and releases both holds', async () => {
    const w = await world();
    const { hostId, heard, cart, receipt, card } = await twoDesigners(w);
    await w.runtime.suggestions.answer(hostId, card().id, DESIGN_ANSWER.cancel);
    await w.runtime.suggestions.idle();
    expect(card()).toMatchObject({ state: 'dismissed', line: 'Design review cancelled: nothing waits on it' });
    expect(await w.runtime.designs.refusal(hostId, 'build')).toBeNull();
    await quiet(() => [cart.title, receipt.title].every((title) => heard.some((t) => t.includes('The user cancelled the design review of') && t.includes(title))), 'both starters told');
  });

  /** A design carried in from another computer for the host (its card raised here, as a report's `design` is). */
  const remote = (hostId: string, n: number, over: Record<string, unknown> = {}) => ({ designerId: `remote-${n}`, starterId: hostId, title: `Draw the map ${n}`, agent: 'codex' as const, designer: 'Astra', model: 'Codex', shots: [], live: null, spend: null, machine: 'Mac mini', through: `remote-${n}-m1`, ...over });
  const openIn = (w: World, hostId: string) => w.cards(hostId).filter((c) => c.state === 'open');

  it('a send-back never approves a design nobody could see: it stays to decide, on the review again, and keeps its hold', async () => {
    const w = await world();
    const { hostId, card, open } = await twoDesigners(w);
    // A third design with neither a screenshot nor a preview joins the review.
    await w.runtime.designs.received([remote(hostId, 1)], hostId);
    await quiet(() => partsOf(card()).length === 3, 'the third design on the review');
    const woken: string[] = [];
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    w.runtime.delegation.wakeForDesignApproval = async (starter, design) => (woken.push(design.id), real(starter, design));
    await approveAll(w, hostId, card, ['Cart', 'Receipt', 'Refund']);
    await w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, JSON.stringify({ revise: { [keyOf(card(), 'Coupon')]: 'Wider.' }, approve: [] }));
    await w.runtime.suggestions.idle();
    const answered = w.cards(hostId).find((c) => c.state === 'answered')!;
    expect(answered.payload.pending).toEqual(['remote-1']);
    expect(answered.line).toContain('“Draw the map 1” still to decide');
    expect(woken).not.toContain('remote-1');
    // It is on the conversation's one open review again, and holds Build.
    await quiet(() => open().length === 1 && open()[0]!.id !== answered.id, 'the review carried on');
    expect(designerIdsOf(open()[0]!.payload)).toContain('remote-1');
    expect(await w.runtime.designs.refusal(hostId, 'build')).toContain('Draw the map 1');
  });

  it('an approval that fails after a newer review was raised here joins that review: never two open reviews', async () => {
    const w = await world();
    const { hostId, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    let fail: (e: Error) => void = () => undefined;
    w.runtime.delegation.wakeForDesignApproval = (starter, design) => (design.id === receipt.id ? new Promise((_, reject) => { fail = reject; }) : real(starter, design));
    const approved = card();
    await w.runtime.suggestions.answer(hostId, approved.id, 'approve');
    // While the approval is on its way, another design arrives: the approved card is answered, so it gets a card of its own.
    await w.runtime.designs.received([remote(hostId, 2, { live: { kind: 'widget', title: 'Map' } })], hostId);
    await quiet(() => openIn(w, hostId).length === 1, 'the new design’s card');
    fail(new Refused('Mac mini did not answer.'));
    await w.runtime.suggestions.idle();
    const open = openIn(w, hostId);
    expect(open).toHaveLength(1);
    expect(designerIdsOf(open[0]!.payload)).toEqual(['remote-2', receipt.id]);
    expect(w.cards(hostId).find((c) => c.id === approved.id)).toMatchObject({ state: 'answered', line: expect.stringContaining('on the review below') });
    // The receipt was never approved: it still holds its work.
    expect(await w.runtime.designs.holdAmong(hostId, new Map([[receipt.id, 0]]))).toMatchObject({ designerId: receipt.id, state: 'open' });
  });

  it('a thirteenth design joins the review like any other, and holds its starter’s Build until it is answered', async () => {
    const w = await world();
    const { hostId, card } = await twoDesigners(w);
    for (let n = 1; n <= 10; n++) await w.runtime.designs.received([remote(hostId, n, { live: { kind: 'widget', title: `Map ${n}` } })], hostId);
    await quiet(() => partsOf(card()).length === 12, 'twelve designs on the review');
    await w.runtime.designs.received([remote(hostId, 11, { live: { kind: 'widget', title: 'Map 11' } })], hostId);
    expect(openIn(w, hostId)).toHaveLength(1);
    expect(partsOf(card()).map((p) => p.designerId)).toContain('remote-11');
    // It holds the work it was started for until it is answered.
    expect(await w.runtime.designs.holdAmong(hostId, new Map([['remote-11', 0]]))).toMatchObject({ designerId: 'remote-11', state: 'open' });
  });

  it('an approval that fails while a large review is open here still joins it: never a second open review', async () => {
    const w = await world();
    const { hostId, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    let fail: (e: Error) => void = () => undefined;
    w.runtime.delegation.wakeForDesignApproval = (starter, design) => (design.id === receipt.id ? new Promise((_, reject) => { fail = reject; }) : real(starter, design));
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    // Twelve more designs arrive while the approval is on its way: one new review holds them all.
    for (let n = 1; n <= 12; n++) await w.runtime.designs.received([remote(hostId, n, { live: { kind: 'widget', title: `Map ${n}` } })], hostId);
    await quiet(() => openIn(w, hostId).length === 1 && partsOf(openIn(w, hostId)[0]!).length === 12, 'the twelve-design review');
    fail(new Refused('Mac mini did not answer.'));
    await w.runtime.suggestions.idle();
    const open = openIn(w, hostId);
    expect(open).toHaveLength(1);
    expect(designerIdsOf(open[0]!.payload)).toHaveLength(13);
    expect(designerIdsOf(open[0]!.payload)).toContain(receipt.id);
  });

  it('each design keeps when its own pass was raised: a design joining does not bring back a hold the user released', async () => {
    const w = await world();
    const { hostId, cart, receipt, card } = await twoDesigners(w);
    const first = w.cards(hostId)[0]!;
    const firstDesigner = first.payload.designerId as string;
    // Its own pass's time, as its first card kept it (stamped as the pass was raised), not the joined card's.
    const own = typeof first.payload.raisedAt === 'number' ? first.payload.raisedAt : first.createdAt;
    expect((card().payload.designers as { designerId: string; raisedAt: number }[]).find((p) => p.designerId === firstDesigner)!.raisedAt).toBe(own);
    expect(own).toBeLessThan(card().createdAt);
    expect([cart.id, receipt.id]).toContain(firstDesigner);
  });

  it('an approval that fails joins an open review raised in the same millisecond: no time comparison decides it', async () => {
    const w = await world();
    const { hostId, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    let fail: (e: Error) => void = () => undefined;
    w.runtime.delegation.wakeForDesignApproval = (starter, design) => (design.id === receipt.id ? new Promise((_, reject) => { fail = reject; }) : real(starter, design));
    const approved = card();
    await w.runtime.suggestions.answer(hostId, approved.id, 'approve');
    await w.runtime.designs.received([remote(hostId, 1, { live: { kind: 'widget', title: 'Map' } })], hostId);
    await quiet(() => openIn(w, hostId).length === 1, 'the new design’s card');
    // The two cards share a millisecond.
    const other = openIn(w, hostId)[0]!;
    w.runtime.suggestions.replace({ ...other, createdAt: approved.createdAt });
    fail(new Refused('Mac mini did not answer.'));
    await w.runtime.suggestions.idle();
    const open = openIn(w, hostId);
    expect(open).toHaveLength(1);
    expect(open[0]!.id).toBe(other.id);
    expect(designerIdsOf(open[0]!.payload)).toEqual(['remote-1', receipt.id]);
  });

  it('a design taken off after an approval reached only the other settles the review approved: no hold, nobody woken twice', async () => {
    const w = await world();
    const { hostId, cart, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    const woken: string[] = [];
    w.runtime.delegation.wakeForDesignApproval = async (starter, design) => {
      woken.push(design.id);
      if (design.id === receipt.id) throw new Refused('Mac mini did not answer.');
      return real(starter, design);
    };
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    await w.runtime.suggestions.idle();
    expect(card()).toMatchObject({ state: 'open' });
    expect(partsOf(card()).find((p) => p.designerId === cart.id)).toMatchObject({ signed: true });
    // The receipt's designer goes: what is left was already approved and heard.
    expect(await w.runtime.archiveSession(receipt.id)).toBeNull();
    await quiet(() => card().state === 'answered', 'the review settled');
    expect(card()).toMatchObject({ state: 'answered', answer: DESIGN_ANSWER.approve, payload: expect.objectContaining({ designerId: cart.id, signed: true }) });
    expect(await w.runtime.designs.refusal(hostId, 'build')).toBeNull();
    expect(woken.filter((id) => id === cart.id)).toHaveLength(1);
  });

  it('a renewal keeps the card it replaces as a small stub; the gate, the redraw count and the note sent back still read across it', async () => {
    const w = await world();
    const { hostId, receipt, cart, card, open } = await twoDesigners(w);
    for (const name of ['Tip', 'Total']) {
      const before = card().id;
      await w.runtime.reply(receipt.id, `Add the ${name} screen.`, {}, { fromAgent: true, from: { sessionId: hostId, title: 'Make the shop' } as never });
      await quiet(() => card().id !== before && open().length === 1, `the ${name} pass`);
    }
    const replaced = w.cards(hostId).filter((c) => c.state === 'expired');
    expect(replaced.length).toBeGreaterThanOrEqual(3);
    const size = (c: Suggestion) => JSON.stringify(c.payload).length;
    for (const c of replaced) {
      expect(c.payload.shots).toEqual([]);
      expect(c.payload.drawings).toBeUndefined();
      expect(size(c)).toBeLessThan(size(card()) / 2);
    }
    // The review still holds Build, and each design's pass is read from its part on the stubs and the review.
    expect(await w.runtime.designs.refusal(hostId, 'build')).toContain('A design is waiting for the user');
    await approveAll(w, hostId, card, ['Cart', 'Receipt', 'Refund', 'Tip', 'Total']);
    await w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, JSON.stringify({ revise: { [keyOf(card(), 'Coupon')]: 'Taller.' }, approve: [] }));
    await quiet(() => open().length === 1 && drawingsOf(card()).some(([name, state]) => name === 'Coupon' && state === 'revised'), 'the cart’s redraw');
    expect(await w.runtime.designs.sentBackNote(cart.id)).toContain('Taller.');
    // One send-back counted for the cart's starter; the limit (2) is not reached.
    expect(await w.runtime.designs.refusal(hostId, 'design')).toBeNull();
  });

  /** An open review raised beside `card` in the same millisecond, holding these designs of it as they stand. */
  async function twin(w: World, hostId: string, card: Suggestion, ids: string[]): Promise<Suggestion> {
    const slices = ids.map((id) => sliceOf(card.payload, id)!);
    const raised = (await w.runtime.suggestions.raise(hostId, ids[0]!, { kind: DESIGN_KIND, ...mergedPayload(slices), draft: designDraftId(card) }))!;
    w.runtime.suggestions.replace({ ...raised, createdAt: card.createdAt });
    return { ...raised, createdAt: card.createdAt };
  }

  it('an approval that fails while an open review of the same moment already shows every failed design: only the delivery is carried, never a reopen', async () => {
    const w = await world();
    const { hostId, cart, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    const waiting: ((e: Error) => void)[] = [];
    w.runtime.delegation.wakeForDesignApproval = (starter, design) => (design.id === receipt.id ? new Promise((_, reject) => { waiting.push(reject); }) : real(starter, design));
    const approved = card();
    await w.runtime.suggestions.answer(hostId, approved.id, 'approve');
    const other = await twin(w, hostId, approved, [cart.id, receipt.id]);
    await quiet(() => waiting.length === 1, 'the receipt’s delivery under way');
    waiting.shift()!(new Refused('Mac mini did not answer.'));
    await w.runtime.suggestions.idle();
    const open = openIn(w, hostId);
    expect(open.map((c) => c.id)).toEqual([other.id]);
    expect(partsOf(open[0]!).map((p) => [p.designerId, (p as { signed?: true }).signed ?? false])).toEqual([[cart.id, true], [receipt.id, false]]);
    expect(w.cards(hostId).find((c) => c.id === approved.id)).toMatchObject({ state: 'answered', line: expect.stringContaining('on the review below') });
  });

  it('an approval that fails after a newer pass was raised and answered reopens nothing: the newer pass is the one that counts', async () => {
    const w = await world();
    const { hostId, cart, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    const waiting: ((e: Error) => void)[] = [];
    w.runtime.delegation.wakeForDesignApproval = (starter, design) => (design.id === receipt.id ? new Promise((_, reject) => { waiting.push(reject); }) : real(starter, design));
    const approved = card();
    await w.runtime.suggestions.answer(hostId, approved.id, 'approve');
    await quiet(() => waiting.length === 1, 'the receipt’s delivery under way');
    // While it is on its way, a newer pass of both designs is raised here and answered (cancelled): none is open now.
    const slices = [cart.id, receipt.id].map((id) => { const slice = sliceOf(approved.payload, id)!; return { ...slice, part: { ...slice.part, pass: slice.part.pass + 1 } }; });
    const newer = (await w.runtime.suggestions.raise(hostId, cart.id, { kind: DESIGN_KIND, ...mergedPayload(slices), draft: designDraftId(approved) }))!;
    await w.runtime.suggestions.answer(hostId, newer.id, DESIGN_ANSWER.cancel);
    await quiet(() => w.cards(hostId).find((c) => c.id === newer.id)?.state === 'dismissed', 'the newer pass answered');
    expect(openIn(w, hostId)).toEqual([]);
    waiting.shift()!(new Refused('Mac mini did not answer.'));
    await w.runtime.suggestions.idle();
    // The superseded card is not put up for another decision.
    expect(openIn(w, hostId)).toEqual([]);
    expect(w.cards(hostId).find((c) => c.id === approved.id)).toMatchObject({ state: 'answered', line: expect.stringContaining('newer pass') });
  });

  it('an approval that fails after a newer preview-only pass, which keeps the same pass number, reopens nothing', async () => {
    const w = await world();
    const { hostId, cart, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    const waiting: ((e: Error) => void)[] = [];
    w.runtime.delegation.wakeForDesignApproval = (starter, design) => (design.id === receipt.id ? new Promise((_, reject) => { waiting.push(reject); }) : real(starter, design));
    const approved = card();
    await w.runtime.suggestions.answer(hostId, approved.id, 'approve');
    await quiet(() => waiting.length === 1, 'the receipt’s delivery under way');
    // The newer pass hands over only a browser preview: no drawings, so its pass number stays where it was; only its
    // `through` (the designer's later message) and when it was raised tell it apart.
    const later = Date.now() + 1000;
    const slices = [cart.id, receipt.id].map((id) => { const slice = sliceOf(approved.payload, id)!; return { part: { ...slice.part, through: `${id}-later`, raisedAt: later, live: { kind: 'browser' as const, url: 'http://localhost:5173/' } }, drawings: [], shots: [], decisions: {} }; });
    const newer = (await w.runtime.suggestions.raise(hostId, cart.id, { kind: DESIGN_KIND, ...mergedPayload(slices), draft: designDraftId(approved) }))!;
    expect(partsOfPayload(newer.payload).map((p) => p.pass)).toEqual(partsOfPayload(approved.payload).map((p) => p.pass));
    await w.runtime.suggestions.answer(hostId, newer.id, DESIGN_ANSWER.cancel);
    await quiet(() => w.cards(hostId).find((c) => c.id === newer.id)?.state === 'dismissed', 'the newer pass answered');
    waiting.shift()!(new Refused('Mac mini did not answer.'));
    await w.runtime.suggestions.idle();
    expect(openIn(w, hostId)).toEqual([]);
    expect(w.cards(hostId).find((c) => c.id === approved.id)).toMatchObject({ state: 'answered', line: expect.stringContaining('newer pass') });
  });

  it('an approval that fails after a newer pass, while an unrelated review is open: the superseded designs are not added to it', async () => {
    const w = await world();
    const { hostId, cart, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    const waiting: ((e: Error) => void)[] = [];
    w.runtime.delegation.wakeForDesignApproval = (starter, design) => (design.id === receipt.id ? new Promise((_, reject) => { waiting.push(reject); }) : real(starter, design));
    const approved = card();
    await w.runtime.suggestions.answer(hostId, approved.id, 'approve');
    await quiet(() => waiting.length === 1, 'the receipt’s delivery under way');
    const later = Date.now() + 1000;
    const slices = [cart.id, receipt.id].map((id) => { const slice = sliceOf(approved.payload, id)!; return { part: { ...slice.part, through: `${id}-later`, raisedAt: later, live: { kind: 'browser' as const, url: 'http://localhost:5173/' } }, drawings: [], shots: [], decisions: {} }; });
    const newer = (await w.runtime.suggestions.raise(hostId, cart.id, { kind: DESIGN_KIND, ...mergedPayload(slices), draft: designDraftId(approved) }))!;
    await w.runtime.suggestions.answer(hostId, newer.id, DESIGN_ANSWER.cancel);
    await quiet(() => w.cards(hostId).find((c) => c.id === newer.id)?.state === 'dismissed', 'the newer pass answered');
    // An unrelated design arrives and is the conversation's open review.
    await w.runtime.designs.received([remote(hostId, 1, { live: { kind: 'widget', title: 'Map' } })], hostId);
    await quiet(() => openIn(w, hostId).length === 1, 'the unrelated review open');
    const other = openIn(w, hostId)[0]!;
    waiting.shift()!(new Refused('Mac mini did not answer.'));
    await w.runtime.suggestions.idle();
    const open = openIn(w, hostId);
    expect(open.map((c) => c.id)).toEqual([other.id]);
    expect(designerIdsOf(open[0]!.payload)).toEqual(['remote-1']);
    expect(w.cards(hostId).find((c) => c.id === approved.id)).toMatchObject({ state: 'answered', line: expect.stringContaining('newer pass') });
  });

  it('an approval that fails after a newer pass of the design with screens reopens the preview-only rest whole: no removed screen is asked for', async () => {
    const w = await world();
    const { hostId, cart, receipt, card } = await twoDesigners(w);
    // The receipt hands over only a browser preview; the cart keeps its screens.
    const start = card();
    const cartSlice = sliceOf(start.payload, cart.id)!;
    const receiptPart = { ...sliceOf(start.payload, receipt.id)!.part, live: { kind: 'browser' as const, url: 'http://localhost:5173/' } };
    const payload = { ...start.payload, ...mergedPayload([cartSlice, { part: receiptPart, drawings: [], shots: [], decisions: {} }]) };
    w.runtime.suggestions.replace({ ...start, payload, ...designCardText(payload)! });
    await approveAll(w, hostId, card);
    const waiting: ((e: Error) => void)[] = [];
    w.runtime.delegation.wakeForDesignApproval = () => new Promise((_, reject) => { waiting.push(reject); });
    const approved = card();
    expect((approved.payload.drawings as Drawing[]).length).toBeGreaterThan(1);
    await w.runtime.suggestions.answer(hostId, approved.id, 'approve');
    await quiet(() => waiting.length === 1, 'the cart’s delivery under way');
    // A newer pass of the cart is raised and answered meanwhile.
    const newer = (await w.runtime.suggestions.raise(hostId, cart.id, { kind: DESIGN_KIND, ...mergedPayload([{ ...cartSlice, part: { ...cartSlice.part, pass: cartSlice.part.pass + 1 } }]), draft: designDraftId(approved) }))!;
    await w.runtime.suggestions.answer(hostId, newer.id, DESIGN_ANSWER.cancel);
    await quiet(() => w.cards(hostId).find((c) => c.id === newer.id)?.state === 'dismissed', 'the newer pass answered');
    waiting.shift()!(new Refused('Mac mini did not answer.'));
    await quiet(() => waiting.length === 1, 'the receipt’s delivery under way');
    waiting.shift()!(new Refused('Mac mini did not answer.'));
    await w.runtime.suggestions.idle();
    // Reopened as the receipt alone: its preview, none of the cart's screens, no list of designs, and its own title.
    const reopened = openIn(w, hostId);
    expect(reopened.map((c) => c.id)).toEqual([approved.id]);
    expect(reopened[0]!.payload.designerId).toBe(receipt.id);
    expect(reopened[0]!.payload.drawings).toBeUndefined();
    expect(reopened[0]!.payload.designers).toBeUndefined();
    expect(reopened[0]!.payload.shots).toEqual([]);
    expect(reopened[0]!.title).not.toContain('more');
    // Looks right is taken now, with no absent screen to approve first.
    w.runtime.delegation.wakeForDesignApproval = async () => undefined;
    await w.runtime.suggestions.answer(hostId, approved.id, 'approve');
    await w.runtime.suggestions.idle();
    expect(w.cards(hostId).find((c) => c.id === approved.id)).toMatchObject({ state: 'answered', answer: 'approve' });
  });

  it('an approval that fails after a newer pass of one of its designs: only the other design is put up again', async () => {
    const w = await world();
    const { hostId, cart, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card);
    const waiting: ((e: Error) => void)[] = [];
    w.runtime.delegation.wakeForDesignApproval = () => new Promise((_, reject) => { waiting.push(reject); });
    const approved = card();
    await w.runtime.suggestions.answer(hostId, approved.id, 'approve');
    await quiet(() => waiting.length === 1, 'the first delivery under way');
    const slice = sliceOf(approved.payload, receipt.id)!;
    const newer = (await w.runtime.suggestions.raise(hostId, receipt.id, { kind: DESIGN_KIND, ...mergedPayload([{ ...slice, part: { ...slice.part, pass: slice.part.pass + 1 } }]), draft: designDraftId(approved) }))!;
    await w.runtime.suggestions.answer(hostId, newer.id, DESIGN_ANSWER.cancel);
    await quiet(() => w.cards(hostId).find((c) => c.id === newer.id)?.state === 'dismissed', 'the newer pass answered');
    waiting.shift()!(new Refused('Mac mini did not answer.'));
    await quiet(() => waiting.length === 1, 'the second delivery under way');
    waiting.shift()!(new Refused('Mac mini did not answer.'));
    await w.runtime.suggestions.idle();
    const open = openIn(w, hostId);
    expect(open.map((c) => c.id)).toEqual([approved.id]);
    // Left with the cart alone, it is a card of that one design again.
    expect(open[0]!.payload.designerId).toBe(cart.id);
    expect(open[0]!.payload.designers).toBeUndefined();
  });

  it('an approval that fails while an open review of the same moment shows some of the failed designs: the rest move onto it, with what was delivered marked', async () => {
    const w = await world();
    const { hostId, cart, receipt, card } = await twoDesigners(w);
    await w.runtime.designs.received([remote(hostId, 1, { live: { kind: 'widget', title: 'Map' } })], hostId);
    await quiet(() => partsOf(card()).length === 3, 'three designs on the review');
    await approveAll(w, hostId, card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    const waiting: ((e: Error) => void)[] = [];
    w.runtime.delegation.wakeForDesignApproval = (starter, design) => (design.id === cart.id ? real(starter, design) : new Promise((_, reject) => { waiting.push(reject); }));
    const approved = card();
    await w.runtime.suggestions.answer(hostId, approved.id, 'approve');
    const other = await twin(w, hostId, approved, [cart.id, receipt.id]);
    await quiet(() => waiting.length === 1, 'the receipt’s delivery under way');
    waiting.shift()!(new Refused('Mac mini did not answer.'));
    await quiet(() => waiting.length === 1, 'the map’s delivery under way');
    waiting.shift()!(new Refused('Mac mini did not answer.'));
    await w.runtime.suggestions.idle();
    const open = openIn(w, hostId);
    expect(open.map((c) => c.id)).toEqual([other.id]);
    expect(partsOf(open[0]!).map((p) => [p.designerId, (p as { signed?: true }).signed ?? false])).toEqual([[cart.id, true], [receipt.id, false], ['remote-1', false]]);
  });
});
