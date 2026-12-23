// The artifact record, its bounds and its refusals (shared/artifacts.ts).
import { describe, expect, it } from 'vitest';
import {
  ARTIFACT_FOLDERS_MAX,
  ARTIFACT_NAME_MAX,
  ARTIFACT_VERSIONS_KEPT,
  artifactFolderNameProblem,
  artifactFolderProblem,
  artifactKeyProblem,
  artifactKind,
  artifactMediaType,
  artifactName,
  artifactNameKey,
  artifactNameProblem,
  asArtifactRecord,
  currentVersion,
  findVersion,
  isHeld,
  keptVersions,
  mergeArtifacts,
  receiptLine,
  scopeKey,
  scopeOfKey,
  versionNumber,
  versionsToDrop,
  withField,
  type ArtifactRecord,
  type ArtifactVersion,
} from './artifacts.ts';

const version = (id: string, at: number): ArtifactVersion => ({ id, at, size: 1, mediaType: 'text/plain', sha256: 'h', chunks: 1, by: { kind: 'user' } });
const record = (versions: ArtifactVersion[], fields: ArtifactRecord['fields'] = { name: [1, 'notes.txt'] }): ArtifactRecord => ({ v: 1, id: 'a1', scope: { kind: 'account' }, createdAt: 1, fields, versions, dropped: [] });

describe('artifact names', () => {
  it('takes a file name under a few short folders', () => {
    expect(artifactNameProblem('reports/week-51.md')).toBeNull();
    expect(artifactNameProblem('triage.sh')).toBeNull();
  });

  it('holds each part to the project files rule and says why', () => {
    expect(artifactNameProblem('')).toMatch(/needs a name/);
    expect(artifactNameProblem('reports//x.md')).toMatch(/empty folder/);
    expect(artifactNameProblem('/x.md')).toMatch(/empty folder/);
    expect(artifactNameProblem('a\\b.md')).toMatch(/backslash/);
    expect(artifactNameProblem('../x.md')).toMatch(/not a file name/);
    expect(artifactNameProblem('reports/.hidden')).toMatch(/starts with a dot/);
    expect(artifactNameProblem('a:b.md')).toMatch(/colon/);
    expect(artifactNameProblem('con.txt')).toMatch(/Windows keeps/);
    expect(artifactNameProblem(`${'a/'.repeat(ARTIFACT_FOLDERS_MAX + 1)}x.md`)).toMatch(/at most 3/);
    expect(artifactNameProblem('x'.repeat(ARTIFACT_NAME_MAX + 1))).toMatch(/at most 200/);
  });

  it('tells names apart without regard to case', () => {
    expect(artifactNameKey('Reports/Week.MD')).toBe(artifactNameKey('reports/week.md'));
  });
});

describe('versions', () => {
  it('orders by time and numbers every version ever made, so a number never moves', () => {
    const r = { ...record([version('c', 30), version('a', 10), version('b', 20)]), dropped: ['a'] };
    expect(keptVersions(r).map((v) => v.id)).toEqual(['b', 'c']);
    expect(versionNumber(r, 'c')).toBe(3);
    expect(findVersion(r, 2)?.id).toBe('b');
    expect(findVersion(r, '1')).toBeNull();
    expect(findVersion(r, 'c')?.id).toBe('c');
  });

  it('is current at the newest unless one was chosen', () => {
    const r = record([version('a', 1), version('b', 2)]);
    expect(currentVersion(r)?.id).toBe('b');
    expect(currentVersion(withField(r, 'current', 'a', 5))?.id).toBe('a');
    expect(findVersion(withField(r, 'current', 'a', 5), undefined)?.id).toBe('a');
  });

  it('drops the oldest past the tenth, never the current one', () => {
    const many = Array.from({ length: ARTIFACT_VERSIONS_KEPT + 2 }, (_, i) => version(`v${String(i).padStart(2, '0')}`, i + 1));
    expect(versionsToDrop(record(many))).toEqual(['v00', 'v01']);
    expect(versionsToDrop(withField(record(many), 'current', 'v00', 99))).toEqual(['v01', 'v02']);
  });
});

describe('merging two copies of one artifact', () => {
  it('joins versions and tombstones and takes the later write of each field', () => {
    const left = { ...record([version('a', 1), version('b', 2)], { name: [1, 'a.md'], description: [5, 'left'] }), dropped: ['x'] };
    const right = { ...record([version('a', 1), version('c', 3)], { name: [9, 'b.md'], description: [2, 'right'] }), dropped: ['y'] };
    const merged = mergeArtifacts(left, right);
    expect(merged.versions.map((v) => v.id).sort()).toEqual(['a', 'b', 'c']);
    expect(merged.dropped).toEqual(['x', 'y']);
    expect(artifactName(merged)).toBe('b.md');
    expect(merged.fields.description?.[1]).toBe('left');
    expect(mergeArtifacts(right, left)).toEqual(merged);
  });

  it('reads a stored record back only when it has the shape', () => {
    expect(asArtifactRecord(record([version('a', 1)]))).toMatchObject({ id: 'a1' });
    expect(asArtifactRecord({ v: 1, id: 'x' })).toBeNull();
    expect(asArtifactRecord({ ...record([]), scope: { kind: 'project' } })).toBeNull();
  });
});

describe('kinds and keys', () => {
  it('names the kind from the name, and from the bytes when the name says nothing', () => {
    expect(artifactKind('r.md', artifactMediaType('r.md', Buffer.from('# x')))).toBe('markdown');
    expect(artifactKind('d.pdf', artifactMediaType('d.pdf', Buffer.from('%PDF')))).toBe('pdf');
    expect(artifactKind('p.png', artifactMediaType('p.png', Buffer.from([0x89])))).toBe('image');
    expect(artifactKind('s.svg', artifactMediaType('s.svg', Buffer.from('<svg/>')))).toBe('svg');
    expect(artifactKind('page.html', artifactMediaType('page.html', Buffer.from('<p>')))).toBe('html');
    expect(artifactKind('triage.sh', artifactMediaType('triage.sh', Buffer.from('#!/bin/sh')))).toBe('code');
    expect(artifactMediaType('README', Buffer.from('plain words'))).toBe('text/plain');
    expect(artifactMediaType('blob', Buffer.from([0, 1, 2]))).toBe('application/octet-stream');
  });

  it('refuses text with a key shape, pointing to Vault, and reads no picture', () => {
    const token = `ghp_${'a1B2'.repeat(9)}`;
    expect(artifactKeyProblem('code', Buffer.from(`TOKEN=${token}`))).toMatch(/GitHub token.*Kestrel Vault/);
    expect(artifactKeyProblem('markdown', Buffer.from('Set `TOKEN` to your-token-here.'))).toBeNull();
    expect(artifactKeyProblem('image', Buffer.from(token))).toBeNull();
  });

  it('holds what may be run, and words the receipt both ways', () => {
    expect(isHeld(withField(record([]), 'runnable', true, 2))).toBe(true);
    expect(isHeld(record([]))).toBe(false);
    expect(receiptLine({ name: 'r.md', version: 3 })).toBe('Updated r.md to version 3');
    expect(receiptLine({ name: 's.sh', version: 3, pending: true })).toMatch(/version in use is unchanged/);
  });
});

describe('folders', () => {
  it('reads a scope back from its key', () => {
    for (const scope of [{ kind: 'account' }, { kind: 'project', project: 'account|example.test/a:b' }, { kind: 'factory', factory: 'f1' }] as const) expect(scopeOfKey(scopeKey(scope))).toEqual(scope);
    for (const key of ['', 'project:', 'factory:', 'other:x']) expect(scopeOfKey(key)).toBeNull();
  });

  it('refuses a folder no file could be named in, saying why', () => {
    expect(artifactFolderProblem('Reports/2026/Q4')).toBeNull();
    expect(artifactFolderProblem('a/b/c/d')).toMatch(/at most 3 deep/);
    expect(artifactFolderProblem('a//b')).toMatch(/needs a name/);
    expect(artifactFolderProblem('..')).toMatch(/folder name/);
    // The longest folder still takes a file with a one-letter name.
    const parts = (n: number) => `${'x'.repeat(90)}/${'y'.repeat(n - 91)}`;
    const longest = parts(ARTIFACT_NAME_MAX - 2);
    expect(artifactFolderProblem(longest)).toBeNull();
    expect(artifactNameProblem(`${longest}/a`)).toBeNull();
    expect(artifactFolderProblem(parts(ARTIFACT_NAME_MAX - 1))).toMatch(/still has room/);
    expect(artifactFolderNameProblem('a/b')).toMatch(/slash/);
    expect(artifactFolderNameProblem('December')).toBeNull();
  });
});
