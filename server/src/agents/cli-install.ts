import { execFile, spawn } from 'node:child_process';
import { access, readFile, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { codexBinary, childEnv } from './codex/process.ts';
import { claudeExecutable } from './claude/executable.ts';
import { findOpencode } from './opencode/binary.ts';
import { agentPinsOf, CODEX_TESTED_VERSION, compareVersions } from '../shared/node-agent-versions.ts';
import type { UpdatableCli } from '../shared/cli-updates.ts';
import manifest from '../../package.json' with { type: 'json' };

const packages = { codex: '@openai/codex', opencode: 'opencode-ai' };
const stable = /^\d+\.\d+\.\d+$/;
const pins = agentPinsOf(manifest);

export type RunCli = (file: string, args: string[], env: NodeJS.ProcessEnv, timeout?: number) => Promise<string>;
const run: RunCli = async (file, args, env, timeout = 12_000) => {
  if (timeout === 0) {
    // npm owns the replacement. A timeout or an output buffer limit can interrupt it mid-write.
    await new Promise<void>((resolve, reject) => {
      const child = spawn(file, args, { env, stdio: 'ignore', windowsHide: true });
      child.once('error', reject);
      child.once('close', (code, signal) => {
        if (code === 0) resolve();
        else reject(new Error(`The installer ended with ${signal ?? `exit code ${code}`}.`));
      });
    });
    return '';
  }
  return (await promisify(execFile)(file, args, { env, timeout, maxBuffer: 256 * 1024, windowsHide: true })).stdout.trim();
};

export async function npmChannel(binary: string, agent: UpdatableCli, execute: RunCli = run) {
  if (!isAbsolute(binary) || process.platform === 'win32') return null;
  const bin = dirname(binary);
  const prefix = dirname(bin);
  const npm = join(bin, 'npm');
  const env = childEnv(process.env, binary, {});
  const pkg = packages[agent];
  try {
    await access(npm, constants.X_OK);
    const root = await realpath(await execute(npm, ['root', '--global', '--prefix', prefix], env));
    if (root !== await realpath(join(prefix, 'lib', 'node_modules'))) return null;
    const folder = join(root, pkg);
    const manifest = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8'));
    const entry = manifest.bin?.[agent];
    if (manifest.name !== pkg || typeof entry !== 'string' || await realpath(folder) !== folder) return null;
    const target = resolve(folder, entry);
    if (!target.startsWith(folder + '/') || await realpath(binary) !== await realpath(target)) return null;
    await access(dirname(folder), constants.W_OK);
    return { npm, prefix, env, pkg };
  } catch {
    return null;
  }
}

export async function inspectCli(agent: UpdatableCli, execute: RunCli = run, checkForAvailable = true) {
  const binary = agent === 'codex' ? codexBinary() : findOpencode();
  if (!binary || !isAbsolute(binary)) return null;
  const version = async () => {
    const output = await execute(binary, ['--version'], childEnv(process.env, binary, {}));
    const installed = output.split(/\s+/).at(-1) ?? '';
    if (!stable.test(installed)) throw new Error('Could not verify the installed version.');
    return installed;
  };
  const installed = await version();
  const channel = await npmChannel(binary, agent, execute);
  const reason = !channel ? 'Kestrel could not verify a supported npm installation for this executable.'
    : agent === 'opencode' && compareVersions(installed, pins.opencode) > 0
      ? `This Kestrel release is paired with OpenCode ${pins.opencode}. Your installed version is newer.`
      : undefined;
  let available: string | undefined;
  if (channel && checkForAvailable) {
    const latest = agent === 'opencode' ? pins.opencode : JSON.parse(await execute(channel.npm, ['view', channel.pkg, 'version', '--json'], channel.env));
    if (typeof latest === 'string' && stable.test(latest) && compareVersions(latest, installed) > 0) available = latest;
  }
  return { installed, available, reason: reason ?? (agent === 'codex' && available && compareVersions(available, CODEX_TESTED_VERSION) > 0
    ? `This version is newer than the Codex CLI ${CODEX_TESTED_VERSION} tested with this Kestrel release.` : undefined), binary, version, install: async (target: string) => {
    if (!channel || target !== available) throw new Error('The verified update has changed. Check for updates again.');
    const current = agent === 'codex' ? codexBinary() : findOpencode();
    const confirmed = await npmChannel(binary, agent, execute);
    if (current !== binary || !confirmed || confirmed.npm !== channel.npm || confirmed.prefix !== channel.prefix || await version() !== installed) {
      throw new Error('The installation changed before the update could begin.');
    }
    await execute(channel.npm, ['install', '--global', '--prefix', channel.prefix, '--ignore-scripts', '--no-audit', '--no-fund', `--`, `${channel.pkg}@${target}`], channel.env, 0);
    if ((agent === 'codex' ? codexBinary() : findOpencode()) !== binary || !await npmChannel(binary, agent, execute) || await version() !== target) {
      throw new Error(`The installer finished but Kestrel could not verify ${target} at the same executable.`);
    }
  } };
}

/** This is the binary passed to the desktop SDK, outside the archive. */
export async function bundledClaudeVersion(execute: RunCli = run): Promise<string | undefined> {
  const binary = claudeExecutable().pathToClaudeCodeExecutable;
  if (!binary || !isAbsolute(binary)) return;
  try {
    const output = await execute(binary, ['--version'], childEnv(process.env, binary, {}));
    return output.match(/^\d+\.\d+\.\d+\b/)?.[0];
  } catch {
    return undefined;
  }
}
