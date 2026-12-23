// Where a found session goes (shared/import-place.ts): a project's folder or inside it, a worktree of
// that folder's repository, a repository that is no project yet, or no project.
import { describe, expect, it } from 'vitest';
import { placeOf, projectOfPlace, type FolderFacts } from './import-place.ts';

const repo = (path: string, repository = path, root = path): FolderFacts => ({ path, exists: true, root, repository });
const projects = [
  { id: 'shop', folders: [{ id: 'f-shop', path: '/code/shop' }] },
  { id: 'docs', folders: [{ id: 'f-site', path: '/code/site' }, { id: 'f-docs', path: '/code/site/docs' }] },
];
const facts = new Map<string, FolderFacts>([
  ['/code/shop', repo('/code/shop')],
  ['/code/site', repo('/code/site')],
  ['/code/site/docs', repo('/code/site/docs', '/code/site', '/code/site')],
]);
const factsOf = (path: string) => facts.get(path);

describe('where a found session goes', () => {
  it('goes to the project whose folder it is, or is inside, the deeper folder first', () => {
    expect(placeOf(repo('/code/shop'), projects, factsOf)).toEqual({ kind: 'project', projectId: 'shop', folderId: 'f-shop' });
    expect(placeOf(repo('/code/shop/server', '/code/shop', '/code/shop'), projects, factsOf)).toEqual({ kind: 'project', projectId: 'shop', folderId: 'f-shop' });
    expect(placeOf(repo('/code/site/docs/guide', '/code/site', '/code/site'), projects, factsOf)).toEqual({ kind: 'project', projectId: 'docs', folderId: 'f-docs' });
  });

  it('goes to the project of the repository it is a worktree of', () => {
    expect(placeOf(repo('/elsewhere/shop-feature', '/code/shop', '/elsewhere/shop-feature'), projects, factsOf)).toEqual({ kind: 'project', projectId: 'shop', folderId: 'f-shop' });
  });

  it('offers a repository that is no project yet, by its main checkout', () => {
    const place = placeOf(repo('/code/tools/wt', '/code/tools', '/code/tools/wt'), projects, factsOf);
    expect(place).toEqual({ kind: 'repository', path: '/code/tools' });
    expect(projectOfPlace(place)).toBeNull();
  });

  it('goes to no project with no folder, a folder that is gone, or one that is no repository', () => {
    expect(placeOf(null, projects, factsOf)).toEqual({ kind: 'none', why: 'no-folder' });
    expect(placeOf({ path: '/code/gone', exists: false, root: null, repository: null }, projects, factsOf)).toEqual({ kind: 'none', why: 'gone' });
    expect(placeOf({ path: '/notes', exists: true, root: null, repository: null }, projects, factsOf)).toEqual({ kind: 'none', why: 'not-a-repository' });
    // A plain folder inside a project's folder is that project's all the same.
    expect(placeOf({ path: '/code/shop/tmp', exists: true, root: null, repository: null }, projects, factsOf)).toEqual({ kind: 'project', projectId: 'shop', folderId: 'f-shop' });
  });

  it('does not take a folder whose name only starts like a project folder', () => {
    expect(placeOf({ path: '/code/shopping', exists: true, root: null, repository: null }, projects, factsOf)).toEqual({ kind: 'none', why: 'not-a-repository' });
  });
});
