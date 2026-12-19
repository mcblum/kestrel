// Set-up records on the service (setup-records.ts): each computer writes its own sealed record under
// `tag("setup|<id>")` through the held-record routes, rewrites it only when it changed, and reads the
// others' records back; the service sees ciphertext only. With no account nothing reads the machine
// and nothing reaches the service.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memorySettings } from '../../suggestions/prefs.ts';
import { setupListOf } from '../../shared/setup-list.ts';
import { setupLabel, SETUP_RECORD_VERSION, type SetupRecord } from '@kestrel/agent-contract/shared/setup-record';
import { SETUP_FILES_VERSION, setupFilesLabel, type SetupFileRecord } from '../../shared/setup-files.ts';
import { tagOf } from '../account-key.ts';
import { newIdentity } from '../keys.ts';
import { connectRoute } from './api.ts';
import { AccountKeys, type KeysTrust } from './account-keys.ts';
import { FakeHeldService, FakeIdentity, FakeService, fakeListener, tokensFor } from './connect-fakes.ts';
import { CONNECT_PREFS_KEY, KestrelConnect } from './connect.ts';
import { HeldApi } from './held-api.ts';
import { SetupRecords } from './setup-records.ts';
import { ServiceRefusal } from './service.ts';
import { memoryVault } from './vault.ts';

afterEach(() => vi.useRealTimers());

const LAPTOP = 'laptop-1';
const MINI = 'mini-1';

function recordOf(id: string, name: string, extra: Partial<SetupRecord> = {}): SetupRecord {
  return {
    v: SETUP_RECORD_VERSION,
    kind: 'setup',
    machine: { id, name, platform: 'mac' },
    readAt: 1,
    agents: [],
    hosts: [],
    git: { name: null, email: null, signs: false, format: null, signingKey: null },
    ssh: { hosts: [], keyFiles: [] },
    mcp: [],
    files: [],
    tools: [],
    projects: [],
    problems: [],
    ...extra,
  };
}

/** One account key, opened by the laptop; the Mac mini is given the same key (as joining does). */
async function account() {
  const service = new FakeHeldService();
  service.addDevice(LAPTOP, 'MacBook Pro', 'desktop');
  service.addDevice(MINI, 'Mac mini', 'desktop');
  service.addDevice('phone-1', 'iPhone', 'phone');
  const identity = newIdentity();
  let trust: KeysTrust | null = null;
  const keys = new AccountKeys({
    api: () => new HeldApi((m, p, b) => service.call(LAPTOP, m, p, b)),
    me: () => ({ id: LAPTOP, name: 'MacBook Pro', identity }),
    trust: () => trust,
    saveTrust: async (next) => void (trust = next),
    changed: () => undefined,
  });
  await keys.sync();
  const records = (id: string, name: string, read: () => SetupRecord) =>
    new SetupRecords({ api: () => new HeldApi((m, p, b) => service.call(id, m, p, b)), key: () => keys.ready(), keyFor: (g) => keys.keyFor(g), desk: () => ({ id, name }), inventory: async () => read() });
  return { service, keys, records };
}

describe('set-up records', () => {
  it('are written sealed under the machine tag and read back by the other machine', async () => {
    const { service, keys, records } = await account();
    let laptop = recordOf(LAPTOP, 'MacBook Pro', { agents: [{ agent: 'codex', state: 'ready' }], mcp: [{ name: 'home-assistant', scope: 'user', transport: 'stdio', command: 'uvx', args: ['mcp-ha'], url: null, env: ['HOMEASSISTANT_TOKEN'], headers: [], blanks: [{ kind: 'env', name: 'HOMEASSISTANT_TOKEN' }], appProgram: null }] });
    const onLaptop = records(LAPTOP, 'MacBook Pro', () => laptop);
    await onLaptop.write();
    const id = tagOf(keys.ready()!.idKey, setupLabel(LAPTOP));
    const stored = service.records.get(id)!;
    expect(stored).toMatchObject({ session: null, project: null });
    // Sealed: the service sees neither the server's name nor the secret's.
    expect(stored.body).not.toContain('home-assistant');
    expect(stored.body).not.toContain('HOMEASSISTANT');

    const onMini = records(MINI, 'Mac mini', () => recordOf(MINI, 'Mac mini', { agents: [{ agent: 'codex', state: 'signed-out' }] }));
    const devices = await new HeldApi((m, p, b) => service.call(MINI, m, p, b)).devices();
    const { here, others } = await onMini.read(devices);
    expect(here.machine.name).toBe('Mac mini');
    expect(others.map((o) => o.machine.name)).toEqual(['MacBook Pro']);

    const list = setupListOf(here, others, { tool: () => false });
    expect(list.lines.find((l) => l.id === 'agent:codex')).toMatchObject({ kind: 'here', done: false, action: { kind: 'sign-in', agent: 'codex' }, from: ['MacBook Pro'] });
    expect(list.lines.find((l) => l.id === 'mcp:home-assistant')).toMatchObject({ kind: 'bring', secrets: ['HOMEASSISTANT_TOKEN'], done: false });

    // Unchanged: not written again. Changed: written again.
    const puts = () => service.calls.filter((c) => c.startsWith('PUT /held/records/')).length;
    const before = puts();
    await onLaptop.write();
    expect(puts()).toBe(before);
    laptop = { ...laptop, readAt: 99 };
    await onLaptop.write();
    expect(puts()).toBe(before);
    laptop = { ...laptop, agents: [] };
    await onLaptop.write();
    expect(puts()).toBe(before + 1);
  });

  it('switching sync off after a restart removes every record published before, one already gone included', async () => {
    const { service, keys } = await account();
    const key = keys.ready()!;
    const listed: SetupRecord['files'] = [
      { agent: 'claude', kind: 'instructions', path: '~/.claude/CLAUDE.md', files: 1, keyAt: null, env: [], plugins: [] },
      { agent: 'claude', kind: 'skill', path: '~/.claude/skills/deploy', files: 2, keyAt: null, env: [], plugins: [] },
      { agent: 'codex', kind: 'rules', path: '~/.codex/rules', files: 1, keyAt: null, env: [], plugins: [] },
    ];
    const lines = ['file:~/.claude/CLAUDE.md', 'files:claude:skill', 'files:codex:rules'];
    const made = (read: () => SetupRecord, files: () => readonly SetupFileRecord[]) =>
      new SetupRecords({ api: () => new HeldApi((m, p, b) => service.call(LAPTOP, m, p, b)), key: () => keys.ready(), keyFor: (g) => keys.keyFor(g), desk: () => ({ id: LAPTOP, name: 'MacBook Pro' }), inventory: async () => read(), fileRecords: files });
    const fileRecord = (line: string): SetupFileRecord => ({ v: SETUP_FILES_VERSION, kind: 'setup-files', machine: LAPTOP, line, agent: 'claude', files: [{ path: '~/x', text: 'x' }], blanks: [], skipped: [] });
    await made(() => recordOf(LAPTOP, 'MacBook Pro', { files: listed }), () => lines.map(fileRecord)).write();
    const ids = [setupLabel(LAPTOP), ...lines.map((line) => setupFilesLabel(LAPTOP, line))].map((label) => tagOf(key.idKey, label));
    expect(ids.every((id) => service.records.has(id))).toBe(true);

    // Restarted: nothing remembered of what was written, and two of the files are no longer on this computer.
    // One file record has gone from the service already, which answers 404 and must not stop the rest.
    service.records.delete(ids[2]!);
    const restarted = made(() => recordOf(LAPTOP, 'MacBook Pro', { files: [listed[0]!] }), () => [fileRecord(lines[0]!)]);
    await restarted.withdraw(key);
    expect(ids.filter((id) => service.records.has(id))).toEqual([]);
    // Withdrawing again, with nothing left, is not an error.
    await restarted.withdraw(key);
  });

  it('remembers across a restart which file records it published, when neither its record nor this computer says any more', async () => {
    const { service, keys } = await account();
    const key = keys.ready()!;
    let kept: readonly string[] = [];
    const published = { read: async () => kept, write: async (lines: readonly string[]) => void (kept = lines) };
    const line = 'file:~/.claude/CLAUDE.md';
    const file: SetupRecord['files'][number] = { agent: 'claude', kind: 'instructions', path: '~/.claude/CLAUDE.md', files: 1, keyAt: null, env: [], plugins: [] };
    const made = (read: () => SetupRecord, files: () => readonly SetupFileRecord[]) =>
      new SetupRecords({ api: () => new HeldApi((m, p, b) => service.call(LAPTOP, m, p, b)), key: () => keys.ready(), keyFor: (g) => keys.keyFor(g), desk: () => ({ id: LAPTOP, name: 'MacBook Pro' }), inventory: async () => read(), fileRecords: files, published });
    await made(() => recordOf(LAPTOP, 'MacBook Pro', { files: [file] }), () => [{ v: SETUP_FILES_VERSION, kind: 'setup-files', machine: LAPTOP, line, agent: 'claude', files: [{ path: '~/x', text: 'x' }], blanks: [], skipped: [] }]).write();
    expect(kept).toEqual([line]);
    const mainId = tagOf(key.idKey, setupLabel(LAPTOP));
    const fileId = tagOf(key.idKey, setupFilesLabel(LAPTOP, line));
    // The computer's own record is gone from the service, the file is gone from the computer, and Kestrel restarted.
    service.records.delete(mainId);
    await made(() => recordOf(LAPTOP, 'MacBook Pro'), () => []).withdraw(key);
    expect(service.records.has(fileId)).toBe(false);
    expect(kept).toEqual([]);
  });

  it('keeps what it published when a withdrawal fails part-way, so the next one still removes it all', async () => {
    const { service, keys } = await account();
    const key = keys.ready()!;
    let kept: readonly string[] = ['file:~/a', 'file:~/b'];
    const published = { read: async () => kept, write: async (lines: readonly string[]) => void (kept = lines) };
    let fail = true;
    const api = new HeldApi((m, p, b) => {
      if (fail && m === 'DELETE') throw new ServiceRefusal(503, 'unavailable', 'The service is busy.');
      return service.call(LAPTOP, m, p, b);
    });
    const records = new SetupRecords({ api: () => api, key: () => keys.ready(), keyFor: (g) => keys.keyFor(g), desk: () => ({ id: LAPTOP, name: 'MacBook Pro' }), inventory: async () => recordOf(LAPTOP, 'MacBook Pro'), fileRecords: () => [], published });
    await expect(records.withdraw(key)).rejects.toThrow(/busy/);
    expect(kept).toEqual(['file:~/a', 'file:~/b']);
    fail = false;
    await records.withdraw(key);
    expect(kept).toEqual([]);
  });

  it('deletes nothing while a source cannot be read, so records from before the note are still removed on the retry', async () => {
    const { service, keys } = await account();
    const key = keys.ready()!;
    const listed: SetupRecord['files'] = [
      { agent: 'claude', kind: 'instructions', path: '~/.claude/CLAUDE.md', files: 1, keyAt: null, env: [], plugins: [] },
      { agent: 'codex', kind: 'rules', path: '~/.codex/rules', files: 1, keyAt: null, env: [], plugins: [] },
    ];
    const lines = ['file:~/.claude/CLAUDE.md', 'files:codex:rules'];
    const fileRecord = (line: string): SetupFileRecord => ({ v: SETUP_FILES_VERSION, kind: 'setup-files', machine: LAPTOP, line, agent: 'claude', files: [{ path: '~/x', text: 'x' }], blanks: [], skipped: [] });
    // As a build from before the note left it: the records are on the service and nothing is noted here.
    await new SetupRecords({ api: () => new HeldApi((m, p, b) => service.call(LAPTOP, m, p, b)), key: () => keys.ready(), keyFor: (g) => keys.keyFor(g), desk: () => ({ id: LAPTOP, name: 'MacBook Pro' }), inventory: async () => recordOf(LAPTOP, 'MacBook Pro', { files: listed }), fileRecords: () => lines.map(fileRecord) }).write();
    const ids = [setupLabel(LAPTOP), ...lines.map((line) => setupFilesLabel(LAPTOP, line))].map((label) => tagOf(key.idKey, label));

    // Upgraded and restarted: the files are no longer on this computer, so only its own record names them.
    let kept: readonly string[] = [];
    let failing: 'service' | 'note' | 'computer' | null = 'service';
    const published = {
      read: async () => {
        if (failing === 'note') throw new Error('the settings could not be read');
        return kept;
      },
      write: async (next: readonly string[]) => void (kept = next),
    };
    const api = new HeldApi((m, p, b) => {
      if (failing === 'service' && m !== 'DELETE') throw new ServiceRefusal(503, 'unavailable', 'The service is busy.');
      return service.call(LAPTOP, m, p, b);
    });
    const upgraded = new SetupRecords({
      api: () => api, key: () => keys.ready(), keyFor: (g) => keys.keyFor(g), desk: () => ({ id: LAPTOP, name: 'MacBook Pro' }), fileRecords: () => [], published,
      inventory: async () => {
        if (failing === 'computer') throw new Error('this computer could not be read');
        return recordOf(LAPTOP, 'MacBook Pro');
      },
    });
    for (const [source, words] of [['service', /busy/], ['note', /settings could not be read/], ['computer', /could not be read/]] as const) {
      failing = source;
      await expect(upgraded.withdraw(key)).rejects.toThrow(words);
      // Its own record included: it is what still says which file records exist.
      expect(ids.every((id) => service.records.has(id))).toBe(true);
    }
    failing = null;
    await upgraded.withdraw(key);
    expect(ids.filter((id) => service.records.has(id))).toEqual([]);
  });

  it('ignores a record that claims to be another machine', async () => {
    const { records } = await account();
    await records(LAPTOP, 'MacBook Pro', () => recordOf('someone-else', 'Imposter')).write();
    const { others } = await records(MINI, 'Mac mini', () => recordOf(MINI, 'Mac mini')).read([
      { id: LAPTOP, name: 'MacBook Pro', kind: 'desktop' },
      { id: MINI, name: 'Mac mini', kind: 'desktop' },
    ]);
    expect(others).toEqual([]);
  });

  it('refuses with the reason while there is no service or key', async () => {
    const inventory = vi.fn(async () => recordOf(LAPTOP, 'x'));
    const records = new SetupRecords({ api: () => null, key: () => null, keyFor: () => Buffer.alloc(32), desk: () => null, inventory });
    await expect(records.write()).rejects.toThrow(/Kestrel Connect on, signed in/);
    records.refresh();
    expect(inventory).not.toHaveBeenCalled();
  });
});

describe('with no account', () => {
  it('never reads the machine and calls nothing', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-24T12:00:00Z') });
    const service = new FakeService();
    const settings = memorySettings();
    await settings.putSetting(CONNECT_PREFS_KEY, JSON.stringify({ enabled: true }));
    const inventory = vi.fn(async () => recordOf(LAPTOP, 'x'));
    const tool = vi.fn(() => true);
    const connect = new KestrelConnect({ vault: memoryVault(), identity: new FakeIdentity(), service, settings, computerName: 'Desk', listen: fakeListener().listen, setup: { inventory, checks: { tool } } });
    await connect.start();
    connect.setupRefresh();
    const answer = await connectRoute(['api', 'connect', 'setup'], 'GET', async () => ({}), connect);
    expect(answer?.status).toBe(409);
    expect(await connectRoute(['api', 'connect', 'setup', 'record'], 'POST', async () => ({}), connect)).toEqual({ status: 204 });
    await vi.runOnlyPendingTimersAsync();
    expect(inventory).not.toHaveBeenCalled();
    expect(tool).not.toHaveBeenCalled();
    expect(service.sockets).toHaveLength(0);
    expect(service.seen).toEqual([]);
    expect(service.held.calls).toEqual([]);
    await connect.close();
  });

  it('signed in but not connected, still reads nothing', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-24T12:00:00Z') });
    const service = new FakeService();
    const inventory = vi.fn(async () => recordOf(LAPTOP, 'x'));
    const connect = new KestrelConnect({ vault: memoryVault({ tokens: tokensFor(0, Date.now()), device: null }), identity: new FakeIdentity(), service, settings: memorySettings(), computerName: 'Desk', listen: fakeListener().listen, setup: { inventory, checks: { tool: () => true } } });
    await connect.start();
    connect.setupRefresh();
    await expect(connect.setupList()).rejects.toThrow(/connected/);
    expect(inventory).not.toHaveBeenCalled();
    expect(service.sockets).toHaveLength(0);
    await connect.close();
  });
});
