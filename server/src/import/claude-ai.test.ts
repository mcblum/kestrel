// Importing claude.ai's chats and Projects from the export (import/claude-ai.ts through imports.ts), on the
// made-up export in shared/fixtures/claude-ai-export/: what is listed, a chat as an imported session with
// no project, importing twice, a Project into a new project and merged into one, Undo with and without
// edited instructions, and the failures kept.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AttachmentStore } from '../attachments/store.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { ProjectFileStore } from '../project-material/files.ts';
import { FAILED_IMPORTS_KEPT } from '../shared/import-failures.ts';
import { inImported } from '@kestrel/agent-host/shared/imported-sessions';
import { Workspace } from '../workspace.ts';
import { Imports } from './imports.ts';
import { importRoute } from './routes.ts';
import { exportZips } from './zip-fixture.ts';

const DAY = 86_400_000;
const NOW = Date.parse('2026-11-28T12:00:00Z');
const CAFE_MENU = 'cccccccc-0000-4000-8000-000000000001';
const CAFE_NAME = 'cccccccc-0000-4000-8000-000000000002';
const CAFE = 'dddddddd-0000-7000-8000-000000000002';
const EMPTY = 'dddddddd-0000-7000-8000-000000000003';

let dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'kestrel-claude-import-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  dirs.forEach((d) => rmSync(d, { recursive: true, force: true }));
  dirs = [];
});

async function desk() {
  const data = temp();
  const workspace = new Workspace(memoryPersistence(), () => NOW);
  const attachments = new AttachmentStore(data);
  const projectFiles = new ProjectFileStore(data, workspace.projectMaterial, () => NOW);
  const imports = new Imports({ workspace, adapters: {}, dataDirs: [data], now: () => NOW, attachments, projectFiles });
  const zips = exportZips(temp());
  const paths = [zips.conversations, zips.projects];
  const run = async (claude: { chats?: string[]; projects?: { id: string; into: string | null }[] }) => imports.settled(imports.start([], { paths, chats: claude.chats ?? [], projects: claude.projects ?? [] }).id);
  return { workspace, imports, attachments, projectFiles, paths, run };
}

describe('listing an export', () => {
  it('lists its chats newest first and its Projects but the starter one, with each document’s size and SHA-256', async () => {
    const { imports, paths } = await desk();
    const answer = await imports.claudeExport(paths);
    expect(answer.refused).toEqual([]);
    expect(answer.chats.map((c) => [c.title, c.messages, c.importedAs])).toEqual([['Cafe name', 2, null], ['Cafe menu', 6, null]]);
    expect(answer.projects.map((p) => p.name).sort()).toEqual(['Cafe', 'Empty']);
    expect(answer.projects.find((p) => p.id === CAFE)!.docs).toEqual([{ name: 'suppliers.md', size: 28, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
  });
});

describe('importing chats', () => {
  it('brings each in as an imported session of agent claude, origin Claude, with no project, under IMPORTED', async () => {
    const { workspace, imports, paths, run } = await desk();
    const done = await run({ chats: [CAFE_MENU, CAFE_NAME] });
    expect(done).toMatchObject({ state: 'done', total: 2, imported: 2, skipped: 0, failed: [] });
    const sessions = (await workspace.state()).sessions;
    const menu = sessions.find((s) => s.title === 'Cafe menu')!;
    expect(menu).toMatchObject({ agent: 'claude', startedIn: null, createdAt: Date.parse('2026-05-02T09:00:00Z'), lastActivityAt: Date.parse('2026-05-02T09:03:05Z'), importedFrom: { origin: 'Claude', id: CAFE_MENU, importId: done.id } });
    expect(inImported(menu)).toBe(true);
    expect((await imports.claudeExport(paths)).chats.find((c) => c.id === CAFE_MENU)!.importedAs).toBe(menu.id);
  });

  it('keeps each message’s time, the pasted text as a file of the session, and names on the card what the export did not carry', async () => {
    const { workspace, attachments, run } = await desk();
    await run({ chats: [CAFE_MENU] });
    const menu = (await workspace.state()).sessions[0]!;
    const { messages } = (await workspace.storedDetail(menu.id))!;
    const first = messages[0]!;
    expect(first).toMatchObject({ author: 'you', text: 'Plan a menu for a small cafe.', sentAt: Date.parse('2026-05-02T09:00:00Z'), turnEndedAt: Date.parse('2026-05-02T09:00:05Z') });
    expect(first.attachments).toEqual([expect.objectContaining({ name: 'notes.txt', mediaType: 'text/plain' })]);
    const pasted = attachments.file(menu.id, first.attachments![0]!.id)!;
    expect(readFileSync(pasted.path, 'utf8')).toBe('Seats twelve. No fryer.');
    expect(messages.map((m) => m.text)).toEqual(['Plan a menu for a small cafe.', 'Here is a first menu.', 'Add prices in euros, and a drinks list.', 'Soup 6, toast 4. Tea 3, coffee 3.', '']);
    // The tool call joins the message it came with, as a live one does.
    expect(messages[1]!.activity).toEqual([expect.objectContaining({ text: 'Creating menu.md', status: 'done', detail: 'File created.' })]);
    expect(messages.at(-1)!.imported).toEqual({ origin: 'Claude', importedAt: NOW, startedAt: Date.parse('2026-05-02T09:00:00Z'), notCarried: { pictures: 1, files: 1, versions: 1 } });
  });

  it('importing the same chat again adds nothing', async () => {
    const { workspace, run } = await desk();
    await run({ chats: [CAFE_MENU] });
    const again = await run({ chats: [CAFE_MENU, CAFE_NAME] });
    expect(again).toMatchObject({ imported: 1, skipped: 1 });
    expect((await workspace.state()).sessions.filter((s) => s.importedFrom?.id === CAFE_MENU)).toHaveLength(1);
  });

  it('says why a chat is not imported when it is not in the export any more, and keeps that', async () => {
    const { workspace, run } = await desk();
    const done = await run({ chats: ['cccccccc-0000-4000-8000-0000000000ff', CAFE_NAME] });
    expect(done.imported).toBe(1);
    expect(done.failed).toEqual([{ agent: 'claude', origin: 'Claude', id: 'cccccccc-0000-4000-8000-0000000000ff', title: 'Chat', reason: 'That chat is not in the picked export any more. Pick the export again.', at: NOW }]);
    expect(await workspace.importFailures()).toEqual([{ importId: done.id, agent: 'claude', origin: 'Claude', id: 'cccccccc-0000-4000-8000-0000000000ff', title: 'Chat', reason: 'That chat is not in the picked export any more. Pick the export again.', at: NOW }]);
  });

  it('Undo removes the chats and their files', async () => {
    const { workspace, imports, attachments, run } = await desk();
    const done = await run({ chats: [CAFE_MENU] });
    const id = done.sessionIds[0]!;
    expect(existsSync(attachments.sessionDir(id))).toBe(true);
    expect(await imports.undo(done.id)).toEqual({ removed: 1, kept: 0, instructionsKept: [] });
    expect((await workspace.state()).sessions).toEqual([]);
    expect(existsSync(attachments.sessionDir(id))).toBe(false);
  });
});

describe('importing Claude Projects', () => {
  it('a new project: no folder, its name, its instructions and its documents; " (Claude)" when the name is in use; no chats', async () => {
    const { workspace, projectFiles, run } = await desk();
    await workspace.addProject({ id: 'empty', name: 'empty' });
    const done = await run({ projects: [{ id: CAFE, into: null }, { id: EMPTY, into: null }] });
    expect(done).toMatchObject({ state: 'done', total: 2, imported: 0, failed: [] });
    expect(done.projects.map((p) => [p.name, p.made])).toEqual([['Cafe', true], ['Empty (Claude)', true]]);
    const cafe = (await workspace.state()).projects.find((p) => p.name === 'Cafe')!;
    expect(cafe.folders).toEqual([]);
    expect((await workspace.projectMaterial.instructions(cafe.id))?.text).toBe('Answer briefly. Prices are in euros.');
    expect((await projectFiles.view(cafe.id)).files.map((f) => f.name)).toEqual(['suppliers.md']);
    expect((await workspace.state()).sessions).toEqual([]);
  });

  it('merged into a registered project, replacing nothing: instructions added after its own, the same file skipped, another of the same name added as (Claude)', async () => {
    const { workspace, projectFiles, run } = await desk();
    await workspace.addProject({ id: 'shop', name: 'Shop' });
    await workspace.projectMaterial.setInstructions('shop', 'Use metric.');
    await projectFiles.add('shop', { name: 'suppliers.md', bytes: Buffer.from('Milk: the farm.') });
    await run({ projects: [{ id: CAFE, into: 'shop' }] });
    expect((await workspace.projectMaterial.instructions('shop'))?.text).toBe('Use metric.\n\nFrom the Claude Project “Cafe”:\n\nAnswer briefly. Prices are in euros.');
    expect((await projectFiles.view('shop')).files.map((f) => f.name)).toEqual(['suppliers.md', 'suppliers (Claude).md']);
    // Again: the same content is there now, so nothing more is added.
    await run({ projects: [{ id: CAFE, into: 'shop' }] });
    expect((await projectFiles.view('shop')).files).toHaveLength(2);
    expect((await workspace.state()).projects.find((p) => p.id === 'shop')!.name).toBe('Shop');
  });

  it('Undo takes back the files and the instructions it added, and keeps a project it made', async () => {
    const { workspace, imports, projectFiles, run } = await desk();
    await workspace.addProject({ id: 'shop', name: 'Shop' });
    await workspace.projectMaterial.setInstructions('shop', 'Use metric.');
    const done = await run({ projects: [{ id: CAFE, into: 'shop' }, { id: EMPTY, into: null }] });
    expect(await imports.undo(done.id)).toEqual({ removed: 0, kept: 0, instructionsKept: [] });
    expect((await workspace.projectMaterial.instructions('shop'))?.text).toBe('Use metric.');
    expect((await projectFiles.view('shop')).files).toEqual([]);
    expect((await workspace.state()).projects.map((p) => p.name).sort()).toEqual(['Empty', 'Shop']);
  });

  it('Undo leaves instructions edited since, and says so; a new project’s instructions are cleared', async () => {
    const { workspace, imports, projectFiles, run } = await desk();
    const done = await run({ projects: [{ id: CAFE, into: null }] });
    const cafe = done.projects[0]!.projectId;
    await workspace.projectMaterial.setInstructions(cafe, 'Answer briefly. Prices are in euros. Open at eight.');
    expect(await imports.undo(done.id)).toEqual({ removed: 0, kept: 0, instructionsKept: ['Cafe'] });
    expect((await workspace.projectMaterial.instructions(cafe))?.text).toBe('Answer briefly. Prices are in euros. Open at eight.');
    expect((await projectFiles.view(cafe)).files).toEqual([]);
    const again = await run({ projects: [{ id: EMPTY, into: cafe }, { id: CAFE, into: null }] });
    const second = again.projects.find((p) => p.made)!.projectId;
    await imports.undo(again.id);
    expect(await workspace.projectMaterial.instructions(second)).toBeNull();
    expect((await workspace.state()).projects.find((p) => p.id === second)?.name).toBe('Cafe (Claude)');
  });
});

describe('the route', () => {
  it('lists the picked files by path, and imports chats and Projects from them', async () => {
    const { workspace, imports, paths } = await desk();
    const query = new URLSearchParams(paths.map((p) => ['path', p]));
    const listed = await importRoute(['api', 'import', 'claude-ai'], 'GET', async () => ({}), imports, workspace, query);
    expect(listed?.status).toBe(200);
    expect(await importRoute(['api', 'import', 'claude-ai'], 'GET', async () => ({}), imports, workspace, new URLSearchParams('path=relative.zip'))).toMatchObject({ status: 400 });
    const started = await importRoute(['api', 'import'], 'POST', async () => ({ claude: { paths, chats: [CAFE_NAME], projects: [{ id: CAFE, into: null }] } }), imports, workspace);
    expect(started?.status).toBe(202);
    const done = await imports.settled((started!.body as { id: string }).id);
    expect(done).toMatchObject({ total: 2, imported: 1 });
    expect(await importRoute(['api', 'import'], 'POST', async () => ({ claude: { paths, chats: [] } }), imports, workspace)).toMatchObject({ status: 400, body: { error: 'Choose at least one chat or Project to import.' } });
  });
});

describe('the failures kept', () => {
  it('keeps the last few imports’ failures, bounded, local and claude.ai alike', async () => {
    const workspace = new Workspace(memoryPersistence(), () => NOW);
    for (let i = 0; i < FAILED_IMPORTS_KEPT + 2; i++) await workspace.keepImportFailures(`run-${i}`, [{ title: `T${i}`, origin: i % 2 ? 'Claude' : 'Codex', agent: i % 2 ? 'claude' : 'codex', id: `s${i}`, at: NOW + i * DAY, reason: 'x'.repeat(2_000) }]);
    await workspace.keepImportFailures('nothing', []);
    const kept = await workspace.importFailures();
    expect(kept.map((f) => f.importId)).toEqual(['run-6', 'run-5', 'run-4', 'run-3', 'run-2']);
    expect(kept[0]!.reason.length).toBeLessThanOrEqual(600);
  });
});
