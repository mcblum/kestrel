import { expect, it, vi } from 'vitest';
import type { Job } from '../shared/account-jobs.ts';
import type { Workspace } from '../workspace.ts';
import type { SessionRuntime } from '../runtime.ts';
import { preflight } from './preflight.ts';

const io = vi.hoisted(() => ({
  stat: vi.fn(), access: vi.fn(), statfs: vi.fn(), run: vi.fn(), env: vi.fn(),
}));
vi.mock('node:fs/promises', () => ({ stat: io.stat, access: io.access, statfs: io.statfs }));
vi.mock('../project-scripts/run.ts', () => ({ runScript: io.run }));
vi.mock('../project-env/resolve.ts', () => ({ resolveEnv: io.env }));

const job: Job = {
  id: 'build', head: { at: 0, by: 'one' }, on: ['one', 'two'], paused: false, runs: [],
  def: { name: 'Build', project: 'project', prompt: 'Build.', agent: 'codex', model: '', timeoutMinutes: 1, needs: ['make'], check: 'make check' },
  schedule: { from: '2026-01-01T00:00', zone: 'UTC', rule: 'FREQ=HOURLY' },
};

function inspect({ allowed = true, agent = true, project = true } = {}) {
  const workspace = { state: async () => ({ projects: project ? [{ id: 'project', folders: [{ id: 'folder', path: 'fixture', isGit: false }] }] : [] }) } as unknown as Workspace;
  const runtime = {
    remoteStarts: { prefs: async () => ({ allowed }) },
    agentAvailability: async () => ({ available: agent ? ['codex'] : [], notes: { codex: 'Sign in first.' } }),
    projectEnv: { all: async () => [] },
  } as unknown as SessionRuntime;
  return preflight(workspace, runtime, job, { hostKind: 'node', hostPlatform: 'windows', computer: 'two', name: 'Worker', keptOff: [] });
}

it('checks every line and uses the injected platform’s PATH syntax', async () => {
  io.stat.mockReset().mockImplementation(async (path: string) => ({ isFile: () => path === 'Y:\\tools\\make.EXE' }));
  io.access.mockResolvedValue(undefined);
  io.statfs.mockResolvedValue({ bavail: 1 });
  io.env.mockResolvedValue({ env: { PATH: 'X:\\tools;Y:\\tools', PATHEXT: '.EXE' } });
  io.run.mockResolvedValue({ status: 'ok' });
  const { lines } = await inspect();
  expect(lines.map(({ check, ok }) => [check, ok])).toEqual([
    ['Starts from other devices', true], ['Agent or preset', true], ['Project', true],
    ['Disk room', true], ['make', true], ['Check command', true],
  ]);
});

it('explains all failed lines, and redacts project environment values from check output', async () => {
  io.stat.mockResolvedValue({ isFile: () => false });
  io.statfs.mockResolvedValue({ bavail: 0 });
  io.env.mockResolvedValue({ env: { PATH: '', TOKEN: 'fixture-secret' } });
  io.run.mockClear().mockResolvedValue({ status: 'failed', tail: 'Check failed: fixture-secret' });
  const denied = await inspect({ allowed: false, agent: false, project: false });
  expect(denied.lines).toHaveLength(6);
  expect(denied.lines.every(({ ok, detail }) => !ok && detail.length > 0)).toBe(true);
  expect(io.run).not.toHaveBeenCalled();
  const { lines } = await inspect();
  expect(lines.at(-1)).toMatchObject({ ok: false, detail: expect.stringContaining('Check failed: [redacted]') });
  expect(JSON.stringify(lines)).not.toContain('fixture-secret');
});

it('finds a clone target in the account view and defers the check until it is cloned', async () => {
  const key = 'example.org/team/repo';
  const workspace = {
    state: async () => ({ projects: [] }),
    view: async () => ({ projects: [{
      id: 'away', name: 'Project', away: true, folders: [],
      elsewhere: { machines: [{ id: 'one', name: 'Desktop' }], repos: [key], folders: [{ name: 'repo', isGit: true, repo: key }] },
    }] }),
  } as unknown as Workspace;
  const runtime = {
    remoteStarts: { prefs: async () => ({ allowed: true }) },
    agentAvailability: async () => ({ available: ['codex'], notes: {} }),
  } as unknown as SessionRuntime;
  const clone = vi.fn();
  const probe = {
    keyReady: () => true, freeBytes: () => 100_000_000_000,
    lsRemote: vi.fn(async () => ({ ok: true as const, heads: ['main'] })),
  };
  const clones = { probe, cloner: { projectFor: clone } } as unknown as NonNullable<Parameters<typeof preflight>[3]['clones']>;
  const result = await preflight(workspace, runtime, { ...job, def: { ...job.def, project: key, needs: [] } },
    { hostKind: 'node', hostPlatform: 'linux', computer: 'two', name: 'Worker', keptOff: [], clones });
  expect(result.lines.find(({ check }) => check === 'Project')).toMatchObject({ ok: true });
  expect(result.lines.at(-1)).toMatchObject({ ok: true, detail: 'The check will run after the project is cloned.' });
  expect(clone).not.toHaveBeenCalled();
});
