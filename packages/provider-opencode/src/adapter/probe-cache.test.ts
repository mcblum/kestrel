import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { probeCache, probeStamp, RETRY_MS, STABLE_MS } from './probe-cache.ts';
import { NOT_SIGNED_IN, OpencodeUnavailable } from './process.ts';

let home: string;
let binary: string;
let env: Record<string, string>;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-oc-probe-')));
  binary = join(home, 'bin', 'opencode');
  mkdirSync(join(home, 'bin'));
  writeFileSync(binary, 'opencode 1.14.25');
  env = { HOME: home, KESTREL_OPENCODE_BINARY: binary };
});

/** A cache over a counted ask, with its own clock, keyed by the real stamp of `home`. */
function counted(answer: () => Promise<string> = async () => 'models') {
  let asks = 0;
  let clock = 0;
  const cache = probeCache(() => (asks++, answer()), () => probeStamp(env, home), { now: () => clock });
  return { cache, asks: () => asks, tick: (ms: number) => void (clock += ms) };
}

describe("the OpenCode probe's answer", () => {
  it('is asked once while the program and OpenCode’s files stay the same, however often availability is asked', async () => {
    const t = counted();
    for (let i = 0; i < 30; i++) {
      await t.cache.get();
      t.tick(60_000 - 1);
    }
    expect(t.asks()).toBe(1);
  });

  it('is asked again when the program is replaced (an upgrade), when OpenCode signs in, or when its configuration changes', async () => {
    const t = counted();
    await t.cache.get();
    await t.cache.get();
    expect(t.asks()).toBe(1);
    writeFileSync(binary, 'opencode 1.15.0 (a different, longer program)');
    await t.cache.get();
    expect(t.asks()).toBe(2);
    mkdirSync(join(home, '.local', 'share', 'opencode'), { recursive: true });
    writeFileSync(join(home, '.local', 'share', 'opencode', 'auth.json'), '{}');
    await t.cache.get();
    expect(t.asks()).toBe(3);
    mkdirSync(join(home, '.config', 'opencode'), { recursive: true });
    writeFileSync(join(home, '.config', 'opencode', 'opencode.json'), '{"model":"x/y"}');
    await t.cache.get();
    await t.cache.get();
    expect(t.asks()).toBe(4);
  });

  it('is asked again once it is half an hour old, even with nothing changed', async () => {
    const t = counted();
    await t.cache.get();
    t.tick(STABLE_MS);
    await t.cache.get();
    expect(t.asks()).toBe(1);
    t.tick(1);
    await t.cache.get();
    expect(t.asks()).toBe(2);
  });

  it('keeps "not signed in" like any answer, and asks again after a minute when the failure was a passing one', async () => {
    const signedOut = counted(async () => {
      throw new OpencodeUnavailable(NOT_SIGNED_IN, 'auth');
    });
    await expect(signedOut.cache.get()).rejects.toThrow(NOT_SIGNED_IN);
    signedOut.tick(RETRY_MS + 1);
    await expect(signedOut.cache.get()).rejects.toThrow(NOT_SIGNED_IN);
    expect(signedOut.asks()).toBe(1);

    const busy = counted(async () => {
      throw new Error('Another OpenCode program was still starting');
    });
    await expect(busy.cache.get()).rejects.toThrow('still starting');
    busy.tick(RETRY_MS);
    await expect(busy.cache.get()).rejects.toThrow('still starting');
    expect(busy.asks()).toBe(1);
    busy.tick(1);
    await expect(busy.cache.get()).rejects.toThrow('still starting');
    expect(busy.asks()).toBe(2);
  });

  it('is asked again after a recheck (`kestrel node agents` signed it in)', async () => {
    const t = counted();
    await t.cache.get();
    t.cache.clear();
    await t.cache.get();
    expect(t.asks()).toBe(2);
  });

  it('names no program when none is installed, and an install is a change', () => {
    const none = probeStamp({ HOME: home, KESTREL_OPENCODE_BINARY: join(home, 'missing') }, home);
    expect(none.split('\n')[0]).toBe('none');
    expect(probeStamp(env, home)).not.toBe(none);
  });
});
