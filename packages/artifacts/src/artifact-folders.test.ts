// The Artifacts library's folders and expiry line (packages/artifacts artifact-library.ts; Additions after
// approval, 2026-12-22): folders are the `/` prefixes of names, one tree whoever owns the files, and those made by hand.
import { describe, expect, it } from 'vitest';
import {
  artifactBaseName,
  artifactFolders,
  asArtifactFolderPlace,
  childFolders,
  expiryLine,
  isDirectlyIn,
  isWithin,
  nearestPlace,
  withArtifactRenamed,
  withFolderMade,
  withFolderRemoved,
  withFolderRenamed,
  type ArtifactLibrary,
  type ArtifactRow,
  type ArtifactScopeChoice,
} from './artifact-library.ts';

const ACCOUNT: ArtifactScopeChoice = { key: 'account', kind: 'account', name: 'Account' };
const RELEASE: ArtifactScopeChoice = { key: 'factory:f1', kind: 'factory', name: 'Release engineering', factoryId: 'f1' };
const WREN: ArtifactScopeChoice = { key: 'project:w', kind: 'project', name: 'Wren', projectId: 'w' };
const KESTREL: ArtifactScopeChoice = { key: 'project:k', kind: 'project', name: 'Kestrel', projectId: 'k' };

const row = (name: string, scope: ArtifactScopeChoice): ArtifactRow => ({
  id: `${scope.key}:${name}`, name, kind: 'markdown', kindLabel: 'Markdown', size: 1, version: 1, versionId: 'v', at: 0, createdAt: 1, by: 'You', madeBy: 'You',
  scope, runnable: false, awaiting: null, note: null, removedAt: null, expires: null,
});

const rows = [
  row('loose.md', ACCOUNT),
  row('Infrastructure/hosts.md', ACCOUNT),
  row('Reports/a.md', KESTREL),
  row('Reports/b.md', KESTREL),
  row('Findings/one.md', RELEASE),
  row('Findings/December/two.md', RELEASE),
  row('Findings/December/three.md', RELEASE),
  row('findings-notes.md', RELEASE),
  row('Reports/c.md', WREN),
];

describe('artifact folders', () => {
  it('is one tree of paths, whoever owns the files, with recursive counts', () => {
    const folders = artifactFolders(rows);
    expect(folders.map((f) => [f.path, f.depth, f.count])).toEqual([['Findings', 0, 3], ['Findings/December', 1, 2], ['Infrastructure', 0, 1], ['Reports', 0, 3]]);
    // Two owners' Reports are one folder.
    expect(folders.filter((f) => f.name === 'Reports')).toHaveLength(1);
  });

  it('shows the root its top folders and the loose files; a folder its subfolders and its own files', () => {
    expect(childFolders(rows, null).map((f) => f.key)).toEqual(['Findings', 'Infrastructure', 'Reports']);
    expect(rows.filter((r) => isDirectlyIn(r, null)).map((r) => r.name)).toEqual(['loose.md', 'findings-notes.md']);
    const findings = { path: 'Findings' };
    expect(childFolders(rows, findings).map((f) => f.path)).toEqual(['Findings/December']);
    expect(rows.filter((r) => isDirectlyIn(r, findings)).map((r) => r.name)).toEqual(['Findings/one.md']);
    expect(rows.filter((r) => isDirectlyIn(r, { path: 'Reports' })).map((r) => r.scope.name)).toEqual(['Kestrel', 'Kestrel', 'Wren']);
    // Search covers the folder and everything under it, and never a sibling that only shares the prefix's letters.
    expect(rows.filter((r) => isWithin(r, findings)).map((r) => r.name)).toEqual(['Findings/one.md', 'Findings/December/two.md', 'Findings/December/three.md']);
  });

  it('goes to the nearest folder that still has a file once the last one leaves, and reads a kept place safely', () => {
    const left = rows.filter((r) => !r.name.startsWith('Findings/December/'));
    expect(nearestPlace(left, { path: 'Findings/December' })).toEqual({ path: 'Findings' });
    expect(nearestPlace(left.filter((r) => !r.name.startsWith('Findings/')), { path: 'Findings/December' })).toBeNull();
    // A place kept before folders were one tree still carries its owner; the path alone is kept.
    expect(asArtifactFolderPlace({ scope: 'account', path: 'Infrastructure' })).toEqual({ path: 'Infrastructure' });
    expect(asArtifactFolderPlace({ path: '' })).toBeNull();
    expect(asArtifactFolderPlace('nonsense')).toBeNull();
    expect(artifactBaseName('Findings/December/Provider compatibility report for every provider.md')).toBe('Provider compatibility report for every provider.md');
  });
});

describe('folders made by hand', () => {
  const made = [{ path: 'Plans/2027', scope: ACCOUNT }, { path: 'Reports', scope: WREN }];
  const library: ArtifactLibrary = { artifacts: rows, scopes: [ACCOUNT, RELEASE, WREN, KESTREL], folders: made };
  const names = (l: ArtifactLibrary) => l.artifacts.map((r) => r.name);

  it('stand in the tree with nothing in them, count 0, and hold the place', () => {
    expect(artifactFolders(rows, made).filter((f) => /Plans|Reports/.test(f.path)).map((f) => [f.path, f.count])).toEqual([['Plans', 0], ['Plans/2027', 0], ['Reports', 3]]);
    expect(childFolders(rows, { path: 'Plans' }, made).map((f) => f.path)).toEqual(['Plans/2027']);
    expect(nearestPlace(rows, { path: 'Plans/2027/gone' }, made)).toEqual({ path: 'Plans/2027' });
    expect(nearestPlace(rows, { path: 'Plans' }, made)).toEqual({ path: 'Plans' });
    expect(nearestPlace(rows, { path: 'Plan' }, made)).toBeNull();
  });

  it('are renamed with the files, one owner’s or everyone’s, never a removed file, and twice is once', () => {
    const removed = { ...row('Reports/old.md', WREN), removedAt: 5 };
    const all = withFolderRenamed({ ...library, artifacts: [...rows, removed] }, 'Reports', 'Papers', null);
    expect(names(all).filter((n) => /Reports|Papers/.test(n))).toEqual(['Papers/a.md', 'Papers/b.md', 'Papers/c.md', 'Reports/old.md']);
    expect(all.folders).toEqual([made[0], { path: 'Papers', scope: WREN }]);
    expect(withFolderRenamed(all, 'Reports', 'Papers', null)).toEqual(all);
    expect(names(withFolderRenamed(library, 'Reports', 'Papers', KESTREL.key)).filter((n) => /Reports|Papers/.test(n))).toEqual(['Papers/a.md', 'Papers/b.md', 'Reports/c.md']);
  });

  it('are made once and removed with the empty folders under them', () => {
    const twice = withFolderMade(withFolderMade(library, { path: 'New', scope: ACCOUNT }), { path: 'New', scope: ACCOUNT });
    expect(twice.folders).toHaveLength(3);
    expect(withFolderRemoved(twice, 'Plans', null).folders!.map((f) => f.path)).toEqual(['Reports', 'New']);
    expect(withFolderRemoved(twice, 'Reports', ACCOUNT.key).folders).toHaveLength(3);
    expect(names(withArtifactRenamed(library, 'account:loose.md', 'tidy.md'))[0]).toBe('tidy.md');
  });
});

describe('the expiry line', () => {
  const now = Date.UTC(2026, 11, 22, 12, 0);
  it('says the time when it is close, bold, and only the date when it is not', () => {
    expect(expiryLine(Date.UTC(2026, 11, 22, 15, 0), now, 'UTC')).toEqual({ text: 'Expires today at 3:00 PM', soon: true });
    expect(expiryLine(Date.UTC(2026, 11, 23, 9, 0), now, 'UTC')).toEqual({ text: 'Expires tomorrow at 9:00 AM', soon: true });
    expect(expiryLine(Date.UTC(2027, 0, 31, 23, 59), now, 'UTC')).toEqual({ text: 'Expires Jan 31, 2027', soon: false });
    expect(expiryLine(now - 1, now, 'UTC')).toEqual({ text: 'Expired', soon: true });
  });
});
