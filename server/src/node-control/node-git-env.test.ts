import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { EMPTY_GIT_SETTINGS, nodeGitPaths, nodeGitSettingsText } from '@kestrel/agent-contract/shared/node-git';
import { hostPlatform } from '@kestrel/agent-host/host';
import { applyNodeGitEnv, readNodeGitSettings, sessionGitEnv, withProjectEnv } from './node-git-env.ts';

let dataDir: string;
beforeEach(() => void (dataDir = mkdtempSync(join(tmpdir(), 'kestrel-git-env-'))));
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

const keep = (settings: object) => {
  mkdirSync(join(dataDir, 'git'), { recursive: true });
  writeFileSync(nodeGitPaths(dataDir).settings, nodeGitSettingsText({ ...EMPTY_GIT_SETTINGS, ...settings }));
};

describe("the node's git settings in the environment its git and agents run in", () => {
  test('nothing kept is no settings; a broken file too', () => {
    expect(readNodeGitSettings(dataDir)).toEqual(EMPTY_GIT_SETTINGS);
    mkdirSync(join(dataDir, 'git'));
    writeFileSync(nodeGitPaths(dataDir).settings, '{oops');
    expect(readNodeGitSettings(dataDir)).toEqual(EMPTY_GIT_SETTINGS);
  });

  test('applied in place, so every holder of the environment sees it; changed again, what went is taken away', () => {
    const env: Record<string, string | undefined> = { PATH: '/bin', GIT_AUTHOR_NAME: 'left from before' };
    const holder = env;
    keep({ key: { fingerprint: 'SHA256:abc', madeAt: 1 }, name: 'Sam Rivera', email: 'sam@example.com', signing: 'node-key' });
    expect(applyNodeGitEnv(env, dataDir, 'node', () => true)).toEqual(expect.arrayContaining(['GIT_SSH_COMMAND', 'GIT_CONFIG_COUNT']));
    // The identity is given as git settings, so a repository's host can change it (per-host identity); the old variables are gone.
    expect(holder.GIT_AUTHOR_NAME).toBeUndefined();
    expect([holder.GIT_CONFIG_KEY_0, holder.GIT_CONFIG_VALUE_0, holder.GIT_CONFIG_KEY_1, holder.GIT_CONFIG_VALUE_1]).toEqual(['user.name', 'Sam Rivera', 'user.email', 'sam@example.com']);
    expect(holder.GIT_CONFIG_VALUE_2).toBe('ssh');
    keep({ key: { fingerprint: 'SHA256:abc', madeAt: 1 }, name: null, email: null, signing: null });
    applyNodeGitEnv(env, dataDir, 'node', () => true);
    expect(holder.GIT_CONFIG_KEY_0).toBeUndefined();
    expect(holder.GIT_CONFIG_COUNT).toBeUndefined();
    expect(holder.GIT_SSH_COMMAND).toContain(nodeGitPaths(dataDir).key);
    expect(holder.PATH).toBe('/bin');
  });

  test('the app is never given any of it', () => {
    keep({ name: 'Sam Rivera', email: 'sam@example.com' });
    const env: Record<string, string | undefined> = { PATH: '/bin' };
    expect(applyNodeGitEnv(env, dataDir, 'app', () => true)).toEqual([]);
    expect(env).toEqual({ PATH: '/bin' });
  });
});

describe("the ssh a session's git goes through on a node, where the agent's sandbox sets its own GIT_SSH_COMMAND", () => {
  const withKey = () => keep({ key: { fingerprint: 'SHA256:abc', madeAt: 1 }, name: null, email: null, signing: null });

  test('with the node key: written, mode 700, and its folder first on the session PATH once; without a key or on Windows: none', () => {
    withKey();
    const paths = nodeGitPaths(dataDir);
    const env = sessionGitEnv(dataDir, 'node', null, () => true, `/usr/bin${delimiter}${paths.sshBin}${delimiter}/bin`, 'linux');
    expect(env.PATH).toBe([paths.sshBin, '/usr/bin', '/bin'].join(delimiter));
    expect(env.GIT_SSH_COMMAND).toContain(paths.key);
    expect(existsSync(join(paths.sshBin, 'ssh'))).toBe(true);
    // POSIX file modes only: Windows reports its own bits for any file.
    if (process.platform !== 'win32') expect(statSync(join(paths.sshBin, 'ssh')).mode & 0o777).toBe(0o700);
    expect(sessionGitEnv(dataDir, 'node', null, () => true, '/bin', 'windows').PATH).toBeUndefined();
    expect(existsSync(paths.sshBin)).toBe(false);
    keep({ key: null });
    expect(sessionGitEnv(dataDir, 'node', null, () => true, '/bin', 'linux').PATH).toBeUndefined();
    expect(sessionGitEnv(dataDir, 'app', null, () => true, '/bin', 'linux')).toEqual({});
  });

  test("a project's own PATH wins over the session's, but the wrapper folder stays first; its other variables win as before", () => {
    const git = { GIT_SSH_COMMAND: 'ssh -i key', PATH: ['/data/git/bin', '/usr/bin'].join(delimiter) };
    expect(withProjectEnv(git, { PATH: ['/opt/tools', '/data/git/bin', '/bin'].join(delimiter), GIT_SSH_COMMAND: 'mine' })).toEqual({ GIT_SSH_COMMAND: 'mine', PATH: ['/data/git/bin', '/opt/tools', '/bin'].join(delimiter) });
    expect(withProjectEnv(git, { A: '1' })).toEqual({ ...git, A: '1' });
    expect(withProjectEnv({ GIT_SSH_COMMAND: 'ssh -i key' }, { PATH: '/opt/tools' })).toEqual({ GIT_SSH_COMMAND: 'ssh -i key', PATH: '/opt/tools' });
    expect(withProjectEnv({}, { PATH: '/opt/tools' })).toEqual({ PATH: '/opt/tools' });
  });

  test.skipIf(process.platform === 'win32')('git run with a sandbox-style GIT_SSH_COMMAND reaches the host with the node key and keeps the proxy; other ssh calls pass unchanged', () => {
    withKey();
    const paths = nodeGitPaths(dataDir);
    // A stand-in ssh further along PATH that records how it was called, as the real one would be reached.
    const fake = join(dataDir, 'fake-bin');
    mkdirSync(fake);
    const log = join(dataDir, 'ssh-args');
    writeFileSync(join(fake, 'ssh'), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${log}'\nexit 1\n`, { mode: 0o755 });
    const env = sessionGitEnv(dataDir, 'node', null, () => true, `${fake}${delimiter}${process.env.PATH ?? ''}`, hostPlatform());
    // What Claude Code's sandbox exports in place of Kestrel's GIT_SSH_COMMAND.
    const sandboxed = { ...process.env, ...env, GIT_SSH_COMMAND: "ssh -o ControlMaster=no -o ProxyCommand='socat - PROXY:127.0.0.1:%h:%p,proxyport=3128'" };
    spawnSync('git', ['ls-remote', 'git@git.example.com:team/repo.git'], { env: sandboxed, encoding: 'utf8', cwd: dataDir });
    const gitCall = readFileSync(log, 'utf8').split('\n');
    expect(gitCall).toEqual(expect.arrayContaining(['-i', paths.key, `UserKnownHostsFile=${paths.knownHosts}`, 'StrictHostKeyChecking=yes', 'ProxyCommand=socat - PROXY:127.0.0.1:%h:%p,proxyport=3128', 'git@git.example.com']));
    expect(gitCall.some((arg) => arg.startsWith('git-upload-pack'))).toBe(true);
    rmSync(log);
    // A remote command named by its path (`--upload-pack`, `remote.*.receivepack`), with a project PATH that left the
    // wrapper out, over protocol v0 so nothing else in the call says it is git's.
    const project = withProjectEnv(env, { PATH: `${fake}${delimiter}${process.env.PATH ?? ''}` });
    spawnSync('git', ['-c', 'protocol.version=0', 'ls-remote', '--upload-pack=/opt/git/bin/git-upload-pack', 'git@git.example.com:team/repo.git'], { env: { ...sandboxed, PATH: project.PATH }, encoding: 'utf8', cwd: dataDir });
    const byPath = readFileSync(log, 'utf8').split('\n');
    expect(byPath).toEqual(expect.arrayContaining(['-i', paths.key, 'git@git.example.com']));
    expect(byPath.some((arg) => arg.startsWith('/opt/git/bin/git-upload-pack'))).toBe(true);
    expect(byPath).not.toContain('SendEnv=GIT_PROTOCOL');
    // Flags grouped as ssh(1) takes them, the value in the next argument or in the group.
    for (const flags of ['-vp 2222', '-vp2222', '-4 -o SendEnv=X', '-4vo SendEnv=X']) {
      rmSync(log);
      spawnSync('git', ['ls-remote', 'git@git.example.com:team/repo.git'], { env: { ...sandboxed, GIT_SSH_COMMAND: `ssh ${flags}` }, encoding: 'utf8', cwd: dataDir });
      expect(readFileSync(log, 'utf8').split('\n'), flags).toEqual(expect.arrayContaining([...flags.split(' '), '-i', paths.key, 'git@git.example.com']));
    }
    // `--` ends the options: what follows is the host.
    rmSync(log);
    spawnSync('ssh', ['-v', '--', 'git@git.example.com', "git-upload-pack 'team/repo.git'"], { env: sandboxed, encoding: 'utf8' });
    expect(readFileSync(log, 'utf8').split('\n')).toEqual(expect.arrayContaining(['-i', paths.key, '--', 'git@git.example.com']));
    // A PATH of only the wrapper and a folder with ssh (no tr, grep or paste): it still finds that ssh, for git and not.
    for (const [args, expected] of [[['git@git.example.com', "git-upload-pack 'team/repo.git'"], ['-i', paths.key, 'git@git.example.com']], [['someone@host.example.com', 'uptime'], ['someone@host.example.com', 'uptime']]] as const) {
      rmSync(log, { force: true });
      const run = spawnSync('ssh', [...args], { env: { ...sandboxed, PATH: [paths.sshBin, fake].join(delimiter) }, encoding: 'utf8' });
      expect(run.stderr).toBe('');
      expect(readFileSync(log, 'utf8').split('\n')).toEqual(expect.arrayContaining([...expected]));
    }
    rmSync(log);
    spawnSync('ssh', ['someone@host.example.com', 'uptime'], { env: sandboxed, encoding: 'utf8' });
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['someone@host.example.com', 'uptime']);
    // A command that only mentions git's executable, in one argument or several, or names it with no repository, is not git's.
    for (const command of [['echo /opt/git/bin/git-upload-pack ready'], ['echo', '/opt/git/bin/git-upload-pack ready'], ['ls git-receive-pack x'], ['git-upload-pack'], ['-p', '22', 'git-upload-pack', 'repo']]) {
      rmSync(log);
      spawnSync('ssh', ['someone@host.example.com', ...command], { env: sandboxed, encoding: 'utf8' });
      expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['someone@host.example.com', ...command]);
    }
  });
});
