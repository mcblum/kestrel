import { describe, expect, it } from 'vitest';
import { NO_FIELDS, stampSet, type Fields } from '@kestrel/agent-contract/shared/arrangement';
import {
  AGENT_INSTRUCTIONS_MAX, AGENT_VERSIONS_KEPT, agentDefinitionProblem, agentOf, agentRunners, agentsOf, agentStays, agentWithdrawalKey, bookWithDefinition,
  bookWithInstructions, bookWithNewAgent, bookWithoutAgent, bookWithoutRole, bookWithRestored, bookWithRole, instructionsProblem, kept, LESSONS_MAX, LOCAL_AGENT_MACHINE,
  restoreProblem, roleProblem, roleRemovalProblem, rolesOf, travelling, type AgentDefinition,
  agentLearning, bookWithAgentLearning, bookWithLearning, bookWithLesson, bookWithLessonChanged, bookWithoutLessons, bookWithQuiet, learningOf, lessonProblem, lessonsFullProblem,
  lessonsOf, lessonTextProblem, newLesson, pendingLessons, pendingLessonsText,
} from '@kestrel/agent-contract/shared/account-agents';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';

const REPO = 'example.org/team/shop';
const def = (over: Partial<AgentDefinition> = {}): AgentDefinition => ({ name: 'Shop Design', role: 'design', factory: 'f1', scope: REPO, runner: { preset: 'Design and visual work' }, fallbacks: [], servers: [], done: 'Screenshots in light and dark.', run: null, ...over });
const withAgent = (book: Fields, id: string, d: AgentDefinition = def(), text = 'Draw first.', at = 1, by = 'laptop'): Fields => bookWithNewAgent(book, id, { at, by }, d, text, at);

describe('the agents’ book', () => {
  it('reads an agent back with its definition, its instructions as version 1, and no earlier versions', () => {
    const book = withAgent(NO_FIELDS, 'a1');
    expect(agentOf(book, 'a1')).toEqual({ id: 'a1', head: { at: 1, by: 'laptop' }, def: def(), text: { text: 'Draw first.', version: 1, at: 1 }, versions: [], files: [], learn: null, lessons: [], quiet: false });
    expect(agentsOf(book).map((a) => a.id)).toEqual(['a1']);
  });

  it('dates each version by the write that saved it', () => {
    let book = withAgent(NO_FIELDS, 'a1', def(), 'v1', 100);
    book = bookWithInstructions(book, 'a1', 'v2', 200);
    book = bookWithInstructions(book, 'a1', 'v3', 300);
    const agent = agentOf(book, 'a1')!;
    expect(agent.text).toEqual({ text: 'v3', version: 3, at: 300 });
    expect(agent.versions).toEqual([{ text: 'v2', version: 2, at: 200 }, { text: 'v1', version: 1, at: 100 }]);
  });

  it('keeps project owners and reads a legacy definition as belonging to My factory', () => {
    const repo = withAgent(NO_FIELDS, 'repo', def({ factory: null }));
    const local = withAgent(repo, 'local', def({ factory: null, scope: 'local:folder' }));
    expect(agentOf(local, 'repo')?.def).toMatchObject({ factory: null, scope: REPO });
    expect(agentOf(local, 'local')?.def).toMatchObject({ factory: null, scope: 'local:folder' });
    const legacy = { ...repo, 'a|repo|def': [1, JSON.parse(JSON.stringify({ ...def(), factory: undefined }))] } as Fields;
    expect(agentOf(legacy, 'repo')?.def.factory).toBe('my-factory');
    expect(agentDefinitionProblem(def({ factory: null, scope: 'all' }), BUILT_IN_ROLES)).toMatch(/project that owns/);
  });

  it('words every refusal of a definition', () => {
    const roles = BUILT_IN_ROLES;
    expect(agentDefinitionProblem({ ...def(), name: ' ' }, roles)).toBe('Give the agent a name.');
    expect(agentDefinitionProblem({ ...def(), role: 'qa' }, roles)).toBe('Shop Design: choose the role it fills, one of Design, Build, Review, Orchestrator.');
    expect(agentDefinitionProblem({ ...def(), scope: 'Shop' }, roles)).toBe('Shop Design: choose its whole factory, or one project of it by its repository.');
    expect(agentDefinitionProblem({ ...def(), runner: { agent: 'nobody', model: '', effort: '' } }, roles)).toBe('Shop Design: choose the agent it runs on.');
    expect(agentDefinitionProblem({ ...def(), fallbacks: [{}, {}, {}, {}] }, roles)).toBe('Shop Design: list at most 3 fallbacks.');
    expect(agentDefinitionProblem({ ...def(), done: 'x'.repeat(2001) }, roles)).toMatch(/what done means in at most 2000/);
    expect(agentDefinitionProblem({ ...def(), run: { command: 'pnpm dev' } }, roles)).toMatch(/how it is run needs a command/);
    expect(agentDefinitionProblem({ ...def(), role: 'Design', scope: 'all', runner: { agent: 'codex', model: 'm', effort: 'high' } }, roles)).toBeNull();
    expect(instructionsProblem('x'.repeat(AGENT_INSTRUCTIONS_MAX + 1))).toBe('An agent\'s instructions can be at most 12,000 characters (these are 12,001).');
    expect(instructionsProblem('x'.repeat(AGENT_INSTRUCTIONS_MAX))).toBeNull();
  });

  it('makes the next version when the instructions change, keeps the text before it, and only the last ten', () => {
    let book = withAgent(NO_FIELDS, 'a1', def(), 'v1');
    expect(bookWithInstructions(book, 'a1', 'v1', 2)).toBe(book); // unchanged text: no version
    for (let n = 2; n <= 13; n++) book = bookWithInstructions(book, 'a1', `v${n}`, n);
    const agent = agentOf(book, 'a1')!;
    expect(agent.text).toEqual({ text: 'v13', version: 13, at: 13 });
    expect(agent.versions.map((v) => v.version)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
    expect(agent.versions).toHaveLength(AGENT_VERSIONS_KEPT);
    expect(agent.versions[0]).toEqual({ text: 'v12', version: 12, at: 12 });
    expect(agent.versions.at(-1)!.at).toBeUndefined(); // the write that saved version 3 set version 2 aside, and 2 is gone
    expect(Object.keys(book).filter((k) => k.startsWith('a|a1|v|'))).toHaveLength(AGENT_VERSIONS_KEPT);
  });

  it('restores an earlier version as the next one, keeping the one in use', () => {
    let book = withAgent(NO_FIELDS, 'a1', def(), 'first');
    book = bookWithInstructions(book, 'a1', 'second', 2);
    expect(restoreProblem(book, 'a1', 2)).toBe('Version 2 is the one in use.');
    expect(restoreProblem(book, 'a1', 7)).toBe('Version 7 is not kept: the last 10 versions are.');
    book = bookWithRestored(book, 'a1', 1, 3);
    expect(agentOf(book, 'a1')!.text).toEqual({ text: 'first', version: 3, at: 3 });
    expect(agentOf(book, 'a1')!.versions.map((v) => v.text)).toEqual(['second', 'first']);
  });

  it('changes a definition only when it differs, and deletes an agent with a tombstone every computer keeps', () => {
    const book = withAgent(NO_FIELDS, 'a1');
    expect(bookWithDefinition(book, 'a1', def(), 2)).toBe(book);
    expect(agentOf(bookWithDefinition(book, 'a1', def({ done: 'Live too.' }), 2), 'a1')!.def.done).toBe('Live too.');
    const gone = bookWithoutAgent(book, 'a1', 3);
    expect(agentsOf(gone)).toEqual([]);
    expect(gone['ah|a1']).toEqual([3, null]);
    expect(Object.keys(kept(gone))).toEqual(['ah|a1']);
  });

  it('adds roles of the user’s own after the built-in three, refuses a twin, and keeps one filled by an agent', () => {
    let book = bookWithRole(NO_FIELDS, 'r-qa', { name: 'QA', kind: 'verify', about: 'Runs it' }, 1);
    expect(rolesOf(book).map((r) => `${r.name}:${r.kind}`)).toEqual(['Design:design', 'Build:build', 'Review:review', 'Orchestrator:build', 'QA:verify']);
    expect(roleProblem({ name: 'qa', kind: 'build' }, rolesOf(book))).toBe('There is already a role called "QA". Give this one another name.');
    expect(roleProblem({ name: 'Docs', kind: 'boss' }, rolesOf(book))).toBe('Docs: choose its kind: design, build, review or verify.');
    expect(roleProblem({ name: 'Docs', kind: 'build' }, rolesOf(book))).toBeNull();
    book = withAgent(book, 'a1', def({ name: 'Shop QA', role: 'r-qa' }));
    expect(agentOf(book, 'a1')!.def.role).toBe('r-qa');
    expect(roleRemovalProblem('design', book)).toBe('Design, Build, Review and Orchestrator are built in and cannot be removed.');
    expect(roleRemovalProblem('r-qa', book)).toBe('QA is filled by "Shop QA". Give that agent another role or delete it first.');
    book = bookWithoutRole(bookWithoutAgent(book, 'a1', 2), 'r-qa', 3);
    expect(rolesOf(book)).toEqual(BUILT_IN_ROLES);
  });

  it('keeps an agent’s lessons within their bound, newest first, and drops one too long', () => {
    let book = withAgent(NO_FIELDS, 'a1');
    for (let n = 0; n < LESSONS_MAX + 5; n++) book = stampSet(book, { [`a|a1|l|${n}`]: { text: `Lesson ${n}.`, from: { kind: 'user', note: '' }, state: 'kept', at: 10 + n, version: 1 } }, 10 + n);
    book = stampSet(book, { 'a|a1|l|long': { text: 'x'.repeat(301), from: { kind: 'user', note: '' }, state: 'kept' } }, 1000);
    const lessons = Object.keys(kept(book)).filter((k) => k.startsWith('a|a1|l|'));
    expect(lessons).toHaveLength(LESSONS_MAX);
    expect(lessons).not.toContain('a|a1|l|0');
    expect(lessons).not.toContain('a|a1|l|long');
  });
});

describe('what travels', () => {
  const privacy = { keptOff: [] as string[], me: 'laptop' };

  it('sends an agent and the roles, and keeps one for a project kept off Kestrel Connect here, marked withdrawn', () => {
    const book = bookWithRole(withAgent(withAgent(NO_FIELDS, 'a1'), 'a2', def({ name: 'Private', scope: 'example.org/me/diary' })), 'r-qa', { name: 'QA', kind: 'verify', about: '' }, 2);
    const off = { keptOff: ['example.org/me/diary'], me: 'laptop' };
    const sent = travelling(book, off);
    expect(Object.keys(sent).filter((k) => k.startsWith('ah|'))).toEqual(['ah|a1']);
    expect(sent['r|r-qa']).toBeDefined();
    const here = kept(book, null, off, 5);
    expect(here[agentWithdrawalKey('a2')]).toEqual([5, 'laptop']);
    expect(agentsOf(here).map((a) => a.id).sort()).toEqual(['a1', 'a2']); // still here
    // Another computer that had it drops it once the withdrawal arrives.
    expect(agentsOf(kept({ ...book, [agentWithdrawalKey('a2')]: [5, 'laptop'] }, null, { keptOff: [], me: 'mini' }))).toHaveLength(1);
  });

  it('keeps an agent with a key shape in its instructions or an earlier version on this computer', () => {
    const secret = `use ${'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789'} to push`;
    const book = withAgent(NO_FIELDS, 'a1', def(), secret);
    expect(agentStays(agentOf(book, 'a1')!, privacy, book)).toBe(true);
    expect(Object.keys(travelling(book, privacy)).filter((k) => k.startsWith('a|'))).toEqual([]);
    const fixed = bookWithInstructions(book, 'a1', 'Push with the CI token.', 2);
    expect(agentStays(agentOf(fixed, 'a1')!, privacy, fixed)).toBe(true); // the old version still holds it
  });

  it('adopts an agent made before there was an account as this computer’s', () => {
    const book = withAgent(NO_FIELDS, 'a1', def(), 'Draw first.', 1, LOCAL_AGENT_MACHINE);
    expect(agentOf(kept(book, null, privacy, 9), 'a1')!.head).toEqual({ at: 1, by: 'laptop' });
  });
});

describe('who does a part', () => {
  const book = withAgent(withAgent(withAgent(NO_FIELDS, 'shop', def()), 'all', def({ name: 'Any Design', scope: 'all' }), 'x', 2), 'build', def({ name: 'Any Build', role: 'build', scope: 'all' }), 'x', 3);
  const agents = agentsOf(book);

  it('turns an agent’s runners into presets the routing takes, a named preset by name and one that is gone left out', () => {
    const presets = [{ id: 'p1', name: 'Design and visual work', agent: 'codex' as const, model: 'm', effort: 'high', fast: false }];
    const agent = agentOf(bookWithDefinition(book, 'shop', def({ fallbacks: [{ agent: 'claude', model: 'opus', effort: '' }, { preset: 'Gone' }] }), 9), 'shop')!;
    expect(agentRunners(agent, presets)).toEqual([presets[0], { id: 'agent:shop:1', name: 'Shop Design, fallback 1', agent: 'claude', model: 'opus', effort: '', fast: false }]);
  });
});

describe('lessons', () => {
  it('says what waits on the user, by one rule, and nothing when nothing does', () => {
    const base = { from: { kind: 'user' as const, note: '' }, session: null, at: 1, version: 1 };
    const lessons = [{ ...base, key: 'a', text: 'A.', state: 'proposed' as const, seen: false }, { ...base, key: 'b', text: 'B.', state: 'kept' as const, seen: false }, { ...base, key: 'c', text: 'C.', state: 'kept' as const, seen: true }];
    expect(pendingLessons({ lessons })).toEqual({ proposed: 1, fresh: 1 });
    expect(pendingLessonsText({ proposed: 2, fresh: 0 })).toBe('2 lessons to review');
    expect(pendingLessonsText({ proposed: 1, fresh: 3 })).toBe('1 lesson to review · 3 new lessons');
    expect(pendingLessonsText({ proposed: 0, fresh: 0 })).toBe('');
  });

  const lesson = (text: string, at: number, mode: 'ask' | 'keep' = 'keep') => newLesson({ text, from: { kind: 'design', note: 'Show me the empty state.' } }, mode, 's1', 4, at);

  it('words every refusal of a lesson: one sentence, its bound, a likely secret, and what taught it', () => {
    expect(lessonTextProblem('')).toBe('Say the lesson in one sentence.');
    expect(lessonTextProblem('x'.repeat(301))).toBe('A lesson can be at most 300 characters (this one is 301). Say it in one shorter sentence.');
    expect(lessonTextProblem('Draw first. Then write.')).toMatch(/^A lesson is one sentence\./);
    expect(lessonTextProblem('Draw first.\nwrite later')).toMatch(/^A lesson is one sentence\./);
    expect(lessonTextProblem('Use the shared table, e.g. the one Code reviews uses, for v1.2 lists.')).toBeNull();
    expect(lessonTextProblem(`Sign in with ${'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789'} when asked.`)).toMatch(/holds a secret/);
    expect(lessonProblem({ text: 'Show the empty state.', from: { kind: 'guess' } })).toMatch(/^Say what taught the lesson/);
    expect(lessonProblem({ text: 'Show the empty state.', from: { kind: 'finding', note: 'The empty state was missing.' } })).toBeNull();
  });

  it('records one proposed in Ask first and kept, unseen, in Keep and prune, newest first', () => {
    let book = withAgent(NO_FIELDS, 'a1');
    book = bookWithLesson(book, 'a1', 'l1', lesson('Show the empty state.', 10, 'ask'), 10);
    book = bookWithLesson(book, 'a1', 'l2', lesson('Keep bulk actions near their rows.', 20), 20);
    expect(lessonsOf(book, 'a1')).toEqual([
      { key: 'l2', text: 'Keep bulk actions near their rows.', from: { kind: 'design', note: 'Show me the empty state.' }, session: 's1', at: 20, version: 4, state: 'kept', seen: false },
      { key: 'l1', text: 'Show the empty state.', from: { kind: 'design', note: 'Show me the empty state.' }, session: 's1', at: 10, version: 4, state: 'proposed', seen: false },
    ]);
    expect(agentOf(book, 'a1')!.lessons.map((l) => l.key)).toEqual(['l2', 'l1']);
  });

  it('keeps a proposed one, marks one seen, rewords one, and refuses a lesson that is gone', () => {
    let book = bookWithLesson(withAgent(NO_FIELDS, 'a1'), 'a1', 'l1', lesson('Show the empty state.', 10, 'ask'), 10);
    book = bookWithLessonChanged(book, 'a1', 'l1', { keep: true }, 11);
    expect(lessonsOf(book, 'a1')[0]).toMatchObject({ state: 'kept', seen: true });
    book = bookWithLessonChanged(book, 'a1', 'l1', { text: 'Show the empty state in both themes.' }, 12);
    expect(lessonsOf(book, 'a1')[0]).toMatchObject({ text: 'Show the empty state in both themes.', at: 10 });
    expect(bookWithLessonChanged(book, 'a1', 'l1', { seen: true }, 13)).toBe(book);
  });

  it('removes lessons as tombstones that travel, and Undo puts them back as they were', () => {
    let book = bookWithLesson(withAgent(NO_FIELDS, 'a1'), 'a1', 'l1', lesson('Show the empty state.', 10), 10);
    const { book: after, removed } = bookWithoutLessons(book, 'a1', ['l1'], 20);
    expect(lessonsOf(after, 'a1')).toEqual([]);
    expect(after['a|a1|l|l1']).toEqual([20, null]);
    expect(kept(after)['a|a1|l|l1']).toEqual([20, null]);
    expect(travelling(after, { keptOff: [], me: 'laptop' })['a|a1|l|l1']).toEqual([20, null]);
    book = bookWithLesson(after, 'a1', removed[0]!.key, removed[0]!, 30);
    expect(lessonsOf(book, 'a1')).toEqual(removed);
  });

  it('says when an agent’s list is full, naming the way to fold them in', () => {
    let book = withAgent(NO_FIELDS, 'a1');
    for (let n = 0; n < LESSONS_MAX; n++) book = bookWithLesson(book, 'a1', `l${n}`, lesson(`Lesson ${n}.`, n + 2), n + 2);
    expect(lessonsFullProblem(agentOf(book, 'a1')!)).toMatch(/^Shop Design has 40 lessons, the most an agent may have\. Nothing was recorded\..*fold its lessons into its instructions/);
  });

  it('keeps an agent whose lesson has a key shape on this computer', () => {
    const book = stampSet(withAgent(NO_FIELDS, 'a1'), { 'a|a1|l|x': { text: `Use ${'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789'} there.`, from: { kind: 'user', note: '' }, state: 'kept' } }, 5);
    expect(agentStays(agentOf(book, 'a1')!, { keptOff: [], me: 'laptop' }, book)).toBe(true);
  });

  it('has one account mode, Ask first until chosen, that travels, and an agent of its own that differs', () => {
    let book = withAgent(NO_FIELDS, 'a1');
    expect(learningOf(book)).toBe('ask');
    book = bookWithLearning(book, 'keep', 5);
    expect(learningOf(book)).toBe('keep');
    expect(travelling(book, { keptOff: [], me: 'laptop' }).learn).toEqual([5, 'keep']);
    book = bookWithQuiet(book, 'a1', 6);
    expect(agentOf(book, 'a1')).toMatchObject({ quiet: true, learn: null });
    book = bookWithAgentLearning(book, 'a1', 'ask', 7);
    expect(agentOf(book, 'a1')).toMatchObject({ quiet: false, learn: 'ask' });
    expect(agentLearning(agentOf(book, 'a1')!, learningOf(book))).toBe('ask');
    expect(agentLearning(agentOf(bookWithAgentLearning(book, 'a1', null, 8), 'a1')!, learningOf(book))).toBe('keep');
  });
});
