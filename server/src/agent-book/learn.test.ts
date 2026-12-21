// `agent_learn` and the lesson card (agent-book/learn.ts, lesson-kind.ts): who may learn for whom, what is kept as having
// taught it, the two modes, and every refusal with its reason.
import { describe, expect, it } from 'vitest';
import type { ChatMessage, Session } from '@kestrel/agent-contract/model';
import { memoryPersistence } from '../persistence/memory.ts';
import { SHOWN_TEXT } from '../suggestions/service.ts';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import { AgentsBook } from './book.ts';
import { agentLearnTool, lastTypedOf, type AgentLearnDeps } from './learn.ts';
import { lessonKind } from './lesson-kind.ts';
import { unknownSession } from '@kestrel/agent-contract/shared/delegate-elsewhere';
import { AgentsService } from './service.ts';

const DEF = { name: 'Kestrel Design', role: 'design', scope: 'all', runner: { agent: 'claude', model: 'opus', effort: 'high' }, fallbacks: [], servers: [], done: '', run: null };

async function setUp() {
  let n = 0;
  const book = new AgentsService(new AgentsBook(memoryPersistence()), () => `id${++n}`);
  const { id } = await book.create({ def: DEF, text: 'Draw first.' });
  const session = (sid: string, ranBy?: Session['ranBy']) => ({ id: sid, title: `Session ${sid}`, ...(ranBy ? { ranBy } : {}) }) as unknown as Session;
  const state = { sessions: [session('designer', { id, version: 1 }), session('orchestrator'), session('stranger', { id, version: 1 }), session('plain')], links: [{ id: 'l1', parentId: 'orchestrator', childId: 'designer', kind: 'delegate' as const }] };
  const shown: { sessionId: string; args: Record<string, unknown>; via: 'suggest' | 'act' }[] = [];
  const typed: ChatMessage[] = [{ author: 'you', text: 'Show me the empty state, in dark too.' } as ChatMessage];
  const places = { notesPath: 'agents/design.md', mayWrite: true, knowledge: true };
  const deps: AgentLearnDeps = {
    places: async () => places,
    projectName: async () => 'Kestrel',
    account: async () => state,
    book,
    sentBackNote: async (sid) => (sid === 'designer' ? 'Please show me what I see before there are any sessions, in dark mode too.' : null),
    lastTyped: async () => lastTypedOf(typed),
    suggest: async (sessionId, args) => (shown.push({ sessionId, args, via: 'suggest' }), { text: SHOWN_TEXT }),
    act: async (sessionId, args) => (shown.push({ sessionId, args, via: 'act' }), {}),
  };
  return { book, agentId: id, deps, shown, places };
}

describe('agent_learn', () => {
  it('in Ask first proposes the lesson on a card, with the user’s note kept as they wrote it', async () => {
    const { book, agentId, deps, shown } = await setUp();
    const answer = await agentLearnTool('designer', deps)({ lesson: 'Show the empty state in both themes before handing a design over.', taught_by: 'design' });
    expect(answer.isError).toBeUndefined();
    expect(answer.text).toMatch(/^The lesson is proposed for Kestrel Design/);
    const [lesson] = (await book.agent(agentId)).lessons;
    expect(lesson).toMatchObject({ state: 'proposed', session: 'designer', version: 1, from: { kind: 'design', note: 'Please show me what I see before there are any sessions, in dark mode too.' } });
    expect(shown).toEqual([{ sessionId: 'designer', via: 'suggest', args: { kind: 'lesson', agentId, key: lesson!.key } }]);
  });

  it('in Keep, and prune keeps it at once as a line with Undo; an orchestrator learns for a session it started', async () => {
    const { book, agentId, deps, shown } = await setUp();
    await book.setLearning('keep');
    const answer = await agentLearnTool('orchestrator', deps)({ lesson: 'Use the user’s original note when redrawing.', taught_by: 'user', session: 'designer' });
    expect(answer.text).toMatch(/^Kept for Kestrel Design/);
    expect((await book.agent(agentId)).lessons[0]).toMatchObject({ state: 'kept', seen: false, from: { kind: 'user', note: 'Show me the empty state, in dark too.' } });
    expect(shown[0]).toMatchObject({ sessionId: 'orchestrator', via: 'act' });
  });

  it('requires an explicit session when the only link is a handoff', async () => {
    const { book, agentId, deps, shown } = await setUp();
    const { sessions } = await deps.account();
    const learn = agentLearnTool('designer', {
      ...deps,
      account: async () => ({ sessions, links: [{ id: 'h1', kind: 'handoff', parentId: 'designer', childId: 'plain' }] }),
    });
    expect(await learn({ lesson: 'Draw both themes.', taught_by: 'user' })).toMatchObject({ isError: true, text: expect.stringContaining('Which session') });
    expect((await book.agent(agentId)).lessons).toEqual([]);
    expect(shown).toEqual([]);
  });

  it.each(['fold|f1', 'elsewhere|fold|f1'])('defaults to the caller when the only link is a fold (%s)', async (id) => {
    const { book, agentId, deps } = await setUp();
    const { sessions } = await deps.account();
    const learn = agentLearnTool('designer', {
      ...deps,
      account: async () => ({ sessions, links: [{ id, kind: 'delegate', parentId: 'designer', childId: 'plain' }] }),
    });
    expect((await learn({ lesson: 'Draw both themes.', taught_by: 'user' })).isError).toBeUndefined();
    expect((await book.agent(agentId)).lessons).toMatchObject([{ session: 'designer', state: 'proposed' }]);
  });

  it.each(['ask', 'keep'] as const)('requires the author after delegation before writing or showing anything in %s mode', async (mode) => {
    const { book, agentId, deps, shown } = await setUp();
    await book.setLearning(mode);
    const { id } = await book.create({ def: { ...DEF, role: 'orchestrator', name: 'Lead' }, text: 'Coordinate.' });
    const account = await deps.account();
    const lead = account.sessions.find(s => s.id === 'orchestrator')!;
    const learn = agentLearnTool(lead.id, {
      ...deps,
      account: async () => ({
        sessions: [...account.sessions.filter(s => s !== lead), { ...lead, ranBy: { id, version: 1 } }],
        links: [...account.links, { id: 'elsewhere|child|plain', kind: 'delegate', parentId: lead.id, childId: 'plain' }],
      }),
      lastTyped: async sid => sid === lead.id ? 'The drawing needs a dark theme.' : null,
    });
    const correction = { lesson: 'Draw both themes.', taught_by: 'user', user_in: 'caller' as const };
    for (const session of [undefined, '  ']) {
      expect(await learn({ ...correction, session })).toMatchObject({ isError: true, text: expect.stringContaining('Which session') });
    }
    expect(await learn({ ...correction, session: 'plain' })).toMatchObject({ isError: true });
    expect(await learn({ ...correction, session: 'stranger' })).toMatchObject({ isError: true });
    expect(shown).toEqual([]);
    expect((await book.agent(id)).lessons).toEqual([]);
    expect((await book.agent(agentId)).lessons).toEqual([]);

    expect((await learn({ ...correction, session: 'designer' })).text).toContain('Kestrel Design');
    expect((await book.agent(agentId)).lessons).toMatchObject([{
      session: 'designer', state: mode === 'ask' ? 'proposed' : 'kept', from: { kind: 'user', note: 'The drawing needs a dark theme.' },
    }]);
    expect(shown[0]).toMatchObject({ sessionId: lead.id, args: { agentId } });
    expect((await book.agent(id)).lessons).toEqual([]);

    await learn({ session: 'self', lesson: 'Check the handoff before assigning work.', taught_by: 'finding', what: 'A handoff was incomplete.' });
    expect((await book.agent(id)).lessons).toMatchObject([{ session: lead.id }]);
  });

  it('refuses with the reason: no agent, another’s agent, no note, the text, a secret, a full list', async () => {
    const { book, agentId, deps } = await setUp();
    const learn = (sid: string, args: Parameters<ReturnType<typeof agentLearnTool>>[0]) => agentLearnTool(sid, deps)(args);
    expect(await learn('plain', { lesson: 'Draw first.', taught_by: 'user' })).toEqual({ isError: true, text: expect.stringMatching(/^This session was not run by an agent of the account's book/) });
    expect(await learn('orchestrator', { lesson: 'Draw first.', taught_by: 'user', session: 'stranger' })).toEqual({ isError: true, text: expect.stringMatching(/^A session learns only for its own agent or for the agent of a session it started/) });
    expect(await learn('stranger', { lesson: 'Draw first.', taught_by: 'design' })).toEqual({ isError: true, text: expect.stringMatching(/^No design of that session was sent back with a note/) });
    expect(await learn('designer', { lesson: 'Draw first.', taught_by: 'finding' })).toEqual({ isError: true, text: 'Say in `what` the review finding that was fixed.' });
    expect(await learn('designer', { lesson: 'Draw first. Then write.', taught_by: 'user' })).toMatchObject({ isError: true, text: expect.stringMatching(/^A lesson is one sentence/) });
    expect(await learn('designer', { lesson: 'x'.repeat(301), taught_by: 'user' })).toMatchObject({ isError: true, text: expect.stringMatching(/at most 300 characters/) });
    expect(await learn('designer', { lesson: `Paste ${'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789'} into the form.`, taught_by: 'user' })).toMatchObject({ isError: true, text: expect.stringMatching(/holds a secret/) });
    await book.setLearning('keep');
    for (let i = 0; i < 40; i++) await learn('designer', { lesson: `Lesson ${i}.`, taught_by: 'user' });
    expect((await book.agent(agentId)).lessons).toHaveLength(40);
    expect(await learn('designer', { lesson: 'One more.', taught_by: 'user' })).toMatchObject({ isError: true, text: expect.stringMatching(/fold its lessons into its instructions/) });
  });

  it('learns for a session it started on another computer, by the account’s links, and says an unknown id may not be published yet', async () => {
    const { book, agentId, deps } = await setUp();
    await book.setLearning('keep');
    // The child runs on another computer: its head is in the account's view, its link is this computer's record of it.
    const away = { id: 'away', title: 'Session away', runsOn: 'mini', ranBy: { id: agentId, version: 1 } } as unknown as Session;
    const account = await deps.account();
    const across: AgentLearnDeps = { ...deps, account: async () => ({ sessions: [...account.sessions, away], links: [...account.links, { id: 'elsewhere|child|away', parentId: 'orchestrator', childId: 'away', kind: 'delegate' as const }] }) };
    const answer = await agentLearnTool('orchestrator', across)({ lesson: 'Run the changed tests first.', taught_by: 'finding', what: 'The suite was run whole on a laptop.', session: 'away' });
    expect(answer.text).toMatch(/^Kept for Kestrel Design/);
    expect((await book.agent(agentId)).lessons[0]).toMatchObject({ session: 'away', from: { kind: 'finding', note: 'The suite was run whole on a laptop.' } });
    expect(await agentLearnTool('orchestrator', across)({ lesson: 'X.', taught_by: 'user', session: 'nowhere' })).toEqual({ isError: true, text: unknownSession('nowhere', 'name a session you started, or use "self" for your own work') });
  });

  it('records nothing for an agent the user said not to ask about, in Ask first', async () => {
    const { book, agentId, deps, shown } = await setUp();
    await book.quiet(agentId);
    expect((await agentLearnTool('designer', deps)({ lesson: 'Draw first.', taught_by: 'user' })).text).toMatch(/asked not to be asked about lessons for Kestrel Design\. Nothing was recorded/);
    expect((await book.agent(agentId)).lessons).toEqual([]);
    expect(shown).toEqual([]);
  });
});

describe('agent_learn: where a lesson went (design section 16)', () => {
  it('records the agent\'s own lesson by default and with where "agent"', async () => {
    const { book, agentId, deps } = await setUp();
    await book.setLearning('keep');
    expect((await agentLearnTool('designer', deps)({ lesson: 'Draw first.', taught_by: 'user', where: 'agent' })).text).toMatch(/^Kept for Kestrel Design/);
    expect((await book.agent(agentId)).lessons[0]!.where).toBeUndefined();
  });

  it('records "notes" as a pointer with the project and path: never given to the agent, not counted toward the 40', async () => {
    const { book, agentId, deps } = await setUp();
    await book.setLearning('keep');
    for (let i = 0; i < 40; i++) await agentLearnTool('designer', deps)({ lesson: `Lesson ${i}.`, taught_by: 'user' });
    const answer = await agentLearnTool('designer', deps)({ lesson: 'Use the app\'s own grid.', taught_by: 'user', where: 'notes' });
    expect(answer.text).toBe('Recorded where it went for Kestrel Design: Written into agents/design.md in Kestrel, reviewed with the work; kept here only as a record of where it went. It is not given to the agent. Carry on.');
    const agent = await book.agent(agentId);
    expect(agent.lessons.find((l) => l.where)).toMatchObject({ text: 'Use the app\'s own grid.', where: { kind: 'notes', project: 'Kestrel', path: 'agents/design.md' } });
    expect(agent.lessons).toHaveLength(41);
    const custom = await agentLearnTool('designer', deps)({ lesson: 'Name colours by role.', taught_by: 'user', where: 'notes', project: 'Shop', path: 'docs/agents/design.md' });
    expect(custom.text).toMatch(/docs\/agents\/design\.md in Shop/);
    expect(await agentLearnTool('designer', deps)({ lesson: 'Nope.', taught_by: 'user', where: 'notes', path: '../x.md' })).toMatchObject({ isError: true, text: expect.stringMatching(/leaves the repository/) });
  });

  it('records "knowledge" only when a knowledge base is in use', async () => {
    const { book, agentId, deps, places } = await setUp();
    await book.setLearning('keep');
    expect((await agentLearnTool('designer', deps)({ lesson: 'Previews need the token.', taught_by: 'user', where: 'knowledge' })).text).toMatch(/Proposed to the knowledge base/);
    expect((await book.agent(agentId)).lessons[0]!.where).toEqual({ kind: 'knowledge' });
    places.knowledge = false;
    expect(await agentLearnTool('designer', deps)({ lesson: 'Again.', taught_by: 'user', where: 'knowledge' })).toMatchObject({ isError: true, text: expect.stringMatching(/^No knowledge base is in use/) });
  });

  it('refuses "notes" from a part that never writes, saying to propose the line in its report', async () => {
    const { deps, places } = await setUp();
    places.mayWrite = false;
    expect(await agentLearnTool('designer', deps)({ lesson: 'Use the grid.', taught_by: 'user', where: 'notes' })).toMatchObject({ isError: true, text: expect.stringMatching(/^This part never writes, so it did not write agents\/design\.md\. Propose the line/) });
    expect(await agentLearnTool('designer', deps)({ lesson: 'Use the grid.', taught_by: 'user', where: 'elsewhere' })).toMatchObject({ isError: true, text: expect.stringMatching(/agent \(the default\), notes or knowledge/) });
  });

  it('says on the card where a lesson would go', async () => {
    const { book, agentId, deps } = await setUp();
    await agentLearnTool('designer', deps)({ lesson: 'Use the grid.', taught_by: 'user', where: 'notes' });
    const key = (await book.agent(agentId)).lessons[0]!.key;
    const kind = lessonKind({ agent: (id) => book.agent(id), keep: (a, k) => book.changeLesson(a, k, { keep: true }), remove: (a, k) => book.removeLessons(a, k), quiet: (a) => book.quiet(a) });
    const proposal = await kind.propose({} as never, { agentId, key });
    expect(proposal.type === 'show' && proposal.draft.detail).toContain('Written into agents/design.md in Kestrel, reviewed with the work');
    expect(proposal.type === 'show' && proposal.draft.payload.whereText).toMatch(/^Written into/);
  });
});

describe('the lesson card', () => {
  async function card() {
    const { book, agentId, deps } = await setUp();
    await agentLearnTool('designer', deps)({ lesson: 'Show the empty state.', taught_by: 'design' });
    const key = (await book.agent(agentId)).lessons[0]!.key;
    const kind = lessonKind({ agent: (id) => book.agent(id), keep: (a, k) => book.changeLesson(a, k, { keep: true }), remove: (a, k) => book.removeLessons(a, k), quiet: (a) => book.quiet(a) });
    const ctx = {} as never;
    const proposal = await kind.propose(ctx, { agentId, key });
    if (proposal.type !== 'show') throw new Error('not shown');
    const suggestion = { ...proposal.draft, id: 's', sessionId: 'designer', kind: 'lesson', state: 'open', createdAt: 1 } as Suggestion;
    return { book, agentId, kind, ctx, proposal, suggestion };
  }

  it('shows the sentence and what taught it, in the user’s words, with Keep, Not now and Don’t ask again', async () => {
    const { proposal } = await card();
    expect(proposal).toMatchObject({ type: 'show', draft: { title: 'Keep this lesson for Kestrel Design?', buttons: [{ id: 'keep', label: 'Keep' }, { id: 'deny', label: 'Not now' }, { id: 'never', label: 'Don’t ask again for this agent' }] } });
    expect(proposal.type === 'show' && proposal.draft.detail).toBe('**Show the empty state.**\n\nGoes to Kestrel Design\'s lessons, given to it in every project from then on.\n\nDesign sent back:\n\n> Please show me what I see before there are any sessions, in dark mode too.');
    expect('apply' in proposal).toBe(false);
  });

  it('Keep keeps it, with Undo that removes it; Not now removes it; Don’t ask again also stops asking', async () => {
    const { book, agentId, kind, ctx, suggestion } = await card();
    const kept = await kind.press(ctx, suggestion, 'keep');
    expect(kept).toMatchObject({ state: 'answered', line: 'Kept a lesson for Kestrel Design: “Show the empty state.” Goes to Kestrel Design\'s lessons, given to it in every project from then on.' });
    expect((await book.agent(agentId)).lessons[0]).toMatchObject({ state: 'kept', seen: true });
    expect(await kind.undo!(ctx, { ...suggestion, undo: kept.undo })).toBe('Removed the lesson “Show the empty state.”');
    expect((await book.agent(agentId)).lessons).toEqual([]);
    const again = await card();
    expect(await again.kind.press(again.ctx, again.suggestion, 'never')).toMatchObject({ state: 'dismissed' });
    expect(await again.book.agent(again.agentId)).toMatchObject({ quiet: true, lessons: [] });
  });

  it('presses Keep at once for a lesson already kept (Keep, and prune)', async () => {
    const { book, agentId, deps } = await setUp();
    await book.setLearning('keep');
    await agentLearnTool('designer', deps)({ lesson: 'Show the empty state.', taught_by: 'user' });
    const kind = lessonKind({ agent: (id) => book.agent(id), keep: async () => undefined, remove: (a, k) => book.removeLessons(a, k), quiet: async () => undefined });
    expect(await kind.propose({} as never, { agentId, key: (await book.agent(agentId)).lessons[0]!.key })).toMatchObject({ type: 'show', apply: 'keep' });
  });
});
