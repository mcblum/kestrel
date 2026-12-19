import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { memoryPersistence } from '../persistence/memory.ts';
import { sqlitePersistence } from '../persistence/sqlite.ts';
import { Workspace } from '../workspace.ts';
import { PROJECT_FILE_MAX, PROJECT_FILES_MAX } from '@kestrel/agent-contract/shared/project-files';
import { CHANGED_ON_DISK, ProjectFileStore, projectFilesDir, REMOVED_HOLD_MS } from './files.ts';

describe.each([
  ['sqlite', () => sqlitePersistence(':memory:')],
  ['memory', () => memoryPersistence()],
])('project files on %s', (_name, makeDb) => {
  let dataDir: string;
  let ws: Workspace;
  let store: ProjectFileStore;
  let now: number;

  beforeEach(async () => {
    now = 1_000_000;
    dataDir = mkdtempSync(join(tmpdir(), 'kestrel-project-files-'));
    ws = new Workspace(makeDb(), () => now);
    for (const id of ['bellbird', 'platform']) await ws.addProject({ id, name: id, path: `/repos/${id}`, isGit: true });
    store = new ProjectFileStore(dataDir, ws.projectMaterial, () => now);
  });
  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  const bytes = (text: string) => Buffer.from(text);
  const onDisk = (projectId: string) => (existsSync(store.dir(projectId)) ? readdirSync(store.dir(projectId)).sort() : []);

  test("keeps a file in the project's own folder under Kestrel's data folder, with its row apart", async () => {
    const file = await store.add('bellbird', { name: 'spec.md', mediaType: 'text/markdown', bytes: bytes('# Spec') });
    expect(file).toMatchObject({ name: 'spec.md', size: 6, mediaType: 'text/markdown', addedAt: now, sha256: createHash('sha256').update('# Spec').digest('hex') });
    expect(store.dir('bellbird')).toBe(join(dataDir, 'project-files', 'bellbird'));
    expect(readFileSync(join(store.dir('bellbird'), 'spec.md'), 'utf8')).toBe('# Spec');
    expect(await store.view('bellbird')).toEqual({ files: [file], total: 6, max: PROJECT_FILES_MAX });
    expect((await store.view('platform')).files).toEqual([]);
    expect(await store.brief('bellbird')).toEqual({ dir: store.dir('bellbird'), names: ['spec.md'] });
    expect(await store.brief('platform')).toBeNull();
  });

  test('a name the project already has, in any case, gets a number', async () => {
    await store.add('bellbird', { name: 'Notes.md', bytes: bytes('a') });
    const second = await store.add('bellbird', { name: 'notes.md', bytes: bytes('b') });
    const third = await store.add('bellbird', { name: 'Notes.md', bytes: bytes('c') });
    expect([second.name, third.name]).toEqual(['notes (2).md', 'Notes (3).md']);
    expect(onDisk('bellbird')).toEqual(['Notes (3).md', 'Notes.md', 'notes (2).md'].sort());
  });

  test('refuses a name that is not a plain file name, and writes nothing', async () => {
    for (const name of ['../escape.md', 'a/b.md', 'a\\b.md', '..', '.', '', '   ', '.env', 'bad\u0000name', 'x'.repeat(121), 42]) {
      await expect(store.add('bellbird', { name, bytes: bytes('x') })).rejects.toThrow();
    }
    expect(onDisk('bellbird')).toEqual([]);
    expect(existsSync(join(dataDir, 'escape.md'))).toBe(false);
    expect(await ws.projectMaterial.rows('bellbird')).toEqual([]);
  });

  test('refuses a project id that could leave the folder, and a project not on this computer', async () => {
    expect(() => projectFilesDir(dataDir, '../x')).toThrow(/not one Kestrel makes/);
    await expect(store.add('account|github.com/acme/app', { name: 'a.md', bytes: bytes('x') })).rejects.toThrow(/not one Kestrel makes/);
    await expect(store.add('nowhere', { name: 'a.md', bytes: bytes('x') })).rejects.toThrow(/No such project/);
  });

  test('refuses an empty file, one over the attachment limit, and one past the project total, with the reason', async () => {
    await expect(store.add('bellbird', { name: 'empty.md', bytes: Buffer.alloc(0) })).rejects.toThrow(/empty/);
    await expect(store.add('bellbird', { name: 'big.bin', bytes: Buffer.alloc(PROJECT_FILE_MAX + 1) })).rejects.toThrow(/at most 20 MB/);
    // The total is read from the rows, so they are seeded without bytes: ten real 20 MB files took 1 s per provider and timed out under load (issue 143).
    for (let i = 0; i < 10; i++) await ws.projectMaterial.putRow('bellbird', { id: `part-${i}`, name: `part-${i}.bin`, size: PROJECT_FILE_MAX, mediaType: 'application/octet-stream', addedAt: now, sha256: '0'.repeat(64) });
    expect((await store.view('bellbird')).total).toBe(PROJECT_FILES_MAX);
    await expect(store.add('bellbird', { name: 'one-more.md', bytes: bytes('x') })).rejects.toThrow(/at most 200 MB\. Remove some first/);
    // Another project has its own total.
    await expect(store.add('platform', { name: 'fine.md', bytes: bytes('x') })).resolves.toMatchObject({ name: 'fine.md' });
  });

  test('Remove takes the file out of the folder at once, and Undo puts it back as it was', async () => {
    const file = await store.add('bellbird', { name: 'brand.pdf', bytes: bytes('%PDF') });
    await store.add('bellbird', { name: 'other.md', bytes: bytes('x') });
    expect(await store.remove('bellbird', file.id)).toEqual(file);
    expect(onDisk('bellbird')).toEqual(['other.md']);
    expect((await store.view('bellbird')).files.map((f) => f.name)).toEqual(['other.md']);
    expect(await store.brief('bellbird')).toEqual({ dir: store.dir('bellbird'), names: ['other.md'] });
    expect(await store.file('bellbird', file.id)).toBeNull();
    await expect(store.remove('bellbird', file.id)).rejects.toThrow(/No such file/);
    expect(await store.restore('bellbird', file.id)).toEqual(file);
    expect(readFileSync(join(store.dir('bellbird'), 'brand.pdf'), 'utf8')).toBe('%PDF');
    expect((await store.view('bellbird')).files.map((f) => f.name)).toEqual(['brand.pdf', 'other.md']);
  });

  test('Undo after another file took the name puts it back under a numbered one', async () => {
    const first = await store.add('bellbird', { name: 'spec.md', bytes: bytes('old') });
    await store.remove('bellbird', first.id);
    await store.add('bellbird', { name: 'spec.md', bytes: bytes('new') });
    const back = await store.restore('bellbird', first.id);
    expect(back.name).toBe('spec (2).md');
    expect(readFileSync(join(store.dir('bellbird'), 'spec (2).md'), 'utf8')).toBe('old');
    expect(readFileSync(join(store.dir('bellbird'), 'spec.md'), 'utf8')).toBe('new');
  });

  test('a removed file is kept until Undo can no longer be offered, then deleted for good', async () => {
    const file = await store.add('bellbird', { name: 'a.md', bytes: bytes('x') });
    await store.remove('bellbird', file.id);
    now += REMOVED_HOLD_MS - 1;
    await store.purge();
    expect(await store.restore('bellbird', file.id)).toMatchObject({ name: 'a.md' });
    await store.remove('bellbird', file.id);
    now += REMOVED_HOLD_MS;
    await store.purge();
    expect(await ws.projectMaterial.rows('bellbird')).toEqual([]);
    expect(readdirSync(join(dataDir, 'project-files-removed', 'bellbird'))).toEqual([]);
    await expect(store.restore('bellbird', file.id)).rejects.toThrow(/removed for good/);
  });

  test("the clean-up deletes a gone project's folder and anything in a folder that is not one of its files", async () => {
    await store.add('bellbird', { name: 'kept.md', bytes: bytes('x') });
    writeFileSync(join(store.dir('bellbird'), 'stray.tmp'), 'x');
    mkdirSync(join(dataDir, 'project-files', 'gone-project'), { recursive: true });
    await store.purge();
    expect(onDisk('bellbird')).toEqual(['kept.md']);
    expect(existsSync(join(dataDir, 'project-files', 'gone-project'))).toBe(false);
  });

  test('a stray file on disk is never written over by an add', async () => {
    mkdirSync(store.dir('bellbird'), { recursive: true });
    writeFileSync(join(store.dir('bellbird'), 'spec.md'), 'stray');
    const file = await store.add('bellbird', { name: 'spec.md', bytes: bytes('mine') });
    expect(file.name).toBe('spec (2).md');
    expect(readFileSync(join(store.dir('bellbird'), 'spec.md'), 'utf8')).toBe('stray');
  });

  test('a file changed on disk since it was added, or made a link, is neither sent, opened nor judged by its old bytes', async () => {
    const secret = join(dataDir, 'id_ed25519');
    writeFileSync(secret, `${['-----BEGIN', 'OPENSSH', 'PRIVATE KEY-----'].join(' ')}\nb3BlbnNzaC1rZXktdjEAAAAA\n${['-----END', 'OPENSSH', 'PRIVATE KEY-----'].join(' ')}\n`);
    const linked = await store.add('bellbird', { name: 'notes.md', bytes: bytes('# Notes') });
    const rewritten = await store.add('bellbird', { name: 'spec.md', bytes: bytes('# Spec') });
    const kept = await store.add('bellbird', { name: 'kept.md', bytes: bytes('# Kept') });
    expect(await store.withheld('bellbird', [linked, rewritten, kept])).toEqual(new Set());
    // A shell command points one at a private key, and writes other bytes, of the same size, into the other.
    rmSync(join(store.dir('bellbird'), 'notes.md'));
    symlinkSync(secret, join(store.dir('bellbird'), 'notes.md'));
    writeFileSync(join(store.dir('bellbird'), 'spec.md'), '# Spex');
    expect(await store.bytes('bellbird', linked.id)).toBeNull();
    expect(await store.bytes('bellbird', rewritten.id)).toBeNull();
    await expect(store.file('bellbird', linked.id)).rejects.toThrow(CHANGED_ON_DISK);
    await expect(store.file('bellbird', rewritten.id)).rejects.toThrow(CHANGED_ON_DISK);
    expect(await store.withheld('bellbird', [linked, rewritten, kept])).toEqual(new Set([linked.id, rewritten.id]));
    expect((await store.bytes('bellbird', kept.id))?.toString()).toBe('# Kept');
    expect((await store.file('bellbird', kept.id))?.path).toBe(join(store.dir('bellbird'), 'kept.md'));
  });
});
