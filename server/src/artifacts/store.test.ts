// The artifacts on one computer (artifacts/store.ts, artifacts/key.ts): sealed pieces, records through the facade.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { sqlitePersistence } from '../persistence/sqlite.ts';
import { PROTECTED_FILES } from '@kestrel/agent-contract/shared/protected-files';
import { ARTIFACT_CHUNK_BYTES, ARTIFACT_VERSION_MAX_BYTES, ARTIFACT_VERSIONS_KEPT, artifactName, currentVersion, isRemoved, keptVersions, versionNumber, withField, type ArtifactMaker } from '@kestrel/agent-contract/shared/artifacts';
import { artifactsKey } from './key.ts';
import { ArtifactStore } from './store.ts';

const by: ArtifactMaker = { kind: 'session', session: 's1', agent: 'codex', title: 'Check the release' };
const account = { kind: 'account' } as const;

function setup(vaultKey: Buffer | null = null, db = memoryPersistence()) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-artifacts-')));
  let clock = 1_000;
  const store = new ArtifactStore(db, dir, artifactsKey(dir, vaultKey), () => (clock += 10));
  return { dir, db, store };
}

/** Every file under the artifacts folder, read whole. */
function sealedFiles(dir: string): Buffer[] {
  const root = join(dir, 'artifacts');
  return readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => readFileSync(join(e.parentPath, e.name)));
}

describe.each([
  ['memory', () => memoryPersistence()],
  ['sqlite', () => sqlitePersistence(':memory:')],
])('the artifact store on %s', (_name, makeDb) => {
  it('keeps a file as a version and opens it again, never writing it in the clear', async () => {
    const { dir, store, db } = setup(null, makeDb());
    const text = Buffer.from('# Release checks\n\nAll 48 checks passed on the second run.\n');
    const saved = await store.save({ scope: account, name: 'reports/release.md', bytes: text, by, description: 'Release checks' });
    expect(saved).toMatchObject({ created: true, pending: false, version: { size: text.length, mediaType: 'text/markdown', chunks: 1 } });
    expect(await store.read(saved.record, saved.version)).toEqual(text);
    for (const file of sealedFiles(dir)) expect(file.includes(Buffer.from('48 checks'))).toBe(false);
    // The database holds the record and a wrapped key, never the bytes or the content key in the clear.
    const record = await db.getArtifact(saved.record.id);
    expect(JSON.stringify(record)).not.toContain('48 checks');
    expect(await db.artifactKey(saved.version.id)).toMatch(/^[A-Za-z0-9+/=]+$/);
    expect(statSync(join(dir, 'artifacts')).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, 'artifacts', saved.version.id, '0')).mode & 0o777).toBe(0o600);
  });

  it('renames, removes and restores by the user’s word, keeping names unique in a scope', async () => {
    const { store } = setup(null, makeDb());
    const a = await store.save({ scope: account, name: 'a.md', bytes: Buffer.from('a'), by });
    await store.save({ scope: account, name: 'b.md', bytes: Buffer.from('b'), by });
    await expect(store.rename(a.record.id, 'B.md')).rejects.toThrow(/already an artifact named/);
    await expect(store.rename(a.record.id, 'bad\\name.md')).rejects.toThrow(/backslash/);
    expect(artifactName(await store.rename(a.record.id, 'reports/a.md'))).toBe('reports/a.md');
    // Unchanged is no change: the record is the same object back.
    const same = await store.get(a.record.id);
    expect(await store.rename(a.record.id, 'reports/a.md')).toEqual(same);
    await store.remove(a.record.id);
    await expect(store.rename(a.record.id, 'c.md')).rejects.toThrow(/Restore it before renaming/);
    // Its name is free while it is removed; restoring then waits until that one is renamed.
    const twin = await store.save({ scope: account, name: 'reports/a.md', bytes: Buffer.from('twin'), by });
    expect(twin.created).toBe(true);
    await expect(store.restore(a.record.id)).rejects.toThrow(/Rename that one first/);
    await store.rename(twin.record.id, 'reports/a-2.md');
    const back = await store.restore(a.record.id);
    expect(isRemoved(back)).toBe(false);
    expect((await store.read(back, currentVersion(back)!)).toString()).toBe('a');
  });

  it('cuts a large version into 4 MiB pieces and refuses one past the bound', async () => {
    const { dir, store } = setup(null, makeDb());
    const bytes = randomBytes(ARTIFACT_CHUNK_BYTES * 2 + 5);
    const saved = await store.save({ scope: account, name: 'export.bin', bytes, by });
    expect(saved.version.chunks).toBe(3);
    expect(readdirSync(join(dir, 'artifacts', saved.version.id)).sort()).toEqual(['0', '1', '2']);
    expect((await store.read(saved.record, saved.version)).equals(bytes)).toBe(true);
    await expect(store.save({ scope: account, name: 'huge.bin', bytes: Buffer.alloc(ARTIFACT_VERSION_MAX_BYTES + 1), by })).rejects.toThrow(/at most 100 MB/);
  });

  it('adds the next version under the same name, numbered in time, and drops past the tenth', async () => {
    const { dir, store } = setup(null, makeDb());
    let last = await store.save({ scope: account, name: 'notes.txt', bytes: Buffer.from('v1'), by });
    for (let n = 2; n <= ARTIFACT_VERSIONS_KEPT + 2; n++) last = await store.save({ scope: account, name: 'NOTES.txt', bytes: Buffer.from(`v${n}`), by });
    expect(last.created).toBe(false);
    expect(artifactName(last.record)).toBe('notes.txt');
    expect(versionNumber(last.record, last.version.id)).toBe(ARTIFACT_VERSIONS_KEPT + 2);
    expect(keptVersions(last.record)).toHaveLength(ARTIFACT_VERSIONS_KEPT);
    expect(last.record.dropped).toHaveLength(2);
    for (const gone of last.record.dropped) expect(existsSync(join(dir, 'artifacts', gone))).toBe(false);
    expect((await store.list())).toHaveLength(1);
  });

  it('keeps a held artifact on the version in use when asked, and tells the change', async () => {
    const { store } = setup(null, makeDb());
    const changed: string[] = [];
    store.onChange((id) => changed.push(id));
    const first = await store.save({ scope: account, name: 'triage.sh', bytes: Buffer.from('#!/bin/sh\necho 1\n'), by: { kind: 'user' }, runnable: true });
    const second = await store.save({ scope: account, name: 'triage.sh', bytes: Buffer.from('#!/bin/sh\necho 2\n'), by, keepCurrent: true });
    expect(second.pending).toBe(true);
    expect(currentVersion(second.record)?.id).toBe(first.version.id);
    expect(changed).toEqual([first.record.id, first.record.id]);
  });

  it('refuses text with a key shape before anything is written', async () => {
    const { dir, store } = setup(null, makeDb());
    await expect(store.save({ scope: account, name: 'env.sh', bytes: Buffer.from(`export TOKEN=ghp_${'a1B2'.repeat(9)}\n`), by })).rejects.toThrow(/Kestrel Vault/);
    expect(existsSync(join(dir, 'artifacts'))).toBe(false);
    expect(await store.list()).toEqual([]);
  });

  it('keeps names apart per scope, and a removal is a tombstone', async () => {
    const { store } = setup(null, makeDb());
    const project = { kind: 'project', project: 'account|example.com/team/app' } as const;
    const a = await store.save({ scope: account, name: 'r.md', bytes: Buffer.from('a'), by });
    const b = await store.save({ scope: project, name: 'r.md', bytes: Buffer.from('b'), by });
    expect(a.record.id).not.toBe(b.record.id);
    const removed = await store.remove(a.record.id);
    expect(removed.fields.removed?.[1]).toEqual(expect.any(Number));
    expect(await store.named(account, 'r.md')).toBeNull();
    expect((await store.named(project, 'r.md'))?.id).toBe(b.record.id);
  });

  it('says a version cannot be opened when a piece is missing or changed', async () => {
    const { dir, store } = setup(null, makeDb());
    const saved = await store.save({ scope: account, name: 'r.md', bytes: Buffer.from('hello'), by });
    const piece = join(dir, 'artifacts', saved.version.id, '0');
    const sealed = readFileSync(piece);
    sealed[0] = sealed[0]! ^ 1;
    writeFileSync(piece, sealed);
    await expect(store.read(saved.record, saved.version)).rejects.toThrow(/cannot be opened on this computer/);
    await expect(store.read(withField(saved.record, 'name', 'r.md', 9), { ...saved.version, id: 'not-kept' })).rejects.toThrow(/cannot be opened/);
  });
});

describe('the artifacts key', () => {
  it('is sealed under the app key in the protected store and never made again over one it cannot open', async () => {
    const vaultKey = randomBytes(32);
    const { dir, store } = setup(vaultKey);
    const saved = await store.save({ scope: account, name: 'r.md', bytes: Buffer.from('x'), by });
    const keyFile = join(dir, PROTECTED_FILES.artifactsSealed);
    expect(statSync(keyFile).mode & 0o777).toBe(0o600);
    expect(existsSync(join(dir, PROTECTED_FILES.artifactsPlain))).toBe(false);
    // Another start with the same app key opens it; one with another key refuses rather than making a new one.
    expect(artifactsKey(dir, vaultKey).get()).toEqual(artifactsKey(dir, vaultKey).get());
    const before = readFileSync(keyFile);
    expect(() => artifactsKey(dir, randomBytes(32)).get()).toThrow(/cannot be opened on this computer/);
    expect(readFileSync(keyFile)).toEqual(before);
    expect(saved.version.size).toBe(1);
  });

  it('is a file only the user can read where there is no keystore', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-artifacts-key-')));
    const key = artifactsKey(dir, null);
    expect(key.storage).toBe('file');
    expect(key.get()).toHaveLength(32);
    expect(statSync(join(dir, PROTECTED_FILES.artifactsPlain)).mode & 0o777).toBe(0o600);
  });
});

describe('the 30-day purge on a computer with no account (step 6)', () => {
  it('deletes the bytes and keys of an artifact removed over 30 days ago and keeps its record as a tombstone', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-artifacts-')));
    let clock = 1_000;
    const store = new ArtifactStore(memoryPersistence(), dir, artifactsKey(dir, null), () => clock);
    const gone = await store.save({ scope: account, name: 'old.md', bytes: Buffer.from('# Old\n'), by });
    const kept = await store.save({ scope: account, name: 'new.md', bytes: Buffer.from('# New\n'), by });
    // A public link survives the removal (a restore brings it back) and goes with the purge.
    await store.setLink(gone.record.id, { id: 'L'.repeat(22), key: 'k'.repeat(43), until: null });
    expect(store.linkOf((await store.get(gone.record.id))!)!.key).toBe('k'.repeat(43));
    clock = 2_000;
    await store.remove(gone.record.id);
    expect(store.linkOf((await store.get(gone.record.id))!)).not.toBeNull();
    clock = 2_000 + 30 * 24 * 3600_000 - 1;
    expect(await store.purgeExpired()).toBe(0);
    clock = 2_000 + 30 * 24 * 3600_000;
    expect(await store.purgeExpired()).toBe(1);
    const record = (await store.get(gone.record.id))!;
    expect(keptVersions(record)).toEqual([]);
    expect(record.dropped).toEqual([gone.version.id]);
    expect(store.linkOf(record)).toBeNull();
    expect(store.hasBytes(gone.version)).toBe(false);
    await expect(store.contentKey(record, gone.version)).rejects.toThrow();
    expect(store.hasBytes(kept.version)).toBe(true);
    // Once purged there is nothing left to purge.
    expect(await store.purgeExpired()).toBe(0);
  });
});
