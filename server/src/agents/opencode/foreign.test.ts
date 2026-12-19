// OpenCode's import capability against the fake `opencode serve` (fixtures/fake-opencode-serve.mjs),
// which answers the session list and reads from made-up sessions (fixtures/foreign-sessions.json).
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Refused } from '@kestrel/agent-contract/refused';
import { foreignReadTimeout } from '@kestrel/agent-contract';
import type { KestrelOwn } from '@kestrel/agent-contract/shared/foreign-sessions';
import type { ChatMessage } from '@kestrel/agent-contract/model';
import { applyToTranscript, type TranscriptAction } from '../../transcript.ts';
import { cannotAsk, KILLED_AT_START_HINT, OPENCODE_NOT_INSTALLED_TO_LIST, opencodeForeign } from '@kestrel/provider-opencode/adapter/foreign';
import { nodeLauncher, opencodeAdapter } from '@kestrel/provider-opencode';
import { NOT_INSTALLED, OpencodeUnavailable, type Launch } from '@kestrel/provider-opencode/adapter/process';

const FAKE = join(import.meta.dirname, 'fixtures', 'fake-opencode-serve.mjs');
const STORED = join(import.meta.dirname, 'fixtures', 'foreign-sessions.json');
const OWN: KestrelOwn = { agentSessionIds: new Set(['ses_kestrel_known']), dataDirs: ['/data/kestrel'] };

const servers: Awaited<ReturnType<Launch>>[] = [];
const fakeLaunch: Launch = async (options) => {
  const server = await nodeLauncher(FAKE)(options);
  servers.push(server);
  return server;
};
afterEach(() => {
  for (const server of servers.splice(0)) server.kill();
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'kestrel-opencode-foreign-'));
  const log = join(dir, 'received.jsonl');
  // HOME points at the scratch folder so the user's own OpenCode files are never read.
  const env = { PATH: process.env.PATH, HOME: dir, FAKE_OPENCODE_LOG: log, FAKE_OPENCODE_FOREIGN: STORED };
  const adapter = opencodeAdapter({ launch: fakeLaunch, env, probeDirectory: dir, log: () => undefined });
  const requests = (): Record<string, any>[] => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []).filter((m) => m.kind === 'request');
  return { foreign: adapter.foreign!, requests };
}

const drawn = (actions: readonly TranscriptAction[]): ChatMessage[] => actions.reduce<ChatMessage[]>((messages, action) => applyToTranscript(messages, action, '').messages, []);

describe('OpenCode: sessions Kestrel did not start', () => {
  it('says whether a session is still there', async () => {
    const { foreign } = setup();
    expect(await foreign.has('ses_bakery')).toBe(true);
    expect(await foreign.has('ses_deleted')).toBe(false);
  });

  it('lists every project’s root sessions, archived ones too, from a client bound to no folder, and leaves Kestrel’s own out', async () => {
    const { foreign, requests } = setup();
    const found = await foreign.list(OWN);
    expect(found).toEqual([
      { id: 'ses_bakery', title: 'Rename the menu module', folder: '/work/bakery', createdAt: 1790000000000, updatedAt: 1790000600000, origin: 'OpenCode' },
      { id: 'ses_garden', title: 'Watering notes', folder: '/work/garden', createdAt: 1789000000000, updatedAt: 1789000500000, archived: true, origin: 'OpenCode' },
    ]);
    const asked = requests().filter((r) => r.path === '/experimental/session');
    expect(asked).toHaveLength(1);
    expect(asked[0]!.directory).toBe('');
    // Nothing is created, prompted or forked.
    expect(requests().filter((r) => r.method !== 'GET')).toEqual([]);
  });

  it('reads a conversation as a live session draws it: the user’s text supplied, reasoning and a sub-agent’s own session left out', async () => {
    const actions = await setup().foreign.read('ses_bakery');
    expect(actions.at(-1)).toEqual({ type: 'settled' });
    const messages = drawn(actions);
    expect(messages.map((m) => [m.author, m.text])).toEqual([
      ['you', 'Rename the menu module to carte.'],
      ['agent', "I'll find where it is imported."],
      ['agent', 'Renamed it to carte.'],
    ]);
    expect(messages[1]!.activity?.map((a) => [a.id, a.status])).toEqual([
      ['call_bash', 'done'],
      ['call_task', 'done'],
      ['call_edit', 'failed'],
    ]);
    expect(JSON.stringify(messages)).not.toContain('The module is in src/menu.ts');
  });

  it('says so when the session is gone', async () => {
    await expect(setup().foreign.read('ses_missing')).rejects.toThrow(new Refused('OpenCode no longer has this session on this computer.'));
  });

  it('reads a batch through one server, says why one is gone without stopping the rest, and stops when told', async () => {
    const { foreign } = setup();
    const before = servers.length;
    const heard: [string, boolean][] = [];
    await foreign.readMany(['ses_missing', 'ses_bakery'], async (id, read) => (heard.push([id, 'actions' in read]), true));
    expect(heard).toEqual([['ses_missing', false], ['ses_bakery', true]]);
    expect(servers.length - before).toBe(1);
    const stopped: string[] = [];
    await foreign.readMany(['ses_bakery', 'ses_missing'], async (id) => (stopped.push(id), false));
    expect(stopped).toEqual(['ses_bakery']);
  });

  it('gives each read a time limit: a read OpenCode never answers fails with the reason, and the batch ends', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kestrel-opencode-foreign-'));
    const foreign = opencodeForeign(fakeLaunch, { PATH: process.env.PATH, HOME: dir, FAKE_OPENCODE_LOG: join(dir, 'received.jsonl'), FAKE_OPENCODE_FOREIGN: STORED, FAKE_OPENCODE_STUCK_READ: 'ses_bakery' }, dir, 'mac', 300);
    const heard: [string, string][] = [];
    await foreign.readMany(['ses_bakery', 'ses_missing'], async (id, read) => (heard.push([id, 'refused' in read ? read.refused : 'read']), true));
    expect(heard).toEqual([['ses_bakery', foreignReadTimeout('OpenCode', 300)], ['ses_missing', foreignReadTimeout('OpenCode', 300)]]);
  });

  it('says why when OpenCode is not installed, in words for the Import page', async () => {
    const missing: Launch = async () => Promise.reject(new OpencodeUnavailable(NOT_INSTALLED, 'missing'));
    await expect(opencodeForeign(missing, {}, '/work').list(OWN)).rejects.toThrow(new Refused(OPENCODE_NOT_INSTALLED_TO_LIST));
  });

  it('says why when OpenCode will not start, and what a kill at start on macOS usually means', () => {
    const killed = new Error('OpenCode stopped while starting (SIGKILL).');
    expect(cannotAsk(killed, "list OpenCode's sessions on this computer", 'mac').message).toBe(`Kestrel could not list OpenCode's sessions on this computer: OpenCode stopped while starting (SIGKILL).\n\n${KILLED_AT_START_HINT}`);
    expect(cannotAsk(killed, 'read this OpenCode session', 'linux').message).toBe('Kestrel could not read this OpenCode session: OpenCode stopped while starting (SIGKILL).');
    expect(cannotAsk(new Error('OpenCode stopped while starting (exit code 1).'), 'x', 'mac').message).not.toContain(KILLED_AT_START_HINT);
  });
});
