import { describe, expect, it } from 'vitest';
import { ARTIFACT_SYNC_WORDS, ARTIFACTS_HELD_MAX_BYTES, artifactPlaceLine, artifactsStorageLines, artifactsStorageRows, asHeldArtifact, asHeldArtifactState, heldBytes, keptOffWords, pieceSizes } from './artifact-manifest.ts';
import type { ArtifactRecord } from '@kestrel/agent-contract/shared/artifacts';

const key = Buffer.alloc(32, 7).toString('base64');
const version = (id: string, at: number, chunks = 1) => ({ id, at, size: 10, mediaType: 'text/plain', sha256: 'x', chunks, by: { kind: 'user' as const } });
const record = (versions: ReturnType<typeof version>[], dropped: string[] = []): ArtifactRecord => ({ v: 1, id: 'a1', scope: { kind: 'account' }, createdAt: 1, fields: { name: [1, 'notes.txt'] }, versions, dropped });

describe('the held artifact record', () => {
  it('keeps a version only with a whole manifest, and a dropped one without, so numbers mean the same everywhere', () => {
    const held = asHeldArtifact({
      v: 1,
      record: record([version('old', 1), version('v2', 2, 2), version('v3', 3)], ['old']),
      manifests: { v2: { key, objects: [{ id: 'objectid-1', bytes: 26 }, { id: 'objectid-2', bytes: 26 }] }, v3: { key, objects: [] } },
    })!;
    expect(held.record.versions.map((v) => v.id)).toEqual(['old', 'v2']);
    expect(Object.keys(held.manifests)).toEqual(['v2']);
    expect(asHeldArtifact({ v: 1, record: { nope: true }, manifests: {} })).toBeNull();
    expect(asHeldArtifact({ v: 1, record: record([version('v', 1)]), manifests: { v: { key: 'short', objects: [{ id: 'objectid-1', bytes: 26 }] } } })!.record.versions).toEqual([]);
  });

  it('counts sealed sizes and what is held by kept versions only', () => {
    expect(pieceSizes(10, 1, 4)).toEqual([4 + 16]);
    expect(pieceSizes(9, 3, 4)).toEqual([20, 20, 17]);
    expect(pieceSizes(0, 1, 4)).toEqual([16]);
    const r = record([version('old', 1), version('new', 2)], ['old']);
    expect(heldBytes([{ record: r, objects: { old: [{ bytes: 100 }], new: [{ bytes: 30 }, { bytes: 20 }] } }])).toBe(50);
  });

  it('reads a stored sync state back, and a missing or broken one as owed', () => {
    expect(asHeldArtifactState(null)).toEqual({ pending: true, remote: null, reason: null, objects: {}, sent: {}, orphans: [] });
    expect(asHeldArtifactState('{bad')).toMatchObject({ pending: true });
    expect(asHeldArtifactState(JSON.stringify({ pending: false, remote: 3, objects: { v: [{ id: 'o', bytes: 2 }, { nope: 1 }] }, sent: { w: 1 }, orphans: ['x', 2] }))).toEqual({ pending: false, remote: 3, reason: null, objects: { v: [{ id: 'o', bytes: 2 }] }, sent: { w: 1 }, orphans: ['x'] });
  });
});

describe('the words', () => {
  it("says one quiet line, kept off first, and nothing with no account or when all is well", () => {
    const base = { account: true, keptOff: null, notSynced: null, currentHere: true };
    expect(artifactPlaceLine(base)).toBeNull();
    expect(artifactPlaceLine({ ...base, currentHere: false })).toBe('Not on this computer · Downloads when opened');
    expect(artifactPlaceLine({ ...base, notSynced: ARTIFACT_SYNC_WORDS.full, currentHere: false })).toBe('Not synced · Kestrel Connect is full');
    expect(artifactPlaceLine({ ...base, keptOff: keptOffWords({ kind: 'project', project: 'p' }), notSynced: 'x' })).toBe('Only here · Project kept off Kestrel Connect');
    expect(artifactPlaceLine({ ...base, account: false, currentHere: false })).toBeNull();
    for (const line of [ARTIFACT_SYNC_WORDS.full, ARTIFACT_SYNC_WORDS.budget, keptOffWords({ kind: 'factory', factory: 'f' }), keptOffWords({ kind: 'account' })]) {
      expect(line).not.toMatch(/seal|encrypt|key|chunk/i);
    }
  });

  it("words Storage's lines", () => {
    expect(artifactsStorageLines({ here: { bytes: 2048, versions: 2 }, held: { bytes: 1024, limit: ARTIFACTS_HELD_MAX_BYTES }, notSynced: { count: 1, reason: ARTIFACT_SYNC_WORDS.full }, keptOff: 2, read: true })).toEqual([
      'On this computer: 2 KB (2 versions).',
      'On Kestrel Connect: 1 KB of 1 GB.',
      '1 artifact is not synced: Kestrel Connect is full. It is kept here and sent when there is room.',
      "2 artifacts stay only on this computer, kept off Kestrel Connect, and cannot be fetched again if this computer's files are lost.",
    ]);
    expect(artifactsStorageLines({ here: { bytes: 0, versions: 0 }, held: { bytes: 0, limit: 1 }, notSynced: { count: 0, reason: null }, keptOff: 0, read: false })[1]).toBe(`On Kestrel Connect: ${ARTIFACT_SYNC_WORDS.notRead}`);
    expect(artifactsStorageLines({ here: { bytes: 0, versions: 1 }, held: null, notSynced: { count: 0, reason: null }, keptOff: 0, read: true })).toEqual(['On this computer: 0 B (1 version).']);
  });
});

describe('artifactsStorageRows', () => {
  it('gives the local copies and Kestrel Connect as rows, and the rest as notes', () => {
    const view = { here: { bytes: 2048, versions: 2 }, held: { bytes: 1024, limit: ARTIFACTS_HELD_MAX_BYTES }, notSynced: { count: 1, reason: ARTIFACT_SYNC_WORDS.full }, keptOff: 2, read: true };
    const { rows, notes } = artifactsStorageRows(view);
    expect(rows.map((r) => r.label)).toEqual(['Local copies', 'Kestrel Connect']);
    expect(rows[0]).toMatchObject({ detail: '2 versions', size: '2 KB' });
    expect(rows[1]?.detail).toMatch(/ limit$/);
    expect(notes).toEqual(artifactsStorageLines(view).slice(2));
  });
  it('says Kestrel Connect was not read, and leaves it out when nothing is held', () => {
    expect(artifactsStorageRows({ here: { bytes: 0, versions: 1 }, held: { bytes: 0, limit: 1 }, notSynced: { count: 0, reason: null }, keptOff: 0, read: false }).rows[1]).toEqual({ label: 'Kestrel Connect', detail: ARTIFACT_SYNC_WORDS.notRead, size: '' });
    expect(artifactsStorageRows({ here: { bytes: 0, versions: 1 }, held: null, notSynced: { count: 0, reason: null }, keptOff: 0, read: true })).toEqual({ rows: [{ label: 'Local copies', detail: '1 version', size: '0 B' }], notes: [] });
  });
});
