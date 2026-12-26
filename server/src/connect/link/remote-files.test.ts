// Opening what a session on another computer made, from this one: an artifact its card shows, and its ordinary files.
// Two desks of one account through the real Connect module, the fake relay and the laptop's own HTTP routes.
import { mkdirSync, readFileSync, realpathSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { currentVersion, type ArtifactScope } from '@kestrel/agent-contract/artifacts';
import { SELECTABLE_AGENTS, type Agent } from '@kestrel/agent-contract/core';
import type { KestrelServerOptions } from '../../http.ts';
import { createProject } from '../../project-store.ts';
import { FILE_CARRY_MAX } from '../../shared/remote-carry.ts';
import { until } from '../../test-agent.ts';
import { testTempDir } from '../../test-temp.ts';
import { account, closeDesks, laptopWindow, remoteSession, type Desk } from './two-desks.ts';

afterEach(closeDesks);

const ACCOUNT: ArtifactScope = { kind: 'account' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** Saves on the Mac mini, as the session's agent would, and waits until the laptop has the record. */
async function savedThere(a: Awaited<ReturnType<typeof account>>, name: string, bytes: Buffer, sessionId: string) {
  const { record, version } = await a.mini.runtime.artifacts.save({ scope: ACCOUNT, name, bytes, by: { kind: 'session', session: sessionId, agent: 'claude', title: 'Report' } });
  a.mini.desk.artifacts!.kick();
  await until(async () => ![...(await a.mini.runtime.artifacts.syncStates()).values()].some((s) => s.pending), 'the Mac mini sends it');
  await until(async () => {
    a.laptop.desk.artifacts!.kick();
    const here = await a.laptop.runtime.artifacts.get(record.id);
    return here?.versions.some((v) => v.id === version.id) ?? false;
  }, 'the laptop has the record');
  return { id: record.id, version: version.id };
}

describe.each(SELECTABLE_AGENTS)('an artifact the card of a %s session on another computer shows', (agent) => {
  it('is previewed, opened and read at each version here, even with that computer away', async () => {
    const a = await account({}, { artifacts: true });
    const session = await remoteSession(a, agent, 1);
    const first = await savedThere(a, 'daily-report.md', Buffer.from('# Monday\n'), session.id);
    const second = await savedThere(a, 'daily-report.md', Buffer.from('# Tuesday\n'), session.id);
    expect(second.id).toBe(first.id);
    const picture = await savedThere(a, 'graph.png', PNG, session.id);
    const w = await laptopWindow(a.laptop, true);
    await a.mini.desk.setEnabled(false);
    const at = (id: string, rest = '') => w.call('GET', `/api/sessions/${session.id}/artifacts/${id}${rest}`);

    // Asked by the card as the conversation is drawn, before anything is clicked.
    expect(await at(first.id, `/${second.version}/preview`)).toMatchObject({ status: 200, body: { text: '# Tuesday' } });
    expect(await at(picture.id, `/${picture.version}`)).toMatchObject({ status: 200, type: 'image/png', bytes: PNG });
    // Its tab, and an older link's version.
    const view = await at(first.id);
    expect(view).toMatchObject({ status: 200, body: { name: 'daily-report.md', current: second.version } });
    expect((await at(first.id, `/${second.version}`)).bytes.toString()).toBe('# Tuesday\n');
    expect((await at(first.id, `/${first.version}`)).bytes.toString()).toBe('# Monday\n');
    // Only what the account's store keeps, by its ids.
    expect((await at(first.id, `/${picture.version}`)).status).toBe(404);
    expect((await at('nothing-here')).status).toBe(404);
    expect((await at(encodeURIComponent('../../etc/hosts'))).status).toBe(404);
    expect(currentVersion((await a.laptop.runtime.artifacts.get(first.id))!)!.id).toBe(second.version);
  });
});

/** A session on the Mac mini in a folder there with files of several kinds; the laptop lists it. */
async function withFiles(a: Awaited<ReturnType<typeof account>>, agent: Agent) {
  const root = realpathSync(testTempDir('kestrel-remote-files-'));
  const folder = join(root, 'work');
  mkdirSync(join(folder, 'data'), { recursive: true });
  writeFileSync(join(folder, 'data', 'usage.csv'), 'host,used\nnode,81\n');
  writeFileSync(join(folder, 'fix.sh'), '#!/bin/sh\necho hi\n', { mode: 0o755 });
  writeFileSync(join(folder, 'big.bin'), '');
  truncateSync(join(folder, 'big.bin'), FILE_CARRY_MAX + 1);
  writeFileSync(join(root, 'secret.txt'), 'outside');
  writeFileSync(join(root, 'outside.md'), '# Outside\n');
  symlinkSync(join(root, 'secret.txt'), join(folder, 'link.txt'));
  const project = await createProject(a.mini.workspace, { name: 'Ops', folders: [folder] });
  a.mini.fake.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'done', delta: 'done', done: true });
  const session = await a.mini.runtime.start({ agent, projectId: project.id, prompt: 'look' });
  await a.mini.settle();
  await a.mini.desk.held!.run();
  await a.laptop.desk.replica!.run();
  await until(async () => (await a.laptop.workspace.view()).sessions.some((s) => s.id === session.id), 'the laptop lists it');
  return { root, folder, session };
}

/** The laptop's window, with a stand-in for its apps that records what it was asked to open. */
async function windowWithApps(laptop: Desk) {
  const opened: { how: string; path: string }[] = [];
  const editor = (id: string) => ({ id, label: id, app: null });
  const fileOpen = {
    canOpen: true,
    platform: 'mac',
    editors: () => [editor('zed'), editor('default')],
    run: async (how: string, args: readonly string[]) => void opened.push({ how, path: args[0]! }),
    launch: {
      openFile: (e: { id: string }, path: string) => ({ command: e.id, args: [path] }),
      reveal: (path: string) => ({ command: 'reveal', args: [path] }),
      openFolder: (_app: unknown, path: string) => ({ command: 'folder', args: [path] }),
    },
  } as unknown as KestrelServerOptions['fileOpen'];
  return { w: await laptopWindow(laptop, true, { fileOpen }), opened };
}

describe.each(SELECTABLE_AGENTS)('an ordinary file of a %s session on another computer', (agent) => {
  it('is opened or shown here from a read-only copy, and only a file that session may show', async () => {
    const a = await account();
    const { root, folder, session } = await withFiles(a, agent);
    const { w, opened } = await windowWithApps(a.laptop);
    const post = (action: string, body: object) => w.post(`/api/sessions/${session.id}/${action}`, body);

    expect(await post('open-file', { path: 'data/usage.csv', editor: 'zed' })).toEqual({ status: 204, body: null });
    expect(await post('open-file', { path: 'data/usage.csv', editor: 'default' })).toEqual({ status: 204, body: null });
    // A file card names its file by its whole path there.
    expect(await post('reveal-file', { path: join(folder, 'data', 'usage.csv') })).toEqual({ status: 204, body: null });
    expect(opened.map((o) => [o.how, basename(o.path)])).toEqual([['zed', 'usage.csv'], ['default', 'usage.csv'], ['reveal', 'usage.csv']]);
    for (const { path } of opened) {
      expect(path.startsWith(folder)).toBe(false);
      expect(readFileSync(path, 'utf8')).toBe('host,used\nnode,81\n');
      if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o400);
    }
    // A script is shown in its folder, never run by its default app.
    opened.length = 0;
    expect((await post('open-file', { path: 'fix.sh', editor: 'default' })).status).toBe(204);
    expect(opened.map((o) => o.how)).toEqual(['reveal']);

    opened.length = 0;
    for (const path of ['../secret.txt', join(root, 'secret.txt'), 'link.txt', '/etc/hosts']) {
      const refused = await post('open-file', { path, editor: 'zed' });
      expect(refused.status, path).toBe(409);
      expect(refused.body?.error, path).toMatch(/outside/);
    }
    expect((await post('reveal-file', { path: 'data' })).body?.error).toBe('That is not a file.');
    expect((await post('open-file', { path: 'data/usage.csv', editor: 'nope' })).status).toBe(400);
    const large = await post('open-file', { path: 'big.bin', editor: 'zed' });
    expect(large).toEqual({ status: 413, body: { error: 'That file is too large to bring over from Mac mini. It is on Mac mini.' } });
    expect(opened).toEqual([]);
    // Nothing of a file crossed the relay in the clear.
    expect(a.relay.carried.some((f) => f.includes('host,used'))).toBe(false);
  });
});

describe('a file a card shows from outside the session’s folder', () => {
  it('is brought over while the card names it, and a document as its tab reads it', async () => {
    const a = await account();
    const { root, session } = await withFiles(a, 'claude');
    const other = realpathSync(testTempDir('kestrel-remote-other-'));
    writeFileSync(join(other, 'report.txt'), 'from another project');
    writeFileSync(join(other, 'private.txt'), 'never shown');
    await createProject(a.mini.workspace, { name: 'Other', folders: [other] });
    a.mini.fake.script = async (turn) => {
      await turn.options.tools.sendFile!({ path: join(other, 'report.txt') } as never);
      turn.emit({ type: 'done', reason: 'complete' });
    };
    await a.mini.runtime.reply(session.id, 'send it');
    await a.mini.settle();
    const { w, opened } = await windowWithApps(a.laptop);
    const reveal = (path: string) => w.post(`/api/sessions/${session.id}/reveal-file`, { path });
    expect((await reveal(join(other, 'report.txt'))).status).toBe(204);
    expect((await reveal(join(root, 'outside.md'))).status).toBe(204);
    expect(opened.map((o) => readFileSync(o.path, 'utf8'))).toEqual(['from another project', '# Outside\n']);
    expect((await reveal(join(other, 'private.txt'))).status).toBe(409);
    expect(opened).toHaveLength(2);
  });
});
