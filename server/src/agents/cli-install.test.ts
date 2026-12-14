import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { inspectCli, npmChannel, type RunCli } from './cli-install.ts';

let folder: string | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  if (folder) await rm(folder, { recursive: true, force: true });
});

async function fixture(agent: 'codex' | 'opencode' = 'codex') {
  folder = await mkdtemp(join(tmpdir(), 'kestrel-cli-'));
  const bin = join(folder, 'bin');
  const root = join(folder, 'lib', 'node_modules');
  const name = agent === 'codex' ? '@openai/codex' : 'opencode-ai';
  const pkg = join(root, name);
  await mkdir(bin);
  await mkdir(pkg, { recursive: true });
  await writeFile(join(pkg, 'package.json'), JSON.stringify({ name, bin: { [agent]: 'cli.js' } }));
  await writeFile(join(pkg, 'cli.js'), '');
  const npm = join(bin, 'npm');
  const binary = join(bin, agent);
  await writeFile(npm, '', { mode: 0o700 });
  await symlink(join(pkg, 'cli.js'), binary);
  vi.stubEnv(agent === 'codex' ? 'KESTREL_CODEX_BINARY' : 'KESTREL_OPENCODE_BINARY', binary);
  return { bin, root, npm, binary, prefix: folder };
}

it('uses the package owning the resolved executable and verifies the exact version after installing', async () => {
  const { root, prefix, npm, binary } = await fixture();
  let version = '0.160.0';
  const execute = vi.fn<RunCli>(async (file, args) => {
    if (file === binary) return `codex-cli ${version}`;
    expect(file).toBe(npm);
    if (args[0] === 'root') return root;
    if (args[0] === 'view') return '"0.172.0"';
    version = '0.172.0';
    return '';
  });
  const target = await inspectCli('codex', execute);
  expect(target).toMatchObject({ binary, installed: '0.160.0', available: '0.172.0' });
  await target!.install('0.172.0');
  expect(execute.mock.calls.find(([, args]) => args[0] === 'install')?.[1]).toEqual([
    'install', '--global', '--prefix', prefix, '--ignore-scripts', '--no-audit', '--no-fund', '--', '@openai/codex@0.172.0',
  ]);
  expect(execute.mock.calls.at(-1)?.slice(0, 2)).toEqual([binary, ['--version']]);
});

it('refuses a different executable alongside a valid npm installation', async () => {
  const { bin, root } = await fixture();
  const different = join(bin, 'other-codex');
  await writeFile(different, '', { mode: 0o700 });
  expect(await npmChannel(different, 'codex', async () => root)).toBeNull();
});

it('rejects an installer that exits successfully without changing the executable version', async () => {
  const { root, binary } = await fixture();
  const target = await inspectCli('codex', async (file, args) => {
    if (file === binary) return 'codex-cli 0.160.0';
    if (args[0] === 'root') return root;
    return args[0] === 'view' ? '"0.172.0"' : '';
  });
  await expect(target!.install('0.172.0')).rejects.toThrow('could not verify');
});

it('offers only the paired OpenCode SDK version and never downgrades a newer executable', async () => {
  const { root, binary } = await fixture('opencode');
  let version = '1.13.0';
  const execute = vi.fn<RunCli>(async (file, args) => {
    if (file === binary) return version;
    if (args[0] === 'root') return root;
    throw new Error('OpenCode must not query or install latest');
  });
  expect(await inspectCli('opencode', execute)).toMatchObject({ available: '1.14.25' });
  version = '1.99.0';
  const newer = await inspectCli('opencode', execute);
  expect(newer?.available).toBeUndefined();
  expect(newer?.reason).toContain('installed version is newer');
});
