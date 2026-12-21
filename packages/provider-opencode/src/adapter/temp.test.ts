import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { opencodeTempRoot, SWEEP_EVERY_MS, tempFolders } from './temp.ts';

const DAY_MS = 24 * 60 * 60_000;

const PID = 4242;
const OTHER_LIVE = 5151;
const DEAD = 6161;

let base: string;
let root: string;
let clock: number;
const options = () => ({ now: () => clock, pid: PID, alive: (pid: number) => pid === PID || pid === OTHER_LIVE });

/** A folder under the root as another run or process left it, `ageMs` old. */
function left(name: string, ageMs = 0): string {
  const folder = join(root, name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, '.0123abcd-00000000.so'), 'x');
  const at = (clock - ageMs) / 1000;
  utimesSync(folder, at, at);
  return folder;
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-oc-temp-')));
  root = opencodeTempRoot(join(base, 'data'));
  clock = Date.now();
});

describe("OpenCode's temp folders", () => {
  it('gives each program its own folder under Kestrel’s data folder, by every name a platform reads, and removes it when released', () => {
    const lease = tempFolders(root, options()).lease();
    expect(dirname(lease.folder)).toBe(join(base, 'data', 'tmp', 'opencode'));
    expect(lease.env).toEqual({ TMPDIR: lease.folder, TMP: lease.folder, TEMP: lease.folder, BUN_TMPDIR: lease.folder });
    writeFileSync(join(lease.folder, '.0123abcd-00000000.so'), 'x');
    lease.release();
    lease.release();
    expect(existsSync(lease.folder)).toBe(false);
  });

  it('sweeps what no running program can hold, and spares what one may, touching nothing outside its folder', () => {
    mkdirSync(root, { recursive: true });
    const outside = join(base, 'data', 'keep.txt');
    writeFileSync(outside, 'mine');
    const folders = tempFolders(root, options());
    const live = folders.lease();
    const ownOrphan = left(`${PID}-aaaaaaaaaaaa`);
    const dead = left(`${DEAD}-cccccccccccc`, DAY_MS);
    folders.sweep();
    expect(existsSync(live.folder)).toBe(true);
    expect(existsSync(ownOrphan)).toBe(false);
    expect(existsSync(dead)).toBe(false);
    expect(existsSync(outside)).toBe(true);
  });

  it("never removes another running process's folder, however old: the node's terminal sweeps beside its server's sessions", () => {
    // The server's session, days old, its folder untouched since it started.
    const server = tempFolders(root, { ...options(), pid: OTHER_LIVE });
    const session = server.lease();
    const at = (clock - 3 * DAY_MS) / 1000;
    utimesSync(session.folder, at, at);
    // The terminal, another process, sweeping the same root.
    tempFolders(root, options()).sweep();
    expect(existsSync(session.folder)).toBe(true);
  });

  it('leaves alone anything in the root that is not a folder it made, old or new', () => {
    const folders = tempFolders(root, options());
    folders.lease().release();
    const unnamed = left('something-else', DAY_MS);
    const shortName = left(`${DEAD}-abc`, DAY_MS);
    const file = join(root, `${DEAD}-dddddddddddd`);
    writeFileSync(file, 'not a folder');
    utimesSync(file, (clock - DAY_MS) / 1000, (clock - DAY_MS) / 1000);
    folders.sweep();
    expect(existsSync(unnamed)).toBe(true);
    expect(existsSync(shortName)).toBe(true);
    expect(existsSync(file)).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('leaves alone a link named like a folder it made, and what the link points at', () => {
    const folders = tempFolders(root, options());
    folders.lease().release();
    const target = join(base, 'elsewhere');
    mkdirSync(target);
    writeFileSync(join(target, 'keep.txt'), 'mine');
    const link = join(root, `${DEAD}-eeeeeeeeeeee`);
    symlinkSync(target, link, 'dir');
    folders.sweep();
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(existsSync(join(target, 'keep.txt'))).toBe(true);
  });

  it('sweeps on the first start and then at most every ten minutes as programs start', () => {
    const folders = tempFolders(root, options());
    const dead = left(`${DEAD}-000000000001`);
    folders.lease().release();
    expect(existsSync(dead)).toBe(false);
    const later = left(`${DEAD}-000000000002`);
    clock += SWEEP_EVERY_MS - 1;
    folders.lease().release();
    expect(existsSync(later)).toBe(true);
    clock += 1;
    folders.lease().release();
    expect(existsSync(later)).toBe(false);
    expect(readdirSync(root)).toEqual([]);
  });

  it('a missing root is no failure to sweep', () => {
    expect(() => tempFolders(join(base, 'nowhere'), options()).sweep()).not.toThrow();
  });
});
