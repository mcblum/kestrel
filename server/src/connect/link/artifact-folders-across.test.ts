// Folders made by hand in the Artifacts library, on two computers of one account (artifact-folders-sync.ts;
// kestrel-artifacts.md section 21), made and changed through each one's own HTTP routes.
import { afterEach, describe, expect, it } from 'vitest';
import type { ArtifactLibrary } from '@kestrel/artifacts';
import { until } from '../../test-agent.ts';
import { makeRepo } from '../../test-repo.ts';
import { createProject } from '../../project-store.ts';
import { memoryPersistence } from '../../persistence/memory.ts';
import { account, closeDesks, joinDesk, laptopWindow } from './two-desks.ts';

afterEach(closeDesks);

type Window = Awaited<ReturnType<typeof laptopWindow>>;
const library = async (window: Window) => (await window.get('/api/artifacts')) as ArtifactLibrary;
const bookOf = async (desk: { runtime: { artifacts: { folders: { book(): Promise<unknown> } } } }) => JSON.stringify(await desk.runtime.artifacts.folders.book());
const folders = async (window: Window) => ((await library(window)).folders ?? []).map((f) => f.path).sort();

describe('artifact folders across computers', () => {
  it('a folder made on one is on the other, with a rename of its files and its removal', async () => {
    const a = await account({}, { artifacts: true });
    const laptop = await laptopWindow(a.laptop, true);
    const mini = await laptopWindow(a.mini, true);
    expect((await laptop.post('/api/artifacts/folders', { path: 'Plans', scope: 'account' })).status).toBe(201);
    await until(async () => (await folders(mini)).includes('Plans'), 'the Mac mini shows the empty folder');
    expect((await mini.post('/api/artifacts/folders', { path: 'Plans/2027', scope: 'account' })).status).toBe(201);
    await a.mini.runtime.artifacts.save({ scope: { kind: 'account' }, name: 'Plans/2027/goals.md', bytes: Buffer.from('# Goals'), by: { kind: 'user' } });
    await until(async () => (await library(laptop)).artifacts.some((r) => r.name === 'Plans/2027/goals.md') && (await folders(laptop)).includes('Plans/2027'), 'the laptop has the file and its folder');
    // Renamed on the computer that did not make the file.
    expect(await laptop.post('/api/artifacts/folders/rename', { path: 'Plans', name: 'Roadmap' })).toEqual({ status: 200, body: { path: 'Roadmap', files: 1 } });
    await until(async () => (await library(mini)).artifacts.some((r) => r.name === 'Roadmap/2027/goals.md') && (await folders(mini)).join() === 'Roadmap,Roadmap/2027', 'the Mac mini has the new names');
    await laptop.post('/api/artifacts/folders', { path: 'Spare', scope: 'account' });
    await until(async () => (await folders(mini)).includes('Spare'), 'the Mac mini shows Spare');
    expect((await mini.post('/api/artifacts/folders/remove', { path: 'Spare' })).status).toBe(200);
    await until(async () => !(await folders(laptop)).includes('Spare'), 'it is gone from the laptop');
    // Four debounced round trips between the computers.
  }, 20_000);

  it('a kept-off project’s folder stays on its computer, its name in no record, until it is shared', async () => {
    const a = await account({}, { artifacts: true });
    const laptop = await laptopWindow(a.laptop, true);
    const mini = await laptopWindow(a.mini, true);
    const secret = await createProject(a.laptop.workspace, { name: 'Secret', folders: [makeRepo()] });
    await a.laptop.desk.setHeld({ keptOff: [secret.id] });
    const scope = (await library(laptop)).scopes.find((s) => s.projectId === secret.id)!;
    expect((await laptop.post('/api/artifacts/folders', { path: 'Hidden plans', scope: scope.key, owner: scope.key })).status).toBe(201);
    await laptop.post('/api/artifacts/folders', { path: 'Open', scope: 'account' });
    await until(async () => (await folders(mini)).includes('Open'), 'the shared folder arrives');
    expect(await folders(mini)).toEqual(['Open']);
    expect(await a.mini.runtime.artifacts.folders.book()).not.toEqual({});
    expect(JSON.stringify(await a.mini.runtime.artifacts.folders.book())).not.toContain('Hidden');
    await a.laptop.desk.setHeld({ keptOff: [] });
    await until(async () => JSON.stringify(await a.mini.runtime.artifacts.folders.book()).includes('Hidden plans'), 'it goes once the project is shared');
  });

  it('a project kept off later takes its folder names back from every computer, one that joins afterwards too, and keeps them here', async () => {
    const a = await account({}, { artifacts: true });
    const laptop = await laptopWindow(a.laptop, true);
    const mini = await laptopWindow(a.mini, true);
    const secret = await createProject(a.laptop.workspace, { name: 'Secret', folders: [makeRepo()] });
    const scope = (await library(laptop)).scopes.find((s) => s.projectId === secret.id)!;
    const make = (path: string) => laptop.post('/api/artifacts/folders', { path, scope: scope.key, owner: scope.key });
    await make('Merger');
    await make('Layoffs');
    await until(async () => /Merger/.test(await bookOf(a.mini)) && /Layoffs/.test(await bookOf(a.mini)), 'both arrive while the project is shared');
    await laptop.post('/api/artifacts/folders/remove', { path: 'Layoffs' });
    await mini.post('/api/artifacts/folders', { path: 'Mine', scope: 'account' });
    await until(async () => (await folders(laptop)).join() === 'Merger,Mine', 'the laptop has one left, and the Mac mini’s');

    await a.laptop.desk.setHeld({ keptOff: [secret.id] });
    await until(async () => !/Merger|Layoffs/.test(await bookOf(a.mini)), 'the names leave the Mac mini, the removed one’s too');
    expect(await folders(laptop)).toEqual(['Merger', 'Mine']);
    const studio = await joinDesk(a.service, a.relay, a.laptop, 'Studio', undefined, { artifacts: true });
    await until(async () => /Mine/.test(await bookOf(studio)), 'the new computer reads the account');
    await studio.desk.artifactFolders!.run();
    expect(await bookOf(studio)).not.toMatch(/Merger|Layoffs/);
    expect(await folders(laptop)).toEqual(['Merger', 'Mine']);

    await a.laptop.desk.setHeld({ keptOff: [] });
    await until(async () => /Merger/.test(await bookOf(a.mini)) && /Merger/.test(await bookOf(studio)), 'it is on both again once shared');
  }, 20_000);

  it('a computer signed in to another account brings the folders made on it, and none it received', async () => {
    const stores = new Map([['Mac mini', memoryPersistence()]]);
    const first = await account({}, { artifacts: true, persistence: (name) => stores.get(name) ?? memoryPersistence() });
    const laptop = await laptopWindow(first.laptop, true);
    const mini = await laptopWindow(first.mini, true);
    await laptop.post('/api/artifacts/folders', { path: 'Received', scope: 'account' });
    await laptop.post('/api/artifacts/folders', { path: 'Dropped', scope: 'account' });
    await until(async () => (await folders(mini)).join() === 'Dropped,Received', 'the Mac mini has the laptop’s');
    await mini.post('/api/artifacts/folders', { path: 'Received/By name', scope: 'account' });
    await mini.post('/api/artifacts/folders/rename', { path: 'Received', name: 'Renamed' });
    await mini.post('/api/artifacts/folders/remove', { path: 'Dropped' });
    // Its own folder, renamed on the other computer.
    await mini.post('/api/artifacts/folders', { path: 'Mine', scope: 'account' });
    await until(async () => (await folders(laptop)).includes('Mine'), 'the laptop has the Mac mini’s');
    await laptop.post('/api/artifacts/folders/rename', { path: 'Mine', name: 'First account plans' });
    await until(async () => (await folders(mini)).includes('First account plans'), 'the new name comes back');
    // Inside a folder that only the laptop's file makes.
    await first.laptop.runtime.artifacts.save({ scope: { kind: 'account' }, name: 'Laptop files/one.md', bytes: Buffer.from('1'), by: { kind: 'user' } });
    await until(async () => (await library(mini)).artifacts.some((r) => r.name === 'Laptop files/one.md'), 'the Mac mini lists the file');
    await mini.post('/api/artifacts/folders', { path: 'Laptop files/Notes', scope: 'account' });
    await first.mini.desk.artifactFolders!.settled();
    await first.mini.desk.signOut();
    // Signed out, the folders stay: the same account finds them as they were.
    expect(await folders(mini)).toEqual(['First account plans', 'Laptop files/Notes', 'Renamed', 'Renamed/By name']);

    const second = await account({}, { artifacts: true, subject: 'sub-2', persistence: (name) => stores.get(name) ?? memoryPersistence() });
    await until(async () => (await second.laptop.runtime.artifacts.folders.folders()).length === 3, 'the folders made on the Mac mini go to its new account');
    expect((await second.laptop.runtime.artifacts.folders.folders()).map((f) => f.path)).toEqual(['By name', 'Mine', 'Notes']);
    for (const book of [await bookOf(second.laptop), await bookOf(second.mini)]) expect(book).not.toMatch(/Received|Renamed|Dropped|First account|Laptop files/);
  }, 20_000);
});
