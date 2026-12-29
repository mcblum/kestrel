// One decision per drawing of a Design part's review (design-reviews.ts).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SessionRuntime } from '../runtime.ts';
import { DESIGN_KIND, RENEWED_REFUSAL, sanitizeDesignResult } from '@kestrel/agent-contract/reviews';
import { designApprovedForStageText, REDRAW_TEXT } from '@kestrel/factories';
import type { Suggestion } from '@kestrel/agent-contract/core';
import { FakeAgents, type Turn, whenQuiet } from '../test-agent.ts';
import { Workspace } from '../workspace.ts';
import { Refused } from '@kestrel/agent-contract/core';
import { designSessions, world, type World, quiet, quiets } from './design-test-support.ts';

designSessions();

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
