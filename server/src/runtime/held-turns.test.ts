// The gate a restart closes behind its last look (held-turns.ts): what it keeps, in what order it begins, and that
// nothing begins twice or is lost, whatever fails on the way. The runtime over it is restart-hold.test.ts.
import { describe, expect, it, vi } from 'vitest';
import type { Launch } from './workdir.ts';
import { HeldTurns, heldTurnsFrom, launchToStore, STOPPED_MEANWHILE, type HeldTurn } from './held-turns.ts';

const launch = (over: Partial<Launch> = {}): Launch => ({ agent: 'codex', prompt: 'Build it', folder: '/work', settings: { model: 'x' }, title: 'Build', generateTitle: false, project: null, source: null, ...over }) as Launch;

/** Timers that run only when a test says so. */
function manualTimer() {
  const waiting = new Map<number, () => void>();
  let n = 0;
  return {
    timers: { set: (run: () => void) => (waiting.set(++n, run), n), clear: (id: unknown) => void waiting.delete(id as number) } as never,
    fire: async () => {
      const runs = [...waiting.values()];
      waiting.clear();
      runs.forEach((run) => run());
      await Promise.resolve();
    },
  };
}

function gate(stored: { text: string | null } = { text: null }) {
  const begun: HeldTurn[] = [];
  const clock = { at: 1_000 };
  const stuck: string[] = [];
  const timer = manualTimer();
  let failWrites = false;
  let slow: Promise<void> | null = null;
  let onDeliver: (turn: HeldTurn) => void | Promise<void> = () => undefined;
  const held = new HeldTurns({
    read: async () => stored.text,
    write: async (text) => {
      await slow;
      if (failWrites) throw new Error('disk full');
      stored.text = text;
    },
    admit: () => () => undefined,
    deliver: async (turn) => {
      begun.push(turn);
      await onDeliver(turn);
    },
    registry: null,
    now: () => clock.at,
    stuck: (turn) => void stuck.push(turn.sessionId),
    timers: timer.timers,
  });
  return { held, begun, stored, clock, stuck, timer, fail: (on: boolean) => (failWrites = on),
    /** Writes wait from here until what it returns is called. */
    pause: () => {
      let go = () => undefined as void;
      slow = new Promise((resolve) => (go = resolve));
      return () => ((slow = null), go());
    },
    onDeliver: (f: typeof onDeliver) => (onDeliver = f), ids: () => begun.map((t) => `${t.kind} ${t.sessionId}`) };
}

describe('held turns', () => {
  it('Stop covers what already waits for the one being begun, and nothing that is asked for after it', async () => {
    const g = gate();
    const open = g.held.close();
    await g.held.hold({ kind: 'queue', sessionId: 'a' });
    let sent = () => undefined as void;
    g.onDeliver(() => (g.begun.length === 1 ? new Promise<void>((resolve) => (sent = resolve)) : undefined));
    open();
    await vi.waitFor(() => expect(g.begun).toHaveLength(1));
    const accepted: string[] = [];
    const add = (name: string) => g.held.hold({ kind: 'queue', sessionId: 'a' }, undefined, () => void accepted.push(name)).catch((e: Error) => e.message);
    const before = add('before');
    await new Promise((r) => setTimeout(r, 5));
    const stop = g.held.drop('a');
    const after = add('after');
    sent();
    expect(await stop).toBe(true);
    expect(await before).toBe(STOPPED_MEANWHILE);
    await after;
    await g.held.settled();
    expect(accepted).toEqual(['after']);
    expect(g.begun).toHaveLength(2);
  });

  it('a session’s queue is listed again only once the one being sent has gone, so a stop meanwhile never sends that twice', async () => {
    const g = gate();
    const open = g.held.close();
    await g.held.hold({ kind: 'queue', sessionId: 'a' });
    let sent = () => undefined as void;
    g.onDeliver(() => (g.begun.length === 1 ? new Promise<void>((resolve) => (sent = resolve)) : undefined));
    open();
    await vi.waitFor(() => expect(g.begun).toHaveLength(1));
    let accepted = 0;
    const next = g.held.hold({ kind: 'queue', sessionId: 'a' }, undefined, () => void accepted++);
    await new Promise((r) => setTimeout(r, 10));
    expect(g.stored.text).toBeNull();
    expect(accepted).toBe(0);
    sent();
    await next;
    await g.held.settled();
    expect(accepted).toBe(1);
    expect(g.ids()).toEqual(['queue a', 'queue a']);
  });

  it('begin in the order they came once the gate opens, each once', async () => {
    const g = gate();
    const open = g.held.close();
    await g.held.hold({ kind: 'queue', sessionId: 'a' });
    await g.held.hold({ kind: 'start', sessionId: 'b', launch: launch() });
    await g.held.hold({ kind: 'queue', sessionId: 'a' });
    await g.held.hold({ kind: 'wake', sessionId: 'c' });
    expect(g.begun).toEqual([]);
    open();
    await g.held.settled();
    expect(g.ids()).toEqual(['queue a', 'start b', 'wake c']);
    expect(g.stored.text).toBeNull();
    open();
    await g.held.settled();
    expect(g.begun).toHaveLength(3);
  });

  it('two holds: it opens with the last', async () => {
    const g = gate();
    const one = g.held.close();
    const two = g.held.close();
    await g.held.hold({ kind: 'queue', sessionId: 'a' });
    one();
    await g.held.settled();
    expect(g.begun).toEqual([]);
    two();
    await g.held.settled();
    expect(g.ids()).toEqual(['queue a']);
  });

  it('are begun by the next server, which holds what is new behind them until it can', async () => {
    const stored = { text: null as string | null };
    const first = gate(stored);
    first.held.close();
    await first.held.hold({ kind: 'queue', sessionId: 'a', relay: true });
    await first.held.hold({ kind: 'answer', sessionId: 'b', requestId: 'r', answer: { optionId: 'yes' } as never });
    first.held.end();
    const next = gate(stored);
    const open = await next.held.load();
    expect(next.held.closed).toBe(true);
    await next.held.hold({ kind: 'queue', sessionId: 'later' });
    open();
    await next.held.settled();
    expect(next.begun).toEqual([{ kind: 'queue', sessionId: 'a', relay: true }, { kind: 'answer', sessionId: 'b', requestId: 'r', answer: { optionId: 'yes' } }, { kind: 'queue', sessionId: 'later' }]);
    // The one after finds nothing: nothing is begun again.
    const third = gate(stored);
    (await third.held.load())();
    await third.held.settled();
    expect(third.begun).toEqual([]);
  });

  it('is off the stored list before it begins, so a stop part way cannot begin it twice', async () => {
    const g = gate();
    const seen: (string | null)[] = [];
    g.onDeliver(() => void seen.push(g.stored.text));
    const open = g.held.close();
    await g.held.hold({ kind: 'queue', sessionId: 'a' });
    await g.held.hold({ kind: 'queue', sessionId: 'b' });
    open();
    await g.held.settled();
    expect(heldTurnsFrom(seen[0]!).map((t) => t.sessionId)).toEqual(['b']);
    expect(seen[1]).toBeNull();
  });

  it('one that cannot begin does not stop the next', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const g = gate();
    g.onDeliver((turn) => {
      if (turn.sessionId === 'a') throw new Error('its folder is gone');
    });
    const open = g.held.close();
    await g.held.hold({ kind: 'queue', sessionId: 'a' });
    await g.held.hold({ kind: 'queue', sessionId: 'b' });
    open();
    await g.held.settled();
    expect(g.ids()).toEqual(['queue a', 'queue b']);
    said.mockRestore();
  });

  it('one that cannot be taken off the stored list does not begin until it can, so the next server never begins it again', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stored = { text: null as string | null };
    const g = gate(stored);
    const open = g.held.close();
    await g.held.hold({ kind: 'start', sessionId: 'a', launch: launch() });
    await g.held.hold({ kind: 'queue', sessionId: 'b' });
    g.fail(true);
    open();
    await g.held.settled();
    expect(g.begun).toEqual([]);
    expect(g.held.has('a')).toBe(true);
    expect(g.stuck).toEqual(['a']);
    expect(heldTurnsFrom(stored.text).map((t) => t.sessionId)).toEqual(['a', 'b']);
    // Tried again, and said once however often it fails.
    await g.timer.fire();
    await g.held.settled();
    expect(g.stuck).toEqual(['a']);
    g.fail(false);
    await g.timer.fire();
    await g.held.settled();
    expect(g.ids()).toEqual(['start a', 'queue b']);
    const next = gate(stored);
    (await next.held.load())();
    await next.held.settled();
    expect(next.begun).toEqual([]);
    said.mockRestore();
  });

  it('a stop while the turn is being taken off the list waits for what it became, so the caller can stop that', async () => {
    const g = gate();
    const open = g.held.close();
    await g.held.hold({ kind: 'queue', sessionId: 'a' });
    const go = g.pause();
    const order: string[] = [];
    g.onDeliver(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push('begun');
    });
    open();
    await Promise.resolve();
    const stopped = g.held.drop('a').then((was) => order.push(`stopped ${was}`));
    go();
    await stopped;
    expect(order).toEqual(['begun', 'stopped true']);
    expect(await g.held.drop('a')).toBe(false);
  });

  it('a stop that comes first keeps it from beginning, and says it did', async () => {
    const g = gate();
    const open = g.held.close();
    await g.held.hold({ kind: 'queue', sessionId: 'a' });
    const go = g.pause();
    const stopped = g.held.drop('a');
    open();
    go();
    expect(await stopped).toBe(true);
    await g.held.settled();
    expect(g.begun).toEqual([]);
  });

  it('what is added while a stop is being stored is kept', async () => {
    const g = gate();
    const open = g.held.close();
    await g.held.hold({ kind: 'queue', sessionId: 'a' });
    const go = g.pause();
    const stopped = g.held.drop('a');
    await Promise.resolve();
    const later = g.held.hold({ kind: 'queue', sessionId: 'a' });
    expect(g.held.has('a')).toBe(true);
    go();
    await Promise.all([stopped, later]);
    expect(heldTurnsFrom(g.stored.text)).toEqual([{ kind: 'queue', sessionId: 'a' }]);
    open();
    await g.held.settled();
    expect(g.ids()).toEqual(['queue a']);
  });

  it('a card’s other answer is refused, the same one is not, while it is held and while it is carried out', async () => {
    const g = gate();
    const open = g.held.close();
    const answer = (optionId: string): HeldTurn => ({ kind: 'answer', sessionId: 'a', requestId: 'r', answer: { optionId } as never });
    await g.held.hold(answer('yes'));
    await g.held.hold(answer('yes'));
    await expect(g.held.hold(answer('no'))).rejects.toThrow(/answered already/);
    const during: unknown[] = [];
    g.onDeliver(async () => void during.push(await g.held.hold(answer('no')).catch((e: Error) => e.message)));
    open();
    await g.held.settled();
    expect(during).toEqual([expect.stringMatching(/answered already/)]);
    expect(g.begun).toEqual([answer('yes')]);
  });

  it('a stop that cannot be stored is refused, not half done', async () => {
    const g = gate();
    g.held.close();
    await g.held.hold({ kind: 'queue', sessionId: 'a' });
    g.fail(true);
    await expect(g.held.drop('a')).rejects.toThrow('disk full');
    expect(g.held.has('a')).toBe(true);
  });

  it('what cannot be stored is not said to be held', async () => {
    const g = gate();
    g.held.close();
    g.fail(true);
    await expect(g.held.hold({ kind: 'compact', sessionId: 'a' })).rejects.toThrow('disk full');
    expect(g.held.has('a')).toBe(false);
  });

  it('a hold whose restart never came ends by itself', () => {
    const g = gate();
    g.held.close(60_000);
    expect(g.held.closed).toBe(true);
    g.clock.at += 60_001;
    expect(g.held.closed).toBe(false);
  });

  it('what comes for a session with something held waits behind it, except what that is itself beginning', async () => {
    const g = gate();
    const open = g.held.close();
    await g.held.hold({ kind: 'queue', sessionId: 'a' });
    await g.held.hold({ kind: 'queue', sessionId: 'b' });
    const during: boolean[] = [];
    let outside: (() => void) | null = null;
    const asked = new Promise<void>((resolve) => (outside = resolve)).then(() => g.held.holds('a'));
    g.onDeliver(async (turn) => {
      if (turn.sessionId !== 'a') return;
      during.push(g.held.holds('a'), g.held.holds('b'), g.held.holds('c'));
      outside!();
      // Anyone else asking for a turn there meanwhile waits behind it.
      during.push(await asked);
    });
    open();
    await g.held.settled();
    expect(during).toEqual([false, true, false, true]);
  });

  it('a stopped session’s is forgotten', async () => {
    const g = gate();
    const open = g.held.close();
    await g.held.hold({ kind: 'start', sessionId: 'a', launch: launch() });
    expect(await g.held.drop('a')).toBe(true);
    expect(await g.held.drop('a')).toBe(false);
    open();
    await g.held.settled();
    expect(g.begun).toEqual([]);
    expect(g.stored.text).toBeNull();
  });

  it('tells a step that keeps itself when it may go, and that it may not once the server stops', async () => {
    const g = gate();
    expect(await g.held.whenOpen()).toBe(true);
    const open = g.held.close();
    const waiting = g.held.whenOpen();
    open();
    expect(await waiting).toBe(true);
    g.held.close();
    const stopping = g.held.whenOpen();
    g.held.end();
    expect(await stopping).toBe(false);
    expect(await g.held.whenOpen()).toBe(false);
  });

  it('a launch survives JSON whole: the edits it starts with, and the project it clones first', () => {
    const plan = { name: 'Shop', repos: [{ key: 'example.com/acme/shop', url: 'git@example.com:acme/shop.git', folder: 'shop' }] };
    const before = launch({ start: { base: 'main', copyEdits: Buffer.from([0, 255, 10, 13]) } as never, clone: { note: 'Cloning acme/shop…', project: async () => ({}) as never, again: { plan, base: 'main' } as never } });
    const [read] = heldTurnsFrom(JSON.stringify([{ kind: 'start', sessionId: 'a', launch: launchToStore(before) }]));
    const after = (read as Extract<HeldTurn, { kind: 'start' }>).launch;
    expect(after.start).toEqual(before.start);
    expect(after.clone).toMatchObject({ note: 'Cloning acme/shop…', again: { plan, base: 'main' } });
    expect({ ...after, start: null, clone: null }).toEqual({ ...before, start: null, clone: null });
  });

  it('an entry it cannot read is left out, never the others', () => {
    expect(heldTurnsFrom('nonsense')).toEqual([]);
    expect(heldTurnsFrom('{}')).toEqual([]);
    expect(heldTurnsFrom(JSON.stringify([null, { kind: 'queue' }, { kind: 'dance', sessionId: 'a' }, { kind: 'start', sessionId: 'a', launch: {} }, { kind: 'answer', sessionId: 'a' }, { kind: 'wake', sessionId: 'b' }]))).toEqual([{ kind: 'wake', sessionId: 'b' }]);
  });
});
