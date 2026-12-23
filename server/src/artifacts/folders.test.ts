// Folders of the Artifacts library changed by the user (artifacts/store.ts, folder-book.ts, library.ts;
// kestrel-artifacts.md section 21): a folder renamed as one change or not at all, and folders made by hand.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { artifactName, artifactView, type ArtifactMaker, type ArtifactScope } from '@kestrel/agent-contract/artifacts';
import type { ArtifactLibrary } from '@kestrel/artifacts';
import { asFields, MAX_FIELDS, mergeFields, type Fields } from '@kestrel/agent-contract/sidebar';
import { memoryPersistence } from '../persistence/memory.ts';
import { sqlitePersistence } from '../persistence/sqlite.ts';
import { foldersArriving, foldersIn, foldersMadeHere, foldersOf, foldersSettled, foldersTravelling, MADE_FOLDERS_MAX, ownSeriesIn, withFolder, withFoldersMoved, withoutFolders } from './folder-book.ts';
import { artifactsKey } from './key.ts';
import { artifactLibraryRoute, artifactViewOf, type ArtifactLibraryDeps } from './library.ts';
import { ArtifactStore } from './store.ts';

const by: ArtifactMaker = { kind: 'user' };
const account: ArtifactScope = { kind: 'account' };
const project: ArtifactScope = { kind: 'project', project: 'account|example.test/shop' };
const factory: ArtifactScope = { kind: 'factory', factory: 'f1' };
const PROJECT = 'project:account|example.test/shop';

function setup(db = memoryPersistence()) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-folders-')));
  let clock = 1_000;
  const state = { factories: true };
  const newStore = () => new ArtifactStore(db, dir, artifactsKey(dir, null), () => (clock += 10));
  const store = newStore();
  const deps = (s: ArtifactStore): ArtifactLibraryDeps => ({
    store: s,
    scopes: async () => [
      { key: PROJECT, kind: 'project', name: 'Shop', projectId: 'p1' },
      ...(state.factories ? [{ key: 'factory:f1', kind: 'factory' as const, name: 'Release', factoryId: 'f1' }] : []),
      { key: 'account', kind: 'account', name: 'Account' },
    ],
    nameOf: async () => 'Elsewhere',
    heldView: async () => ({ held: false, awaiting: null, usedBy: [] }),
    factoriesOn: () => state.factories,
  });
  const ask = async (method: string, path: string, body: unknown = {}, s = store) => {
    const url = new URL(`http://127.0.0.1${path}`);
    const req = Object.assign(Readable.from([]), { headers: {} }) as unknown as IncomingMessage;
    const d = deps(s);
    return (await artifactLibraryRoute(url.pathname.split('/').filter(Boolean), method, url, req, async () => body as Record<string, unknown>, d, (r) => artifactViewOf(r, d, 'Shop', artifactView)))!;
  };
  const save = (scope: ArtifactScope, name: string) => store.save({ scope, name, bytes: Buffer.from(name), by });
  const names = async () => (await store.list()).map((r) => artifactName(r)).sort();
  const folders = async (s = store) => (((await ask('GET', '/api/artifacts', {}, s)).body as ArtifactLibrary).folders ?? []).map((f) => `${f.scope.key} ${f.path}`);
  return { db, store, newStore, state, ask, save, names, folders };
}

describe.each([
  ['memory', () => memoryPersistence()],
  ['sqlite', () => sqlitePersistence(':memory:')],
])('artifact folders on %s', (_name, makeDb) => {
  it('renames every file under a folder, in subfolders and of every owner, and marks each owed to the account', async () => {
    const { store, ask, save, names } = setup(makeDb());
    const saved = [await save(account, 'Findings/one.md'), await save(project, 'Findings/December/two.md'), await save(factory, 'Findings/December/three.md')];
    await save(account, 'Findings-old/keep.md');
    await save(account, 'loose.md');
    for (const { record } of saved) await store.updateSync(record.id, (s) => ({ ...s, pending: false }));
    const told: string[] = [];
    store.onChange((id) => told.push(id));
    expect(await ask('POST', '/api/artifacts/folders/rename', { path: 'Findings', name: ' Results ' })).toEqual({ status: 200, body: { path: 'Results', files: 3 } });
    expect(await names()).toEqual(['Findings-old/keep.md', 'Results/December/three.md', 'Results/December/two.md', 'Results/one.md', 'loose.md']);
    const states = await store.syncStates();
    expect(saved.map(({ record }) => states.get(record.id)!.pending)).toEqual([true, true, true]);
    expect(told.sort()).toEqual(saved.map(({ record }) => record.id).sort());
  });

  it('renames one owner’s files alone on its tab, and a subfolder in its place', async () => {
    const { ask, save, names } = setup(makeDb());
    await save(account, 'Reports/2026/a.md');
    await save(project, 'Reports/2026/b.md');
    await ask('POST', '/api/artifacts/folders/rename', { path: 'Reports/2026', name: '2027', owner: PROJECT });
    expect(await names()).toEqual(['Reports/2026/a.md', 'Reports/2027/b.md']);
  });

  it('renames nothing when one file cannot take its new name, naming the file and why', async () => {
    const { ask, save, names, folders } = setup(makeDb());
    await save(account, 'Drafts/plan.md');
    await save(account, 'Drafts/notes.md');
    await save(account, 'reports/PLAN.md');
    await ask('POST', '/api/artifacts/folders', { path: 'Drafts/Empty', scope: 'account' });
    const before = await names();
    const refused = await ask('POST', '/api/artifacts/folders/rename', { path: 'Drafts', name: 'Reports' });
    expect(refused).toMatchObject({ status: 409, body: { error: expect.stringMatching(/^“Drafts” was not renamed.*“Drafts\/plan\.md”: There is already an artifact named/) } });
    expect(JSON.stringify(refused.body)).not.toContain('notes.md');
    expect(await names()).toEqual(before);
    expect(await folders()).toEqual(['account Drafts/Empty']);
    // The name limit, on the longest file under it.
    await save(account, `Drafts/${'d'.repeat(100)}/${'x'.repeat(80)}.md`);
    expect(await ask('POST', '/api/artifacts/folders/rename', { path: 'Drafts', name: 'n'.repeat(60) })).toMatchObject({ status: 409, body: { error: expect.stringMatching(/at most 200/) } });
    for (const [name, why] of [['a/b', /slash/], ['', /needs a name/], ['..', /not a folder name/], ['con', /Windows keeps/]] as const) {
      expect(await ask('POST', '/api/artifacts/folders/rename', { path: 'Drafts', name })).toMatchObject({ status: 409, body: { error: expect.stringMatching(why) } });
    }
    expect(await ask('POST', '/api/artifacts/folders/rename', { path: 'Nowhere', name: 'Else' })).toMatchObject({ status: 409, body: { error: expect.stringMatching(/no folder/) } });
    expect(await names()).toEqual([...before, `Drafts/${'d'.repeat(100)}/${'x'.repeat(80)}.md`].sort());
  });

  it('takes a name that differs only in case, and joins a folder no file of which clashes', async () => {
    const { ask, save, names, folders } = setup(makeDb());
    await save(account, 'reports/a.md');
    await ask('POST', '/api/artifacts/folders', { path: 'reports/Later', scope: 'account' });
    expect(await ask('POST', '/api/artifacts/folders/rename', { path: 'reports', name: 'Reports' })).toMatchObject({ status: 200 });
    expect(await folders()).toEqual(['account Reports/Later']);
    await save(account, 'Drafts/b.md');
    expect(await ask('POST', '/api/artifacts/folders/rename', { path: 'Drafts', name: 'Reports' })).toMatchObject({ status: 200 });
    expect(await names()).toEqual(['Reports/a.md', 'Reports/b.md']);
  });

  it('leaves a removed file where it was, and refuses while a factory’s file under it is out of sight', async () => {
    const { store, state, ask, save, names } = setup(makeDb());
    const gone = await save(account, 'Findings/gone.md');
    await store.remove(gone.record.id);
    await save(account, 'Findings/one.md');
    await save(factory, 'Findings/hidden.md');
    state.factories = false;
    expect(await ask('POST', '/api/artifacts/folders/rename', { path: 'Findings', name: 'Results' })).toMatchObject({ status: 409, body: { error: expect.stringMatching(/hidden\.md”: It belongs to a factory, and Factories is off/) } });
    state.factories = true;
    await ask('POST', '/api/artifacts/folders/rename', { path: 'Findings', name: 'Results' });
    expect(await names()).toEqual(['Findings/gone.md', 'Results/hidden.md', 'Results/one.md']);
  });

  it('keeps a folder made by hand, across a restart and after its last file leaves, until it is removed', async () => {
    const { store, newStore, ask, save, folders } = setup(makeDb());
    expect(await ask('POST', '/api/artifacts/folders', { path: 'Plans', scope: 'account' })).toEqual({ status: 201, body: { path: 'Plans' } });
    expect(await folders(newStore())).toEqual(['account Plans']);
    const file = await save(account, 'Plans/a.md');
    expect(await ask('POST', '/api/artifacts/folders/remove', { path: 'Plans' })).toMatchObject({ status: 409, body: { error: expect.stringMatching(/has a file in it/) } });
    await store.rename(file.record.id, 'a.md');
    expect(await folders()).toEqual(['account Plans']);
    await ask('POST', '/api/artifacts/folders', { path: 'Plans/Q1', scope: 'account' });
    const removed = await ask('POST', '/api/artifacts/folders/remove', { path: 'Plans' });
    expect(removed.body).toEqual({ removed: 2, undo: expect.any(String) });
    expect(await folders()).toEqual([]);
    await ask('POST', '/api/artifacts/folders/restore', { undo: (removed.body as { undo: string }).undo });
    expect(await folders()).toEqual(['account Plans', 'account Plans/Q1']);
    // Once only, and never what the user did not remove.
    for (const undo of [(removed.body as { undo: string }).undo, '', undefined]) {
      expect(await ask('POST', '/api/artifacts/folders/restore', { undo })).toMatchObject({ status: 409, body: { error: expect.stringMatching(/there again already/) } });
    }
  });

  it('keeps each account a series of its own for the folders made here, and finds the first again', async () => {
    const { store, newStore, ask } = setup(makeDb());
    await ask('POST', '/api/artifacts/folders', { path: 'Plans', scope: 'account' });
    const shared = { shared: new Set(['account']), keptOff: new Set<string>() };
    const lines = async (s = store) => Object.entries(ownSeriesIn(await s.folders.book())).map(([field, [, value]]) => `${field} ${(value as { below: number }).below}`);
    await store.folders.useAccount('first');
    await store.folders.settle(shared);
    const first = await lines();
    expect(first).toHaveLength(1);
    // On a second account: another series, withdrawn there once.
    await store.folders.useAccount('second');
    await store.folders.settle(shared);
    await store.folders.settle({ shared: new Set(), keptOff: new Set(['account']) });
    const second = await lines();
    expect(second).toEqual([expect.stringMatching(/ 1$/)]);
    expect(second[0]!.split(' ')[0]).not.toBe(first[0]!.split(' ')[0]);
    // Back on the first, after a restart too: its series as it was left, and nothing of the second's.
    await newStore().folders.useAccount('first');
    expect(await lines(newStore())).toEqual(first);
    expect(JSON.stringify(await store.folders.book())).not.toContain(second[0]!.split(' ')[0]!.slice(2));
    expect((await store.folders.folders()).map((f) => f.path)).toEqual(['Plans']);
    await store.folders.useAccount('second');
    expect(await lines()).toEqual(second);
  });

  it('shows two spellings made on two computers as two folders, each renamed and removed alone', async () => {
    const { store, ask, folders, save, names } = setup(makeDb());
    const other = { scope: 'account', kept: true };
    await store.folders.saveBook({ [`f|${folderId()}`]: [1, { ...other, path: 'Plans' }], [`f|${folderId()}`]: [1, { ...other, path: 'plans' }], [`f|${folderId()}`]: [1, { ...other, path: 'plans/Q1' }] }, {});
    await save(account, 'Plans/a.md');
    expect(await folders()).toEqual(['account Plans', 'account plans', 'account plans/Q1']);
    expect(await ask('POST', '/api/artifacts/folders/remove', { path: 'plans' })).toMatchObject({ status: 200, body: { removed: 2 } });
    // What is removed is gone, and what stays is what was shown beside it.
    expect(await folders()).toEqual(['account Plans']);
    expect(await ask('POST', '/api/artifacts/folders/remove', { path: 'Plans' })).toMatchObject({ status: 409 });
    expect(await ask('POST', '/api/artifacts/folders/rename', { path: 'Plans', name: 'Roadmap' })).toMatchObject({ status: 200 });
    expect([await folders(), await names()]).toEqual([['account Roadmap'], ['Roadmap/a.md']]);
  });

  it('puts back every folder a removal took, past what one computer may make', async () => {
    const { store, ask, folders } = setup(makeDb());
    const many: Fields = Object.fromEntries(Array.from({ length: MADE_FOLDERS_MAX * 2 }, (_, i) => [`f|${folderId()}`, [1, { scope: 'account', path: `Plans/${i}`, kept: true, ...(i % 2 ? { own: true } : {}) }]] as const));
    await store.folders.saveBook(many, {});
    const count = Object.keys(many).length;
    expect(await ask('POST', '/api/artifacts/folders/rename', { path: 'Plans', name: 'All plans' })).toMatchObject({ status: 200 });
    expect(await ask('POST', '/api/artifacts/folders/rename', { path: 'All plans', name: 'Plans' })).toMatchObject({ status: 200 });
    const { body } = await ask('POST', '/api/artifacts/folders/remove', { path: 'Plans' });
    expect(body).toMatchObject({ removed: count });
    expect(await folders()).toEqual([]);
    expect(await ask('POST', '/api/artifacts/folders/restore', { undo: (body as { undo: string }).undo })).toEqual({ status: 200, body: { restored: count } });
    expect(await folders()).toHaveLength(count);
  });

  it('renames nothing when an empty folder further down would have too long a path, naming it', async () => {
    const { ask, save, names, folders } = setup(makeDb());
    await save(account, 'A/plan.md');
    const long = `A/${'b'.repeat(90)}/${'c'.repeat(90)}`;
    expect(await ask('POST', '/api/artifacts/folders', { path: long, scope: 'account' })).toMatchObject({ status: 201 });
    expect(await ask('POST', '/api/artifacts/folders/rename', { path: 'A', name: 'n'.repeat(30) })).toMatchObject({ status: 409, body: { error: expect.stringContaining(`“${long}”: `) } });
    expect(await names()).toEqual(['A/plan.md']);
    expect(await folders()).toEqual([`account ${long}`]);
  });

  it('refuses a folder that shows already, too deep or nobody’s, and keeps each owner’s apart', async () => {
    const { state, ask, save, folders } = setup(makeDb());
    await save(project, 'Reports/2026/a.md');
    for (const [body, why] of [
      [{ path: 'reports', scope: 'account' }, /already a folder/],
      [{ path: 'Reports/2026', scope: PROJECT, owner: PROJECT }, /already a folder/],
      [{ path: 'a/b/c/d', scope: 'account' }, /at most 3 deep/],
      [{ path: 'New', scope: 'project:nowhere' }, /Choose where/],
      [{ path: 'New', scope: 'account', owner: 'nobody' }, /Say whose/],
    ] as const) expect(await ask('POST', '/api/artifacts/folders', body)).toMatchObject({ status: 409, body: { error: expect.stringMatching(why) } });
    // The factory's own tab shows no Reports yet, so it may have one.
    expect(await ask('POST', '/api/artifacts/folders', { path: 'Reports', scope: 'factory:f1', owner: 'factory:f1' })).toMatchObject({ status: 201 });
    expect(await folders()).toEqual(['factory:f1 Reports']);
    state.factories = false;
    expect(await folders()).toEqual([]);
  });
});

const folderId = () => `${randomUUID()}.0.${randomUUID()}`;

/** Computers of one account, each with a book, that hand each other what `foldersTravelling` lets out. */
function computer(book: Fields = {}, keptOff: ReadonlySet<string> = new Set()) {
  const self = {
    book,
    owners: () => ({ shared: new Set(['account', PROJECT].filter((k) => !keptOff.has(k))), keptOff }),
    /** A pass of the sync, in the order book-sync.ts has it. */
    pass(now: number, ...records: Fields[]): Fields {
      self.book = foldersSettled(self.book, self.owners(), now);
      const merged = records.length ? mergeFields([self.book, foldersArriving(JSON.parse(JSON.stringify(mergeFields(records))), { book: self.book })]) : self.book;
      self.book = foldersSettled(merged, self.owners(), now, true);
      return foldersTravelling(self.book, self.owners());
    },
    /** A pass that only sends what changed here: nothing of the account is read (book-sync.ts, `read` false). */
    send(now: number): Fields {
      self.book = foldersSettled(foldersSettled(self.book, self.owners(), now), self.owners(), now, false);
      return foldersTravelling(self.book, self.owners());
    },
    keepOff: (...keys: string[]) => { keptOff = new Set(keys); },
    make: (path: string, now: number, scope = account) => { self.book = withFolder(self.book, { scope, path }, now); },
    rename: (from: string, to: string, now: number) => { self.book = withFoldersMoved(self.book, foldersIn(self.book).filter((f) => f.path === from || f.path.startsWith(`${from}/`)).map((folder) => ({ folder, path: to + folder.path.slice(from.length) })), now); },
    paths: () => foldersOf(self.book).map((f) => f.path),
    /** What another account would find. */
    elsewhere: () => foldersOf(foldersMadeHere(self.book)).map((f) => f.path),
  };
  return self;
}

describe('the folder book', () => {
  it('sends only folders of shared owners, their removal too, and nothing with a key shape', () => {
    const secret = `ghp_${'a1B2'.repeat(9)}`;
    const a = computer({}, new Set([PROJECT]));
    a.make('Plans', 10);
    a.make('Private', 10, project);
    a.make(secret, 10);
    const sent = a.pass(20);
    expect(foldersOf(sent).map((f) => f.path)).toEqual(['Plans']);
    expect(JSON.stringify(sent)).not.toMatch(/Private|ghp_|"own"|"sent"/);
    a.book = withoutFolders(a.book, foldersIn(a.book), randomUUID(), 30);
    const after = a.pass(40);
    expect(Object.values(after)).toMatchObject([[30, { path: 'Plans', kept: false }]]);
  });

  it('takes in only well-formed folders under an id', () => {
    const good = { scope: 'account', path: 'Plans', kept: true };
    const field = `f|${folderId()}`;
    const given = { [field]: [10, good], 'f|other': [10, good], x: [10, null], [`f|${folderId()}`]: [10, { ...good, path: '../up' }], [`f|${folderId()}`]: [10, 'Plans'], 'w|x': [10, { below: 1 }], [`w|${randomUUID()}`]: [10, { below: -1 }] } as const;
    expect(foldersArriving(given, { book: {} })).toEqual({ [field]: [10, good] });
    // Another computer's notes on a folder are never taken for this one's.
    expect(foldersArriving({ [field]: [10, { ...good, own: true, sent: true, local: 'x' }] }, { book: {} })).toEqual({ [field]: [10, good] });
  });

  it('a withdrawal beats a rename made later on a computer that had not heard, on one that joins afterwards too', () => {
    const [a, b, fresh] = [computer(), computer(), computer()];
    a.make('Private', 10, project);
    b.pass(20, a.pass(20));
    b.rename('Private', 'Private merger', 9_000);
    const stale = b.pass(9_000);
    expect(JSON.stringify(stale)).toContain('Private merger');
    a.keepOff(PROJECT);
    const mark = a.pass(30);
    expect(JSON.stringify(mark)).not.toContain('Private');
    for (const records of [[stale, mark], [mark, stale]]) {
      const joining = computer();
      expect(joining.pass(9_100, ...records)).toEqual(mark);
      expect(JSON.stringify(joining.book)).not.toContain('Private');
    }
    // In either order over two passes, and back on the computer that renamed it.
    fresh.pass(9_100, mark);
    fresh.pass(9_200, stale);
    b.pass(9_200, mark);
    expect([fresh.paths(), b.paths()]).toEqual([[], []]);
    expect(JSON.stringify(b.book)).not.toContain('Private');
    // The folder itself stays, a second pass changes nothing, and sharing it again brings it back.
    a.pass(9_300, stale, mark);
    expect(a.paths()).toEqual(['Private']);
    const settled = a.book;
    a.pass(9_400, mark);
    expect(a.book).toEqual(settled);
    a.keepOff();
    fresh.pass(9_500, a.pass(9_500), stale);
    expect(fresh.paths()).toEqual(['Private']);
  });

  it('says nothing of a folder the account was never given', () => {
    const a = computer({}, new Set([PROJECT]));
    a.make('Private', 10, project);
    expect(a.pass(20)).toEqual({});
  });

  it('gives another account an own folder by the name it had here, not one another computer gave it', () => {
    const [a, b] = [computer(), computer()];
    a.make('Plans', 10);
    a.make('Plans/2027', 10);
    b.pass(20, a.pass(20));
    b.rename('Plans', 'First account plans', 30);
    const back = b.pass(40);
    a.pass(50, back);
    a.pass(60, back);
    expect(a.paths()).toEqual(['First account plans', 'First account plans/2027']);
    a.make('First account plans/2028', 70);
    expect(a.elsewhere()).toEqual(['Plans', 'Plans/2027', 'Plans/2028']);
    // A name given here is this computer's.
    a.rename('First account plans', 'Roadmap', 80);
    expect(a.elsewhere()).toEqual(['Roadmap', 'Roadmap/2027', 'Roadmap/2028']);
    expect(b.elsewhere()).toEqual([]);
  });

  it('keeps the name given here of each part of a path, whatever part is renamed next', () => {
    const [a, b] = [computer(), computer()];
    a.make('Local', 10);
    a.make('Local/Child', 10);
    // No folder made by hand stands for the parent itself any more.
    a.book = Object.fromEntries(Object.entries(a.book).filter(([, [, value]]) => (value as { path?: string }).path !== 'Local'));
    b.pass(20, a.pass(20));
    b.rename('Local', 'Private', 30);
    a.pass(50, b.pass(40));
    a.rename('Private/Child', 'Private/New leaf', 60);
    expect(a.paths()).toEqual(['Private/New leaf']);
    expect(a.elsewhere()).toEqual(['Local/New leaf']);
    a.make('Private/Second', 70);
    expect(a.elsewhere()).toEqual(['Local/New leaf', 'Local/Second']);
    // Inside another computer's folder only what was made here goes, also after that folder is renamed here.
    b.make('Theirs/Deep', 80);
    a.pass(90, b.pass(90));
    a.make('Theirs/Mine', 100);
    a.rename('Theirs', 'Theirs, sorted', 110);
    a.rename('Theirs, sorted/Mine', 'Theirs, sorted/Ours', 120);
    expect(a.elsewhere()).toEqual(['Local/New leaf', 'Local/Second', 'Ours']);
  });

  it('gives another account no parent it cannot tell was named here, as one that only files make', () => {
    const a = computer();
    a.make('Received with a file/Mine', 10);
    a.make('Received with a file/Mine/Deeper', 20);
    a.rename('Received with a file', 'Sorted', 30);
    expect(a.elsewhere()).toEqual(['Mine', 'Mine/Deeper']);
  });

  it('keeps a removed folder removed on a computer that joins beside a stale copy, however many removals come after', () => {
    const HOUR = 60 * 60 * 1000;
    for (const [count, step] of [[2_400, HOUR / 100], [6_000, 1]] as const) {
      const [a, b] = [computer(), computer()];
      a.make('Old secret', 10);
      a.make('Stays', 10);
      const stale = b.pass(20, a.pass(20));
      const old = foldersIn(b.book).filter((f) => f.path === 'Old secret');
      b.book = withoutFolders(b.book, old, randomUUID(), 30);
      let record = a.pass(40, b.pass(40));
      let now = 40;
      const line = Object.keys(a.book).find((k) => k.startsWith('w|'))!.slice(2);
      for (let made = 0; made < count; made += 300) {
        now += step * 300;
        const round = (a.book[`w|${line}`]![1] as { below: number }).below;
        // Folders made and removed since, as many as `withFolder` would make one by one.
        a.book = { ...a.book, ...Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`f|${line}.${round}.${randomUUID()}`, [now + i / 1_000, { scope: 'account', path: `Later ${made + i}`, kept: false, own: true, sent: true }]] as const)) };
        record = a.pass(now + 1, b.pass(now + 1, record));
        // No record outgrows its reader, and what is left stays.
        expect(Object.keys(record).length).toBeLessThan(6_000);
      }
      const theirs = b.pass(now + 2, record);
      for (const records of [[stale, record], [record, stale], [stale, theirs]]) {
        const joining = computer();
        joining.pass(now + 3, ...records.map((x) => asFields(JSON.parse(JSON.stringify(x)))));
        expect(joining.paths()).toEqual(['Stays']);
      }
      expect([a.paths(), b.paths()]).toEqual([['Stays'], ['Stays']]);
    }
    // Some 8,400 removals over 56 rounds of two computers: a couple of seconds, more on a loaded runner.
  }, 30_000);

  it('leaves out a folder still kept before a removal when a record is full', () => {
    const gone = `f|${folderId()}`;
    const many = Object.fromEntries(Array.from({ length: MAX_FIELDS + 5 }, (_, i) => [`f|${folderId()}`, [100 + i, { scope: 'account', path: `Kept ${i}`, kept: true }]] as const));
    const sent = asFields(foldersTravelling({ [gone]: [1, { scope: 'account', path: 'Gone', kept: false }], ...many }, { shared: new Set(['account']) }));
    expect(Object.keys(sent)).toHaveLength(MAX_FIELDS);
    expect(sent[gone]).toBeDefined();
  });

  it('withdraws for good, however often sharing is turned on and off and however many folders are removed', () => {
    const [a, peer] = [computer(), computer()];
    a.make('Private', 10, project);
    const stale = a.pass(20);
    for (let round = 0; round < 60; round++) {
      a.keepOff(PROJECT);
      a.pass(100 + round * 10);
      a.keepOff();
      a.pass(105 + round * 10);
    }
    a.keepOff(PROJECT);
    // One mark for the computer's folders of this owner, and it stays while thousands of later changes do not.
    const mark = a.pass(1_000);
    expect(Object.values(mark)).toEqual([[1_000, { below: 61 }]]);
    peer.pass(1_100, mark);
    peer.book = { ...peer.book, ...Object.fromEntries(Array.from({ length: MAX_FIELDS + 5 }, (_, i) => [`f|${folderId()}`, [2_000 + i, { scope: 'account', path: `Old ${i}`, kept: i % 2 === 0 }]] as const)) };
    const sent = foldersTravelling(peer.book, peer.owners());
    // As a reader decodes it, beside a peer that never heard.
    const read = asFields(JSON.parse(JSON.stringify(sent)));
    expect(Object.keys(read)).toHaveLength(Object.keys(sent).length);
    const fresh = computer();
    fresh.pass(3_000, stale, read);
    expect(fresh.paths()).not.toContain('Private');
    expect(a.paths()).toEqual(['Private']);
  });

  it('keeps an own folder when its series was withdrawn further than this computer remembers', () => {
    const a = computer();
    a.make('Private', 10, project);
    const before = a.book;
    a.pass(20);
    a.keepOff(PROJECT);
    const mark = a.pass(30);
    // A store put back from before.
    a.book = before;
    a.keepOff();
    expect(foldersOf(a.pass(40, mark)).map((f) => f.path)).toEqual(['Private']);
    expect(a.paths()).toEqual(['Private']);
  });

  it('keeps each folder’s own computer when one is renamed onto the other, in both directions', () => {
    for (const [from, to] of [['Received', 'Mine'], ['Mine', 'Received']] as const) {
      const [a, b] = [computer(), computer()];
      b.make('Received', 10, project);
      a.make('Mine', 10, project);
      a.pass(20, b.pass(20));
      a.rename(from, to, 30);
      expect(a.paths()).toEqual([to]);
      expect(a.elsewhere()).toEqual([to]);
      // The other computer takes back its own and no more.
      b.keepOff(PROJECT);
      a.pass(50, b.pass(40, a.pass(40)));
      expect(a.paths()).toEqual([to]);
      expect(foldersIn(a.book)).toHaveLength(1);
    }
  });

  it('finds its folders again, and can still withdraw them, back on the first account', () => {
    const a = computer();
    a.make('Private', 10, project);
    const first = a.pass(20);
    const lines = ownSeriesIn(a.book);
    // On another account, and back.
    a.book = foldersMadeHere(foldersMadeHere(a.book), lines);
    a.keepOff(PROJECT);
    const mark = a.pass(30, first);
    expect(JSON.stringify(mark)).not.toContain('Private');
    expect(foldersArriving(mergeFields([first, mark]), { book: {} })).toEqual(mark);
    expect(a.paths()).toEqual(['Private']);
  });

  it('withdraws nothing of the first account when its folders are taken back and removed on another', () => {
    const [a, other] = [computer(), computer()];
    a.make('Invoices', 10, project);
    a.make('Stays', 10, project);
    other.pass(20, a.pass(20));
    const first = ownSeriesIn(a.book);
    // On another account: a series of its own, shared there, taken back, and one folder removed.
    a.book = foldersMadeHere(a.book);
    expect(Object.keys(ownSeriesIn(a.book))).toHaveLength(1);
    expect(Object.keys(ownSeriesIn(a.book))).not.toEqual(Object.keys(first));
    a.pass(30);
    a.keepOff(PROJECT);
    expect(Object.keys(a.pass(40)).filter((k) => k.startsWith('w|'))).toHaveLength(1);
    a.book = withoutFolders(a.book, foldersIn(a.book).filter((f) => f.path === 'Invoices'), randomUUID(), 50);
    const second = ownSeriesIn(a.book);
    a.keepOff();
    // Back on the first: its own series as it left them, and no word of what was withdrawn on the other.
    a.book = foldersMadeHere(a.book, first);
    expect(Object.keys(ownSeriesIn(a.book))).toEqual(Object.keys(first));
    const back = a.pass(60, other.pass(60));
    expect(Object.keys(back).filter((k) => k.startsWith('w|'))).toEqual([]);
    other.pass(70, back);
    expect([other.paths(), a.paths()]).toEqual([['Invoices', 'Stays'], ['Invoices', 'Stays']]);
    // The other account's withdrawal is still there for it.
    expect(Object.values(ownSeriesIn(foldersMadeHere(a.book, second))).map(([, value]) => (value as { below: number }).below)).toEqual([1]);
  });

  it('keeps each account the name its own computers gave a folder made here, and takes a name given here along', () => {
    const [a, onFirst, onSecond] = [computer(), computer(), computer()];
    a.make('Plans', 10);
    onFirst.pass(20, a.pass(20));
    onFirst.rename('Plans', 'Roadmap', 30);
    a.pass(40, onFirst.pass(40));
    expect(a.paths()).toEqual(['Roadmap']);
    const first = ownSeriesIn(a.book);
    // On a second account, where another computer renames it later than anything on the first.
    a.book = foldersMadeHere(a.book);
    expect(a.paths()).toEqual(['Plans']);
    onSecond.pass(50, a.pass(50));
    onSecond.rename('Plans', 'Budget', 60);
    a.pass(70, onSecond.pass(70));
    expect(a.paths()).toEqual(['Budget']);
    const second = ownSeriesIn(a.book);
    // Back on the first, where nobody renamed it since: the second's rename outdates nothing there.
    a.book = foldersMadeHere(a.book, first);
    onFirst.pass(90, a.pass(80, onFirst.pass(80)));
    expect([a.paths(), onFirst.paths()]).toEqual([['Roadmap'], ['Roadmap']]);
    // And on the second again it is what it was there.
    a.book = foldersMadeHere(a.book, second);
    onSecond.pass(110, a.pass(100, onSecond.pass(100)));
    expect([a.paths(), onSecond.paths()]).toEqual([['Budget'], ['Budget']]);
    // A name given on this computer is its own, on whichever account.
    a.rename('Budget', 'Mine', 120);
    a.book = foldersMadeHere(a.book, first);
    onFirst.pass(140, a.pass(130, onFirst.pass(130)));
    expect([a.paths(), onFirst.paths()]).toEqual([['Mine'], ['Mine']]);
  });

  it('keeps the name another account gave a folder made here when only a folder above it, never named here, is renamed', () => {
    const [a, onFirst, onSecond] = [computer(), computer(), computer()];
    // On the second account, inside a folder another computer made, whose name sorts before its own.
    onSecond.make('Archive', 5);
    a.pass(10, onSecond.pass(10));
    a.make('Archive/Plans', 20);
    onSecond.pass(30, a.pass(30));
    const second = ownSeriesIn(a.book);
    // On the first it is Plans, and a computer there renames it.
    a.book = foldersMadeHere(a.book);
    expect(a.paths()).toEqual(['Plans']);
    onFirst.pass(40, a.pass(40));
    onFirst.rename('Plans', 'Roadmap', 50);
    a.pass(60, onFirst.pass(60));
    expect(a.paths()).toEqual(['Roadmap']);
    const first = ownSeriesIn(a.book);
    // Back on the second, the folder above it is renamed here: no part of the name this computer gave changes.
    a.book = foldersMadeHere(a.book, second);
    a.pass(70, onSecond.pass(70));
    expect(a.paths()).toEqual(['Archive', 'Archive/Plans']);
    a.rename('Archive', 'Team', 80);
    onSecond.pass(100, a.pass(90));
    expect([a.paths(), onSecond.paths()]).toEqual([['Team', 'Team/Plans'], ['Team', 'Team/Plans']]);
    // So on the first the name given there since still stands.
    a.book = foldersMadeHere(a.book, first);
    onFirst.pass(120, a.pass(110, onFirst.pass(110)));
    expect([a.paths(), onFirst.paths()]).toEqual([['Roadmap'], ['Roadmap']]);
  });

  it.each([['Zulu', 'Alpha'], ['Alpha', 'Zulu']])('ends the same on both computers when its own renames it %s and another %s at the same moment, whichever is read first', (mine, theirs) => {
    for (const ownerReadsFirst of [true, false]) {
      const [a, b] = [computer(), computer()];
      a.make('Plans', 10);
      b.pass(20, a.pass(20));
      a.pass(25, b.pass(25));
      a.rename('Plans', mine, 30);
      b.rename('Plans', theirs, 30);
      if (ownerReadsFirst) b.pass(50, a.pass(40, b.send(40)));
      else a.pass(50, b.pass(40, a.send(40)));
      b.pass(70, a.pass(60, b.pass(60)));
      a.pass(80, b.pass(80));
      // The larger as the account has it, the rule of every field: reading first changes nothing.
      expect([ownerReadsFirst, a.paths(), b.paths()]).toEqual([ownerReadsFirst, ['Zulu'], ['Zulu']]);
    }
  });

  it('folds its removals only once the account is read, so a rename another computer already sent is kept', () => {
    const HOUR = 60 * 60 * 1000;
    const [a, b] = [computer(), computer()];
    a.make('Plans', 10);
    b.pass(20, a.pass(20));
    const line = Object.keys(a.book).find((k) => k.startsWith('w|'))!;
    const below = () => (a.book[line]![1] as { below: number }).below;
    // More removals of its own than a record carries, all long settled.
    a.book = { ...a.book, ...Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`f|${line.slice(2)}.0.${randomUUID()}`, [30 + i / 1_000, { scope: 'account', path: `Later ${i}`, kept: false, own: true, sent: true }]] as const)) };
    b.rename('Plans', 'Roadmap', 40);
    const theirs = b.pass(50);
    // A change made here asks for a pass that only sends: it has not heard the rename, and moves nothing on.
    a.make('Mine', 2 * HOUR);
    a.send(2 * HOUR + 1);
    expect(below()).toBe(0);
    // The next pass that reads folds them, with the rename in hand.
    const record = a.pass(2 * HOUR + 2, theirs);
    expect(below()).toBe(1);
    expect(a.paths()).toEqual(['Mine', 'Roadmap']);
    b.pass(2 * HOUR + 3, record);
    expect(b.paths()).toEqual(['Mine', 'Roadmap']);
  });
});
