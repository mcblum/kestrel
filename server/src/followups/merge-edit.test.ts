// An edit saved after the list changed (merge-edit.ts): both sides are kept, and only a real conflict is refused, by name.
import { describe, expect, it } from 'vitest';
import type { Followup } from '@kestrel/agent-contract/core';
import { changeChecklist } from './edit.ts';

type Item = Followup['items'][number];
const item = (key: string, more: Partial<Item> = {}): Item => ({ key, text: key.toUpperCase(), checked: false, ...more });
const list = (...items: Item[]): Followup => ({ title: 'Release', items });
/** The user's editor: the lines saved, each from a line of `original` (by key) or new. */
function save(current: Followup, original: Followup, lines: (string | [string | null, Partial<Item>])[], head: { title?: string; description?: string } = {}): Followup {
  const rows = lines.map((line) => {
    const [key, change] = typeof line === 'string' ? [line, {}] : line;
    const origin = key === null ? null : original.items.findIndex((i) => i.key === key);
    const from = origin === null ? { text: '', checked: false, depth: 0 } : original.items[origin]!;
    return { origin, item: { text: change.text ?? from.text, checked: change.checked ?? from.checked, depth: change.depth ?? from.depth ?? 0, ...('context' in change ? { context: change.context } : {}), ...('notes' in change ? { notes: change.notes } : {}) } };
  });
  return changeChecklist(current, { original: { title: original.title, description: original.description, items: original.items }, edit: { title: head.title ?? original.title, description: head.description ?? original.description ?? '', items: rows.map((r) => r.item) }, itemOrigins: rows.map((r) => r.origin) });
}
const texts = (f: Followup): string => f.items.map((i) => `${'>'.repeat(i.depth ?? 0)}${i.text}${i.checked ? '*' : ''}`).join(' ');

describe('an edit saved after the list changed', () => {
  const before = list(item('a'), item('b'), item('c'));

  it('keeps the user’s words and what a session did to the items meanwhile', () => {
    const done = { token: 't', title: 'Worker' };
    const current = list(item('a', { checked: true, launchKey: 'la', launchedSessionId: 's1', agentCompletion: done }), item('b', { launchKey: 'lb', launchedSessionId: 's2' }), item('c'));
    const next = save(current, before, [['a', { text: 'A, reworded' }], 'b', 'c', [null, { text: 'New' }]], { title: 'Release two' });
    expect(next.title).toBe('Release two');
    expect(next.items[0]).toEqual({ ...current.items[0], text: 'A, reworded' });
    expect(next.items[1]).toEqual(current.items[1]);
    expect(texts(next)).toBe('A, reworded* B C New');
  });

  it('keeps items added, taken out and reworded on the other side', () => {
    const current = list(item('a'), item('x'), item('c', { text: 'C there' }));
    expect(texts(save(current, before, [['a', { text: 'A here' }], 'b', 'c']))).toBe('A here X C there');
    expect(texts(save(current, before, ['c', 'a', 'b']))).toBe('C there A X');
  });

  it('lets a check the user changed win, and one they did not touch stand', () => {
    const current = list(item('a', { checked: true, agentCompletion: { token: 't', title: 'W' } }), item('b'), item('c'));
    expect(texts(save(current, before, ['a', ['b', { checked: true }], 'c']))).toBe('A* B* C');
    const ticked = list(item('a', { checked: true, agentCompletion: { token: 't', title: 'W' } }), item('b'));
    const undone = save(ticked, ticked, [['a', { checked: false }], ['b', { text: 'B2' }]]);
    expect(undone.items[0]).toMatchObject({ checked: false, agentCompletion: { undone: true } });
  });

  it('takes the same change made on both sides', () => {
    const current = { ...list(item('a', { text: 'Same' }), item('b'), item('c')), title: 'T2' };
    expect(texts(save(current, before, [['a', { text: 'Same' }], 'b', 'c'], { title: 'T2' }))).toBe('Same B C');
  });

  it('refuses only what both sides changed differently, and names it', () => {
    const there = (...items: Item[]) => list(...items);
    expect(() => save(there(item('a', { text: 'There' }), item('b'), item('c')), before, [['a', { text: 'Here' }], 'b', 'c'])).toThrow(/“There”.*reworded/);
    expect(() => save(there(item('b'), item('c')), before, [['a', { text: 'Here' }], 'b', 'c'])).toThrow(/“A”.*taken out/);
    expect(() => save(there(item('a', { text: 'There' }), item('b'), item('c')), before, ['b', 'c'])).toThrow(/“There”/);
    const four = list(item('a'), item('b'), item('c'), item('d'));
    expect(() => save(list(item('b'), item('c'), item('d'), item('a')), four, ['b', 'c', 'a', 'd'])).toThrow(/“A” was moved/);
    // Two different items moved: neither side contradicts the other.
    expect(texts(save(list(item('b'), item('c'), item('d'), item('a')), four, ['a', 'c', 'b', 'd']))).toMatch(/^C B D A$/);
    expect(() => save({ ...before, title: 'There' }, before, ['a', 'b', 'c'], { title: 'Here' })).toThrow(/title/);
    expect(() => save({ ...before, description: 'There' }, before, ['a', 'b', 'c'], { description: 'Here' })).toThrow(/description/);
  });

  it('never puts an item under another heading than either side had it under', () => {
    const tree = list(item('h'), item('x', { depth: 1 }), item('z'));
    const current = list(item('h'), item('x', { depth: 1 }), item('y', { depth: 1 }), item('z'));
    expect(texts(save(current, tree, ['h', 'x', [null, { text: 'NEW' }], 'z']))).toBe('H >X >Y NEW Z');
    expect(() => save(current, tree, ['z'])).toThrow(/“Y”/);
  });

  it('merges by place only while the outline is the same, for an editor that sends no keys', () => {
    const bare = { ...before, items: before.items.map(({ key: _key, ...rest }) => rest) };
    const edit = { title: 'T', items: bare.items.map(({ text, checked }) => ({ text, checked })) };
    const checked = list(item('a', { checked: true }), item('b'), item('c'));
    expect(texts(changeChecklist(checked, { original: bare, edit, itemOrigins: [0, 1, 2] }))).toBe('A* B C');
    expect(() => changeChecklist(list(item('b'), item('a'), item('c')), { original: bare, edit, itemOrigins: [0, 1, 2] })).toThrow(/Reopen/);
  });
});

describe('the details and notes of an edited item', () => {
  const source = { id: 'i', state: 'open' as const, at: 1 };
  const before = list(item('a', { context: 'By hand' }), item('w', { context: 'Evidence', notes: 'Mine', source }));

  it('are what the user wrote, cleared when emptied, and left as they are by an editor that says nothing of them', () => {
    const next = save(before, before, [['a', { context: ' Two\nlines ' }], ['w', { notes: 'Mine, longer' }], [null, { text: 'New', context: 'Why' }]]);
    expect(next.items).toMatchObject([{ context: 'Two\nlines' }, { context: 'Evidence', notes: 'Mine, longer', source }, { text: 'New', context: 'Why' }]);
    const emptied = save(before, before, [['a', { context: '' }], ['w', { notes: '' }]]);
    expect(emptied.items.map((i) => ['context' in i, 'notes' in i])).toEqual([[false, false], [true, false]]);
    // A window from before notes sends neither field, nor what it had of them.
    const old = { ...before, items: before.items.map(({ context: _c, notes: _n, ...rest }) => rest) };
    expect(save(before, old, [['a', { text: 'Reworded' }], 'w']).items).toMatchObject([{ text: 'Reworded', context: 'By hand' }, { context: 'Evidence', notes: 'Mine' }]);
  });

  it('keep a run’s newer evidence under the user’s notes, which an edit cannot replace', () => {
    const current = list(before.items[0]!, { ...before.items[1]!, context: 'Newer evidence' });
    expect(save(current, before, ['a', ['w', { notes: 'Now', context: 'Not evidence' }]]).items[1]).toMatchObject({ context: 'Newer evidence', notes: 'Now' });
    expect(texts(save(current, before, ['a']))).toBe('A');
  });

  it('are refused by name where both sides changed them, or one took the item out', () => {
    const there = list({ ...before.items[0]!, context: 'There' }, { ...before.items[1]!, notes: 'There' });
    expect(() => save(there, before, [['a', { context: 'Here' }], 'w'])).toThrow(/details of “A”/);
    expect(() => save(there, before, ['a', ['w', { notes: 'Here' }]])).toThrow(/Your notes on “W”/);
    expect(() => save(there, before, ['a'])).toThrow(/“W”, which you removed/);
    expect(() => save(list(before.items[0]!), before, ['a', ['w', { notes: 'Here' }]])).toThrow(/“W”.*taken out/);
  });

  it('are refused, never cut, when they are too long', () => {
    expect(() => save(before, before, [['a', { context: 'x'.repeat(1_001) }], 'w'])).toThrow(/up to 1000/);
    expect(() => save(before, before, ['a', ['w', { notes: 'x'.repeat(2_001) }]])).toThrow(/up to 2000/);
  });
});
