// A project's settings from any computer of the account (projects/held-ops.ts): the computer asked finds the one that
// holds the project through the funnel and asks it; the one that holds it takes the change by any name the view lists
// the project under, by its tabs' own functions. Built on a real funnel and workspace, with a stand-in for the
// channel between computers.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HeldFunnel, NotAnswered } from '@kestrel/held';
import { removeAwayProject } from './away-routes.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectFileStore } from '../project-material/files.ts';
import { PHOTO_MAX_BASE64 } from '@kestrel/agent-contract/shared/connect-ops';
import { Workspace } from '../workspace.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { ProjectScriptsPrefs } from '../project-scripts/prefs.ts';
import { addFileHere, changeProjectHere, ownProjectOf, removeProjectHere, readProjectHere, projectHolder, registerProjectOps, type ProjectOpsDeps } from './held-ops.ts';

const MINI = { id: 'mini-1', name: 'Mac mini', kind: 'desktop' as const };

function holder(workspace: Workspace, keptOff: string[] = []): ProjectOpsDeps {
  return {
    workspace,
    scripts: new ProjectScriptsPrefs(),
    setupView: async (id) => ({ ...(await workspace.projectSetup(id)), servers: [] }),
    files: { remove: async () => { throw new Error('not used'); }, restore: async () => { throw new Error('not used'); }, view: async () => ({ files: [], total: 0, max: 0 }) } as never,
    me: () => 'mini-1',
    computers: () => [],
    keptOff: () => keptOff,
  };
}

describe('the computer that holds a project', () => {
  it('knows it by its own id and by the name a computer without it lists it under', async () => {
    const ws = new Workspace(memoryPersistence());
    await ws.addProject({ id: 'p1', name: 'Notes', path: '/work/notes', isGit: false });
    const deps = holder(ws);
    expect((await ownProjectOf(deps, 'p1'))?.id).toBe('p1');
    expect((await ownProjectOf(deps, 'machine|mini-1|p1'))?.id).toBe('p1');
    expect(await ownProjectOf(deps, 'machine|other|p1')).toBeNull();
    expect(await projectHolder(deps, 'machine|mini-1|p1')).toEqual({ here: true });
  });

  it('changes its folders, scripts and setup by the tabs’ own functions, and refuses what they refuse', async () => {
    const ws = new Workspace(memoryPersistence());
    const project = await ws.addProject({ id: 'p1', name: 'Notes', path: '/work/notes', isGit: false });
    const deps = holder(ws);
    const name = 'machine|mini-1|p1';
    const scripts = await changeProjectHere(deps, { projectId: name, change: 'scripts', value: { setup: 'make setup', archive: '' } });
    // Keyed by the name it was asked under, for the asker to lay over its own projects' scripts.
    expect(scripts).toEqual({ scripts: { [name]: { setup: 'make setup', archive: '' } } });
    expect(await readProjectHere(deps, { projectId: name, what: 'scripts' })).toEqual({ scripts: { [name]: { setup: 'make setup', archive: '' } } });
    expect(await readProjectHere(deps, { projectId: name, what: 'setup' })).toMatchObject({ servers: [] });
    await changeProjectHere(deps, { projectId: name, change: 'setup', value: { inherits: true } });
    const folderId = project.folders[0]!.id;
    await expect(changeProjectHere(deps, { projectId: name, change: 'folderRemove', value: { folderId: 'nope' } })).rejects.toThrow();
    await expect(changeProjectHere(deps, { projectId: name, change: 'folderOrder', value: { folders: 'x' } })).rejects.toThrow('folders must be');
    const ordered = await changeProjectHere(deps, { projectId: name, change: 'folderDefault', value: { folderId } });
    expect(ordered).toMatchObject({ id: 'p1' });
  });

  it('never reads or changes a project kept off Kestrel Connect for another computer, by any of its names', async () => {
    const ws = new Workspace(memoryPersistence());
    await ws.addProject({ id: 'p1', name: 'Secret', path: '/work/secret', isGit: false });
    const deps = holder(ws, ['p1']);
    const change = (projectId: string, from: string | null) => changeProjectHere(deps, { projectId, change: 'scripts', value: { setup: 'make', archive: '' } }, from);
    // Asked by another device: refused whether it names the project by this computer's own id or by its travelling name.
    for (const projectId of ['p1', 'machine|mini-1|p1']) {
      await expect(change(projectId, 'laptop-1')).rejects.toThrow('kept off Kestrel Connect');
      await expect(readProjectHere(deps, { projectId, what: 'setup' }, 'laptop-1')).rejects.toThrow('kept off Kestrel Connect');
      await expect(addFileHere(deps, { projectId, addId: 'a', name: 'x.md', data: 'eA==' }, 'laptop-1')).rejects.toThrow('kept off Kestrel Connect');
      await expect(removeProjectHere(deps, projectId, 'laptop-1')).rejects.toThrow('kept off Kestrel Connect');
    }
    // Asked on this computer, its own tab changes it as before.
    await expect(change('p1', null)).resolves.toBeTruthy();
    expect((await ws.state()).projects).toHaveLength(1);
  });

  it('refuses a kept-off project to another device through the real receive path, whichever name it sends', async () => {
    const ws = new Workspace(memoryPersistence());
    await ws.addProject({ id: 'p1', name: 'Secret', path: '/work/secret', isGit: false });
    const held = new HeldFunnel({ port: () => null });
    registerProjectOps(held, holder(ws, ['p1']));
    for (const projectId of ['p1', 'machine|mini-1|p1']) {
      await expect(held.receive('project.read', { projectId, what: 'scripts' }, 'laptop-1')).rejects.toThrow('kept off Kestrel Connect');
      await expect(held.receive('project.remove', { projectId }, 'laptop-1')).rejects.toThrow('kept off Kestrel Connect');
    }
    expect((await ws.state()).projects).toHaveLength(1);
  });
});

describe('a computer that only lists a project', () => {
  it('asks a computer that holds it, through the funnel, and answers what it said', async () => {
    const ws = new Workspace(memoryPersistence());
    await ws.accountProjects.apply({ projects: [{ record: 'rec-1', project: { id: 'p1', machine: MINI, name: 'Notes', repos: [], folders: [] } }], gone: [], members: [MINI.id], whole: true, mark: null });
    const id = 'machine|mini-1|p1';
    expect((await ws.view()).projects.some((p) => p.id === id && p.away)).toBe(true);
    const asked: { machine: string; op: string; args: unknown }[] = [];
    const held = new HeldFunnel({ port: () => ({ ask: async (machine, op, args) => (asked.push({ machine, op, args }), { ok: true, result: { scripts: {} } }) }) });
    registerProjectOps(held, { ...holder(ws), me: () => 'laptop-1', computers: () => [{ id: 'mini-1' }] });
    const value = { setup: 'make', archive: '' };
    expect(await held.perform('project.change', { projectId: id, change: 'scripts', value })).toEqual({ scripts: {} });
    expect(asked).toEqual([{ machine: 'mini-1', op: 'project.change', args: { projectId: id, change: 'scripts', value } }]);
  });

  it('refuses a change it is asked to carry out for a project it does not hold, and never passes it on', async () => {
    const ws = new Workspace(memoryPersistence());
    await ws.accountProjects.apply({ projects: [{ record: 'rec-1', project: { id: 'p1', machine: MINI, name: 'Notes', repos: [], folders: [] } }], gone: [], members: [MINI.id], whole: true, mark: null });
    const asked: string[] = [];
    const held = new HeldFunnel({ port: () => ({ ask: async (machine) => (asked.push(machine), { ok: true, result: null }) }) });
    registerProjectOps(held, { ...holder(ws), me: () => 'laptop-1', computers: () => [{ id: 'mini-1' }] });
    await expect(held.receive('project.change', { projectId: 'machine|mini-1|p1', change: 'scripts', value: { setup: '', archive: '' } })).rejects.toThrow('not on this computer');
    expect(asked).toEqual([]);
  });
});

describe('a file added to a project, here or from another computer', () => {
  const data = (text: string) => Buffer.from(text).toString('base64');
  let dataDir = '';
  beforeEach(() => void (dataDir = mkdtempSync(join(tmpdir(), 'kestrel-held-files-'))));
  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  /** The holder with its real file store; `restart` is the same data with a new store and handlers, as after a restart. */
  async function holderWithFiles() {
    const ws = new Workspace(memoryPersistence());
    await ws.addProject({ id: 'p1', name: 'Notes', path: '/work/notes', isGit: false });
    const deps = () => ({ ...holder(ws), files: new ProjectFileStore(dataDir, ws.projectMaterial) });
    return { ws, deps: deps(), restart: deps };
  }
  const names = async (ws: Workspace) => (await ws.projectMaterial.files('p1')).map((f) => f.name).sort();

  it('is added once under one add id, also when it is resent after the holder restarted', async () => {
    const { ws, deps, restart } = await holderWithFiles();
    const args = { projectId: 'machine|mini-1|p1', addId: 'add-1', name: 'spec.md', data: data('the spec') };
    const [first, again] = await Promise.all([addFileHere(deps, args, 'laptop-1'), addFileHere(deps, args, 'laptop-1')]);
    expect(again).toMatchObject({ file: (first as { file: unknown }).file });
    expect(await addFileHere(restart(), args, 'laptop-1')).toMatchObject({ file: (first as { file: unknown }).file });
    expect(await names(ws)).toEqual(['spec.md']);
  });

  it('makes a separate file for a fresh add id, even with the same name and bytes, as the local upload does', async () => {
    const { ws, deps } = await holderWithFiles();
    await addFileHere(deps, { projectId: 'p1', addId: 'add-1', name: 'spec.md', data: data('same') }, 'laptop-1');
    await addFileHere(deps, { projectId: 'p1', addId: 'add-2', name: 'spec.md', data: data('same') }, 'laptop-1');
    expect(await names(ws)).toEqual(['spec (2).md', 'spec.md']);
  });

  it('answers a replayed add that got a suffixed name with that file after a restart, never a third copy', async () => {
    const { ws, deps, restart } = await holderWithFiles();
    await addFileHere(deps, { projectId: 'p1', addId: 'first', name: 'spec.md', data: data('old') }, null);
    const args = { projectId: 'machine|mini-1|p1', addId: 'add-1', name: 'spec.md', data: data('new') };
    const made = (await addFileHere(deps, args, 'laptop-1')) as { file: { id: string; name: string } };
    expect(made.file.name).toBe('spec (2).md');
    expect(await addFileHere(restart(), args, 'laptop-1')).toMatchObject({ file: { id: made.file.id, name: 'spec (2).md' } });
    // The add a removal was undone for still finds its file.
    await deps.files.remove('p1', made.file.id);
    await deps.files.restore('p1', made.file.id);
    expect(await addFileHere(restart(), args, 'laptop-1')).toMatchObject({ file: { id: made.file.id } });
    expect(await names(ws)).toEqual(['spec (2).md', 'spec.md']);
  });

  it('keeps one asker’s add id apart from another’s', async () => {
    const { ws, deps } = await holderWithFiles();
    await addFileHere(deps, { projectId: 'p1', addId: 'add-1', name: 'a.md', data: data('a') }, 'laptop-1');
    await addFileHere(deps, { projectId: 'p1', addId: 'add-1', name: 'b.md', data: data('b') }, 'phone-1');
    expect(await names(ws)).toEqual(['a.md', 'b.md']);
  });

  it('is carried to the computer that holds it, and refused over one file’s size before anything is sent', async () => {
    const ws = new Workspace(memoryPersistence());
    await ws.accountProjects.apply({ projects: [{ record: 'rec-1', project: { id: 'p1', machine: MINI, name: 'Notes', repos: [], folders: [] } }], gone: [], members: [MINI.id], whole: true, mark: null });
    const asked: { machine: string; op: string }[] = [];
    const held = new HeldFunnel({ port: () => ({ ask: async (machine, op) => (asked.push({ machine, op }), { ok: true, result: { file: { id: 'f1' } } }) }) });
    registerProjectOps(held, { ...holder(ws), me: () => 'laptop-1', computers: () => [{ id: 'mini-1' }] });
    expect(await held.perform('project.fileAdd', { projectId: 'machine|mini-1|p1', addId: 'add-1', name: 'spec.md', data: data('the spec') })).toEqual({ file: { id: 'f1' } });
    expect(asked).toEqual([{ machine: 'mini-1', op: 'project.fileAdd' }]);
    const tooBig = 'A'.repeat(PHOTO_MAX_BASE64 + 4);
    await expect(held.perform('project.fileAdd', { projectId: 'machine|mini-1|p1', addId: 'add-2', name: 'big.bin', data: tooBig })).rejects.toThrow('at most 20 MB');
    expect(asked).toHaveLength(1);
  });
});

describe('a file of one computer’s copy of a project', () => {
  it('is removed on exactly that computer, named by its own id there, even when another computer is asked first for the project', async () => {
    const ws = new Workspace(memoryPersistence());
    const NODE = { id: 'node-1', name: 'Node', kind: 'desktop' as const };
    await ws.accountProjects.apply({ projects: [
      { record: 'rec-1', project: { id: 'p1', machine: MINI, name: 'Notes', repos: [], folders: [] } },
      { record: 'rec-2', project: { id: 'q9', machine: NODE, name: 'Notes', repos: [], folders: [] } },
    ], gone: [], members: [MINI.id, NODE.id], whole: true, mark: null });
    const asked: { machine: string; args: unknown }[] = [];
    const held = new HeldFunnel({ port: () => ({ ask: async (machine, _op, args) => (asked.push({ machine, args }), { ok: true, result: { file: { id: 'f7' } } }) }) });
    registerProjectOps(held, { ...holder(ws), me: () => 'laptop-1', computers: () => [{ id: 'mini-1' }, { id: 'node-1' }] });
    await held.perform('project.change', { projectId: 'machine|node-1|q9', change: 'fileRemove', value: { fileId: 'f7' } });
    expect(asked).toEqual([{ machine: 'node-1', args: { projectId: 'machine|node-1|q9', change: 'fileRemove', value: { fileId: 'f7' } } }]);
  });

  it('is refused by a computer that is not the one named', async () => {
    const ws = new Workspace(memoryPersistence());
    await ws.addProject({ id: 'p1', name: 'Notes', path: '/work/notes', isGit: false });
    const held = new HeldFunnel({ port: () => null });
    registerProjectOps(held, holder(ws));
    await expect(held.receive('project.change', { projectId: 'machine|node-1|p1', change: 'fileRemove', value: { fileId: 'f1' } }, 'laptop-1')).rejects.toThrow();
  });
});

describe('Remove on a project held on other computers', () => {
  it('removes it on the computer asked, by the name it is listed under, and takes what is tied to it', async () => {
    const ws = new Workspace(memoryPersistence());
    await ws.addProject({ id: 'p1', name: 'Notes', path: '/work/notes', isGit: false });
    const removed: string[] = [];
    expect(await removeProjectHere({ ...holder(ws), removed: (id) => void removed.push(id) }, 'machine|mini-1|p1')).toEqual({ removed: 'p1' });
    expect((await ws.state()).projects).toEqual([]);
    expect(removed).toEqual(['p1']);
    await expect(removeProjectHere(holder(ws), 'machine|mini-1|p1')).rejects.toThrow('not on this computer');
  });

  it('refuses one kept off Kestrel Connect when asked from another computer', async () => {
    const ws = new Workspace(memoryPersistence());
    await ws.addProject({ id: 'p1', name: 'Notes', path: '/work/notes', isGit: false });
    await expect(removeProjectHere(holder(ws, ['p1']), 'machine|mini-1|p1', 'laptop-1')).rejects.toThrow('kept off Kestrel Connect');
    expect((await ws.state()).projects).toHaveLength(1);
  });

  it('asks every computer that holds it, and names each that did not remove it, a late one as not known', async () => {
    const project = { name: 'Notes', elsewhere: { machines: [{ id: 'mini-1', name: 'Mac mini' }, { id: 'node-1', name: 'Node' }, { id: 'node-2', name: 'Spare' }] } } as never;
    const asked: string[] = [];
    const said = await removeAwayProject(project, async (m) => {
      asked.push(m);
      if (m === 'node-1') throw new NotAnswered('late', true);
      if (m === 'node-2') throw new Error('That project is not on this computer.');
    });
    expect(asked).toEqual(['mini-1', 'node-1', 'node-2']);
    expect(said).toBe('Removed on Mac mini. Node did not answer, so it may still have Notes; try Remove again. Spare: That project is not on this computer.');
    expect(await removeAwayProject(project, async () => undefined)).toBeNull();
  });
});

