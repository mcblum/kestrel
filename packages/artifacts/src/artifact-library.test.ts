// The Artifacts library's rows and filters (shared/artifact-library.ts).
import { describe, expect, it } from 'vitest';
import { artifactRowOf, filterChoices, keptForLine, libraryRows, NO_ARTIFACT_FILTERS, shortMaker, twinIds, TWIN_LINE, type ArtifactRow, type ArtifactScopeChoice } from './artifact-library.ts';
import { ARTIFACT_REMOVED_KEPT_MS, withField, type ArtifactRecord, type ArtifactVersion } from '@kestrel/agent-contract/artifacts';

const kestrel: ArtifactScopeChoice = { key: 'project:account|example.test/kestrel', kind: 'project', name: 'Kestrel', projectId: 'p1' };
const release: ArtifactScopeChoice = { key: 'factory:f1', kind: 'factory', name: 'Release engineering', factoryId: 'f1' };

const version = (id: string, at: number, by: ArtifactVersion['by'] = { kind: 'user' }, mediaType = 'text/markdown', size = 10): ArtifactVersion => ({ id, at, size, mediaType, sha256: 'x', chunks: 1, by });
const record = (id: string, name: string, versions: ArtifactVersion[], scope: ArtifactRecord['scope'] = { kind: 'project', project: 'account|example.test/kestrel' }): ArtifactRecord =>
  ({ v: 1, id, scope, createdAt: 1, fields: { name: [1, name] }, versions, dropped: [] });

const rowOf = (r: ArtifactRecord, scope = kestrel, extra: Partial<Parameters<typeof artifactRowOf>[1]> = {}) => artifactRowOf(r, { scope, placeLine: null, awaiting: null, twin: false, ...extra })!;

describe('a library row', () => {
  it('says the name, kind, size and current version, who made it and the one quiet line', () => {
    const r = record('a', 'reports/release.md', [version('v1', 1), version('v2', 2, { kind: 'session', session: 's', agent: 'codex', title: 'Check' }, 'text/markdown', 4096)]);
    expect(rowOf(r)).toMatchObject({ name: 'reports/release.md', kindLabel: 'Markdown', size: 4096, version: 2, by: 'Codex', madeBy: 'Codex', note: null, removedAt: null });
    expect(rowOf(r, kestrel, { placeLine: 'Not on this computer · Downloads when opened' }).note).toBe('Not on this computer · Downloads when opened');
    expect(rowOf(r, kestrel, { twin: true }).note).toBe(TWIN_LINE);
    expect(rowOf(r, kestrel, { awaiting: { version: 3, id: 'v3' } }).awaiting).toEqual({ version: 3, id: 'v3' });
    expect(shortMaker({ kind: 'run', run: 'r1', stage: 'verify', session: null, title: 'Release checks' })).toBe('Release checks · verify');
    expect(shortMaker({ kind: 'command', computer: 'node' })).toBe('kestrel artifacts');
  });

  it('lists a removed one under Removed with no line, and a purged one nowhere', () => {
    const r = withField(record('a', 'a.md', [version('v1', 1)]), 'removed', 500, 500);
    expect(rowOf(r, kestrel, { placeLine: 'x', awaiting: { version: 2, id: 'v2' } })).toMatchObject({ removedAt: 500, note: null, awaiting: null });
    expect(artifactRowOf({ ...r, dropped: ['v1'] }, { scope: kestrel, placeLine: null, awaiting: null, twin: false })).toBeNull();
    expect(keptForLine(0, ARTIFACT_REMOVED_KEPT_MS - 3 * 86_400_000)).toBe('Deleted in 3 days');
    expect(keptForLine(0, ARTIFACT_REMOVED_KEPT_MS)).toBe('Deleted within a day');
  });

  it('finds two artifacts that share a name in one scope', () => {
    expect([...twinIds([record('a', 'x.md', [version('v1', 1)]), record('b', 'X.md', [version('v2', 1)]), record('c', 'x.md', [version('v3', 1)], { kind: 'account' })])].sort()).toEqual(['a', 'b']);
  });
});

describe('the library lists and filters', () => {
  const rows: ArtifactRow[] = [
    rowOf(record('a', 'reports/weekly.md', [version('v1', 10)])),
    rowOf(record('b', 'smoke.sh', [version('v2', 30, { kind: 'session', session: 's', agent: 'claude', title: 't' }, 'text/x-shellscript')]), release),
    rowOf(withField(record('c', 'old.md', [version('v3', 20)]), 'removed', 99, 99)),
  ];
  it('splits All and Removed, newest first, and keeps an owner to its own', () => {
    expect(libraryRows(rows, 'all', NO_ARTIFACT_FILTERS).map((r) => r.id)).toEqual(['b', 'a']);
    expect(libraryRows(rows, 'removed', NO_ARTIFACT_FILTERS).map((r) => r.id)).toEqual(['c']);
    expect(libraryRows(rows, 'all', NO_ARTIFACT_FILTERS, { projectId: 'p1' }).map((r) => r.id)).toEqual(['a']);
    expect(libraryRows(rows, 'all', NO_ARTIFACT_FILTERS, { factoryId: 'f1' }).map((r) => r.id)).toEqual(['b']);
  });
  it('searches forgivingly and filters by scope, kind and who made it', () => {
    expect(libraryRows(rows, 'all', { ...NO_ARTIFACT_FILTERS, text: 'WEEK md' }).map((r) => r.id)).toEqual(['a']);
    expect(libraryRows(rows, 'all', { ...NO_ARTIFACT_FILTERS, scope: release.key }).map((r) => r.id)).toEqual(['b']);
    expect(libraryRows(rows, 'all', { ...NO_ARTIFACT_FILTERS, kind: 'Code' }).map((r) => r.id)).toEqual(['b']);
    expect(libraryRows(rows, 'all', { ...NO_ARTIFACT_FILTERS, by: 'You' }).map((r) => r.id)).toEqual(['a']);
    expect(filterChoices(rows)).toMatchObject({ kinds: ['Code', 'Markdown'], makers: ['You', 'Claude'] });
  });
  it('offers the scope of an owner with nothing but an empty folder', () => {
    const choices = filterChoices([rows[0]!], [{ path: 'Plans', scope: release }]);
    expect(choices.scopes.map((s) => s.key).sort()).toEqual([rows[0]!.scope.key, release.key].sort());
    expect(choices).toMatchObject({ kinds: ['Markdown'], makers: ['You'] });
  });
});
