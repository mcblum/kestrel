import { describe, expect, it } from 'vitest';
import { LANES, RunLanes } from './run-lanes.ts';

interface Item { name: string; keys: string[]; person?: true }
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('the lanes of the run queue', () => {
  const make = (first: Item[]) => {
    const queue = [...first];
    const set = new RunLanes<Item>(queue, (item) => item.keys);
    const started: string[] = [];
    const ends = new Map<string, () => void>();
    let over = false;
    const done = set.drain(async () => ({}), (item) => {
      started.push(item.name);
      return new Promise<void>((resolve) => ends.set(item.name, resolve));
    }).then(() => void (over = true));
    const add = (item: Item) => { queue.push(item); set.look(); };
    const end = async (name: string) => { ends.get(name)!(); await turn(); };
    return { queue, set, started, end, add, done, over: () => over };
  };

  it('keeps the order of what shares a key, and lets the rest pass a step that takes long', async () => {
    const l = make([{ name: 'a1', keys: ['a', 'lead'] }, { name: 'a2', keys: ['a'] }, { name: 'b1', keys: ['b', 'lead'] }, { name: 'c1', keys: ['c'] }]);
    await turn();
    expect(l.started).toEqual(['a1', 'c1']);
    let through = false;
    void l.set.through('c').then(() => (through = true));
    await l.end('c1');
    expect(through).toBe(true);
    l.add({ name: 'c2', keys: ['c'] });
    await turn();
    expect(l.started).toEqual(['a1', 'c1', 'c2']);
    await l.end('a1');
    expect(l.started).toEqual(['a1', 'c1', 'c2', 'a2', 'b1']);
    for (const name of ['c2', 'a2', 'b1']) await l.end(name);
    await l.done;
    expect(l.queue).toEqual([]);
  });

  it('one that waits holds back a later one that shares a key with it, though that key is free', async () => {
    const l = make([{ name: 'a1', keys: ['a'] }, { name: 'ab', keys: ['a', 'b'] }, { name: 'b1', keys: ['b'] }]);
    await turn();
    expect(l.started).toEqual(['a1']);
    await l.end('a1');
    expect(l.started).toEqual(['a1', 'ab']);
    await l.end('ab');
    await l.end('b1');
    await l.done;
  });

  it('takes a few at once unasked, and a person’s whatever is under way', async () => {
    const l = make(Array.from({ length: LANES + 2 }, (_, i) => ({ name: `r${i}`, keys: [`r${i}`] })));
    await turn();
    expect(l.started).toHaveLength(LANES);
    l.add({ name: 'answer', keys: ['x'], person: true });
    await turn();
    expect(l.started).toHaveLength(LANES + 1);
    expect(l.started.at(-1)).toBe('answer');
    expect(l.over()).toBe(false);
    for (let i = 0; i < LANES + 2; i++) await l.end(`r${i}`);
    await l.end('answer');
    await l.done;
  });

  it('a drain that cannot read what it needs lets go of who waits, and leaves the events for the next', async () => {
    const queue: Item[] = [{ name: 'a1', keys: ['a'] }];
    const set = new RunLanes<Item>(queue, (item) => item.keys);
    const waiting = set.through('a');
    await expect(set.drain(async () => { throw new Error('no store'); }, async () => undefined)).rejects.toThrow('no store');
    await waiting;
    const started: string[] = [];
    await set.drain(async () => ({}), async (item) => void started.push(item.name));
    expect(started).toEqual(['a1']);
  });

  it('goes on with what is under way when it cannot read, drops what somebody asked for, and keeps the rest', async () => {
    const queue: Item[] = [{ name: 'a1', keys: ['a'] }];
    const dropped: string[] = [];
    const set = new RunLanes<Item>(queue, (item) => item.keys, (item) => (item.person ? dropped.push(item.name) > 0 : false));
    let broken = false;
    const started: string[] = [];
    let end = () => undefined as void;
    const over = set.drain(async () => { if (broken) throw new Error('no store'); return {}; }, (item) => { started.push(item.name); return new Promise((resolve) => (end = resolve)); });
    await turn();
    let through = false;
    void set.through('a').then(() => (through = true));
    broken = true;
    queue.push({ name: 'b1', keys: ['b'], person: true }, { name: 'c1', keys: ['c'] });
    const b = set.through('b');
    set.look();
    await b;
    expect([dropped, queue.map((i) => i.name), through]).toEqual([['b1'], ['c1'], false]);
    broken = false;
    end();
    await turn();
    expect([started, through]).toEqual([['a1', 'c1'], true]);
    end();
    await over;
  });
});
