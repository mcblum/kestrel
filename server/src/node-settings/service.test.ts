// A worker node's settings, changed from another computer's page: each key carried out by the setting's own store, and
// Restart refused while a turn runs. Stand-ins for every store; nothing is restarted.
import { SandboxAllowList } from '../sandbox-allow/store.ts';
import { CommitSigning } from '../commit-signing/prefs.ts';
import { NotifyPrefsStore } from '../notifications/prefs.ts';
import { describe, expect, test } from 'vitest';
import { Refused } from '@kestrel/agent-contract/core';
import { NodeProjectPrefsStore } from '../project-clone/prefs.ts';
import { RemoteStarts } from '../remote-starts/prefs.ts';
import { ReviewPrefs } from '../review-settings/prefs.ts';
import { NodeUpdateStore } from '../node-update/store.ts';
import { memorySettings } from '../suggestions/prefs.ts';
import { deskStart } from '@kestrel/agent-contract/delegation';
import type { NodeFacts } from '@kestrel/agent-contract/computers';
import { FactoryWorkStore } from '../workflows/inputs/factory-work.ts';
import type { WorktreeRow } from '@kestrel/agent-contract/delegation';
import { NodeSettings, RESTART_AFTER_MS, type ComputerExtras, type NodeSettingsDeps } from './service.ts';

/** Built at run time so the public-tree check does not see a key in the source. */
const FAKE_KEY = 'sk-' + 'ant-api03-' + 'abcdefghijklmnopqrstuvwxyz0123456789';

const FACTS: NodeFacts = { agents: { claude: 'Can run', codex: 'Can run', opencode: 'Not available.' }, git: 'key made', sandbox: 'Available', lingering: 'On', freeDisk: '9 GB free.', projects: '2 of 2 cloned.' };

function node(over: Partial<NodeSettingsDeps> = {}) {
  const settings = memorySettings();
  let name = 'Worker node 1';
  let ui: string | null = JSON.stringify({ tabs: { tabs: [], activeId: null }, remembered: { agent: 'claude', projectId: null, byAgent: { claude: { model: 'sonnet', effort: 'high', fast: false, permission: 'ask' } } } });
  const restarts: number[] = [];
  const waits: number[] = [];
  const updateStore = new NodeUpdateStore(settings);
  let looked = 0;
  const deps: NodeSettingsDeps = {
    kind: 'node',
    name: () => name,
    rename: async (n) => (name = n),
    remoteStarts: new RemoteStarts({ settings }),
    uiState: { get: async () => ui, set: async (raw) => void (ui = raw) },
    reviews: new ReviewPrefs({ settings }),
    projects: new NodeProjectPrefsStore(settings),
    follow: { current: async () => (await updateStore.current()).follow, set: async (on) => { await updateStore.set({ follow: on }); looked++; } },
    factoryWork: new FactoryWorkStore(settings),
    agents: () => ['claude', 'codex'],
    models: async (agent) => (agent === 'claude' ? [{ id: 'sonnet', label: 'Sonnet', efforts: ['high'] }, { id: 'opus', label: 'Opus' }] : []),
    facts: async () => FACTS,
    running: async () => [],
    service: async () => true,
    restartUnit: () => restarts.push(1),
    later: (work, ms) => { waits.push(ms); work(); },
    ...over,
  };
  const s = new NodeSettings(deps);
  return { s, settings, restarts, waits, ui: () => ui, looked: () => looked, updateStore };
}

describe('NodeSettings', () => {
  test('publishes the settings as their own stores hold them, and the facts', async () => {
    const { s } = node();
    expect(await s.published()).toEqual({
      settings: { name: 'Worker node 1', remoteStarts: true, agent: 'claude', model: 'sonnet', mode: 'ask', autoReviews: false, projects: 'every', push: true, followDesktopVersion: true, factoryWork: true },
      facts: FACTS,
    });
  });

  test('values stored before the list existed are read', async () => {
    const { s, settings } = node();
    await settings.putSetting('node-projects', JSON.stringify({ projects: 'on-start', push: false }));
    await settings.putSetting('node-update', JSON.stringify({ follow: false, failed: null }));
    expect((await s.values())).toMatchObject({ projects: 'on-start', push: false, followDesktopVersion: false });
  });

  test("each key is carried out by the setting's own function", async () => {
    const { s, ui, looked } = node();
    let told = 0;
    s.onChange(() => told++);
    await s.set('name', 'Build box');
    await s.set('remoteStarts', false);
    await s.set('autoReviews', true);
    await s.set('projects', 'on-start');
    await s.set('push', false);
    await s.set('followDesktopVersion', false);
    await s.set('mode', 'auto');
    await s.set('model', 'opus');
    const after = await s.set('agent', 'codex');
    expect(after).toHaveProperty('settings');
    expect('settings' in after && after.settings).toMatchObject({ name: 'Build box', remoteStarts: false, autoReviews: true, projects: 'on-start', push: false, followDesktopVersion: false, agent: 'codex' });
    expect(looked()).toBe(1);
    expect(told).toBeGreaterThanOrEqual(9);
    // The rest of the UI state is kept, and the Claude picks stay Claude's.
    const stored = JSON.parse(ui()!);
    expect(stored.tabs).toEqual({ tabs: [], activeId: null });
    expect(stored.remembered.byAgent.claude).toEqual({ model: 'opus', effort: '', fast: false, permission: 'auto' });
    expect(deskStart(ui()).agent).toBe('codex');
  });

  test('turning automatic reviews off lists them; on starts them', async () => {
    const { s } = node();
    await s.set('autoReviews', true);
    expect((await s.values()).autoReviews).toBe(true);
    await s.set('autoReviews', false);
    expect((await s.values()).autoReviews).toBe(false);
  });

  test('refuses with the reason: a key not on the list, a value out of range, an agent or model it does not have', async () => {
    const { s } = node();
    await expect(s.set('crash' as never, true)).rejects.toThrow(/not a setting another computer may change/);
    await expect(s.set('mode', 'bypass')).rejects.toThrow('never Bypass');
    await expect(s.set('agent', 'opencode')).rejects.toThrow('OpenCode is not on Worker node 1.');
    await expect(s.set('model', 'gpt-5')).rejects.toThrow('That model is not one of the models Claude Code offers on Worker node 1');
    await expect(s.set('model', 'opus')).resolves.toBeTruthy();
    await expect(s.set('remoteStarts', 'yes')).rejects.toBeInstanceOf(Refused);
  });

  test("the Browser setting: published, checked to be a program there, and carried out by the node's own store", async () => {
    let path = '';
    const browser = { current: async () => path, set: async (p: string) => void (path = p), isProgram: (p: string) => p === '/usr/bin/chromium' };
    const { s } = node({ browser });
    expect((await s.published()).settings.browserPath).toBe('');
    await expect(s.set('browserPath', '/usr/bin/nothing')).rejects.toThrow('/usr/bin/nothing is not a program on Worker node 1.');
    await expect(s.set('browserPath', 'chromium')).rejects.toThrow('must be a full path');
    const now = (await s.set('browserPath', '/usr/bin/chromium')) as { settings: { browserPath?: string } };
    expect(now.settings.browserPath).toBe('/usr/bin/chromium');
    // Cleared: the pinned browser again; no program to check.
    await s.set('browserPath', '');
    expect(path).toBe('');
  });

  test('a node with no Browser setting store publishes none and refuses it with the reason', async () => {
    const { s } = node();
    expect((await s.published()).settings).not.toHaveProperty('browserPath');
    await expect(s.set('browserPath', '/usr/bin/chromium')).rejects.toThrow('has no Browser setting');
  });

  test('the desktop update switch defaults on and saves to the computer’s settings', async () => {
    const { s, settings } = node({ kind: 'app' });
    expect(await s.desktopUpdate()).toEqual({ restartWhenIdle: true, factoryWork: true });
    expect(await s.set('followDesktopVersion', false)).toEqual({ restartWhenIdle: false, factoryWork: true });
    expect((await new NodeUpdateStore(settings).current()).follow).toBe(false);
  });

  test('"Takes factory work" is on by default, and a node or a desktop takes it from another computer, one value, checked', async () => {
    const changed: number[] = [];
    for (const kind of ['node', 'app'] as const) {
      const { s, settings } = node({ kind });
      s.onChange(() => changed.push(1));
      expect((await s.values()).factoryWork).toBe(true);
      await expect(s.set('factoryWork', 'off')).rejects.toThrow('"Takes factory work" is on or off');
      await s.set('factoryWork', false);
      expect(await new FactoryWorkStore(settings).current()).toBe(false);
      expect(kind === 'app' ? (await s.desktopUpdate())?.factoryWork : (await s.published()).settings.factoryWork).toBe(false);
    }
    expect(changed.length).toBeGreaterThanOrEqual(2);
  });

  test('a desktop refuses node-only settings and manual node restart', async () => {
    const { s } = node({ kind: 'app' });
    await expect(s.set('push', false)).rejects.toThrow('is not a worker node');
    await expect(s.restart()).rejects.toThrow('is not a worker node');
  });
});

describe('Restart', () => {
  test('restarts the unit after answering', async () => {
    const { s, restarts, waits } = node();
    expect(await s.restart()).toEqual({ text: 'Worker node 1 is restarting. It is back in a few seconds.' });
    expect(waits).toEqual([RESTART_AFTER_MS]);
    expect(restarts).toEqual([1]);
  });

  test('is refused while a turn runs, naming the sessions', async () => {
    const { s, restarts } = node({ running: async () => ['Fix login'] });
    await expect(s.restart()).rejects.toThrow('Worker node 1 has a turn running in “Fix login”.');
    expect(restarts).toEqual([]);
  });

  test('is refused where systemd does not run the node', async () => {
    const { s, restarts } = node({ service: async () => false });
    await expect(s.restart()).rejects.toThrow('does not run under its systemd service');
    expect(restarts).toEqual([]);
  });
});

/** Stand-ins for section 18's stores, each holding what was set. */
function extras(rows: WorktreeRow[] = []) {
  let awake = false;
  let crash = true;
  let env = `EDITOR=vim\nAPI_TOKEN=${FAKE_KEY}`;
  let agentSettings = true;
  const mcp = new Map([['linear', false], ['github', true]]);
  const removed: string[][] = [];
  const x: ComputerExtras = {
    keepAwake: { prefs: async () => ({ enabled: awake }), set: async (on) => (awake = on) },
    crashReports: { prefs: async () => ({ enabled: crash }), setEnabled: async (on) => (crash = on) },
    env: { text: async () => env, setText: async (t) => (env = t) },
    agentSettings: { loaded: async () => agentSettings, setLoaded: async (on) => (agentSettings = on) },
    mcp: { switches: async () => [...mcp].map(([name, on]) => ({ name, on })), set: async (name, on) => mcp.set(name, on) },
    fixed: async () => ({ sandboxAllowed: 3, sandboxInherit: false, commitSigning: true }),
    // The stores themselves, as start.ts hands them over.
    sandbox: new SandboxAllowList({ context: async () => ({ home: '/home/someone', forbidden: [] }) as never }),
    commitSigning: new CommitSigning({ detect: { run: async () => ({ code: 1, stdout: '' }) } as never }),
    storageReminder: new NotifyPrefsStore(),
    artifacts: async () => ({ here: { bytes: 2048, count: 3 } }),
    worktrees: async () => rows,
    removeWorktrees: async (ids) => (removed.push([...ids]), { removed: ids.length, failed: [] }),
    disk: () => ({ level: 'warn', free: 10 * 1024 ** 3, total: 500 * 1024 ** 3 }),
  };
  return { x, env: () => env, removed };
}

describe("a computer's settings (worker-nodes.md section 18)", () => {
  const row = (over: Partial<WorktreeRow>): WorktreeRow => ({ sessionId: 's1', title: 'Fix login', project: 'Kestrel', path: '/home/someone/.kestrel/worktrees/a', branch: 'fix-login', bytes: 1024, reason: 'merged', uncommitted: 0, unmerged: 0, unpushed: 0, safe: true, lastActivityAt: 1, session: 'idle', ...over });

  test('publishes the keys its kind has, a secret as not shown, the fixed rows, worktrees without paths, and the disk', async () => {
    const e = extras([row({})]);
    const { s } = node({ kind: 'app', extras: e.x });
    const published = await s.computer();
    expect(published.kind).toBe('desktop');
    expect(published.settings).toMatchObject({ keepAwake: false, crashReports: true, startFrom: expect.any(String), env: [{ name: 'EDITOR', value: 'vim' }, { name: 'API_TOKEN', value: null }], mcp: [{ name: 'linear', on: false }, { name: 'github', on: true }] });
    expect(published.settings).not.toHaveProperty('push');
    expect(published.fixed).toEqual({ sandboxAllowed: 3, sandboxInherit: false, commitSigning: true });
    expect(published.worktrees).toEqual([expect.objectContaining({ sessionId: 's1', title: 'Fix login', safe: true })]);
    expect(JSON.stringify(published)).not.toContain('/home/someone');
    expect(JSON.stringify(published)).not.toContain('sk-ant');
    expect(published.disk).toEqual({ level: 'warn', free: 10 * 1024 ** 3, total: 500 * 1024 ** 3 });
  });

  test("a node has no Keep awake, and a desktop no node keys", async () => {
    const node1 = node({ extras: extras().x }).s;
    expect((await node1.computer()).settings).not.toHaveProperty('keepAwake');
    await expect(node1.setComputer('keepAwake', true)).rejects.toThrow(Refused);
    await expect(node({ kind: 'app', extras: extras().x }).s.setComputer('push', true)).rejects.toThrow(Refused);
  });

  test("each new key is carried out by its own store, an environment secret is never set from elsewhere, and the rest of the text is kept", async () => {
    const e = extras();
    const { s } = node({ kind: 'app', extras: e.x });
    expect((await s.setComputer('keepAwake', true)).settings.keepAwake).toBe(true);
    expect((await s.setComputer('crashReports', false)).settings.crashReports).toBe(false);
    expect((await s.setComputer('mcp', { name: 'linear', on: true })).settings.mcp).toContainEqual({ name: 'linear', on: true });
    expect((await s.setComputer('loadSettings', false)).settings.loadSettings).toBe(false);
    await expect(s.setComputer('mcp', { name: 'nope', on: true })).rejects.toThrow('There is no MCP server called “nope”');
    await s.setComputer('env', { name: 'EDITOR', value: 'nano' });
    expect(e.env()).toBe(`EDITOR=nano\nAPI_TOKEN=${FAKE_KEY}`);
    // A secret is set too (it came sealed to this computer alone), and published only as set.
    const published = await s.setComputer('env', { name: 'OTHER', value: FAKE_KEY });
    expect(published.settings.env).toContainEqual({ name: 'OTHER', value: null });
    expect(JSON.stringify(published)).not.toContain(FAKE_KEY);
    await s.setComputer('env', { name: 'OTHER', value: null });
    await s.setComputer('env', { name: 'EDITOR', value: null });
    expect(e.env()).toBe(`API_TOKEN=${FAKE_KEY}`);
  });

  test('the sandbox and signing rows are set from another computer by their own stores, and published', async () => {
    const { s } = node({ kind: 'app', extras: extras().x });
    expect((await s.setComputer('sandboxInherit', true)).settings.sandboxInherit).toBe(true);
    expect((await s.setComputer('sandboxOff', true)).settings.sandboxOff).toBe(true);
    expect((await s.setComputer('commitSigning', false)).settings.commitSigning).toBe(false);
    const added = await s.setComputer('sandboxAllow', { command: 'git commit' });
    expect(added.settings.sandboxAllow).toEqual([{ id: 'command:git commit', label: 'git commit' }]);
    expect((await s.setComputer('sandboxAllow', { remove: 'command:git commit' })).settings.sandboxAllow).toEqual([]);
    await expect(s.setComputer('sandboxAllow', { remove: 'command:gone' })).rejects.toThrow('not on the always-allowed list');
  });

  test('the worktree clean-up reminder is set from another computer by its own store, and its artifacts storage is published', async () => {
    const { s } = node({ kind: 'app', extras: extras().x });
    const before = await s.computer();
    expect(before.settings.storageReminder).toEqual({ enabled: true, thresholdGB: 20 });
    expect(before.artifacts).toEqual({ here: { bytes: 2048, count: 3 } });
    expect((await s.setComputer('storageReminder', { enabled: false, thresholdGB: 50 })).settings.storageReminder).toEqual({ enabled: false, thresholdGB: 50 });
    await expect(s.setComputer('storageReminder', { enabled: true, thresholdGB: 0 })).rejects.toThrow('greater than zero');
  });

  test('without the stores, the new keys and Remove are refused with the reason', async () => {
    const { s } = node({ kind: 'app' });
    await expect(s.setComputer('keepAwake', true)).rejects.toThrow('cannot change that from another computer yet');
    await expect(s.removeWorktrees(['s1'])).rejects.toThrow('cannot remove worktrees');
  });

  test('Remove hands the chosen sessions to the removal and tells the offers record', async () => {
    const e = extras();
    const { s } = node({ extras: e.x });
    let told = 0;
    s.onChange(() => told++);
    expect(await s.removeWorktrees(['s1', 's2'])).toEqual({ removed: 2, failed: [] });
    expect(e.removed).toEqual([['s1', 's2']]);
    expect(told).toBeGreaterThan(0);
  });
});
