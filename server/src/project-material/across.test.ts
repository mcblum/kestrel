// A project's instructions and files across the account's computers (docs/designs/import.md, section 7; issue 92),
// against the fake service: the Mac mini writes them, sealed, with its project's record through the held pass; a
// worker node or another desk with a clone of the same repository reads them into its replica and runs its sessions
// with them, for every provider; a laptop with no clone shows them read only. Bytes are held only with the
// attachments switch on; a project kept off sends nothing and what was held goes; nothing with a key shape in it is
// ever on the service. No network: the service is the fake one.
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentAdapter, StartOptions } from '@kestrel/agent-contract';
import { codexInstruction } from '@kestrel/provider-codex/adapter/config';
import { opencodeInstruction } from '@kestrel/provider-opencode/adapter/config';
import { SELECTABLE_AGENTS, type Agent, type SessionSettings } from '@kestrel/agent-contract/model';
import { memoryPersistence } from '../persistence/memory.ts';
import { RepoKeys } from '../repo-keys.ts';
import { SessionRuntime } from '../runtime.ts';
import { agentStartOptions } from '../runtime/start-options.ts';
import { fileOnItsWayText, filesAwayText, WITHHELD_HERE } from '@kestrel/agent-contract/shared/project-material-record';
import type { Machine } from '@kestrel/agent-contract/shared/machines';
import { FakeAgents } from '../test-agent.ts';
import { Workspace } from '../workspace.ts';
import { connectLists } from '../connect/lists.ts';
import { tagOf } from '../connect/account-key.ts';
import { newIdentity } from '../connect/keys.ts';
import { AccountKeys, type KeysTrust } from '../connect/link/account-keys.ts';
import { FakeHeldService } from '../connect/link/connect-fakes.ts';
import { HeldApi } from '../connect/link/held-api.ts';
import { memoryQueueStore } from '../connect/link/held-queue.ts';
import { DEFAULT_HELD_PREFS, HeldConversations, heldSource, type HeldPrefs } from '../connect/link/held.ts';
import { HeldProjectFiles } from '../connect/link/project-files-held.ts';
import { ProjectSync, ProjectUploader } from '../connect/link/project-sync.ts';
import { projectMaterialRoute } from './api.ts';

const MINI: Machine = { id: 'mini-1', name: 'Mac mini' };
const NODE: Machine = { id: 'node-1', name: 'Worker node 1' };
const LAPTOP: Machine = { id: 'laptop-1', name: 'MacBook Pro' };
const REPO_URL = 'git@example.test:acme/shop.git';
const REPO = 'example.test/acme/shop';
const SETTINGS: SessionSettings = { model: '', permission: 'auto' };
const PROVIDERS: [string, (text: string) => string][] = [
  ['Claude', (text) => text],
  ['Codex', codexInstruction],
  ['OpenCode', opencodeInstruction],
];
/** Shaped like a GitHub token, as KEY_SHAPES knows one. */
const TOKEN = 'ghp_' + 'Q7m2Lx9Vb4Nc8Rt1Zw6Yk3Pd5Hs0Jf2Ga7Ue';

let cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

async function account() {
  const service = new FakeHeldService();
  for (const m of [MINI, NODE, LAPTOP]) service.addDevice(m.id, m.name, 'desktop');
  const identity = newIdentity();
  let trust: KeysTrust | null = null;
  const keys = new AccountKeys({ api: () => new HeldApi((m, p, b) => service.call(MINI.id, m, p, b)), me: () => ({ id: MINI.id, name: MINI.name, identity }), trust: () => trust, saveTrust: async (next) => void (trust = next), changed: () => undefined });
  await keys.sync();
  return { service, keys };
}

/** One computer: a workspace and a runtime with fake agents, its project a clone of the shop repository (or none). */
function computer(machine: Machine, projectId: string | null) {
  const workspace = new Workspace(memoryPersistence());
  // The repository keys git would read from the clone's `origin`.
  Object.assign(workspace, { repos: new RepoKeys(async () => [REPO_URL], Date.now, async () => REPO_URL) });
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-across-')));
  cleanup.push(() => rmSync(data, { recursive: true, force: true }));
  const adapters = Object.fromEntries(SELECTABLE_AGENTS.map((a): [Agent, AgentAdapter] => [a, { ...new FakeAgents().adapter(), agent: a }]));
  const runtime = new SessionRuntime(workspace, adapters, data);
  const ready = projectId ? workspace.addProject({ id: projectId, name: 'Shop', path: `/clones/${machine.id}/shop`, isGit: true }) : Promise.resolve(null);
  return { machine, workspace, runtime, data, ready };
}

type Computer = ReturnType<typeof computer>;

/** The Mac mini's held pass, as Kestrel Connect runs it, with the settings it is given. */
function uploader(service: FakeHeldService, keys: AccountKeys, mac: Computer, prefs: () => HeldPrefs) {
  const held = new HeldConversations({
    source: heldSource(mac.workspace, mac.runtime, connectLists(mac.runtime.reviewPrefs, null, null)),
    api: () => new HeldApi((m, p, b) => service.call(mac.machine.id, m, p, b)),
    key: () => keys.ready(),
    keyFor: (g) => keys.keyFor(g),
    resync: () => keys.sync(),
    desk: () => mac.machine,
    prefs,
    queue: memoryQueueStore(),
    changed: () => undefined,
    here: 'your Mac',
    settleMs: 60_000,
    streamMs: 60_000,
    projects: new ProjectUploader('/Users/someone'),
  });
  cleanup.push(() => held.close());
  return held;
}

/** Another computer reading the account's projects into its replica, and their held files when it needs them. */
function reader(service: FakeHeldService, keys: AccountKeys, other: Computer) {
  const api = () => new HeldApi((m, p, b) => service.call(other.machine.id, m, p, b));
  const sync = new ProjectSync({ store: other.workspace.accountProjects, api, key: () => keys.ready(), keyFor: (g) => keys.keyFor(g), desk: () => ({ id: other.machine.id }), machines: () => [MINI, NODE, LAPTOP].filter((m) => m.id !== other.machine.id) });
  cleanup.push(() => sync.close());
  other.runtime.useHeldProjectFiles(new HeldProjectFiles({ api, key: () => keys.ready(), keyFor: (g) => keys.keyFor(g), dataDir: other.data }));
  return sync;
}

/** What a session of the computer's project is told, as each provider is handed it. */
async function sessionOn(c: Computer, projectId: string, sessionId = 's1') {
  const project = (await c.workspace.state()).projects.find((p) => p.id === projectId)!;
  await c.workspace.addSession({ id: sessionId, title: 'S', agent: 'claude', startedIn: projectId });
  let missing: string[] = [];
  const options = await agentStartOptions(c.workspace, { sessionId, directory: '/tmp/work', branch: 'kestrel/x', project, folder: project.folders[0] ?? null, settings: SETTINGS, tools: {} as StartOptions['tools'], browserElement: () => null, discover: () => [], projectFilesDir: c.runtime.projectFiles.dir(projectId), material: c.runtime.accountMaterial, onProjectMissing: (m) => (missing = m) });
  return { options, missing };
}

/** What the service holds of the Mac mini's project: its record and anything under its tag. */
const ofProject = (service: FakeHeldService, keys: AccountKeys) => {
  const key = keys.ready()!;
  return [...service.records.values()].filter((r) => r.project === tagOf(key.idKey, `project|${MINI.id}|p-mac`) || r.list === tagOf(key.idKey, 'projects') || r.list === tagOf(key.idKey, 'project-files'));
};

/** Everything on the service, as the service sees it: sealed bodies and the tags around them. */
const onService = (service: FakeHeldService) => JSON.stringify([...service.records.values()]);

async function setUp(prefs: HeldPrefs = DEFAULT_HELD_PREFS) {
  const { service, keys } = await account();
  const mac = computer(MINI, 'p-mac');
  await mac.ready;
  let current = prefs;
  const held = uploader(service, keys, mac, () => current);
  const set = async (next: HeldPrefs) => {
    const before = current;
    current = next;
    await held.prefsChanged(before, next);
    await held.run();
  };
  return { service, keys, mac, held, set };
}

describe("a project's instructions and files, on the account's other computers", () => {
  it('travel sealed in the project’s record, and a project kept off carries nothing', async () => {
    const { service, keys, mac, held, set } = await setUp();
    await mac.workspace.projectMaterial.setInstructions('p-mac', 'Shop is the storefront. Use pnpm, never npm.');
    await mac.runtime.projectFiles.add('p-mac', { name: 'brand.md', bytes: Buffer.from('# Brand: teal and sand') });
    await held.run();

    // Nothing readable on the service: neither the text nor the file's name.
    expect(onService(service)).not.toContain('storefront');
    expect(onService(service)).not.toContain('brand.md');
    const node = computer(NODE, 'p-node');
    await node.ready;
    await reader(service, keys, node).run();
    const [record] = await node.workspace.accountProjects.list();
    expect(record!.project.material).toMatchObject({ instructions: { text: 'Shop is the storefront. Use pnpm, never npm.' }, files: [{ name: 'brand.md', size: 22 }], filesHeld: false });
    // Never in the state a window is sent.
    expect(JSON.stringify(await node.workspace.view())).not.toContain('storefront');

    expect(ofProject(service, keys).length).toBeGreaterThan(0);
    await set({ ...DEFAULT_HELD_PREFS, keptOff: ['p-mac'] });
    expect(ofProject(service, keys)).toEqual([]);
    await reader(service, keys, node).run();
    expect(await node.workspace.accountProjects.list()).toEqual([]);
  });

  describe.each([
    ['a worker node', NODE],
    ['another desk', LAPTOP],
  ])('on %s with a clone of the repository', (_where, machine) => {
    it.each(PROVIDERS)('a %s session runs with the instructions written on the Mac mini', async (_agent, handed) => {
      const { service, keys, mac, held } = await setUp();
      await mac.workspace.projectMaterial.setInstructions('p-mac', 'Shop is the storefront. Use pnpm, never npm.');
      await held.run();
      const other = computer(machine, 'p-clone');
      await other.ready;
      await reader(service, keys, other).run();

      const { options, missing } = await sessionOn(other, 'p-clone');

      const text = handed(options.instruction!);
      expect(text).toContain('Project instructions (Shop)');
      expect(text).toContain('Use pnpm, never npm.');
      expect(missing).toEqual([]);
    });
  });

  it('runs with the later edit: whichever computer changed them last, a clearing included', async () => {
    let clock = 1_000;
    const { service, keys, mac, held } = await setUp();
    Object.assign(mac.workspace.projectMaterial, { clock: () => clock });
    const node = computer(NODE, 'p-node');
    await node.ready;
    Object.assign(node.workspace.projectMaterial, { clock: () => clock });
    const sync = reader(service, keys, node);
    let n = 0;
    const told = async () => {
      await held.run();
      await sync.run();
      return (await sessionOn(node, 'p-node', `s${++n}`)).options.instruction!;
    };

    await node.workspace.projectMaterial.setInstructions('p-node', 'Written on the node.');
    clock = 2_000;
    await mac.workspace.projectMaterial.setInstructions('p-mac', 'Written on the Mac, later.');
    expect(await told()).toContain('Written on the Mac, later.');
    expect((await node.runtime.accountMaterial.instructionsView('p-node'))!.notes).toEqual(['Sessions here run with the instructions last changed on Mac mini, which are newer than these. Save here to make yours the newest.']);

    clock = 3_000;
    await node.workspace.projectMaterial.setInstructions('p-node', 'The node, last.');
    expect(await told()).toContain('The node, last.');
    expect(await told()).not.toContain('Written on the Mac');

    clock = 4_000;
    await mac.workspace.projectMaterial.setInstructions('p-mac', '   ');
    expect(await told()).not.toContain('Project instructions (Shop)');
  });

  it('with attachments not held: the list arrives, the bytes do not, and the session and its header say where they are', async () => {
    const { service, keys, mac, held } = await setUp();
    await mac.runtime.projectFiles.add('p-mac', { name: 'spec.md', bytes: Buffer.from('# The spec') });
    await held.run();
    expect([...service.records.values()].filter((r) => r.list === tagOf(keys.ready()!.idKey, 'project-files'))).toEqual([]);
    const node = computer(NODE, 'p-node');
    await node.ready;
    await reader(service, keys, node).run();

    const { options, missing } = await sessionOn(node, 'p-node');

    expect(missing).toEqual([`“spec.md” is not here. ${filesAwayText('Mac mini')}`]);
    expect(options.instruction).toContain('“spec.md” is not here. Its files are on Mac mini.');
    expect(options.instruction).not.toContain('Project files (Shop) from Mac mini');
    const files = await node.runtime.accountMaterial.filesView('p-node');
    expect(files!.elsewhere).toEqual([expect.objectContaining({ name: 'spec.md', on: MINI, note: 'Its files are on Mac mini.' })]);
  });

  it('with attachments held: the bytes go sealed, the session reads them, and they go when the switch goes off or the project is kept off', async () => {
    const { service, keys, mac, held, set } = await setUp({ ...DEFAULT_HELD_PREFS, attachments: true });
    await mac.runtime.projectFiles.add('p-mac', { name: 'spec.md', bytes: Buffer.from('# The spec, in teal') });
    await held.run();
    const fileRecords = () => [...service.records.values()].filter((r) => r.list === tagOf(keys.ready()!.idKey, 'project-files'));
    expect(fileRecords()).toHaveLength(1);
    expect(onService(service)).not.toContain('in teal');
    const node = computer(NODE, 'p-node');
    await node.ready;
    await reader(service, keys, node).run();

    const { options, missing } = await sessionOn(node, 'p-node');

    expect(missing).toEqual([]);
    expect(options.instruction).toContain('Project files (Shop) from Mac mini');
    expect(options.instruction).toContain('- spec.md');
    const dir = options.readableDirectories!.find((d) => d.includes('project-files-held'))!;
    expect(readFileSync(join(dir, 'spec.md'), 'utf8')).toBe('# The spec, in teal');
    // The Files tab can open it.
    const file = (await node.runtime.accountMaterial.filesView('p-node'))!.elsewhere![0]!;
    expect(file.note).toBeNull();
    expect(await node.runtime.accountMaterial.elsewherePath('p-node', MINI.id, file.id)).toBe(join(dir, 'spec.md'));

    await set({ ...DEFAULT_HELD_PREFS, attachments: false });
    expect(fileRecords()).toEqual([]);
    await set({ ...DEFAULT_HELD_PREFS, attachments: true });
    expect(fileRecords()).toHaveLength(1);
    await set({ ...DEFAULT_HELD_PREFS, attachments: true, keptOff: ['p-mac'] });
    expect(ofProject(service, keys)).toEqual([]);
  });

  it('sends no file once attachments are switched off or the project kept off during the pass', async () => {
    for (const change of [{ attachments: false }, { keptOff: ['p-mac'] }]) {
      const { service, keys } = await account();
      const mac = computer(MINI, 'p-mac');
      await mac.ready;
      let current: HeldPrefs = { ...DEFAULT_HELD_PREFS, attachments: true };
      const held = uploader(service, keys, mac, () => current);
      await mac.runtime.projectFiles.add('p-mac', { name: 'one.md', bytes: Buffer.from('# one') });
      await mac.runtime.projectFiles.add('p-mac', { name: 'two.md', bytes: Buffer.from('# two') });
      // The switch is saved as the first file's bytes are read.
      const bytes = mac.runtime.projectFiles.bytes.bind(mac.runtime.projectFiles);
      let switched = false;
      mac.runtime.projectFiles.bytes = async (projectId, fileId) => {
        if (!switched) {
          switched = true;
          const before = current;
          current = { ...current, ...change };
          await held.prefsChanged(before, current);
        }
        return bytes(projectId, fileId);
      };
      await held.run();
      expect([...service.records.values()].filter((r) => r.list === tagOf(keys.ready()!.idKey, 'project-files'))).toEqual([]);
    }
  });

  it('never sends instructions or a file with a key shape in it, and says so on both sides', async () => {
    const { service, keys, mac, held } = await setUp({ ...DEFAULT_HELD_PREFS, attachments: true });
    await mac.workspace.projectMaterial.setInstructions('p-mac', `Deploy with GITHUB_TOKEN=${TOKEN} and nothing else.`);
    const secret = await mac.runtime.projectFiles.add('p-mac', { name: 'deploy.env', bytes: Buffer.from(`TOKEN=${TOKEN}\n`) });
    await mac.runtime.projectFiles.add('p-mac', { name: 'notes.md', bytes: Buffer.from('# Plain notes') });
    await held.run();

    const everything = onService(service);
    expect(everything).not.toContain(TOKEN);
    expect(everything).not.toContain(secret.sha256);
    // One file's bytes held: the plain one.
    expect([...service.records.values()].filter((r) => r.list === tagOf(keys.ready()!.idKey, 'project-files'))).toHaveLength(1);
    // The tab here says it on the item.
    expect((await mac.runtime.accountMaterial.instructionsView('p-mac'))!.notes).toEqual([WITHHELD_HERE]);
    expect((await mac.runtime.accountMaterial.filesView('p-mac'))!.files.find((f) => f.name === 'deploy.env')).toMatchObject({ withheld: true });

    const node = computer(NODE, 'p-node');
    await node.ready;
    await reader(service, keys, node).run();
    const [record] = await node.workspace.accountProjects.list();
    expect(JSON.stringify(record)).not.toContain(TOKEN);
    expect(record!.project.material!.files.find((f) => f.name === 'deploy.env')).toEqual(expect.objectContaining({ withheld: true }));
    expect(record!.project.material!.files.find((f) => f.name === 'deploy.env')!.sha256).toBeUndefined();

    const { options, missing } = await sessionOn(node, 'p-node');
    expect(options.instruction).not.toContain(TOKEN);
    expect(missing).toEqual([
      'The instructions last changed on Mac mini were not sent here: they look like they hold a key. They are on Mac mini.',
      '“deploy.env” was not sent: it looks like it holds a key. Its files are on Mac mini.',
    ]);
    expect(options.instruction).toContain('- notes.md');
  });

  it('lets a computer with no clone edit the instructions, carried to the computer that holds them; a file’s bytes do not travel', async () => {
    const { service, keys, mac, held } = await setUp();
    await mac.workspace.projectMaterial.setInstructions('p-mac', 'Shop is the storefront.');
    await mac.runtime.projectFiles.add('p-mac', { name: 'spec.md', bytes: Buffer.from('# The spec') });
    await held.run();
    const laptop = computer(LAPTOP, null);
    await reader(service, keys, laptop).run();
    const away = `account|${REPO}`;

    expect(await laptop.runtime.accountMaterial.instructionsView(away)).toEqual({ instructions: { text: 'Shop is the storefront.', updatedAt: expect.any(Number) }, notes: ['Written on Mac mini.'] });
    expect(await laptop.runtime.accountMaterial.filesView(away)).toMatchObject({ files: [], elsewhere: [{ name: 'spec.md', note: 'Its files are on Mac mini.' }] });

    // The computer that holds it takes the change by the name the laptop knows it under (projects/held-ops.ts).
    await mac.runtime.held.receive('project.change', { projectId: away, change: 'instructions', value: { text: 'Written on the laptop.' } });
    expect((await mac.workspace.projectMaterial.instructions('p-mac'))?.text).toBe('Written on the laptop.');
    // A route reached with nothing carried has nothing of this computer's to change, and says so.
    const deps = { material: laptop.workspace.projectMaterial, files: laptop.runtime.projectFiles, across: laptop.runtime.accountMaterial, open: async () => ({ status: 204 }) };
    const route = (method: string, tail: string[], body: Record<string, unknown> = {}) => projectMaterialRoute(['', 'projects', away, ...tail], method, {} as never, new URL('http://x/'), async () => body, deps);
    await expect(route('PUT', ['instructions'], { text: 'Mine now' })).rejects.toThrow('not one of this computer’s');
  });

  it('answers a file change carried to another computer with this computer’s view, the change in it before that computer’s record arrives', async () => {
    const { service, keys, mac, held } = await setUp();
    await mac.runtime.projectFiles.add('p-mac', { name: 'spec.md', bytes: Buffer.from('# The spec') });
    await held.run();
    // A second computer with the project, and its own file: the laptop's view lists both.
    const node = computer(NODE, 'p-node');
    await node.ready;
    await node.runtime.projectFiles.add('p-node', { name: 'notes.md', bytes: Buffer.from('# Notes') });
    await uploader(service, keys, node, () => DEFAULT_HELD_PREFS).run();
    const laptop = computer(LAPTOP, null);
    const replica = reader(service, keys, laptop);
    await replica.run();
    const away = `account|${REPO}`;
    const names = (view: { elsewhere?: { name: string; on: Machine }[] }) => (view.elsewhere ?? []).map((f) => `${f.name}@${f.on.name}`).sort();
    expect(names((await laptop.runtime.accountMaterial.filesView(away))!)).toEqual(['notes.md@Worker node 1', 'spec.md@Mac mini']);

    // Every change is taken by the Mac mini, as the funnel carries it there; its record is not read again in between.
    // The Mac mini knows itself by its computer id, as it does on the account (a file named by its own copy goes to it).
    mac.runtime.elsewhere = { here: () => MINI, computers: () => [], keptOff: () => [] } as unknown as typeof mac.runtime.elsewhere;
    const carried = async (op: 'project.fileAdd' | 'project.change', args: never) => ({ result: await mac.runtime.held.receive(op, args, LAPTOP.id), machine: MINI.id });
    const deps = { material: laptop.workspace.projectMaterial, files: laptop.runtime.projectFiles, across: laptop.runtime.accountMaterial, open: async () => ({ status: 204 }), carry: { fileAdd: (a: unknown) => carried('project.fileAdd', a as never), change: (a: unknown) => carried('project.change', a as never) } };
    const route = (method: string, tail: string[], req: unknown = {}) => projectMaterialRoute(['', 'projects', away, ...tail], method, req as never, new URL('http://x/?name=plan.md&addId=a1'), async () => ({}), deps);
    const spec = (await laptop.runtime.accountMaterial.filesView(away))!.elsewhere!.find((f) => f.name === 'spec.md')!;

    // Removed: gone from the answer though the replica still lists it; the other computer's file stays.
    const removed = (await route('DELETE', ['files', 'elsewhere', MINI.id, spec.id]))!.body as { files: { files: unknown[]; elsewhere?: { name: string; on: Machine }[] } };
    expect(names(removed.files)).toEqual(['notes.md@Worker node 1']);
    expect(removed.files.files).toEqual([]);
    // Put back after the replica learnt of the removal: in the answer though the replica does not list it yet.
    await held.run();
    await replica.run();
    expect(names((await laptop.runtime.accountMaterial.filesView(away))!)).toEqual(['notes.md@Worker node 1']);
    const back = (await route('POST', ['files', 'elsewhere', MINI.id, spec.id, 'restore']))!.body as typeof removed;
    expect(names(back.files)).toEqual(['notes.md@Worker node 1', 'spec.md@Mac mini']);

    // Added from the laptop: listed as the Mac mini's file, opened through it, never as one of this computer's own.
    await held.run();
    await replica.run();
    const upload = Object.assign(Readable.from([Buffer.from('# Plan')]), { headers: { 'content-type': 'text/markdown', 'content-length': '6' } });
    const added = (await route('POST', ['files'], upload))!;
    expect(added.status).toBe(201);
    const view = (added.body as typeof removed).files;
    expect(view.files).toEqual([]);
    expect(names(view)).toEqual(['notes.md@Worker node 1', 'plan.md@Mac mini', 'spec.md@Mac mini']);
    expect(view.elsewhere!.find((f) => f.name === 'plan.md')).toMatchObject({ on: MINI, projectId: 'p-mac' });
  });

  it('offers Open on a file just put back on another computer only once its entry there says it can be opened here', async () => {
    const { service, keys, mac, held } = await setUp({ ...DEFAULT_HELD_PREFS, attachments: true });
    mac.runtime.elsewhere = { here: () => MINI, computers: () => [], keptOff: () => [] } as unknown as typeof mac.runtime.elsewhere;
    const spec = await mac.runtime.projectFiles.add('p-mac', { name: 'spec.md', bytes: Buffer.from('# The spec') });
    const secret = await mac.runtime.projectFiles.add('p-mac', { name: 'deploy.env', bytes: Buffer.from(`TOKEN=${TOKEN}\n`) });
    await held.run();
    const laptop = computer(LAPTOP, null);
    const replica = reader(service, keys, laptop);
    await replica.run();
    const away = `account|${REPO}`;
    const carried = async (args: unknown) => ({ result: await mac.runtime.held.receive('project.change', args as never, LAPTOP.id), machine: MINI.id });
    const deps = { material: laptop.workspace.projectMaterial, files: laptop.runtime.projectFiles, across: laptop.runtime.accountMaterial, open: async () => ({ status: 204 }), carry: { fileAdd: async () => { throw new Error('not used'); }, change: carried } };
    const route = async (method: string, tail: string[]) => ((await projectMaterialRoute(['', 'projects', away, 'files', 'elsewhere', MINI.id, ...tail], method, {} as never, new URL('http://x/'), async () => ({}), deps))!.body as { files: { elsewhere?: { id: string; note: string | null }[] } }).files;
    const noteOf = (view: { elsewhere?: { id: string; note: string | null }[] }, id: string) => view.elsewhere!.find((f) => f.id === id)!.note;

    // Put back after the laptop learnt it was gone: its entry has not arrived, so no Open, which would fail.
    await route('DELETE', [spec.id]);
    await held.run();
    await replica.run();
    expect(noteOf(await route('POST', [spec.id, 'restore']), spec.id)).toBe(fileOnItsWayText('Mac mini'));
    expect(await laptop.runtime.accountMaterial.elsewherePath(away, MINI.id, spec.id)).toBeNull();
    // Its entry arrives: Open, and it opens.
    await held.run();
    await replica.run();
    expect(noteOf((await laptop.runtime.accountMaterial.filesView(away))!, spec.id)).toBeNull();
    expect(await laptop.runtime.accountMaterial.elsewherePath(away, MINI.id, spec.id)).not.toBeNull();

    // A file withheld for a key, put back while its entry still says so: no Open, and it says why.
    await route('DELETE', [secret.id]);
    expect(noteOf(await route('POST', [secret.id, 'restore']), secret.id)).toBe('Not sent here: it looks like it holds a key. It is on Mac mini.');
  });

  it('tells every window when a project’s material changed, here or on another computer, and only then', async () => {
    const { service, keys, mac, held } = await setUp();
    const here: string[] = [];
    mac.workspace.projectMaterial.onChange((id) => here.push(id));
    await mac.workspace.projectMaterial.setInstructions('p-mac', 'First.');
    const file = await mac.runtime.projectFiles.add('p-mac', { name: 'a.md', bytes: Buffer.from('a') });
    await mac.runtime.projectFiles.remove('p-mac', file.id);
    await mac.runtime.projectFiles.restore('p-mac', file.id);
    expect(here).toEqual(['p-mac', 'p-mac', 'p-mac', 'p-mac']);

    await held.run();
    const node = computer(NODE, 'p-node');
    await node.ready;
    let told = 0;
    node.workspace.accountProjects.onMaterial(() => told++);
    const sync = reader(service, keys, node);
    await sync.run();
    expect(told).toBe(1);
    await held.run();
    await sync.run();
    expect(told).toBe(1);
    await mac.workspace.projectMaterial.setInstructions('p-mac', 'Second.');
    await held.run();
    await sync.run();
    expect(told).toBe(2);
  });
});
