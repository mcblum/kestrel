// A Design part's result seen before it is built on (issue 145, parts 3 to 6; design-reviews.ts): the card on the top of
// the tree, the gate on Build and what releases it, the stop after the send-backs allowed, the note as the user's own
// words, the spend, and the line a report carries while a design below is not signed off.
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from './persistence/memory.ts';
import { SessionRuntime } from './runtime.ts';
import { DESIGN_ANSWER, DESIGN_KIND, RENEWED_REFUSAL, sanitizeDesignResult } from '@kestrel/agent-contract/shared/design-review';
import { designApprovedForStageText, REDRAW_TEXT, SHOW_WHAT_YOU_DREW } from '@kestrel/agent-host/shared/design-work';
import { typedByUser, userSaidOf } from '@kestrel/agent-contract/shared/user-said';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import type { WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import { FakeAgents, type Quiescent, type Turn, whenQuiet } from './test-agent.ts';
import { makeRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { Workspace } from './workspace.ts';
import { Refused } from '@kestrel/agent-contract/refused';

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
    expect(host.texts.some((t) => t.includes('back with a note, and its designer is redrawing it'))).toBe(true);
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
    expect(old).toMatchObject({ id: first.id, state: 'answered', line: expect.stringContaining('A newer pass of this design is below') });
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
