// Codex's import capability against the fake app-server (fixtures/fake-app-server.mjs), which answers
// `thread/list` and `thread/read` from made-up threads (fixtures/foreign-threads.json).
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Refused } from '@kestrel/agent-contract/refused';
import type { KestrelOwn } from '@kestrel/agent-contract/shared/foreign-sessions';
import type { ChatMessage } from '@kestrel/agent-contract/model';
import { applyToTranscript, type TranscriptAction } from '../../transcript.ts';
import { CODEX_NOT_INSTALLED_TO_LIST, codexForeign, ALL_SOURCE_KINDS } from '@kestrel/provider-codex/adapter/foreign';
import { foreignReadTimeout } from '@kestrel/agent-contract';
import { codexAdapter, nodeLauncher } from '@kestrel/provider-codex';
import { CodexUnavailable, NOT_INSTALLED, type Launch } from '@kestrel/provider-codex/adapter/process';

const FAKE = join(import.meta.dirname, 'fixtures', 'fake-app-server.mjs');
const THREADS = join(import.meta.dirname, 'fixtures', 'foreign-threads.json');
const OWN: KestrelOwn = { agentSessionIds: new Set(['t-kestrel-known']), dataDirs: ['/data/kestrel'] };

function setup(page = 2) {
  const dir = mkdtempSync(join(tmpdir(), 'kestrel-codex-foreign-'));
  const log = join(dir, 'received.jsonl');
  const adapter = codexAdapter({ launch: nodeLauncher(FAKE), env: { ...process.env, CODEX_HOME: dir, FAKE_CODEX_LOG: log, FAKE_CODEX_THREADS: THREADS, FAKE_CODEX_PAGE: String(page) }, log: () => undefined });
  const received = (): Record<string, any>[] => readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return { foreign: adapter.foreign!, received };
}

const drawn = (actions: readonly TranscriptAction[]): ChatMessage[] => actions.reduce<ChatMessage[]>((messages, action) => applyToTranscript(messages, action, '').messages, []);

describe('Codex: threads Kestrel did not start', () => {
  it('lists every kind of thread, archived ones too, page by page, and leaves Kestrel’s own and sub-agents’ out', async () => {
    const { foreign, received } = setup();
    const found = await foreign.list(OWN);
    expect(found.map((s) => s.id)).toEqual(['t-desktop', 't-bakery', 't-exec', 't-old']);
    expect(found[0]).toEqual({ id: 't-desktop', title: 'Garden beds', folder: '/work/garden', createdAt: 1790001000000, updatedAt: 1790002000000, origin: 'Codex Desktop' });
    expect(found[1]).toEqual({ id: 't-bakery', title: 'Fix the footer on the menu page', folder: '/work/bakery', branch: 'footer', createdAt: 1790000000000, updatedAt: 1790000600000, origin: 'Codex' });
    expect(found[3]).toMatchObject({ id: 't-old', archived: true, origin: 'Codex' });
    const lists = received().filter((m) => m.method === 'thread/list');
    expect(lists.length).toBeGreaterThan(2);
    expect(lists.every((m) => JSON.stringify(m.params.sourceKinds) === JSON.stringify(ALL_SOURCE_KINDS))).toBe(true);
    expect(new Set(lists.map((m) => m.params.archived))).toEqual(new Set([false, true]));
    // Nothing is started, resumed or forked, and no sign-in is asked for.
    expect(received().filter((m) => /^thread\/(start|resume|fork)|^turn\/|^account\//.test(m.method ?? ''))).toEqual([]);
  });

  it('reads a thread’s turns as a live session draws them: the user’s text supplied, reasoning left out', async () => {
    const actions = await setup().foreign.read('t-bakery');
    expect(actions.at(-1)).toEqual({ type: 'settled' });
    const messages = drawn(actions);
    expect(messages.map((m) => [m.author, m.text])).toEqual([
      ['you', 'Fix the footer on the menu page'],
      ['agent', ''],
      ['agent', 'The footer now has its own class.'],
      ['you', 'Thanks. Check the styles too.'],
      ['agent', ''],
      ['agent', 'The styles are fine.'],
    ]);
    expect(messages[1]!.activity?.map((a) => [a.id, a.status])).toEqual([
      ['item-c1', 'done'],
      ['item-f1', 'done'],
    ]);
    expect(messages[4]!.activity?.map((a) => [a.id, a.status])).toEqual([['item-s1', 'done']]);
    expect(JSON.stringify(messages)).not.toContain('Looking at the footer');
  });

  it('says whether a thread is still there, before one is carried on, reading no turns', async () => {
    const { foreign, received } = setup();
    expect(await foreign.has('t-bakery')).toBe(true);
    expect(await foreign.has('t-missing')).toBe(false);
    expect(received().filter((m) => m.method === 'thread/read').map((m) => m.params.includeTurns)).toEqual([false, false]);
  });

  it('says so when the thread is gone', async () => {
    await expect(setup().foreign.read('t-missing')).rejects.toThrow(/^Kestrel could not read this Codex session: .*no rollout found for thread t-missing/);
  });

  it('reads a batch through one app-server, says why one is gone without stopping the rest, and stops when told', async () => {
    const { foreign, received } = setup();
    const heard: [string, string][] = [];
    await foreign.readMany(['t-bakery', 't-missing', 't-desktop'], async (id, read) => {
      heard.push([id, 'refused' in read ? 'refused' : `${drawn(read.actions).length} messages`]);
      return true;
    });
    expect(heard).toEqual([['t-bakery', '6 messages'], ['t-missing', 'refused'], ['t-desktop', '0 messages']]);
    expect(received().filter((m) => m.method === 'initialize')).toHaveLength(1);
    const stopped: string[] = [];
    await foreign.readMany(['t-bakery', 't-desktop'], async (id) => (stopped.push(id), false));
    expect(stopped).toEqual(['t-bakery']);
  });

  it('gives each read a time limit: a read Codex never answers fails with the reason, and the batch ends', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kestrel-codex-foreign-'));
    const foreign = codexForeign(nodeLauncher(FAKE), { ...process.env, CODEX_HOME: dir, FAKE_CODEX_LOG: join(dir, 'received.jsonl'), FAKE_CODEX_THREADS: THREADS, FAKE_CODEX_STUCK_READ: 't-bakery' }, '0.0.0', 300);
    const heard: [string, string][] = [];
    await foreign.readMany(['t-desktop', 't-bakery', 't-old'], async (id, read) => (heard.push([id, 'refused' in read ? read.refused : 'read']), true));
    expect(heard).toEqual([['t-desktop', 'read'], ['t-bakery', foreignReadTimeout('Codex', 300)], ['t-old', foreignReadTimeout('Codex', 300)]]);
  });

  it('says why when Codex is not installed, in words for the Import page', async () => {
    const missing: Launch = () => {
      throw new CodexUnavailable(NOT_INSTALLED, 'missing');
    };
    await expect(codexForeign(missing, {}, '0.0.0').list(OWN)).rejects.toThrow(new Refused(CODEX_NOT_INSTALLED_TO_LIST));
    await expect(codexForeign(missing, {}, '0.0.0').readMany(['t-bakery'], async () => true)).rejects.toThrow(new Refused(CODEX_NOT_INSTALLED_TO_LIST));
  });

  it('says why when Codex will not start', async () => {
    const broken = nodeLauncher(join(import.meta.dirname, 'fixtures', 'no-such-file.mjs'));
    await expect(codexForeign(broken, process.env, '0.0.0').list(OWN)).rejects.toThrow(/^Kestrel could not list Codex's sessions on this computer: /);
  });
});
