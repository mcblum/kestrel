import { describe, expect, it } from 'vitest';
import { foldedServerName, launchOf } from './mcp-launch.ts';

const run = (command: string, ...args: string[]) => launchOf({ kind: 'stdio', command, args });
const at = (url: string) => launchOf({ kind: 'http', url });
const same = (a: ReturnType<typeof run>, b: ReturnType<typeof run>) => a.target === b.target;

describe('what a server runs, compared', () => {
  it('takes a launcher in any folder, on any platform, for the same one', () => {
    const plain = run('uvx', 'files-mcp');
    for (const command of ['/opt/tools/bin/uvx', '/home/someone/.local/bin/uvx', 'C:\\Users\\someone\\bin\\uvx.exe', 'UVX.EXE']) expect(run(command, 'files-mcp')).toEqual(plain);
    expect(run('cmd', '/c', 'npx', '-y', 'files-mcp')).toEqual(run('/usr/local/bin/npx', 'files-mcp'));
    // A program of its own is what its path says.
    expect(same(run('/opt/a/files-mcp'), run('/opt/b/files-mcp'))).toBe(false);
  });

  it('knows a package by its name, with another version or option as other arguments', () => {
    const latest = run('npx', '-y', '@example/files@latest', '--read-only');
    expect(same(latest, run('npx', '@example/files'))).toBe(true);
    expect(latest.args).not.toBe(run('npx', '@example/files').args);
    expect(same(run('uvx', 'files-mcp==1.2'), run('uvx', 'files-mcp@2.0'))).toBe(true);
    expect(same(run('npx', '@example/files'), run('npx', '@example/notes'))).toBe(false);
    expect(same(run('npx', 'files-mcp'), run('uvx', 'files-mcp'))).toBe(false);
  });

  it('takes the whole line where the first word is not the program', () => {
    expect(same(run('docker', 'run', '-i', 'example/files'), run('docker', 'run', '-i', 'example/notes'))).toBe(false);
    expect(same(run('uvx', '--from', 'example/a', 'serve'), run('uvx', '--from', 'example/b', 'serve'))).toBe(false);
    expect(same(run('python3', '-m', 'files'), run('/usr/bin/python3', '-m', 'files', '--port', '1'))).toBe(true);
    expect(same(run('python3', '-m', 'files'), run('python3', '-m', 'notes'))).toBe(false);
  });

  it('knows an address however it is written, and never by a key in it', () => {
    expect(at('https://Files.example.com:443/mcp/')).toEqual(at('https://files.example.com/mcp'));
    const one = at('https://files.example.com/mcp?token=fixture-one'), two = at('https://files.example.com/mcp?token=fixture-two');
    expect(one.target).toBe(two.target);
    expect(one.target).not.toContain('fixture');
    expect([one.args === two.args, one.argsOpen, one.targetOpen]).toEqual([false, false, true]);
    expect(at('https://files.example.com/other').target).not.toBe(one.target);
  });

  it('says of a line that something in it could be a secret, so it is never compared off its computer', () => {
    expect(run('npx', 'files-mcp', '--port', '80', '--root', '/srv/files', '--verbose').argsOpen).toBe(true);
    for (const args of [['--token', 'x'], ['--name', 'hunter'], ['--name=hunter'], ['KEY=hunter'], ['-p', 'hunter']]) expect(run('npx', 'files-mcp', ...args).argsOpen).toBe(false);
    expect(run('docker', 'run', '-e', 'KEY=hunter', 'example/files').targetOpen).toBe(false);
  });

  it('takes names that differ in case, spaces and punctuation for one', () => {
    expect(new Set(['Home Assistant', 'home-assistant', 'homeassistant', 'HOME_ASSISTANT'].map(foldedServerName))).toEqual(new Set(['homeassistant']));
    expect(foldedServerName('été')).not.toBe(foldedServerName('ete'));
    expect(foldedServerName('--')).toBe('--');
  });
});
