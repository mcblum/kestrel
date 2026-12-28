// The Artifacts library's rows and filters (shared/artifact-library.ts).
import { describe, expect, it } from 'vitest';
import { artifactRowOf, artifactSortFrom, artifactSorts, asArtifactFilters, fileTypeChoices, fileTypeLabel, filterChoices, keptForLine, libraryRows, NO_ARTIFACT_FILTERS, shortMaker, twinIds, TWIN_LINE, type ArtifactRow, type ArtifactScopeChoice } from './artifact-library.ts';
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
    expect(libraryRows(rows, 'all', { ...NO_ARTIFACT_FILTERS, type: 'Shell' }).map((r) => r.id)).toEqual(['b']);
    expect(libraryRows(rows, 'all', { ...NO_ARTIFACT_FILTERS, text: 'code' }).map((r) => r.id)).toEqual(['b']);
    expect(libraryRows(rows, 'all', { ...NO_ARTIFACT_FILTERS, by: 'You' }).map((r) => r.id)).toEqual(['a']);
    expect(filterChoices(rows)).toMatchObject({ types: ['Markdown', 'Shell'], makers: ['You', 'Claude'] });
  });
  it('tells file types apart by the ending where a kind holds many', () => {
    expect(['a.json', 'b/c.yml', 'd.yaml', 'e.tsx'].map((name) => fileTypeLabel(name, 'code'))).toEqual(['JSON', 'YAML', 'YAML', 'TypeScript']);
    expect(['a.csv', 'a.txt', 'README', 'run.2026-12-01', 'a.constructor'].map((name) => fileTypeLabel(name, 'text'))).toEqual(['CSV', 'Text', 'Text', 'Text', 'Text']);
    expect([fileTypeLabel('a.zip', 'file'), fileTypeLabel('a.png', 'image'), fileTypeLabel('v1.0/LICENSE', 'text')]).toEqual(['ZIP', 'Picture', 'Text']);
  });
  it('reads a kind chosen before file types were told apart as all it held, apart from a type of the same name', () => {
    const typed = (name: string, mediaType: string) => rowOf(record(name, name, [version(`v-${name}`, 1, undefined, mediaType)]));
    const files = [typed('a.txt', 'text/plain'), typed('b.csv', 'text/csv'), typed('c.log', 'text/plain'), typed('d.zip', 'application/zip'), typed('e', 'application/octet-stream'), typed('f.json', 'application/json'), typed('g.md', 'text/markdown')];
    const found = (saved: object) => libraryRows(files, 'all', asArtifactFilters(saved), undefined, artifactSortFrom('all', 'name-asc').sort).map((r) => r.id);
    expect(found({ kind: 'Text' })).toEqual(['a.txt', 'b.csv', 'c.log']);
    expect(found({ type: 'Text' })).toEqual(['a.txt']);
    expect(found({ kind: 'File' })).toEqual(['d.zip', 'e']);
    expect(found({ type: 'File' })).toEqual(['e']);
    expect(found({ kind: 'Code' })).toEqual(['f.json']);
    expect(found({ kind: 'Markdown' })).toEqual(['g.md']);
    // Kept again it is still the whole kind, and the menu names it only while it is chosen.
    const old = asArtifactFilters({ kind: 'Text' });
    expect(asArtifactFilters(JSON.parse(JSON.stringify(old)))).toEqual(old);
    expect(fileTypeChoices(['CSV', 'Text'], old.type).map((c) => c.label)).toEqual(['All text', 'CSV', 'Text']);
    expect(fileTypeChoices(['CSV', 'Text'], 'Text').map((c) => c.label)).toEqual(['CSV', 'Text']);
  });
  it('orders by when a file was updated or created, its name or its size, either way', () => {
    const made = (id: string, name: string, createdAt: number, at: number, size: number) => rowOf({ ...record(id, name, [version(`v-${id}`, at, undefined, undefined, size)]), createdAt });
    const files = [made('a', 'z/file 10.md', 1, 50, 5), made('b', 'file 2.md', 3, 40, 9), made('c', 'Alpha.md', 2, 40, 7)];
    const order = (kept: string) => libraryRows(files, 'all', NO_ARTIFACT_FILTERS, undefined, artifactSortFrom('all', kept).sort).map((r) => r.id).join('');
    expect(Object.fromEntries(artifactSorts('all').map(({ value }) => [value, order(value)]))).toEqual({
      'updated-desc': 'acb', 'updated-asc': 'cba', 'created-desc': 'bca', 'created-asc': 'acb', 'name-asc': 'cba', 'name-desc': 'abc', 'size-desc': 'bca', 'size-asc': 'acb',
    });
  });
  it('falls back to the list\'s own order, and offers when removed only under Removed', () => {
    expect(artifactSortFrom('all', '').value).toBe('updated-desc');
    expect(artifactSortFrom('all', 'removed-asc').value).toBe('updated-desc');
    expect(artifactSortFrom('removed', '').value).toBe('removed-desc');
    expect(artifactSortFrom('removed', 'removed-asc').value).toBe('removed-asc');
  });
  it('offers the scope of an owner with nothing but an empty folder', () => {
    const choices = filterChoices([rows[0]!], [{ path: 'Plans', scope: release }]);
    expect(choices.scopes.map((s) => s.key).sort()).toEqual([rows[0]!.scope.key, release.key].sort());
    expect(choices).toMatchObject({ types: ['Markdown'], makers: ['You'] });
  });
});
