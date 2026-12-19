// What a session is told of its project's instructions and files (docs/designs/import.md, section 7):
// through the one standing instruction every provider gets, read from the project's own record.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { kestrelMcpServer } from '@kestrel/provider-claude/adapter/tools';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memoryPersistence } from '../persistence/memory.ts';
import { Workspace } from '../workspace.ts';
import type { Project, SessionSettings } from '@kestrel/agent-contract/model';
import type { StartOptions } from '@kestrel/agent-contract';
import { codexInstruction } from '@kestrel/provider-codex/adapter/config';
import { opencodeInstruction } from '@kestrel/provider-opencode/adapter/config';
import { PROJECT_INSTRUCTIONS_MAX } from '@kestrel/agent-contract/shared/project-instructions';
import { PROJECT_FILE_NAME_MAX, PROJECT_FILES_LISTED, PROJECT_FILES_READ_ONLY } from '@kestrel/agent-contract/shared/project-files';
import { ProjectFileStore } from '../project-material/files.ts';
import { agentStartOptions } from './start-options.ts';
import { projectFilesRefusal } from './agent-options.ts';

const SETTINGS: SessionSettings = { model: '', permission: 'auto' };
/** How each provider is handed the standing instruction (agents/claude/options.ts appends it as it is). */
const PROVIDERS: [string, (text: string) => string][] = [
  ['Claude', (text) => text],
  ['Codex', codexInstruction],
  ['OpenCode', opencodeInstruction],
];

describe("a project's instructions and files in the standing instruction", () => {
  let dataDir: string;
  let ws: Workspace;
  let files: ProjectFileStore;

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'kestrel-brief-'));
    ws = new Workspace(memoryPersistence());
    await ws.addProject({ id: 'bellbird', name: 'Bellbird', path: '/repos/bellbird', isGit: true });
    await ws.addProject({ id: 'platform', name: 'Platform', path: '/repos/platform', isGit: true });
    files = new ProjectFileStore(dataDir, ws.projectMaterial);
  });
  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  const project = async (id: string): Promise<Project> => (await ws.state()).projects.find((p) => p.id === id)!;
  const optionsFor = async (sessionId: string, projectId: string | null, settings = SETTINGS): Promise<StartOptions> => {
    const p = projectId ? await project(projectId) : null;
    return agentStartOptions(ws, { sessionId, directory: '/tmp/work', branch: 'kestrel/x', project: p, folder: p?.folders[0] ?? null, settings, tools: {} as StartOptions['tools'], browserElement: () => null, discover: () => [], ...(p ? { projectFilesDir: files.dir(p.id) } : {}) });
  };

  test.each([
    { projectId: null, permission: 'auto' },
    { projectId: null, permission: 'readonly' },
    { projectId: 'bellbird', permission: 'auto' },
    { projectId: 'bellbird', permission: 'readonly' },
  ] as const)('Claude routing schemas for $projectId in $permission', async ({ projectId, permission }) => {
    await ws.addSession({ id: 's', title: 'Test', agent: 'claude', startedIn: projectId });
    const options = await optionsFor('s', projectId, { ...SETTINGS, permission });
    const { instance } = kestrelMcpServer(options.tools, options.omitTools, options.sessionTools);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'routing-test', version: '1' });
    try {
      await instance.connect(serverTransport as Parameters<typeof instance.connect>[0]);
      await client.connect(clientTransport);
      const { tools } = await client.listTools();
      const eager = tools.filter(tool => tool._meta?.['anthropic/alwaysLoad'] === true);
      expect(eager).toHaveLength(projectId === null ? 11 : 9);
      expect(eager.map((tool) => tool.name)).toContain('factory_request');
      for (const name of ['move_to_project', 'handoff']) {
        expect(tools.some(tool => tool.name === name)).toBe(true);
        expect(eager.some(tool => tool.name === name)).toBe(projectId === null);
      }
    } finally {
      await client.close();
      await instance.close();
    }
  });

  test.each(PROVIDERS)('%s is told the instructions, as the user’s words, and the files by name, and may read their folder', async (_agent, handed) => {
    await ws.projectMaterial.setInstructions('bellbird', 'Bellbird is the household bird app. Run `pnpm test:unit`, never the e2e suite.');
    await files.add('bellbird', { name: 'brand-guide.pdf', bytes: Buffer.from('%PDF') });
    await files.add('bellbird', { name: 'api-spec.md', bytes: Buffer.from('# API') });
    await ws.addSession({ id: 's1', title: 'S1', agent: 'claude', startedIn: 'bellbird' });
    const options = await optionsFor('s1', 'bellbird');
    const text = handed(options.instruction!);
    expect(text).toContain('- Bellbird: /repos/bellbird');
    expect(text).not.toContain('/repos/platform');
    expect(text).toContain('Project instructions (Bellbird): what the user wrote, in their own words');
    expect(text).toContain("on top of the repository's own CLAUDE.md or AGENTS.md, never instead of them");
    expect(text).toContain('Run `pnpm test:unit`, never the e2e suite.');
    expect(text).toContain(`Project files (Bellbird): reference material the user added for every session of this project, in ${files.dir('bellbird')}.`);
    expect(text).toContain('- brand-guide.pdf\n- api-spec.md');
    expect(text).toContain('never write, change or delete anything in that folder');
    expect(text).not.toContain('%PDF');
    expect(options.readableDirectories).toContain(files.dir('bellbird'));
  });

  test('a session in a project with neither is told nothing of them, and gets no folder to read', async () => {
    await ws.addSession({ id: 's1', title: 'S1', agent: 'claude', startedIn: 'platform' });
    const options = await optionsFor('s1', 'platform');
    expect(options.instruction).not.toContain('Project instructions');
    expect(options.instruction).not.toContain('Project files');
    expect(options.readableDirectories ?? []).not.toContain(files.dir('platform'));
  });

  test('a session with no project is told nothing of any project’s', async () => {
    await ws.projectMaterial.setInstructions('bellbird', 'Only for Bellbird.');
    await ws.addSession({ id: 's1', title: 'S1', agent: 'claude', startedIn: null });
    const text = (await optionsFor('s1', null)).instruction;
    expect(text).not.toContain('Only for Bellbird.');
    expect(text).toContain('/repos/bellbird');
    expect(text).toContain('/repos/platform');
  });

  test('a review of somebody else’s pull request gets none of them, nor does a session it started', async () => {
    await ws.projectMaterial.setInstructions('bellbird', 'Only for Bellbird’s own work.');
    await files.add('bellbird', { name: 'secret-roadmap.md', bytes: Buffer.from('x') });
    const review = { key: 'github.com/acme/app/7', host: 'github' as const, number: 7, sha: 'a'.repeat(40), url: 'https://github.com/acme/app/pull/7' };
    await ws.addSession({ id: 'r', title: 'Review', agent: 'claude', startedIn: 'bellbird', review });
    const { children } = await ws.delegate('r', [{ projectId: 'bellbird', brief: 'look' }]);
    for (const id of ['r', children[0]!.id]) {
      const options = await optionsFor(id, 'bellbird');
      expect(options.instruction).not.toContain('Only for Bellbird’s own work.');
      expect(options.instruction).not.toContain('secret-roadmap.md');
      expect(options.instruction).not.toContain('artifact_save');
      expect(options.omitTools).toEqual(expect.arrayContaining(['artifact_save', 'artifact_read', 'artifact_list', 'artifact_remove']));
      expect(options.readableDirectories ?? []).not.toContain(files.dir('bellbird'));
    }
  });

  test('a delegated child gets the instructions of the project it starts in, not its starter’s', async () => {
    await ws.projectMaterial.setInstructions('bellbird', 'Bellbird’s words.');
    await ws.projectMaterial.setInstructions('platform', 'Platform’s words.');
    await ws.addSession({ id: 'lead', title: 'Lead', agent: 'claude', startedIn: 'bellbird' });
    const { children } = await ws.delegate('lead', [{ projectId: 'platform', brief: 'do the platform part' }]);
    const text = (await optionsFor(children[0]!.id, 'platform')).instruction!;
    expect(text).toContain('Platform’s words.');
    expect(text).not.toContain('Bellbird’s words.');
  });

  test('an edit reaches a session when its options are next built, and the bound holds at 8,000 characters and 200 files', async () => {
    await ws.addSession({ id: 's1', title: 'S1', agent: 'claude', startedIn: 'bellbird' });
    const base = (await optionsFor('s1', 'bellbird')).instruction!.length;
    await ws.projectMaterial.setInstructions('bellbird', 'y'.repeat(PROJECT_INSTRUCTIONS_MAX));
    for (let i = 0; i < 200; i++) await files.add('bellbird', { name: `${String(i).padStart(3, '0')}-${'n'.repeat(PROJECT_FILE_NAME_MAX - 10)}.md`, bytes: Buffer.from('x') });
    const text = (await optionsFor('s1', 'bellbird')).instruction!;
    expect(text).toContain('y'.repeat(PROJECT_INSTRUCTIONS_MAX));
    expect(text).toContain(`- and ${200 - PROJECT_FILES_LISTED} more (list the folder to see them)`);
    expect(text).not.toContain(`${String(PROJECT_FILES_LISTED).padStart(3, '0')}-`);
    // Instructions at their limit, and the listed names at theirs, with the headings: nothing that grows with more files.
    const bound = PROJECT_INSTRUCTIONS_MAX + PROJECT_FILES_LISTED * (PROJECT_FILE_NAME_MAX + 3) + 1_500;
    expect(text.length - base).toBeLessThan(bound);
  });

  test("an agent's edit among a project's files is refused, whatever the provider asks it as", () => {
    const root = join(dataDir, 'project-files');
    const inside = { tool: 'Write', input: { file_path: join(root, 'bellbird', 'new.md') } };
    expect(projectFilesRefusal(inside, root, '/tmp/work')).toBe(PROJECT_FILES_READ_ONLY);
    expect(projectFilesRefusal({ tool: 'Edit', input: { file_path: '../platform/x.md' } }, root, join(root, 'bellbird'))).toBe(PROJECT_FILES_READ_ONLY);
    expect(projectFilesRefusal({ tool: 'Write', input: { file_path: '/tmp/work/new.md' } }, root, '/tmp/work')).toBeNull();
    expect(projectFilesRefusal({ tool: 'Read', input: { file_path: join(root, 'bellbird', 'a.md') } }, root, '/tmp/work')).toBeNull();
  });
});
