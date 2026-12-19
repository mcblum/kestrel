// Kestrel's own reading of an OpenCode command line for paths outside the session's folder. Pure.
import { describe, expect, it } from 'vitest';
import { commandWords, outsideCommandPaths, walkPath } from '@kestrel/provider-opencode/adapter/outside-command';

const b = { cwd: '/work/alpha', home: '/home/me', folders: ['/work/alpha', '/tmp'] };
const out = (line: string) => outsideCommandPaths(line, b);

describe('outsideCommandPaths', () => {
  it("sees a redirection's target, which OpenCode 1 does not", () => {
    expect(out("echo kcheck-content > '/home/me/x.txt'")).toEqual(['/home/me/x.txt']);
    expect(out('echo hi >>/etc/motd')).toEqual(['/etc/motd']);
    expect(out('sort </etc/hosts')).toEqual(['/etc/hosts']);
  });

  it('sees plain arguments, option values, assignments, ~, $HOME and .. outside the folder', () => {
    expect(out("touch '/srv/x'")).toEqual(['/srv/x']);
    expect(out('make --prefix=/usr/local install')).toEqual(['/usr/local']);
    expect(out('OUT=/srv/build make')).toEqual(['/srv/build']);
    expect(out('cp a ~/b')).toEqual(['~/b']);
    expect(out('rm "$HOME/.zshrc"')).toEqual(['~/.zshrc']);
    expect(out('cat ../other/secret')).toEqual(['../other/secret']);
  });

  it('reads every command of a chain, a pipe and a substitution, and a script given to sh -c', () => {
    expect(out('ls && echo x | tee /var/log/x')).toEqual(['/var/log/x']);
    expect(out('echo $(cat /etc/passwd)')).toEqual(['/etc/passwd']);
    expect(out("bash -lc 'echo x > /opt/y'")).toEqual(['/opt/y']);
    expect(out("/bin/zsh -c \"touch '/opt/z'\"")).toEqual(['/opt/z']);
  });

  it('lets a command stay inside: its folder, the temporary folders, devices, relative paths, words that only look like paths', () => {
    expect(out('ls -la && git status')).toEqual([]);
    expect(out("echo x > '/work/alpha/notes.txt' 2>&1")).toEqual([]);
    expect(out('echo x > /tmp/scratch && cat /dev/null > out.txt 2>/dev/null')).toEqual([]);
    expect(out('ls src/*.ts | grep -v test')).toEqual([]);
    expect(out('git commit -m "fix /api route"')).toEqual([]);
    expect(out('/usr/bin/env node build.js')).toEqual([]);
    expect(out('curl https://example.com/a/b')).toEqual([]);
  });

  it('never refuses a line it cannot fully read', () => {
    expect(commandWords("echo 'unclosed")).toEqual([['echo', 'unclosed']]);
    expect(out('echo "${FOO:-x}" `pwd` & sleep 1; ')).toEqual([]);
  });
});

describe('outsideCommandPaths, places known only at run time and links', () => {
  it("counts a redirection's target or a path-shaped word built at run time as outside", () => {
    expect(out('echo x > "$OUT"')).toEqual(['$OUT']);
    expect(out('echo x >$(mktemp -u)')).toEqual(['$(…)']);
    expect(out('cp a "$DEST/b"')).toEqual(['$DEST/b']);
    expect(out('echo x > `pick`')).toEqual(['`…`']);
  });

  it('lets a variable stay a plain argument, and a single-quoted $ stay a character', () => {
    expect(out('echo $PATH && echo "$USER"')).toEqual([]);
    expect(out("echo x > 'cost$5.txt'")).toEqual([]);
    expect(outsideCommandPaths('echo x > "$HOME/../../work/alpha/y"', b, real)).toEqual([]);
  });

  it('follows a link out of the folder, relative or absolute, and a link into it', () => {
    expect(outsideCommandPaths('echo x > link/motd', b, real)).toEqual(['link/motd']);
    expect(outsideCommandPaths('touch /work/alpha/link/x', b, real)).toEqual(['/work/alpha/link/x']);
    expect(outsideCommandPaths('touch /elsewhere/x', b, real)).toEqual([]);
    expect(outsideCommandPaths('echo x > notes/a.txt', b, real)).toEqual([]);
  });

  it('takes a .. after a link from where the link leads, as the system does', () => {
    // link -> /etc, so link/../x is /x, not the folder's own x.
    expect(outsideCommandPaths('echo x > link/../x', b, real)).toEqual(['link/../x']);
    expect(outsideCommandPaths('touch /work/alpha/link/../y', b, real)).toEqual(['/work/alpha/link/../y']);
    expect(outsideCommandPaths('echo x > notes/../a.txt', b, real)).toEqual([]);
    expect(walkPath('/work/alpha/link/../x', follow)).toBe('/x');
  });

  it("reads a redirection's target wherever it stands, also with no program or before it", () => {
    expect(out('>/etc/motd')).toEqual(['/etc/motd']);
    expect(out('> /etc/motd echo hi')).toEqual(['/etc/motd']);
    expect(out('2>/var/log/x make')).toEqual(['/var/log/x']);
    expect(out(': > "$OUT"')).toEqual(['$OUT']);
    expect(out('>out.txt echo hi')).toEqual([]);
  });

  it('takes a descriptor written against its operator as part of the redirection, so the program after it is read', () => {
    expect(out("2>/dev/null bash -c 'echo x > /etc/motd'")).toEqual(['/etc/motd']);
    expect(out("2>err.log sh -c 'touch /opt/z'")).toEqual(['/opt/z']);
    expect(out("10>out.txt zsh -c 'echo x >> /srv/y'")).toEqual(['/srv/y']);
    expect(out("2>&1 bash -c 'echo x > /etc/motd'")).toEqual(['/etc/motd']);
    expect(out("&>out.log bash -c 'echo x > /etc/motd'")).toEqual(['/etc/motd']);
    expect(out("echo x >| '/etc/motd'")).toEqual(['/etc/motd']);
    expect(out('echo x >& /etc/motd')).toEqual(['/etc/motd']);
    expect(out('make 2>&1 | tee build.log && echo done >&2')).toEqual([]);
    expect(out('echo 2>/tmp/x')).toEqual([]);
    expect(commandWords("2>/dev/null bash -c 'echo hi'")).toEqual([['/dev/null', 'bash', '-c', 'echo hi']]);
  });

  it("keeps digits that are already a redirection's target as the file the shell opens", () => {
    // `1` in the folder links out of it: the shell opens it before the next redirection replaces the stream.
    expect(outsideCommandPaths('echo x >1>/dev/null', b, real)).toEqual(['1']);
    expect(outsideCommandPaths('echo x >>1 2>/dev/null', b, real)).toEqual(['1']);
    expect(commandWords('echo x >1>/dev/null')).toEqual([['echo', 'x', '1', '/dev/null']]);
    expect(outsideCommandPaths('echo x >2>/dev/null', b, real)).toEqual([]);
  });
});

const links: Record<string, string> = { '/work/alpha/link': '/etc', '/elsewhere': '/work/alpha/sub', '/work/alpha/1': '/etc/motd' };
const follow = (p: string): string => links[p] ?? p;
const real = (p: string): string => walkPath(p, follow);
