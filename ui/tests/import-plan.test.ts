// The Import page's decisions (src/importPlan.ts): the runs kept in the store from the push, the order an
// import is carried out in (a kept-off project is saved before anything is imported), and the toasts' words.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FoundSession, ImportRun, SessionRef } from '@kestrel/server/import-runs';
import { asksFirst, destinationRows, repositoriesAdded, repositoriesToAsk, broughtIn, carryOutImport, fileRequest, importHeldBack, importRequest, IMPORT_PARTS_PATH, startImportOnce, claudeSelectionOf, endedRuns, importedText, importLabel, keepRuns, keptOffAfter, movedText, refOf, runningRun, sendParted, startAnswered, undoneText, type ImportSteps } from '../src/importPlan.ts';
import { foundRow, groupFound, importGroupPresentation, importSelectionFrom, importSelectionOf, updateImportSelection } from '../src/pages/importRows.ts';

const run = (id: string, extra: Partial<ImportRun> = {}): ImportRun => ({ id, state: 'running', total: 3, imported: 0, skipped: 0, failed: [], sessionIds: [], startedAt: 1, endedAt: null, ...extra });
const found = (id: string, projectId: string | null, extra: Partial<FoundSession> = {}): FoundSession => ({
  agent: 'codex', id, title: `Session ${id}`, folder: '/code/shop', createdAt: 1, updatedAt: 2, origin: 'Codex', importedAs: null,
  place: projectId ? { kind: 'project', projectId, folderId: 'f' } : { kind: 'none', why: 'no-folder' }, ...extra,
});

test('the pushed runs keep the previous array, and each run that did not change keeps its identity', () => {
  const a = run('a', { imported: 1 });
  const b = run('b', { state: 'done', imported: 3, endedAt: 5 });
  const prev = [a, b];
  assert.equal(keepRuns(prev, [{ ...a }, { ...b }]), prev);
  const next = keepRuns(prev, [{ ...a, imported: 2 }, { ...b }]);
  assert.notEqual(next, prev);
  assert.equal(next[1], b);
  assert.equal(next[0]!.imported, 2);
  assert.equal(runningRun(next)?.id, 'a');
  assert.equal(runningRun([b]), undefined);
});

test('a run that was under way and has ended is said once; one already ended or undone is not said again', () => {
  const prev = [run('a'), run('b', { state: 'done' })];
  assert.deepEqual(endedRuns(prev, [run('a', { state: 'stopped' }), run('b', { state: 'undone' })]).map((r) => r.id), ['a']);
  assert.deepEqual(endedRuns(prev, prev), []);
});

test('the start’s answer says a run that ended before it came, whether or not a push came first', () => {
  const ended = run('a', { state: 'done', imported: 2, endedAt: 5 });
  // No push came, and the answer itself has ended: it is added and said now (no later push would say it).
  assert.deepEqual(startAnswered(undefined, ended), { add: true, ended });
  // The pushes came first: the held copy is newer than the answer.
  assert.deepEqual(startAnswered(ended, run('a')), { add: false, ended });
  // Still under way: the push that ends it says it.
  assert.deepEqual(startAnswered(undefined, run('a')), { add: true, ended: null });
  assert.deepEqual(startAnswered(run('a', { imported: 1 }), run('a')), { add: false, ended: null });
});

test('the toasts say what was done', () => {
  assert.equal(importedText({ state: 'done', imported: 12, skipped: 0, failed: [] }), 'Imported 12 sessions');
  assert.equal(importedText({ state: 'done', imported: 1, skipped: 2, failed: [] }), 'Imported 1 session. 2 sessions were in already');
  assert.equal(importedText({ state: 'stopped', imported: 4, skipped: 0, failed: [{ agent: 'claude', id: 'x', title: 'X', reason: 'Its transcript is gone.' }] }), 'Imported 4 sessions before it was stopped. 1 session could not be imported: Its transcript is gone.');
  assert.equal(importedText({ state: 'done', imported: 0, skipped: 3, failed: [] }), 'Nothing was imported. 3 sessions were in already');
  assert.equal(undoneText({ removed: 12, kept: 0 }), null);
  assert.equal(undoneText({ removed: 10, kept: 2 }), 'Kept 2 sessions carried on in Kestrel since the import');
  assert.equal(movedText(3, 'Wren'), 'Moved 3 sessions to Wren');
  assert.equal(movedText(1, null), 'Moved 1 session');
});

const CAP = 64 * 1024;
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
const uuid = (i: number) => `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`;

test('the server is sent only what names each found session: its agent and the source’s id', () => {
  assert.deepEqual(refOf(found('c1', 'shop', { branch: 'fix', starred: true })), { agent: 'codex', id: 'c1' });
  assert.deepEqual(importRequest([{ agent: 'codex', id: 'c1' }, { agent: 'claude', id: 'k1' }, { agent: 'codex', id: 'c2' }]), { parts: [], last: { sessions: { codex: ['c1', 'c2'], claude: ['k1'] } } });
});

test('1,000 found sessions are one request, well under the cap; 5,000 are parts that each fit', () => {
  const thousand: SessionRef[] = Array.from({ length: 1000 }, (_, i) => ({ agent: 'claude', id: uuid(i) }));
  const one = importRequest(thousand);
  assert.equal(one.parts.length, 0);
  assert.ok(bytes(one.last) < CAP * 0.7, `${bytes(one.last)} bytes`);
  const five = importRequest(Array.from({ length: 5000 }, (_, i) => ({ agent: (['claude', 'codex', 'opencode'] as const)[i % 3], id: uuid(i) })));
  assert.ok(five.parts.length >= 3);
  for (const body of [...five.parts, five.last]) assert.ok(bytes({ ...body, part: uuid(0) }) < CAP);
  const sent = [...five.parts, five.last].flatMap((b) => Object.values((b as { sessions?: Record<string, string[]> }).sessions ?? {}).flat());
  assert.equal(new Set(sent).size, 5000);
});

test('the export’s chats and Projects go with the paths, in parts when long; filing many is parts too, its Undo a name', () => {
  const claude = { paths: ['/d/conversations.zip'], chats: Array.from({ length: 1000 }, (_, i) => uuid(i)), projects: [{ id: 'p1', into: 'shop' }] };
  const r = importRequest([], claude);
  for (const body of [...r.parts, r.last]) assert.ok(bytes(body) < CAP);
  assert.deepEqual((r.last as { claude: { paths: string[] } }).claude.paths, claude.paths);
  const all = [...r.parts.flatMap((p) => p.chats ?? []), ...(r.last as { claude: { chats: string[] } }).claude.chats];
  assert.deepEqual(all, claude.chats);
  const filing = fileRequest(Array.from({ length: 2000 }, (_, i) => uuid(i)), 'shop');
  assert.ok(filing.parts.length >= 1);
  for (const body of [...filing.parts, filing.last]) assert.ok(bytes(body) < CAP);
  assert.equal((filing.last as { projectId: string }).projectId, 'shop');
});

test('a parted request sends each part naming the one before, then the last naming them', async () => {
  const posts: [string, unknown][] = [];
  let n = 0;
  const post = async <A>(path: string, body: unknown): Promise<A> => (posts.push([path, body]), (path === IMPORT_PARTS_PATH ? { part: `p${++n}` } : { ok: true }) as A);
  const answer = await sendParted<{ ok: boolean }>(post, '/api/import/file', { parts: [{ sessionIds: ['a'] }, { sessionIds: ['b'] }], last: { sessionIds: ['c'], projectId: null } });
  assert.deepEqual(answer, { ok: true });
  assert.deepEqual(posts, [[IMPORT_PARTS_PATH, { sessionIds: ['a'] }], [IMPORT_PARTS_PATH, { sessionIds: ['b'], part: 'p1' }], ['/api/import/file', { sessionIds: ['c'], projectId: null, part: 'p2' }]]);
  // One that fits is the request alone.
  posts.length = 0;
  await sendParted(post, '/api/import', importRequest([{ agent: 'codex', id: 'c1' }]));
  assert.deepEqual(posts, [['/api/import', { sessions: { codex: ['c1'] } }]]);
});

test('a group selected with its select-all checkbox, rows hidden behind Show more included, builds a body naming every one', async () => {
  const sessions = Array.from({ length: 12 }, (_, i) => found(`c${i}`, 'shop', { updatedAt: 100 + i }));
  const rows = sessions.map(foundRow);
  const group = groupFound(rows, new Map([['shop', 'Shop']]))[0]!;
  // Five rows show, the rest are behind Show more; the group is folded too, which hides none from select-all.
  assert.equal(importGroupPresentation(group.rows, undefined, false).rows.length, 5);
  assert.equal(importGroupPresentation(group.rows, { folded: true }, false).open, false);
  // The checkbox's keys, as ImportSelectAll hands them to the page.
  const picked = updateImportSelection(new Set(), importSelectionOf(group.rows, new Set()).keys, true);
  // Import: the page's `chosen` over every row, then `begin`.
  const chosen = importSelectionOf(rows, picked).chosen;
  assert.equal(chosen.length, 12);
  const selection = importSelectionFrom(chosen, []);
  const bodies: unknown[] = [];
  const steps: ImportSteps = { addProject: async () => null, keptOff: () => null, saveKeptOff: async () => true, start: async (refs) => (bodies.push(importRequest(refs).last), run('r')) };
  await carryOutImport(steps, selection, []);
  assert.equal(bodies.length, 1);
  const sent = (bodies[0] as { sessions: { codex: string[] } }).sessions.codex;
  assert.deepEqual([...sent].sort(), sessions.map((s) => s.id).sort());
});

test('the kept-off list after the step: each choice applied, and null when nothing changes', () => {
  const none = new Map<string, string>();
  assert.equal(keptOffAfter(['wren'], [{ kind: 'project', projectId: 'wren', keepOff: true }, { kind: 'none', keepOff: false }], none), null);
  assert.deepEqual(keptOffAfter([], [{ kind: 'project', projectId: 'shop', keepOff: true }, { kind: 'none', keepOff: true }], none), ['shop', 'none']);
  assert.deepEqual(keptOffAfter(['shop', 'none'], [{ kind: 'project', projectId: 'shop', keepOff: false }], none), ['none']);
  // A new project is kept off by the id it was given; with none made, nothing is kept off for it.
  assert.deepEqual(keptOffAfter([], [{ kind: 'repository', path: '/code/tools', keepOff: true }], new Map([['/code/tools', 'tools']])), ['tools']);
  assert.equal(keptOffAfter([], [{ kind: 'repository', path: '/code/tools', keepOff: true }], none), null);
});

/** Steps that record the order they were called in. */
function recorder(options: { keptOff?: readonly string[] | null; saves?: boolean; adds?: string | null } = {}) {
  const calls: string[] = [];
  const steps: ImportSteps = {
    addProject: async (path) => (calls.push(`add ${path}`), options.adds === undefined ? 'tools' : options.adds),
    keptOff: () => (options.keptOff === undefined ? [] : options.keptOff),
    saveKeptOff: async (list) => (calls.push(`save ${list.join(',')}`), options.saves ?? true),
    start: async (sessions: SessionRef[]) => (calls.push(`import ${sessions.map((s) => s.id).join(',')}`), run('r1')),
  };
  return { calls, steps };
}

test('with an account, the step’s choices are saved before the first session is imported', async () => {
  const { calls, steps } = recorder();
  const started = await carryOutImport(steps, { sessions: [found('c1', 'shop'), found('c2', null)] }, [{ kind: 'project', projectId: 'shop', keepOff: true }, { kind: 'none', keepOff: false }]);
  assert.equal(started?.id, 'r1');
  assert.deepEqual(calls, ['save shop', 'import c1,c2']);
});

test('a choice that could not be saved imports nothing, so nothing of a kept-off project is ever sent', async () => {
  const { calls, steps } = recorder({ saves: false });
  assert.equal(await carryOutImport(steps, { sessions: [found('c1', 'shop')] }, [{ kind: 'project', projectId: 'shop', keepOff: true }]), null);
  assert.deepEqual(calls, ['save shop']);
});

test('Add project and import: the project first, kept off by its new id when chosen, then the import', async () => {
  const { calls, steps } = recorder();
  await carryOutImport(steps, { sessions: [found('c1', null)], repositoryPath: '/code/tools' }, [{ kind: 'repository', path: '/code/tools', keepOff: true }]);
  assert.deepEqual(calls, ['add /code/tools', 'save tools', 'import c1']);
  const refused = recorder({ adds: null });
  assert.equal(await carryOutImport(refused.steps, { sessions: [found('c1', null)], repositoryPath: '/code/tools' }, []), null);
  assert.deepEqual(refused.calls, ['add /code/tools']);
});

const inRepository = (id: string, path: string) => found(id, null, { folder: path, place: { kind: 'repository', path } });

test('the step lists each repository of the selection that is no project, with how many selected sessions it has', () => {
  const selection = { sessions: [inRepository('c1', '/code/tools'), found('c2', 'shop'), inRepository('c3', '/code/tools'), inRepository('c4', '/notes/garden'), found('c5', null)] };
  assert.deepEqual(repositoriesToAsk(selection), [
    { path: '/code/tools', name: 'tools', count: 2 },
    { path: '/notes/garden', name: 'garden', count: 1 },
  ]);
  assert.deepEqual(repositoriesToAsk({ sessions: [inRepository('c1', 'C:\\code\\tools\\')] })[0]!.name, 'tools');
  // "Add project and import" named its repository: nothing to ask.
  assert.deepEqual(repositoriesToAsk({ ...selection, repositoryPath: '/code/tools' }), []);
  assert.deepEqual(repositoriesAdded({ sessions: [], repositoryPath: '/code/tools', addRepositories: ['/code/tools', '/notes/garden'] }), ['/code/tools', '/notes/garden']);
});

test('a repository switched on is a new project in the Kestrel Connect list, sent unless switched off; one switched off goes with no project', () => {
  const sessions = [inRepository('c1', '/code/tools'), inRepository('c2', '/notes/garden'), found('c3', 'shop'), inRepository('c4', '/code/tools')];
  const rows = destinationRows({ sessions }, [{ id: 'shop', name: 'Shop' }], [], new Set(['/code/tools']));
  assert.deepEqual(rows.map((r) => [r.key, r.count, r.place.kind]), [['/code/tools', 2, 'repository'], ['shop', 1, 'project'], ['none', 1, 'none']]);
  // Nothing switched on: every repository's sessions go with no project.
  assert.deepEqual(destinationRows({ sessions }, [{ id: 'shop', name: 'Shop' }], [], new Set()).map((r) => [r.key, r.count]), [['shop', 1], ['none', 3]]);
});

test('the step is shown for a repository that is no project even with no account and no Claude Project', () => {
  assert.equal(asksFirst({ sessions: [inRepository('c1', '/code/tools')] }, false), true);
  assert.equal(asksFirst({ sessions: [found('c1', 'shop'), found('c2', null)] }, false), false);
  assert.equal(asksFirst({ sessions: [found('c1', 'shop')] }, true), true);
  assert.equal(asksFirst({ sessions: [inRepository('c1', '/code/tools')], repositoryPath: '/code/tools' }, false), false);
});

test('repositories switched on are added as projects first, then the Kestrel Connect choices saved, then the import; one switched off is not added', async () => {
  const calls: string[] = [];
  const steps: ImportSteps = {
    addProject: async (path) => (calls.push(`add ${path}`), path === '/code/tools' ? 'tools' : 'garden'),
    keptOff: () => [],
    saveKeptOff: async (list) => (calls.push(`save ${list.join(',')}`), true),
    start: async (sessions: SessionRef[]) => (calls.push(`import ${sessions.map((s) => s.id).join(',')}`), run('r1')),
  };
  const sessions = [inRepository('c1', '/code/tools'), inRepository('c2', '/notes/garden'), found('c3', 'shop')];
  // A new project starts sent: kept off only when switched so.
  await carryOutImport(steps, { sessions, addRepositories: ['/code/tools'] }, [{ kind: 'repository', path: '/code/tools', keepOff: true }, { kind: 'none', keepOff: false }, { kind: 'project', projectId: 'shop', keepOff: false }]);
  assert.deepEqual(calls, ['add /code/tools', 'save tools', 'import c1,c2,c3']);
  // A project that could not be added imports nothing.
  const refused: string[] = [];
  const stop: ImportSteps = { ...steps, addProject: async (path) => (refused.push(`add ${path}`), path === '/code/tools' ? 'tools' : null), start: async () => (refused.push('import'), run('r2')) };
  assert.equal(await carryOutImport(stop, { sessions, addRepositories: ['/code/tools', '/notes/garden'] }, []), null);
  assert.deepEqual(refused, ['add /code/tools', 'add /notes/garden']);
});

test('with no account there is no step: nothing is saved, the selection is imported', async () => {
  const { calls, steps } = recorder({ keptOff: null });
  await carryOutImport(steps, { sessions: [found('c1', 'shop')] }, []);
  assert.deepEqual(calls, ['import c1']);
  // Choices left as they were save nothing.
  const same = recorder({ keptOff: ['shop'] });
  await carryOutImport(same.steps, { sessions: [found('c1', 'shop')] }, [{ kind: 'project', projectId: 'shop', keepOff: true }]);
  assert.deepEqual(same.calls, ['import c1']);
});

const chat = (id: string) => ({ id, title: `Chat ${id}`, summary: '', createdAt: 1, updatedAt: 2, messages: 3, importedAs: null });
const claudeProject = (id: string) => ({ id, name: `Project ${id}`, description: '', instructions: '', docs: [], createdAt: 1, updatedAt: 2 });

test('from a claude.ai export the server is sent the zips, the chats by id and each Project with where it goes', () => {
  assert.equal(claudeSelectionOf(undefined), undefined);
  assert.equal(claudeSelectionOf({ paths: ['/d/conversations-000.zip'], chats: [], projects: [] }), undefined);
  assert.deepEqual(claudeSelectionOf({ paths: ['/d'], chats: [chat('c1')], projects: [claudeProject('p1'), claudeProject('p2')], into: { p2: 'shop' } }), {
    paths: ['/d'], chats: ['c1'], projects: [{ id: 'p1', into: null }, { id: 'p2', into: 'shop' }],
  });
});

test('an import of only chats and Projects is carried out, the export’s part sent with it', async () => {
  const calls: unknown[] = [];
  const steps: ImportSteps = { addProject: async () => null, keptOff: () => null, saveKeptOff: async () => true, start: async (sessions, claude) => (calls.push([sessions.length, claude]), run('r')) };
  await carryOutImport(steps, { sessions: [], claude: { paths: ['/d'], chats: [chat('c1')], projects: [] } }, []);
  assert.deepEqual(calls, [[0, { paths: ['/d'], chats: ['c1'], projects: [] }]]);
  assert.equal(await carryOutImport(steps, { sessions: [], claude: { paths: ['/d'], chats: [], projects: [] } }, []), null);
});

test('the words for Claude Projects: the button, the toast and Undo', () => {
  assert.equal(importLabel(0, 0), 'Import sessions');
  assert.equal(importLabel(3, 0), 'Import 3 sessions');
  assert.equal(importLabel(2, 1), 'Import 2 sessions and 1 Claude Project');
  assert.equal(importLabel(0, 2), 'Import 2 Claude Projects');
  const projects = [{ projectId: 'k1', name: 'Cafe', made: true, notAdded: ['big.pdf'] }];
  assert.equal(importedText({ state: 'done', imported: 2, skipped: 0, failed: [], projects }), 'Imported 2 sessions and 1 Claude Project. 1 file of the Claude Project was not added: “big.pdf”');
  assert.equal(broughtIn({ imported: 0, projects }), true);
  assert.equal(broughtIn({ imported: 0, projects: [] }), false);
  assert.equal(undoneText({ removed: 3, kept: 0, instructionsKept: ['Cafe'] }), 'Left the instructions of “Cafe” as they are: they were edited after the import');
  assert.equal(undoneText({ removed: 3, kept: 1, instructionsKept: [] }), 'Kept 1 session carried on in Kestrel since the import');
});

test('an import is started once from a click: a second click while it is being started does nothing, and the hold ends however it ends', async () => {
  let starting = false;
  const hold = { starting: () => starting, set: (on: boolean) => void (starting = on) };
  let calls = 0;
  let accept!: (run: ImportRun | null) => void;
  const work = () => {
    calls++;
    return new Promise<ImportRun | null>((resolve) => (accept = resolve));
  };
  const first = startImportOnce(hold, work);
  assert.equal(starting, true);
  assert.equal(await startImportOnce(hold, work), null);
  assert.equal(calls, 1);
  accept(run('a'));
  assert.equal((await first)?.id, 'a');
  assert.equal(starting, false);
  // Refused, or failed: the buttons come back.
  const refused = startImportOnce(hold, async () => null);
  assert.equal(await refused, null);
  assert.equal(starting, false);
  await assert.rejects(startImportOnce(hold, async () => { throw new Error('down'); }));
  assert.equal(starting, false);
});

test('Import waits while one is being started and until Kestrel Connect’s state is known', () => {
  assert.equal(importHeldBack({ connectKnown: true, starting: false }), null);
  assert.match(importHeldBack({ connectKnown: true, starting: true })!, /Starting/);
  assert.match(importHeldBack({ connectKnown: false, starting: false })!, /Kestrel Connect/);
});

test('account-scoped import sends only the explicit choices for its destinations', async () => {
  const saved: Record<string, boolean>[] = [];
  const steps: ImportSteps = {
    addProject: async () => 'new-project',
    keptOff: () => ['unrelated-private-project'],
    saveKeptOff: async () => { assert.fail('expected explicit choices'); },
    saveProjectSharing: async (choices) => { saved.push(choices); return true; },
    start: async () => run('r'),
  };
  const result = await carryOutImport(steps, { sessions: [found('c1', null)], repositoryPath: '/code/tools' }, [
    { kind: 'repository', path: '/code/tools', keepOff: false },
  ]);
  assert.equal(result?.id, 'r');
  assert.deepEqual(saved, [{ 'new-project': true }]);
});
