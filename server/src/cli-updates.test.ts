import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { CliUpdates, recoverCliLock } from './cli-updates.ts';
import { Background } from './background/registry.ts';
import type { inspectCli } from './agents/cli-install.ts';
import type { SessionRuntime } from './runtime.ts';
import type { Workspace } from './workspace.ts';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

function fixture() {
  vi.stubEnv('KESTREL_DESKTOP_ROOT', undefined);
  vi.stubEnv('KESTREL_CLAUDE_EXECUTABLE', undefined);

  const settings = new Map<string, string>();
  let installed = '0.160.0';
  let working = false;
  let held = false;
  let catalog: { id: string; label: string }[] | undefined;
  const background = new Background();
  const install = vi.fn(async () => {
    expect(held).toBe(true);
    installed = '0.172.0';
  });
  const workspace = {
    background,
    state: async () => ({
      sessions: working ? [{ id: 'build', agent: 'codex', title: 'Build', state: 'running' }] : [],
      archived: { sessions: [] },
    }),
    readSetting: async (key: string) => settings.get(key),
    writeSetting: async (key: string, text: string) => { settings.set(key, text); },
  } as unknown as Workspace;
  const runtime = {
    availableAgents: () => ['codex'],
    hasCliBackgroundWork: () => false,
    titler: { working: false },
    overlay: () => null,
    goingOn: async () => ({ sessions: new Set<string>(), runs: [] }),
    holdForCliInstall: () => {
      held = true;
      return () => { held = false; };
    },
    maintenanceModels: async () => ({
      fromSdk: true,
      models: catalog ?? [{ id: 'saved', label: 'Saved' }, ...(installed === '0.172.0' ? [{ id: 'new', label: 'New model' }] : [])],
    }),
  } as unknown as SessionRuntime;
  const inspect: typeof inspectCli = async (agent) => agent === 'codex' ? {
    binary: '/fixture/codex', installed, available: installed === '0.160.0' ? '0.172.0' : undefined,
    reason: undefined, install, version: async () => installed,
  } : null;
  return {
    make: () => new CliUpdates(workspace, runtime, inspect), background, install,
    working: (value: boolean) => { working = value; },
    setCatalog: (models: typeof catalog) => { catalog = models; },
  };
}

it('queues only while busy and can cancel before the installer starts', async () => {
  const { make, background, install, working } = fixture();
  working(true);
  const updates = make();
  try {
    await updates.view();
    await expect(updates.action('now', 'codex')).rejects.toThrow('still has work running');
    await updates.action('queue', 'codex');
    await background.quiesce({ debounces: 'leave' });
    expect((await updates.view()).rows[0]?.receipt?.phase).toBe('queued');
    await updates.action('cancel', 'codex');
    working(false);
    await background.quiesce({ debounces: 'leave' });
    expect(install).not.toHaveBeenCalled();
  } finally { updates.close(); }
});

it('persists a verified install across launch, finds newly discovered models, and acknowledges them', async () => {
  const { make, background, install } = fixture();
  const first = make();
  await first.view();
  await first.action('now', 'codex');
  await background.quiesce();
  expect(install).toHaveBeenCalledOnce();
  expect((await first.view()).rows[0]?.receipt?.phase).toBe('relaunch');
  first.close();
  const next = make();
  try {
    await next.view();
    await background.quiesce();
    expect(await next.view()).toMatchObject({
      startup: true,
      modelChanges: [{ agent: 'codex', added: ['New model'], removed: [] }],
      rows: [{ receipt: { phase: 'models', models: ['New model'] } }],
    });
    await next.action('shown', undefined);
    await next.action('acknowledge', 'codex');
    expect((await next.view()).rows[0]?.receipt).toBeUndefined();
    expect((await next.view()).modelChanges).toEqual([]);
    expect((await next.view()).startup).toBe(false);
  } finally { next.close(); }
});

it('announces catalog additions and removals on relaunch without an install receipt', async () => {
  const { make, background, setCatalog } = fixture();
  async function launch(dismiss = false) {
    const updates = make();
    try {
      await updates.view();
      await background.quiesce();
      const shown = await updates.view();
      if (dismiss) {
        await updates.action('models-seen', 'codex');
        expect((await updates.view()).modelChanges).toEqual([]);
      }
      return shown;
    } finally { updates.close(); }
  }

  setCatalog([{ id: 'saved', label: 'Saved' }, { id: 'retired', label: 'Retired model' }]);
  expect((await launch()).modelChanges).toEqual([]);
  setCatalog([]);
  expect((await launch()).modelChanges).toEqual([]);
  setCatalog([{ id: 'new', label: 'New model' }, { id: 'saved', label: 'Renamed' }]);
  expect(await launch(true)).toMatchObject({
    startup: false,
    history: [],
    modelChanges: [{ agent: 'codex', added: ['New model'], removed: ['Retired model'] }],
  });
  expect((await launch()).modelChanges).toEqual([]);
});

it('retains a failed install for retry and does not produce an installation receipt until verified', async () => {
  const { make, background, install } = fixture();
  install.mockRejectedValueOnce(new Error('fixture installer failure'));
  const updates = make();
  try {
    await updates.view();
    await updates.action('now', 'codex');
    await background.quiesce();
    expect(await updates.view()).toMatchObject({
      rows: [{ installed: '0.160.0', receipt: { phase: 'failed' } }],
      history: [],
    });
    await updates.action('now', 'codex');
    await background.quiesce();
    expect((await updates.view()).rows[0]?.receipt?.phase).toBe('relaunch');
    expect(install).toHaveBeenCalledTimes(2);
  } finally { updates.close(); }
});


it('recovers an interrupted legacy lock and preserves a lock with a live owner', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kestrel-cli-lock-'));
  const lock = join(root, 'cli-install.lock');
  try {
    await mkdir(lock);
    await recoverCliLock(lock, false);
    expect((await stat(lock)).isDirectory()).toBe(true);
    await recoverCliLock(lock, true);
    await expect(stat(lock)).rejects.toMatchObject({ code: 'ENOENT' });
    await mkdir(lock);
    await writeFile(join(lock, 'owner'), String(process.pid));
    await recoverCliLock(lock, true);
    expect((await stat(lock)).isDirectory()).toBe(true);
    const { stdout } = await promisify(execFile)(process.execPath, ['-p', 'process.pid']);
    await writeFile(join(lock, 'owner'), stdout.trim());
    await recoverCliLock(lock, false);
    await expect(stat(lock)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('retains exact release evidence offline and replaces it on a manual refresh', async () => {
  const { make } = fixture();
  vi.stubEnv('KESTREL_PACKAGED', '1');
  vi.stubEnv('KESTREL_APP_VERSION', '1.2.3');
  const row = { provider: 'codex', version: '0.172.0', status: 'passed', detail: 'Adapter checks passed.', testedAt: '2026-12-18' };
  const feed = { schema: 1, release: '1.2.3', platform: `${process.platform}-${process.arch}`, results: [row] };
  const request = vi.fn().mockResolvedValueOnce(Response.json(feed)).mockRejectedValueOnce(Error('offline'))
    .mockResolvedValueOnce(Response.json({ ...feed, results: [{ ...row, status: 'issue' }] }));
  vi.stubGlobal('fetch', request);
  const first = make();
  try { expect((await first.view()).compatibility).toEqual(feed); } finally { first.close(); }
  const next = make();
  try {
    expect(await next.view()).toMatchObject({ compatibility: feed, compatibilityUnavailable: true });
    expect(await next.view(true)).toMatchObject({ compatibility: { results: [{ status: 'issue' }] }, compatibilityUnavailable: false });
  } finally { next.close(); }
});
