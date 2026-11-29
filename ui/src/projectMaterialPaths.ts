// Which of the project-material entries a window holds a `project-material` push asks again (issue 92), apart
// from the store so it can be tested: the server says which project's instructions or files changed (null:
// another computer's copies of some project changed), and every entry of it held here is read again.
const MATERIAL_PATH = /^\/api\/projects\/([^/]+)\/(instructions|files)$/;

/** The held entries a `project-material` push asks again: one project's, or (null) every project's. */
export function materialPathsOf(paths: Iterable<string>, projectId: string | null): { path: string; kind: 'instructions' | 'files' }[] {
  const out: { path: string; kind: 'instructions' | 'files' }[] = [];
  for (const path of paths) {
    const m = MATERIAL_PATH.exec(path);
    if (!m) continue;
    if (projectId !== null && decodeURIComponent(m[1]!) !== projectId) continue;
    out.push({ path, kind: m[2] as 'instructions' | 'files' });
  }
  return out;
}

