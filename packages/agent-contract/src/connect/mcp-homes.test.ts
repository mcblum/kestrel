import { describe, expect, it } from 'vitest';
import { asHome, pathsInOtherHomes, type ComputerHome } from './mcp-homes.ts';

const mac: ComputerHome = { id: 'mac', home: '/Users/me' }, linux: ComputerHome = { id: 'linux', home: '/home/me' }, windows: ComputerHome = { id: 'win', home: 'C:\\Users\\Me' };
const all = [mac, linux, windows, { id: 'other', home: '/Users/you' }];
const run = (command: string, args: string[] = []) => ({ kind: 'stdio' as const, command, args });
const says = (command: string, args: string[], chosen: string, homes = all) => pathsInOtherHomes(run(command, args), [chosen], homes).map((p) => [p.where, p.path, p.owners]);

describe('a path in the user folder of another computer', () => {
  it('is found in the command or an argument, for macOS, Linux and Windows', () => {
    expect(says('/Users/you/bin/files-mcp', [], 'mac')).toEqual([['command', '/Users/you/bin/files-mcp', ['other']]]);
    expect(says('node', ['/home/me/files/server.js'], 'mac')).toEqual([['argument', '/home/me/files/server.js', ['linux']]]);
    expect(says('node', ['C:\\Users\\Me\\files\\server.js'], 'linux')).toEqual([['argument', 'C:\\Users\\Me\\files\\server.js', ['win']]]);
    expect(says('node', ['c:/users/me/files/server.js'], 'win')).toEqual([]);
    expect(says('/Users/me/bin/files-mcp', ['/Users/me/notes'], 'mac')).toEqual([]);
  });

  it('is found inside an argument too', () => {
    for (const arg of ['--root=/Users/you/notes', 'ROOT=/Users/you/notes', 'file:///Users/you/notes', '"/Users/you/notes"']) expect(says('files-mcp', [arg], 'mac')).toEqual([['argument', '/Users/you/notes', ['other']]]);
    expect(says('docker', ['run', '-v', '/Users/you/notes:/data'], 'mac')).toEqual([['argument', '/Users/you/notes', ['other']]]);
    expect(says('files-mcp', ['--root=C:\\Users\\Me\\My notes'], 'mac')).toEqual([['argument', 'C:\\Users\\Me\\My notes', ['win']]]);
    expect(says('files-mcp', ['/Users/me/a:/Users/you/b'], 'mac')).toEqual([['argument', '/Users/you/b', ['other']]]);
  });

  it('is said with nobody’s name when no computer of the account has that folder', () => {
    expect(says('node', ['/home/someone/server.js'], 'linux')).toEqual([['argument', '/home/someone/server.js', []]]);
    expect(says('node', ['/root/server.js'], 'linux')).toEqual([['argument', '/root/server.js', []]]);
    expect(says('node', ['/root/server.js'], 'node', [{ id: 'node', home: '/root' }])).toEqual([]);
  });

  it('is not what every computer may have: a shared folder, a program folder, ~, an address', () => {
    expect(says('/usr/local/bin/uvx', ['/Users/Shared/x', 'C:\\Users\\Public\\x', '/opt/homebrew/bin/x', '~/notes', '$HOME/notes', 'https://example.com/home/me/x', '/srv/home/me/x', '/Users', '/home/'], 'mac')).toEqual([]);
  });

  it('tells names apart as each system does, and knows a home that is somewhere else', () => {
    expect(says('node', ['/users/ME/x'], 'mac')).toEqual([]);
    expect(says('node', [`/home/${'Me'}/x`], 'linux')).toEqual([['argument', `/home/${'Me'}/x`, []]]);
    expect(says('node', [`${mac.home}-two/x`], 'mac')).toEqual([['argument', `${mac.home}-two/x`, []]]);
    const homes = [mac, { id: 'nas', home: '/data/homes/me' }];
    expect(says('node', ['/data/homes/me/x'], 'mac', homes)).toEqual([['argument', '/data/homes/me/x', ['nas']]]);
    expect(says('node', ['/data/homes/me/x', '/home/me/x'], 'nas', homes)).toEqual([['argument', '/home/me/x', []]]);
  });

  it('is asked for each chosen computer, and not of one whose user folder is not known or a server reached by address', () => {
    expect(pathsInOtherHomes(run('/Users/me/bin/x'), ['mac', 'other', 'linux'], all).map((p) => p.computer)).toEqual(['other', 'linux']);
    expect(pathsInOtherHomes(run('/Users/me/bin/x'), ['new'], [...all, { id: 'new', home: null }])).toEqual([]);
    // Another account there has the same folder name: it is that computer's own.
    expect(pathsInOtherHomes(run('/Users/me/bin/x'), ['second'], [mac, { id: 'second', home: '/Users/me' }])).toEqual([]);
    expect(pathsInOtherHomes({ kind: 'http', url: 'https://example.com/Users/me/x' }, ['mac'], all)).toEqual([]);
  });
});

describe('a user folder another computer said', () => {
  it('is an absolute path on any system, and anything else is not known', () => {
    for (const home of ['/Users/you', '/home/you', '/root', 'C:\\Users\\you', 'D:/people/you']) expect(asHome(home)).toBe(home);
    for (const bad of [undefined, null, 7, '', '/', '//', 'C:\\', 'home/you', '~', '/home/you\n/x', `/${'a'.repeat(1024)}`, { home: '/x' }]) expect(asHome(bad)).toBeNull();
  });
});
