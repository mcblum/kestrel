// A Design part's result seen before it is built on (issue 145, parts 3 to 6; design-reviews.ts): the card on the top of
// the tree, the gate on Build and what releases it, the stop after the send-backs allowed, the note as the user's own
// words, the spend, and the line a report carries while a design below is not signed off.
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from './persistence/memory.ts';
import { SessionRuntime } from './runtime.ts';
import { DESIGN_KIND } from './shared/design-review.ts';
import { REDRAW_TEXT, SHOW_WHAT_YOU_DREW } from './shared/design-work.ts';
import { typedByUser, userSaidOf } from './shared/user-said.ts';
import type { Suggestion } from './shared/suggestions.ts';
import type { WhoDoesWhat } from './shared/who-does-what.ts';
import { FakeAgents, type Quiescent, type Turn, whenQuiet } from './test-agent.ts';
import { makeRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { Workspace } from './workspace.ts';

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
    expect((shown.payload.shots as { name: string; kind: string; sessionId: string }[]).map((s) => [s.name, s.kind, s.sessionId])).toEqual([['checkout-1-light.png', 'raw', designer.id], ['checkout-1-dark.png', 'raw', designer.id]]);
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
    // The gate: the Build part is refused, naming the card and where it is.
    expect(host.build[0]).toMatchObject({ isError: true, text: expect.stringContaining('A design is waiting for the user: the card for “') });
    expect(host.build[0]!.text).toContain(`in “Make the checkout” has not been answered “Looks right”`);
    expect(w.opencode.starts).toHaveLength(0);

    await w.runtime.suggestions.answer(hostId, shown.id, 'approve');
    await quiet(() => host.build.length === 2, 'the host hears the answer');
    await w.runtime.suggestions.idle();
    expect(host.texts[2]).toContain('answered “Looks right”: build on it.');
    expect(host.build[1]!.text).toMatch(/^Started 1 session/);
    expect(card()).toMatchObject({ state: 'answered', answer: 'approve', line: 'Looks right' });
    expect(w.codex.turns).toHaveLength(1);
    expect(w.runtime.recordOf(designer.id)!.queue.items).toEqual([]);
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
    const started: ToolText[] = [];
    claude.script = async (turn) => {
      if (turn.text.includes('answered “Looks right”: build on it.')) {
        started.push(await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Wire the checkout in', role: 'build' }] }));
      }
    };

    await runtime.suggestions.answer(hostId, open.id, 'approve');
    await runtime.suggestions.idle();
    await quiet(() => started.length === 1, 'the resumed orchestrator starts Build');
    expect(claude.resumes).toHaveLength(1);
    expect(claude.turns[0]!.text).toContain('answered “Looks right”: build on it.');
    expect(started[0]!.text).toMatch(/^Started 1 session/);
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
    await quiet(() => host.build.length === 2, 'the news turn');
    expect(host.build[1]).toMatchObject({ isError: true, text: expect.stringContaining('A design is waiting for the user') });
    await w.runtime.reply(hostId, 'Go ahead and build it as it is.');
    await quiet(() => host.build.length === 3, 'the user’s turn');
    expect(host.build[2]!.text).toMatch(/^Started 1 session/);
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
  const decide = (revise: Record<string, string>) => JSON.stringify({ revise });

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
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    expect(card().payload.decisions).toEqual({ empty: 'approved', filled: 'approved', error: 'approved' });
    expect(await w.runtime.designs.refusal(hostId, 'build')).toBeNull();
  });

  it('approves all at once with one “Looks right”', async () => {
    const w = await world();
    const { hostId, card } = await threeDrawings(w);
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    expect(card()).toMatchObject({ state: 'answered', answer: 'approve', payload: expect.objectContaining({ decisions: { empty: 'approved', filled: 'approved', error: 'approved' } }) });
    expect(await w.runtime.designs.refusal(hostId, 'build')).toBeNull();
  });

  it('refuses a drawing to revise with no note, a drawing the card does not have, and decisions with nothing to revise', async () => {
    const w = await world();
    const { hostId, card } = await threeDrawings(w);
    await expect(w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, decide({ error: '  ' }))).rejects.toThrow('each drawing to revise needs its own note');
    await expect(w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, decide({ header: 'No.' }))).rejects.toThrow('no drawing "header"');
    await expect(w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, decide({}))).rejects.toThrow('Mark at least one drawing to revise');
    expect(w.codex.turns).toHaveLength(1);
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
