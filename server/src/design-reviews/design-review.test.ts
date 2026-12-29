// A Design part's result seen before it is built on (issue 145, parts 3 to 6; design-reviews.ts): the card on the top of
// the tree, the gate on Build and what releases it, the stop after the send-backs allowed, the note as the user's own
// words, the spend, and the line a report carries while a design below is not signed off.
import { feedOf } from '@kestrel/navigation';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SessionRuntime } from '../runtime.ts';
import { designCardText } from '../suggestions/design-kind.ts';
import { DESIGN_ANSWER, DESIGN_KIND, mergedPayload, type DesignResult } from '@kestrel/agent-contract/reviews';
import { REDRAW_TEXT, SHOW_WHAT_YOU_DREW } from '@kestrel/factories';
import { typedByUser, userSaidOf } from '@kestrel/agent-contract/sessions';
import type { Suggestion } from '@kestrel/agent-contract/core';
import { FakeAgents, until, whenQuiet } from '../test-agent.ts';
import { makeRepo } from '../test-repo.ts';
import { Workspace } from '../workspace.ts';
import { DesignReviews, designShotBytes } from '../design-reviews.ts';
import { designSessions, who, draws, world, withDesign, quiet, quiets } from './design-test-support.ts';

designSessions();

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
