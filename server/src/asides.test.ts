// A sidebar about a finding (asides.ts) and what the user does to a finding (finding-actions.ts),
// through a real runtime with a scripted agent and a real repository and worktree.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { memoryPersistence } from './persistence/memory.ts';
import { SessionRuntime } from './runtime.ts';
import { FakeAgents, type Turn } from './test-agent.ts';
import { makeRepo } from './test-repo.ts';
import { Workspace } from './workspace.ts';
import { createKestrelServer } from './http.ts';
import { asideCut } from './asides.ts';
import { ASIDE_TOOL_REFUSAL } from '@kestrel/agent-contract/shared/asides';
import { findingAsideKey, findingSubject, type Finding } from '@kestrel/agent-contract/shared/findings';
import type { RoundFindings } from '@kestrel/agent-contract/shared/round-findings';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const CARD = 'round-findings-test';
/** What the finding's control asks for. */
const aboutFinding = (n: 1 | 2) => ({ at: CARD, key: findingAsideKey(CARD, `f${n}`), subject: findingSubject(round.findings[n - 1]!, n) });

const round: RoundFindings = {
  reviewer: 'Astra',
  reviewerId: 'reviewer',
  round: 1,
  rounds: 2,
  verdict: 'findings',
  summary: 'Two things.',
  findings: [
    { id: 'f1', brief: 'Drafts are deleted after a week.', priority: 'high', blocking: true, refs: [{ path: 'README.md', line: 1 }], question: 'Should they be archived instead?' },
    { id: 'f2', brief: 'A name is unclear.', priority: 'low', blocking: false, refs: [] },
  ],
};

async function world() {
  const workspace = new Workspace(memoryPersistence());
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-aside-')));
  const agents = new FakeAgents();
  const runtime = new SessionRuntime(workspace, { claude: agents.adapter(), opencode: agents.adapter() }, data);
  const project = await runtime.registerProject(makeRepo(), 'repo');
  const turns: Turn[] = [];
  agents.script = (turn) => {
    turns.push(turn);
  };
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await agents.settled();
      for (const s of (await workspace.state()).sessions) await runtime.idle(s.id);
    }
  };
  /** A session that did a turn, with a rounds review card in its conversation. */
  const withCard = async (agent: 'claude' | 'opencode' = 'claude') => {
    const main = await runtime.start({ agent, projectId: project.id, prompt: 'Build it', permission: 'auto', model: 'opus' });
    await settle();
    runtime.showCard(main.id, { type: 'card', id: CARD, roundFindings: round });
    return main;
  };
  const cardOf = async (id: string) => runtime.overlay(id)?.messages.find((m) => m.id === CARD)?.roundFindings;
  return { workspace, runtime, agents, turns, settle, withCard, cardOf };
}

describe('a sidebar about a finding', () => {
  it('copies the conversation with the agent\'s own fork, read only in the same worktree, and leaves the finding as it was', async () => {
    const w = await world();
    const main = await w.withCard();
    const aside = await w.runtime.asides.open(main.id, aboutFinding(1));
    expect(aside.aside).toEqual({ sessionId: main.id, at: CARD, key: findingAsideKey(CARD, 'f1'), name: 'Finding #1', summary: 'Drafts are deleted after a week.', order: 1 });
    expect(w.agents.forks).toHaveLength(1);
    const state = await w.workspace.state();
    const row = state.sessions.find((s) => s.id === main.id)!;
    expect(w.agents.forks[0]).toMatchObject({ from: row.worktreePath, to: row.worktreePath });
    const detail = await w.workspace.storedDetail(aside.id);
    expect(detail?.settings?.permission).toBe('readonly');
    expect(detail?.guest).toEqual({ hostId: main.id, role: 'review', writes: false });
    expect(detail?.inbox?.[0]).toContain('This is a sidebar');
    expect(detail?.inbox?.[0]).toContain('The finding:\n\nFinding 1 · High priority · Blocks. Drafts are deleted after a week.');
    expect(await w.cardOf(main.id)).toEqual(round);
  });

  it.each(['running', 'attention'] as const)('starts a finding sidebar while the parent is %s', async (state) => {
    const w = await world();
    const main = await w.withCard();
    if (state === 'running') {
      w.agents.hold = true;
      await w.runtime.reply(main.id, 'Keep working');
      await w.settle();
      w.runtime.showCard(main.id, { type: 'card', id: 'current-finding', roundFindings: round });
    } else {
      await w.workspace.setState(main.id, 'attention');
    }
    const at = state === 'running' ? 'current-finding' : CARD;
    const aside = await w.runtime.asides.open(main.id, { ...aboutFinding(1), at });
    expect(aside.aside).toMatchObject({ sessionId: main.id, at });
    expect((await w.workspace.state()).sessions.find((s) => s.id === main.id)?.state).toBe(state);
    if (state === 'running') {
      const parentTurn = w.turns.at(-1)!;
      expect(w.agents.forks).toHaveLength(0);
      await w.runtime.reply(aside.id, 'Explain this finding');
      await w.settle();
      const sidebarTurn = w.turns.at(-1)!;
      expect(sidebarTurn.text).toContain('Drafts are deleted');
      expect(sidebarTurn.text).toContain('Keep working');
      expect(sidebarTurn.text).toContain('Explain this finding');
      sidebarTurn.done();
      parentTurn.done();
    }
    await w.settle();
  });

  it('is one per finding, and is kept apart from the sidebar and the trees', async () => {
    const w = await world();
    const main = await w.withCard();
    const [a, b] = await Promise.all([w.runtime.asides.open(main.id, aboutFinding(1)), w.runtime.asides.open(main.id, aboutFinding(1))]);
    expect(a.id).toBe(b.id);
    expect((await w.runtime.asides.open(main.id, aboutFinding(1))).id).toBe(a.id);
    const other = await w.runtime.asides.open(main.id, aboutFinding(2));
    expect(other.id).not.toBe(a.id);
    expect(w.agents.forks).toHaveLength(2);
    const state = await w.workspace.state();
    expect(state.sessions.find((s) => s.id === a.id)?.filing.status).toBe('hidden');
    expect(state.links.some((l) => l.childId === a.id)).toBe(false);
  });

  it('refuses with the reason: a point not in the conversation, a sidebar of a sidebar, and an agent that cannot fork', async () => {
    const w = await world();
    const main = await w.withCard();
    await expect(w.runtime.asides.open(main.id, { at: 'nope' })).rejects.toThrow('That point is no longer in this conversation.');
    const aside = await w.runtime.asides.open(main.id, aboutFinding(1));
    await expect(w.runtime.asides.open(aside.id, aboutFinding(1))).rejects.toThrow('has no sidebars of its own');
    const open = await w.withCard('opencode');
    await expect(w.runtime.asides.open(open.id, aboutFinding(1))).rejects.toThrow('OpenCode cannot fork a conversation');
  });

  it('asks another agent when one is chosen first: no copy of the conversation, which it gets as text, on that agent\'s own default model', async () => {
    const w = await world();
    const main = await w.withCard();
    const aside = await w.runtime.asides.open(main.id, { ...aboutFinding(1), agent: 'opencode' });
    expect(aside.agent).toBe('opencode');
    expect(w.agents.forks).toHaveLength(0);
    const detail = await w.workspace.storedDetail(aside.id);
    expect(detail?.agentSessionId).toBeNull();
    expect(detail?.settings).toMatchObject({ model: '', permission: 'readonly' });
    expect(detail?.inbox?.[1]).toContain('Recent conversation through the selected point');
    expect(detail?.inbox?.[1]).toContain('Build it');
  });

  it('is made again with another agent while nothing was asked in it, keeping what it is about; once asked, it keeps its agent', async () => {
    const w = await world();
    const main = await w.withCard();
    const first = await w.runtime.asides.open(main.id, aboutFinding(1));
    const brief = (await w.workspace.storedDetail(first.id))?.inbox?.[0];
    const again = await w.runtime.asides.open(main.id, { at: CARD, key: findingAsideKey(CARD, 'f1'), agent: 'opencode' });
    expect(again.id).not.toBe(first.id);
    expect(again.agent).toBe('opencode');
    expect(again.aside).toMatchObject({ name: 'Finding #1', summary: 'Drafts are deleted after a week.' });
    expect((await w.workspace.state()).sessions.some((s) => s.id === first.id)).toBe(false);
    expect((await w.workspace.storedDetail(again.id))?.inbox?.[0]).toBe(brief);
    await w.runtime.reply(again.id, 'Why?');
    await w.settle();
    w.turns.at(-1)?.done();
    await w.settle();
    expect((await w.runtime.asides.open(main.id, { at: CARD, key: findingAsideKey(CARD, 'f1'), agent: 'claude' })).id).toBe(again.id);
  });

  it('keeps the sidebar it has when the one with another agent cannot be made, and swaps none while a message is on its way into it', async () => {
    const w = await world();
    const main = await w.withCard();
    const first = await w.runtime.asides.open(main.id, aboutFinding(1));
    const again = { at: CARD, key: findingAsideKey(CARD, 'f1'), agent: 'opencode' as const };
    // A message on its way: the swap waits for nothing and gives back the sidebar being asked.
    expect((await w.runtime.asides.admit(first.id, () => w.runtime.asides.open(main.id, again))).id).toBe(first.id);
    // The worktree gone: the new one is refused before the old one is touched.
    const row = (await w.workspace.state()).sessions.find((s) => s.id === main.id)!;
    rmSync(row.worktreePath!, { recursive: true, force: true });
    await expect(w.runtime.asides.open(main.id, again)).rejects.toThrow(/has none now/);
    expect((await w.workspace.state()).sessions.filter((s) => s.aside).map((s) => s.id)).toEqual([first.id]);
  });

  it('says why when the agent could not copy the conversation', async () => {
    const w = await world();
    const main = await w.withCard();
    w.agents.forkFailure = 'session file missing';
    await expect(w.runtime.asides.open(main.id, aboutFinding(1))).rejects.toThrow('The agent could not copy the conversation: session file missing');
  });

  it('only talks: a Kestrel tool that starts or changes something is refused there', async () => {
    const w = await world();
    const main = await w.withCard();
    const aside = await w.runtime.asides.open(main.id, aboutFinding(1));
    await w.runtime.reply(aside.id, 'Why is this blocking?');
    await w.settle();
    const turn = w.turns.at(-1)!;
    expect(turn.text).toContain('This is a sidebar');
    const answer = await turn.options.tools.spawn({ project: 'repo', brief: 'Do it' } as never);
    expect(answer).toEqual({ text: ASIDE_TOOL_REFUSAL, isError: true });
  });

  it('goes when the session it is about is deleted', async () => {
    const w = await world();
    const main = await w.withCard();
    const aside = await w.runtime.asides.open(main.id, aboutFinding(1));
    await w.workspace.deleteSession(main.id);
    expect((await w.workspace.state()).sessions.some((s) => s.id === aside.id)).toBe(false);
  });
});

describe('acting on a finding', () => {
  it('answers the reviewer\'s question once, as the user\'s message, and marks the card', async () => {
    const w = await world();
    const main = await w.withCard();
    const f = await w.runtime.findingActions.act(main.id, CARD, 'f1', 'answer', ' Archive them. ');
    expect(f.answer).toBe('Archive them.');
    await w.settle();
    expect(w.turns.at(-1)!.text).toContain('My answer: Archive them.');
    expect((await w.cardOf(main.id))?.findings[0]?.answer).toBe('Archive them.');
    await expect(w.runtime.findingActions.act(main.id, CARD, 'f1', 'answer', 'Again')).rejects.toThrow('answered already');
    await expect(w.runtime.findingActions.act(main.id, CARD, 'f2', 'answer', 'x')).rejects.toThrow('asks no question');
  });

  it('asks for a fix once, and dismisses and takes back without sending anything', async () => {
    const w = await world();
    const main = await w.withCard();
    await w.runtime.findingActions.act(main.id, CARD, 'f2', 'fix');
    await w.settle();
    expect(w.turns.at(-1)!.text).toContain("Please fix this finding from Astra's review");
    await expect(w.runtime.findingActions.act(main.id, CARD, 'f2', 'fix')).rejects.toThrow('asked for already');
    const sent = w.turns.length;
    await w.runtime.findingActions.act(main.id, CARD, 'f1', 'dismiss');
    expect((await w.cardOf(main.id))?.findings[0]?.dismissed).toBe(true);
    await expect(w.runtime.findingActions.act(main.id, CARD, 'f1', 'fix')).rejects.toThrow('was dismissed');
    await w.runtime.findingActions.act(main.id, CARD, 'f1', 'restore');
    expect((await w.cardOf(main.id))?.findings[0]?.dismissed).toBeUndefined();
    expect(w.turns.length).toBe(sent);
  });
});

/** A round card with three findings to choose from, for asking several to be fixed at once. */
const THREE = 'round-three';
const three: RoundFindings = {
  ...round,
  verdict: 'clean',
  findings: [
    { id: 'f1', brief: 'Drafts are deleted after a week.', priority: 'high', blocking: false, refs: [] },
    { id: 'f2', brief: 'A name is unclear.', priority: 'low', blocking: false, refs: [] },
    { id: 'f3', brief: 'A log line says too much.', priority: 'medium', blocking: false, refs: [] },
  ],
};

describe('asking for several findings to be fixed in one message (Matt, 2026-11-29)', () => {
  const withThree = async (w: Awaited<ReturnType<typeof world>>) => {
    const main = await w.withCard();
    w.runtime.showCard(main.id, { type: 'card', id: THREE, roundFindings: three });
    return main;
  };
  const threeOf = (w: Awaited<ReturnType<typeof world>>, id: string) => w.runtime.overlay(id)?.messages.find((m) => m.id === THREE)?.roundFindings;

  it('sends one message naming every finding, in the card\'s order and numbers, and marks each', async () => {
    const w = await world();
    const main = await withThree(w);
    const sent = w.turns.length;
    const now = await w.runtime.findingActions.fix(main.id, THREE, ['f2', 'f1', 'f3']);
    await w.settle();
    expect(w.turns.length).toBe(sent + 1);
    const text = w.turns.at(-1)!.text;
    expect(text).toContain("Please fix these 3 findings from Astra's review");
    expect(text.indexOf('Finding 1 · High')).toBeLessThan(text.indexOf('Finding 3 · Medium'));
    expect(text.indexOf('Finding 3 · Medium')).toBeLessThan(text.indexOf('Finding 2 · Low'));
    expect(now.map((f) => [f.id, f.fixAsked])).toEqual([['f2', true], ['f1', true], ['f3', true]]);
    expect(threeOf(w, main.id)?.findings.every((f) => f.fixAsked)).toBe(true);
  });

  it.each([{ selected: ['f1'] }, { selected: ['f2'] }, { selected: [] }])('batches answers with selected fixes ($selected)', async ({ selected }) => {
    const w = await world();
    const main = await withThree(w);
    const findings = three.findings.map((f) => ({ ...f, question: 'Keep this behavior?' }));
    w.runtime.showCard(main.id, { type: 'card', id: THREE, roundFindings: { ...three, findings } });
    const before = w.turns.length;
    await w.runtime.findingActions.fix(main.id, THREE, selected, { f1: 'Keep the workstream.' }, { f3: 'Check the retry path.' });
    await w.settle();
    expect(w.turns).toHaveLength(before + 1);
    expect(w.turns.at(-1)!.text.match(/Keep the workstream\./g)).toHaveLength(1);
    expect(w.turns.at(-1)!.text).toContain('Comment on finding 3 ("A log line says too much."):\nCheck the retry path.');
    const updated = threeOf(w, main.id)!.findings;
    expect(updated.find((f) => f.id === 'f1')?.answer).toBe('Keep the workstream.');
    expect(updated.filter((f) => f.fixAsked).map((f) => f.id)).toEqual(selected);
  });

  it('can submit a comment alone and refuses an unknown finding before sending', async () => {
    const w = await world();
    const main = await withThree(w);
    const before = w.turns.length;
    await expect(w.runtime.findingActions.fix(main.id, THREE, [], {}, { f9: 'Keep this.' })).rejects.toThrow('no such finding');
    await w.runtime.findingActions.fix(main.id, THREE, [], {}, { f2: 'Keep this.' });
    await w.settle();
    expect(w.turns).toHaveLength(before + 1);
    expect(w.turns.at(-1)!.text).toContain('Comment on finding 2 ("A name is unclear."):\nKeep this.');
    expect(threeOf(w, main.id)?.findings.some((f) => f.fixAsked)).toBe(false);
  });

  it('asks for one alone in the same words as the finding\'s own Ask to fix', async () => {
    const w = await world();
    const main = await withThree(w);
    await w.runtime.findingActions.fix(main.id, THREE, ['f3']);
    await w.settle();
    expect(w.turns.at(-1)!.text).toContain("Please fix this finding from Astra's review:\n\nFinding 3 · Medium priority. A log line says too much.");
  });

  it('passes over one dismissed or already asked for, and refuses when none is left', async () => {
    const w = await world();
    const main = await withThree(w);
    await w.runtime.findingActions.act(main.id, THREE, 'f1', 'fix');
    await w.runtime.findingActions.act(main.id, THREE, 'f2', 'dismiss');
    await w.settle();
    const sent = w.turns.length;
    const now = await w.runtime.findingActions.fix(main.id, THREE, ['f1', 'f2', 'f3']);
    await w.settle();
    expect(w.turns.length).toBe(sent + 1);
    expect(w.turns.at(-1)!.text).toContain('Please fix this finding');
    expect(w.turns.at(-1)!.text).toContain('A log line says too much.');
    expect(w.turns.at(-1)!.text).not.toContain('A name is unclear.');
    expect(now.find((f) => f.id === 'f2')).toMatchObject({ dismissed: true });
    expect(now.find((f) => f.id === 'f2')?.fixAsked).toBeUndefined();
    await expect(w.runtime.findingActions.fix(main.id, THREE, ['f1', 'f3'])).rejects.toThrow('A fix was asked for already for each of those.');
    await expect(w.runtime.findingActions.fix(main.id, THREE, ['f1', 'f2'])).rejects.toThrow('Each of those was dismissed or has had a fix asked for already.');
    await w.settle();
    expect(w.turns.length).toBe(sent + 1);
  });

  it('refuses an id not on the card, an empty list and a card that is not there, sending nothing', async () => {
    const w = await world();
    const main = await withThree(w);
    const sent = w.turns.length;
    await expect(w.runtime.findingActions.fix(main.id, THREE, ['f1', 'f9'])).rejects.toThrow('That card has no such finding.');
    await expect(w.runtime.findingActions.fix(main.id, THREE, [])).rejects.toThrow('Choose the findings to be fixed first.');
    await expect(w.runtime.findingActions.fix(main.id, 'nope', ['f1'])).rejects.toThrow('There is no such review card in this session.');
    await w.settle();
    expect(w.turns.length).toBe(sent);
    expect(threeOf(w, main.id)?.findings.some((f) => f.fixAsked)).toBe(false);
  });

  it('closes the review-end card about the round once nothing is left to decide on it', async () => {
    const w = await world();
    const main = await withThree(w);
    w.runtime.showCard(main.id, { type: 'card', id: 'end-1', reviewEnd: { reviewer: 'Astra', reviewerId: 'reviewer', rounds: 2, card: THREE, state: 'open' } });
    await w.runtime.findingActions.fix(main.id, THREE, ['f1', 'f2', 'f3']);
    expect(w.runtime.overlay(main.id)?.messages.find((m) => m.id === 'end-1')?.reviewEnd?.state).toBe('closed');
  });

  it('goes through the findings route with findingIds, and the route refuses a request that names them wrongly', async () => {
    const w = await world();
    const main = await withThree(w);
    const policy = { token: 'test-token', allowedOrigins: ['http://localhost:5173'], port: 0 };
    const app = createKestrelServer(w.workspace, policy, w.runtime);
    await app.listen();
    try {
      policy.port = (app.server.address() as AddressInfo).port;
      const post = (body: unknown) => fetch(`http://127.0.0.1:${policy.port}/api/sessions/${main.id}/findings`, { method: 'POST', headers: { Authorization: 'Bearer test-token', Origin: 'http://localhost:5173', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const sent = w.turns.length;
      for (const [body, reason] of [
        [{ cardId: THREE, findingIds: ['f1'], action: 'dismiss' }, 'Only a fix can name several findings'],
        [{ cardId: THREE, findingId: 'f1', findingIds: ['f2'], action: 'fix' }, 'not both'],
        [{ cardId: THREE, findingIds: [], action: 'fix' }, 'findingIds must name 1 to 50 findings.'],
        [{ cardId: THREE, findingIds: Array.from({ length: 51 }, (_, i) => `f${i}`), action: 'fix' }, 'findingIds must name 1 to 50 findings.'],
      ] as const) {
        const answer = await post(body);
        expect(answer.status).toBe(400);
        expect(JSON.stringify(await answer.json())).toContain(reason);
      }
      const unknown = await post({ cardId: THREE, findingIds: ['f1', 'f7'], action: 'fix' });
      expect(unknown.status).toBe(409);
      const answer = await post({ cardId: THREE, findingIds: ['f1', 'f3'], action: 'fix' });
      expect(answer.status).toBe(200);
      const { findings } = (await answer.json()) as { findings: Finding[] };
      expect(findings.map((f) => [f.id, f.fixAsked])).toEqual([['f1', true], ['f3', true]]);
      // One finding by findingId, as today's phones and window send it.
      expect((await post({ cardId: THREE, findingId: 'f2', action: 'dismiss' })).status).toBe(200);
      await w.settle();
      expect(w.turns.length).toBe(sent + 1);
      expect(w.turns.at(-1)!.text).toContain('Please fix these 2 findings');
    } finally {
      await app.close();
    }
  });
});

describe('a sidebar from any point of a conversation', () => {
  it('starts from a message with no subject, speaking of that point, one per point', async () => {
    const w = await world();
    const main = await w.withCard();
    const said = w.runtime.overlay(main.id)!.messages.find((m) => m.author === 'you')!;
    const aside = await w.runtime.asides.open(main.id, { at: said.id! });
    expect(aside.aside).toEqual({ sessionId: main.id, at: said.id, key: `point:${said.id}`, summary: 'Build it', order: 1 });
    expect(aside.title).toBe('Sidebar: Build it');
    expect((await w.workspace.storedDetail(aside.id))?.inbox?.[0]).toContain('about this point in the conversation');
    expect((await w.runtime.asides.open(main.id, { at: said.id! })).id).toBe(aside.id);
    // The next one made here comes after it in this computer's order, kept with the sessions, even once this one is gone.
    await w.workspace.deleteSession(aside.id);
    expect((await w.runtime.asides.open(main.id, { at: said.id! })).aside?.order).toBe(2);
  });

  it('copies the conversation as it was at that point: cut at the end of the turn it is in', async () => {
    const w = await world();
    const main = await w.withCard();
    const first = w.runtime.overlay(main.id)!.messages.find((m) => m.author === 'you')!;
    await w.runtime.reply(main.id, 'And another thing');
    await w.settle();
    await w.runtime.asides.open(main.id, { at: first.id! });
    // The fake agent records no point for its turns: the whole conversation is copied, and the sidebar is told.
    const aside = (await w.workspace.state()).sessions.find((s) => s.aside?.at === first.id)!;
    expect(aside.aside?.whole).toBe(true);
    expect((await w.workspace.storedDetail(aside.id))?.inbox?.[0]).toContain('runs past that point');
  });
});

describe('where the copy a sidebar holds ends', () => {
  const m = (id: string, author: 'you' | 'agent', point?: string) => ({ id, author, time: '', text: id, ...(point ? { forkPoint: point } : {}) }) as never;
  it('at the end of an earlier turn, at the end for the latest', () => {
    const messages = [m('u1', 'you'), m('a1', 'agent'), m('u2', 'you'), m('a2', 'agent')];
    expect(asideCut(messages, 'a2')).toEqual({});
    expect(() => asideCut(messages, 'gone')).toThrow('no longer in this conversation');
    expect(asideCut([m('u1', 'you', 'p1'), m('a1', 'agent'), m('u2', 'you'), m('a2', 'agent')], 'a1')).toEqual({ at: 'p1' });
    expect(asideCut(messages, 'a1')).toEqual({ whole: true });
  });
});
