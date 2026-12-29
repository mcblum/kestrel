// The review offered for a pull request the agent opened itself (delegation.ts).
import { describe, expect, it } from 'vitest';
import { until } from '../test-agent.ts';
import { guestSessions, who, world, runOf, link, quiet } from './guests-test-support.ts';

guestSessions();

describe('a pull request the agent opened itself', () => {
  it('offers a review once, and a started one is posted to the pull request when it ends', async () => {
    const { workspace, codex, runtime, project, cards: allCards, posted, notices } = await world();
    // The Autopilot offer (pr-autopilot.md) is raised beside it; these are about the review card.
    const cards = (id: string) => allCards(id).filter((c) => c.kind !== 'autopilot');
    codex.script = (turn) => turn.emit({ type: 'message', id: 'r1', text: 'Read it all.\nVERDICT: NOTHING TO FIX', delta: '', done: true });
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await workspace.recordRequests(session.id, [link]);
    await until(() => cards(session.id).length === 1, 'the offer');
    const card = cards(session.id)[0]!;
    expect(card).toMatchObject({ kind: 'review', title: 'Have Critic (Codex) review this pull request?', state: 'open' });
    expect(card.buttons.map((b) => b.label)).toEqual(['Start review', 'Always start reviews', 'Not now', "Don't ask again"]);
    // Always start reviews is an item of Start review's menu; a client with no menu draws it as a button.
    expect(card.buttons.find((b) => b.id === 'always')).toEqual({ id: 'always', label: 'Always start reviews', menuOf: 'start', choicesOf: 'start' });
    expect(allCards(session.id).find((c) => c.kind === 'autopilot')).toMatchObject({ title: 'Look after pull request #12?', state: 'open' });
    // Seen again by a later lookup: not offered twice.
    await workspace.recordRequests(session.id, [link]);
    expect(cards(session.id)).toHaveLength(1);

    await runtime.suggestions.answer(session.id, card.id, 'start');
    await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    expect(posted).toEqual([[12, 'github', '**Review by Critic (Codex)** (1 round, run in Kestrel): nothing that must change before this is merged.']]);
    expect(notices(session.id).at(-1)).toMatch(/found nothing that must change before it is merged\. Posted to #12\.$/);
  });

  it('offers nothing for the request a run of the account\'s workflows keeps on its lead, and offers another request on it as usual', async () => {
    const { workspace, runtime, project, cards } = await world();
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await workspace.runs.put(runOf(session.id, 'ci', { request: { number: 12, host: 'github', published: true } }));
    await workspace.recordRequests(session.id, [link]);
    await workspace.background.quiesce();
    expect(cards(session.id)).toEqual([]);
    // A request the run does not keep, on the same session: offered as usual.
    await workspace.recordRequests(session.id, [{ ...link, number: 13, url: 'https://example.test/pr/13' }]);
    await until(() => cards(session.id).some((c) => c.kind === 'review'), 'the offer for the other request');
  });

  it('offers a request opened by hand that a run only found for its Watch CI stage, when the link arrives later', async () => {
    const { workspace, runtime, project, cards } = await world();
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await workspace.runs.put(runOf(session.id, 'ci', { request: { number: 12, host: 'github' } }));
    await workspace.recordRequests(session.id, [link]);
    await until(() => cards(session.id).some((c) => c.kind === 'review'), 'the offer for the request the run only found');
  });

  it('offers a request opened by hand while a run of the account\'s workflows waits at its open stage with nothing published', async () => {
    const { workspace, runtime, project, cards } = await world();
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await workspace.runs.put(runOf(session.id, 'open', {}));
    await workspace.recordRequests(session.id, [link]);
    await until(() => cards(session.id).some((c) => c.kind === 'review'), 'the offer for the request opened by hand');
  });

  it('offers nothing for a request the form made, when nobody reviews, or after "Don’t ask again"', async () => {
    const { workspace, runtime, project, cards: allCards } = await world();
    // The Autopilot offer (pr-autopilot.md) is raised beside it; these are about the review card.
    const cards = (id: string) => allCards(id).filter((c) => c.kind !== 'autopilot');
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    runtime.noteFormRequest(session.id);
    await workspace.recordRequests(session.id, [link]);
    await runtime.idle(session.id);
    expect(cards(session.id)).toEqual([]);

    await workspace.recordRequests(session.id, [{ ...link, number: 13 }]);
    await until(() => cards(session.id).length === 1, 'the offer');
    await runtime.suggestions.answer(session.id, cards(session.id)[0]!.id, 'never');
    expect((await runtime.whoDoesWhat.current()).reviewOffer).toBe(false);
    await workspace.recordRequests(session.id, [{ ...link, number: 14 }]);
    await runtime.idle(session.id);
    expect(cards(session.id).filter((c) => c.state === 'open')).toEqual([]);
  });

  it('asks before a review the agent asked for itself, starts nothing meanwhile, and starts it when the turn ends', async () => {
    const { claude, codex, runtime, project, sessions, cards: allCards } = await world();
    // The Autopilot offer (pr-autopilot.md) is raised beside it; these are about the review card.
    const cards = (id: string) => allCards(id).filter((c) => c.kind !== 'autopilot');
    codex.script = (turn) => turn.emit({ type: 'message', id: 'r1', text: 'VERDICT: NOTHING TO FIX', delta: '', done: true });
    const seen: { told?: string; duringTurn?: number } = {};
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    claude.script = async (turn) => {
      if (turn.text !== 'Add the average') return;
      seen.told = (await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Review my work', role: 'review' }] })).text;
      await held;
      seen.duringTurn = (await sessions()).length;
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await until(() => cards(session.id).length === 1, 'the question');
    expect(seen.told).toMatch(/^The user is being asked whether to have this work reviewed/);
    // The user says yes while the agent is still on its turn: nothing starts under it.
    await runtime.suggestions.answer(session.id, cards(session.id)[0]!.id, 'start');
    expect(cards(session.id)[0]!.line).toBe('Review by Critic (Codex) starts when this turn ends');
    release();
    await until(() => runtime.delegation.reviewOf(session.id) !== null, 'the review to start');
    expect(seen.duringTurn).toBe(1);
    expect(codex.turns).toHaveLength(1);
  });

  it('starts reviews on their own after "Always start reviews", with no question', async () => {
    const { workspace, codex, runtime, project, cards: allCards } = await world();
    // The Autopilot offer (pr-autopilot.md) is raised beside it; these are about the review card.
    const cards = (id: string) => allCards(id).filter((c) => c.kind !== 'autopilot');
    codex.script = (turn) => turn.emit({ type: 'message', id: 'r1', text: 'VERDICT: NOTHING TO FIX', delta: '', done: true });
    const first = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(first.id);
    await workspace.recordRequests(first.id, [link]);
    await until(() => cards(first.id).length === 1, 'the offer');
    await runtime.suggestions.answer(first.id, cards(first.id)[0]!.id, 'always');
    expect((await runtime.whoDoesWhat.current()).reviewAuto).toBe(true);
    expect(cards(first.id)[0]!.line).toMatch(/^Review started: Critic \(Codex\)\. Reviews now start on their own/);

    const second = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the median', permission: 'auto' });
    await runtime.idle(second.id);
    await workspace.recordRequests(second.id, [{ ...link, number: 13 }]);
    await until(() => runtime.delegation.reviewOf(second.id) !== null, 'the second review to start');
    expect(cards(second.id).filter((c) => c.state === 'open')).toEqual([]);
  });

  // Matt, 2026-11-29: the review first, then Autopilot; one decision, on the review card.

  it('says so when the reviewer runs on the author’s own agent, and still reviews', async () => {
    const { runtime, project, notices } = await world();
    await runtime.whoDoesWhat.set({ ...who, presets: [...who.presets, { id: 'same', name: 'Second look', agent: 'claude', model: 'opus', effort: '', fast: false }], roles: { ...who.roles, review: 'same' } });
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    expect(notices(session.id).at(-1)).toContain('Second look (Claude) runs on Claude, the same agent as this session. For a second opinion from another provider');
  });
});
