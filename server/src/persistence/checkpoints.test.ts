// The database's log is copied and emptied beside the server's work (checkpoints.ts). The disk's slowness is stood in for
// by a gate in the checkpoint thread, so nothing here depends on how fast a computer is.
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHECKPOINT_PROGRAM } from './checkpoint-program.ts';
import { AGAIN_MS, Checkpoints, type LogLimits, type CheckpointDeps, type ThreadData } from './checkpoints.ts';
import { sqlitePersistence } from './sqlite.ts';
import type { Persistence } from './types.ts';

// Nothing here waits for a time to pass; a busy computer may take long all the same.
vi.setConfig({ testTimeout: 120_000 });

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });
const newStore = (): string => {
  const folder = mkdtempSync(join(tmpdir(), 'kestrel-checkpoints-'));
  folders.push(folder);
  return join(folder, 'kestrel.sqlite');
};
const logOf = (path: string): number => (existsSync(`${path}-wal`) ? statSync(`${path}-wal`).size : 0);

/** The thread's gate: cell 0 is 1 while a sync has to wait, cell 1 counts the syncs that came to it. */
class Gate {
  readonly cells = new Int32Array(new SharedArrayBuffer(8));
  shut(): void { Atomics.store(this.cells, 0, 1); }
  open(): void { Atomics.store(this.cells, 0, 0); Atomics.notify(this.cells, 0); }
  /** Lets through the one that waits, and leaves the gate shut. */
  async passOne(): Promise<void> {
    while (Atomics.notify(this.cells, 0, 1) === 0) await new Promise((r) => setTimeout(r, 2));
  }
  /** Resolves once the thread came to the gate for the nth time. */
  async reached(nth = 1): Promise<void> {
    while (Atomics.load(this.cells, 1) < nth) await new Promise((r) => setTimeout(r, 2));
  }
}
/** The real program, where every checkpoint waits at the gate before it begins. */
const GATED = `'use strict';
const { workerData: { gate } } = require('node:worker_threads');
const { DatabaseSync: Real } = require('node:sqlite');
const prepare = Real.prototype.prepare;
Real.prototype.prepare = function (sql) {
  if (sql.includes('wal_checkpoint')) { Atomics.add(gate, 1, 1); Atomics.wait(gate, 0, 1); }
  return prepare.call(this, sql);
};
{ ${CHECKPOINT_PROGRAM.replace("'use strict';", '')} }`;
const gated = (gate: Gate) => (data: ThreadData): Worker => new Worker(GATED, { eval: true, workerData: { ...data, gate: gate.cells }, env: {}, execArgv: ['--no-warnings'] });

/** A store whose checkpoints a test looks after itself. */
async function store(path: string, deps: CheckpointDeps = {}) {
  let made!: Checkpoints;
  const lines: string[] = [];
  const db = sqlitePersistence(path, { lookMs: 0, limits: LIMITS, say: (line) => void lines.push(line), made: (checkpoints) => (made = checkpoints), ...deps });
  await made.settled();
  return { db, checkpoints: made, lines };
}
const KB = 1024;
const LIMITS: LogLimits = { copy: 64 * KB, turn: 256 * KB, hard: 1024 * KB, hold: 4096 * KB };
let saved = 0;
/** Writes about `kb` to the log. Different throughout from the last one: SQLite leaves out pages that did not change. */
const save = (db: Persistence, kb: number) => db.putSetting(`value-${kb}`, `${++saved + 1000} `.repeat((kb * KB) / 5));

describe('the database log', () => {
  it('is copied while saves go on, however long the disk takes', async () => {
    const path = newStore();
    const gate = new Gate();
    const { db, checkpoints } = await store(path, { start: gated(gate) });
    await save(db, 80);
    gate.shut();
    await checkpoints.look();
    await gate.reached();
    // The copy waits for the disk. Saves, reads and transactions do not.
    await save(db, 16);
    await db.transaction(async (tx) => { await tx.putSetting('a', 'b'); });
    expect(await db.getSetting('a')).toBe('b');
    gate.open();
    await checkpoints.settled();
    await db.close();
  });

  it('is never started over by a save, which would wait for the disk', async () => {
    const path = newStore();
    const { db, checkpoints } = await store(path);
    await save(db, 80);
    await checkpoints.look();
    await checkpoints.settled();
    // All of it is copied. Without the thread's hold SQLite would write this at the log's start, and sync its header.
    const before = logOf(path);
    await db.putSetting('a', 'b');
    expect(logOf(path)).toBeGreaterThan(before);
    await db.close();
  });

  it('is emptied once it is long, with everything kept', async () => {
    const path = newStore();
    const { db, checkpoints } = await store(path);
    // What making the tables left there goes first.
    await checkpoints.look();
    await checkpoints.settled();
    let peak = 0;
    for (let i = 0; i < 24; i++) {
      await save(db, 48);
      await db.putSetting(`kept-${i}`, String(i));
      peak = Math.max(peak, logOf(path));
      await checkpoints.look();
      await checkpoints.settled();
    }
    expect(peak).toBeLessThan(LIMITS.turn + LIMITS.copy + 100 * KB);
    for (let i = 0; i < 24; i++) expect(await db.getSetting(`kept-${i}`)).toBe(String(i));
    await db.close();
    expect(logOf(path)).toBe(0);
    const again = new DatabaseSync(path);
    expect(again.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    again.close();
  });

  it('makes saves wait, and not the thread, while it is emptied', async () => {
    const path = newStore();
    const gate = new Gate();
    const { db, checkpoints } = await store(path, { start: gated(gate), size: async () => LIMITS.hard });
    gate.shut();
    await checkpoints.look();
    await gate.reached();
    await gate.passOne(); // the copy, then the turn comes to the gate
    await gate.reached(2);
    let done = false;
    const saving = db.putSetting('a', 'b').then(() => (done = true));
    await new Promise((r) => setTimeout(r, 20)); // this thread goes on
    expect(done).toBe(false);
    gate.open();
    await saving;
    expect(await db.getSetting('a')).toBe('b');
    await checkpoints.settled();
    await db.close();
  });

  it('is not emptied while another program reads it, says so once, and is emptied when that ends', async () => {
    const path = newStore();
    let now = 0;
    const { db, checkpoints, lines } = await store(path, { now: () => now });
    const reader = new DatabaseSync(path);
    reader.exec('BEGIN');
    reader.prepare('SELECT count(*) FROM settings').get();
    const pass = async () => { await checkpoints.look(); await checkpoints.settled(); now += AGAIN_MS; };
    for (let i = 0; i < 9; i++) { await save(db, 128); await pass(); }
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('another program is reading the database');
    reader.exec('COMMIT');
    reader.close();
    // Without a further save.
    await pass();
    expect(logOf(path)).toBeLessThan(LIMITS.copy);
    // The thread holds the log again: no save starts it over.
    await save(db, 80);
    await pass();
    const before = logOf(path);
    await db.putSetting('a', 'b');
    expect(logOf(path)).toBeGreaterThan(before);
    expect(lines).toHaveLength(1);
    await db.close();
  });
});

describe('a checkpoint thread that fails', () => {
  it('leaves the work to SQLite in the saves, with one line, and is tried again', async () => {
    const path = newStore();
    let now = 0;
    let broken = true;
    const start = (data: ThreadData) => new Worker(broken ? 'process.exit(1)' : CHECKPOINT_PROGRAM, { eval: true, workerData: data, execArgv: ['--no-warnings'] });
    const { db, checkpoints, lines } = await store(path, { start, now: () => now });
    expect(lines).toHaveLength(1);
    // SQLite's own checkpoint keeps the log at its one save.
    for (let i = 0; i < 4; i++) await save(db, 5000);
    expect(logOf(path)).toBeLessThan(12_000 * KB);
    now += AGAIN_MS;
    await checkpoints.look();
    await checkpoints.settled();
    expect(lines).toHaveLength(1);
    broken = false;
    now += AGAIN_MS;
    await checkpoints.look();
    await checkpoints.settled();
    // The thread has it again: saves only append.
    const before = logOf(path);
    await save(db, 5000);
    await save(db, 5000);
    expect(logOf(path)).toBeGreaterThan(before);
    await db.close();
  });

  it('in the middle of its work lets waiting saves go on', async () => {
    const path = newStore();
    const start = (data: ThreadData) => new Worker(CHECKPOINT_PROGRAM.replace("const turned = checkpoint('TRUNCATE').busy === 0;", 'process.exit(1);'), { eval: true, workerData: data, execArgv: ['--no-warnings'] });
    const { db, checkpoints, lines } = await store(path, { start, size: async () => LIMITS.hard });
    await checkpoints.look();
    await checkpoints.settled();
    await db.putSetting('a', 'b');
    expect(await db.getSetting('a')).toBe('b');
    expect(lines).toHaveLength(1);
    await db.close();
  });
});

describe('a copy too slow for a burst of saves', () => {
  it('makes saves wait once the log is very long, until the copy ends', async () => {
    const path = newStore();
    const gate = new Gate();
    let size = LIMITS.copy;
    const { db, checkpoints } = await store(path, { start: gated(gate), size: async () => size });
    gate.shut();
    await checkpoints.look();
    await gate.reached();
    size = LIMITS.hold;
    await checkpoints.look();
    let done = false;
    const saving = db.putSetting('a', 'b').then(() => (done = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(done).toBe(false);
    gate.open();
    await saving;
    await checkpoints.settled();
    await db.close();
  });
});

describe('stopping', () => {
  it('cleanly during a copy waits for it and leaves one whole file', async () => {
    const path = newStore();
    const gate = new Gate();
    const { db, checkpoints } = await store(path, { start: gated(gate) });
    await save(db, 80);
    await db.putSetting('a', 'b');
    gate.shut();
    await checkpoints.look();
    await gate.reached();
    let closed = false;
    const closing = db.close().then(() => (closed = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(closed).toBe(false);
    gate.open();
    await closing;
    expect(existsSync(`${path}-wal`)).toBe(false);
    const again = await store(path);
    expect(await again.db.getSetting('a')).toBe('b');
    await again.db.close();
  });

  it('at once after it was opened is clean too', async () => {
    const path = newStore();
    const db = sqlitePersistence(path);
    await db.putSetting('a', 'b');
    await db.close();
    expect(existsSync(`${path}-wal`)).toBe(false);
  });

  it('dead after a copy, with more saved since, loses nothing that was saved', async () => {
    const path = newStore();
    const gate = new Gate();
    // One copy is done, more is in the log, and the next copy has not begun: the files as a crash there leaves them.
    const { db, checkpoints } = await store(path, { start: gated(gate) });
    await save(db, 80);
    await db.putSetting('a', 'before');
    await checkpoints.look();
    await checkpoints.settled();
    await db.putSetting('a', 'after');
    gate.shut();
    await save(db, 80);
    await checkpoints.look();
    await gate.reached();
    const crashed = newStore();
    for (const end of ['', '-wal']) cpSync(path + end, crashed + end);
    gate.open();
    await checkpoints.settled();
    await db.close();
    const check = new DatabaseSync(crashed);
    expect(check.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    check.close();
    const again = await store(crashed);
    expect(await again.db.getSetting('a')).toBe('after');
    await again.db.close();
  });

  it('killed while pages are being copied loses nothing that was saved', () => {
    const path = newStore();
    // The process watches the database file grow, which only the copy makes it do, and kills itself there and then.
    const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
      import { statSync } from 'node:fs';
      const { sqlitePersistence } = await import(${JSON.stringify(new URL('./sqlite.ts', import.meta.url).href)});
      const path = ${JSON.stringify(path)};
      let checkpoints;
      const db = sqlitePersistence(path, { lookMs: 0, made: (c) => (checkpoints = c) });
      await checkpoints.settled();
      for (let i = 0; i < 30; i++) await db.putSetting('kept-' + i, (i + 1000 + ' ').repeat(200_000));
      const before = statSync(path).size;
      await checkpoints.look();
      const until = Date.now() + 60_000;
      while (Date.now() < until) if (statSync(path).size > before) process.kill(process.pid, 'SIGKILL');
    `], { cwd: fileURLToPath(new URL('../..', import.meta.url)), encoding: 'utf8' });
    expect(child.stderr).toBe('');
    if (process.platform !== 'win32') expect(child.signal).toBe('SIGKILL');
    // The copy had begun, and the log it copies from is still whole.
    expect(statSync(path).size).toBeGreaterThan(4096);
    expect(logOf(path)).toBeGreaterThan(30 * 1_000_000);
    const check = new DatabaseSync(path);
    expect(check.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    for (let i = 0; i < 30; i++) expect(check.prepare('SELECT value FROM settings WHERE key = ?').get(`kept-${i}`)).toEqual({ value: `${i + 1000} `.repeat(200_000) });
    check.close();
  });
});

describe('the database file', () => {
  it('keeps the locks of a store when another store of the same file closes', async () => {
    const path = newStore();
    const first = await store(path);
    const second = await store(path);
    await second.db.putSetting('a', 'b');
    await first.db.close();
    // Another program asks for the file to itself, as one that would remove the log does. The second store's lock refuses it.
    const other = spawnSync(process.execPath, ['--no-warnings', '-e', `
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(process.argv[1]);
      try { db.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE'); console.log('had it to itself'); } catch (error) { console.log(error.message); }
    `, path], { encoding: 'utf8' });
    expect(other.stdout.trim()).toBe('database is locked');
    await second.db.putSetting('a', 'c');
    await second.db.close();
    const again = await store(path);
    expect(await again.db.getSetting('a')).toBe('c');
    await again.db.close();
  });

  it('open in two stores has its log emptied while both stay open, whichever of them saves', async () => {
    const path = newStore();
    let now = 0;
    const both = [await store(path, { now: () => now }), await store(path, { now: () => now })];
    let emptied = 0;
    let peak = 0;
    let last = logOf(path);
    for (let i = 0; i < 60; i++) {
      // The first saves alone for a while, then each in its turn.
      await save(both[i < 30 ? 0 : i % 2]!.db, 128);
      peak = Math.max(peak, logOf(path));
      for (const { checkpoints } of both) {
        await checkpoints.look();
        await checkpoints.settled();
      }
      if (logOf(path) < last) emptied++;
      last = logOf(path);
      now += 1_000;
    }
    // Well over 7 MB were saved.
    expect(emptied).toBeGreaterThan(5);
    expect(peak).toBeLessThan(2 * LIMITS.hard);
    expect(both.flatMap(({ lines }) => lines)).toEqual([]);
    for (const { db } of both) await db.close();
  });

  it('left with one store, after the other emptied the log and closed, is still never started over by a save', async () => {
    const path = newStore();
    let now = 0;
    const deps = { now: () => now, limits: { ...LIMITS, turn: 1024 * KB, hard: 2048 * KB } };
    const a = await store(path, deps);
    const b = await store(path, deps);
    const look = async (one: typeof a) => { await one.checkpoints.look(); await one.checkpoints.settled(); now += 1_000; };
    // How often the log was started over: its header counts it.
    const startedOver = () => readFileSync(`${path}-wal`).readUInt32BE(12);
    await save(a.db, 1100);
    const full = logOf(path);
    await look(a); // in vain: the other reads the log
    expect(logOf(path)).toBeGreaterThanOrEqual(full);
    await look(b);
    expect(logOf(path)).toBeLessThan(full);
    await look(a);
    await b.db.close();
    for (let i = 0; i < 8; i++) {
      await save(a.db, 90);
      await look(a);
      const before = startedOver();
      for (let n = 0; n < 3; n++) await a.db.putSetting('small', `${i} ${n}`);
      expect(startedOver()).toBe(before);
    }
    await a.db.close();
  });

  it.each(['closed', 'open'] as const)('emptied by the other store, now %s, has a burst soon after emptied too, without a further save', async (other) => {
    const path = newStore();
    let now = 0;
    const deps = { now: () => now, limits: { ...LIMITS, turn: 1024 * KB, hard: 2048 * KB } };
    const a = await store(path, deps);
    const b = await store(path, deps);
    const look = async (one: typeof a) => { await one.checkpoints.look(); await one.checkpoints.settled(); };
    await save(a.db, 1100);
    await look(a); // in vain: its next try would be in ten seconds
    now += 1_000;
    await look(b);
    now += 1_000;
    await look(a);
    if (other === 'closed') await b.db.close();
    now += 1_000;
    // The log is a new one, and what was in vain with the old one says nothing about it.
    await save(a.db, 2400);
    expect(logOf(path)).toBeGreaterThan(deps.limits.hard);
    for (const one of other === 'closed' ? [a] : [a, b]) await look(one);
    expect(logOf(path)).toBeLessThan(LIMITS.copy);
    await a.db.close();
    if (other === 'open') await b.db.close();
  });

  // Each alone in the second store's queue: what stands behind another there meets no lock any more.
  it.each(['save', 'transaction'] as const)('being written by another store of this process makes a %s wait, and not the thread', async (kind) => {
    const path = newStore();
    const a = await store(path);
    const b = await store(path);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let begun!: () => void;
    const writing = new Promise<void>((resolve) => (begun = resolve));
    const first = a.db.transaction(async (tx) => {
      await tx.putSetting('a', '1');
      begun();
      await held;
    });
    await writing;
    let ran = 0;
    let done = false;
    const second = (kind === 'save' ? b.db.putSetting('b', '2') : b.db.transaction(async (tx) => {
      ran++;
      await tx.putSetting('b', '2');
    })).then(() => (done = true));
    // This thread goes on, or nothing below would run and the first would never end.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(done).toBe(false);
    expect(ran).toBe(0);
    release();
    await Promise.all([first, second]);
    expect(ran).toBe(kind === 'save' ? 0 : 1);
    expect(await a.db.getSetting('a')).toBe('1');
    expect(await a.db.getSetting('b')).toBe('2');
    await a.db.close();
    await b.db.close();
  });

  it('keeps nothing of a call that fails halfway', async () => {
    const { db } = await store(newStore());
    const folder = { id: 'f1', path: '/one', isGit: false };
    await expect(db.insertProject({ id: 'p1', name: 'One', folders: [folder, folder], defaultFolderId: 'f1' } as never)).rejects.toThrow();
    expect(await db.listProjects()).toEqual([]);
    await db.putSetting('a', 'b');
    await db.close();
  });

  it('being written by another process makes a save wait, not fail', async () => {
    const path = newStore();
    const { db } = await store(path);
    const other = spawn(process.execPath, ['--no-warnings', '-e', `
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(process.argv[1]);
      db.exec('BEGIN IMMEDIATE');
      console.log('writing');
      setTimeout(() => { db.exec('COMMIT'); db.close(); }, 200);
    `, path], { stdio: ['ignore', 'pipe', 'inherit'] });
    const gone = new Promise((resolve) => other.once('close', resolve));
    await new Promise((resolve) => other.stdout.once('data', resolve));
    await db.putSetting('a', 'b');
    expect(await db.getSetting('a')).toBe('b');
    await gone;
    await db.close();
  });

  // Making a link needs a right on Windows that a user does not have.
  it.skipIf(process.platform === 'win32')('reached by a link has its log copied and emptied like any other', async () => {
    const path = newStore();
    const link = join(path, '..', 'link.sqlite');
    symlinkSync(path, link);
    const { db, checkpoints } = await store(link);
    for (let i = 0; i < 12; i++) {
      await save(db, 48);
      await checkpoints.look();
      await checkpoints.settled();
    }
    expect(logOf(path)).toBeGreaterThan(0);
    expect(logOf(path)).toBeLessThan(LIMITS.turn + LIMITS.copy + 100 * KB);
    await db.close();
  });

  it('whose log cannot be seen is left to SQLite in the saves, with one line', async () => {
    const path = newStore();
    const { db, checkpoints, lines } = await store(path, { size: async () => { throw new Error('EIO: i/o error, stat'); } });
    for (let i = 0; i < 6; i++) await checkpoints.look();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('EIO');
    for (let i = 0; i < 4; i++) await save(db, 5000);
    expect(logOf(path)).toBeLessThan(12_000 * KB);
    await db.close();
  });
});
