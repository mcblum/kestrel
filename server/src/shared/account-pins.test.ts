import { describe, expect, it } from 'vitest';
import type { Pin, PinKind } from '@kestrel/agent-contract/model';
import { asPinsState, fieldsOfPins, MAX_TOMBSTONES, mergePins, NO_PINS, pinsOfFields, renamePins, samePins, withShared, type PinsState } from './account-pins.ts';

const pin = (kind: PinKind, id: string, pinnedAt: number): Pin => ({ kind, id, pinnedAt });
const state = (pins: Pin[], unpinned: Record<string, number> = {}, orderAt = 0): PinsState => ({ pins, unpinned, orderAt });
const keys = (s: PinsState) => s.pins.map((p) => `${p.kind}:${p.id}`);

describe('the account’s pins, merged', () => {
  it('is every computer’s pins together, and nothing from none', () => {
    expect(mergePins([])).toEqual(NO_PINS);
    const merged = mergePins([state([pin('session', 'a', 10)]), state([pin('project', 'account|github.com/acme/shop', 20)])]);
    // Nobody ordered them by hand: by when each was pinned.
    expect(keys(merged)).toEqual(['session:a', 'project:account|github.com/acme/shop']);
  });

  it('keeps per pin the later change, so an unpin on one computer is an unpin everywhere, and a later pin brings it back', () => {
    const laptop = state([pin('session', 'a', 10), pin('session', 'b', 10)]);
    const mini = state([pin('session', 'b', 10)], { 'session:a': 30 });
    const merged = mergePins([laptop, mini]);
    expect(keys(merged)).toEqual(['session:b']);
    expect(merged.unpinned).toEqual({ 'session:a': 30 });
    // Pinned again later, anywhere: pinned everywhere.
    expect(keys(mergePins([mini, state([pin('session', 'a', 40)])]))).toEqual(['session:b', 'session:a']);
    // A pin and an unpin at the same moment: pinned.
    expect(keys(mergePins([state([pin('session', 'a', 30)]), mini]))).toContain('session:a');
  });

  it('takes the most recently changed order, and puts what it does not list at the end by when it was pinned', () => {
    const laptop = state([pin('session', 'a', 10), pin('session', 'b', 20), pin('session', 'c', 30)], {}, 100);
    const mini = state([pin('session', 'c', 30), pin('session', 'a', 10), pin('session', 'd', 50), pin('session', 'e', 40)], {}, 200);
    expect(keys(mergePins([laptop, mini]))).toEqual(['session:c', 'session:a', 'session:d', 'session:e', 'session:b']);
    expect(mergePins([laptop, mini]).orderAt).toBe(200);
    // Two orders set at the same moment: the same answer whichever is given first.
    const one = state([pin('session', 'a', 10), pin('session', 'x', 15)], {}, 300);
    const two = state([pin('session', 'x', 15), pin('session', 'a', 10)], {}, 300);
    expect(keys(mergePins([one, two]))).toEqual(keys(mergePins([two, one])));
  });

  it('comes to the same answer in any order, and again when merged with itself', () => {
    const a = state([pin('session', 'a', 10), pin('group', 'g', 12)], { 'session:z': 5 }, 3);
    const b = state([pin('session', 'b', 20)], { 'session:a': 15 }, 7);
    const c = state([pin('review', 'github.com/acme/shop/1', 30), pin('session', 'b', 20)], {}, 9);
    const merged = mergePins([a, b, c]);
    expect(samePins(mergePins([c, a, b]), merged)).toBe(true);
    expect(samePins(mergePins([merged, a]), merged)).toBe(true);
  });

  it('remembers only the newest unpins', () => {
    const many = Object.fromEntries(Array.from({ length: MAX_TOMBSTONES + 10 }, (_, i) => [`session:s${i}`, i + 1]));
    const merged = mergePins([state([], many)]);
    expect(Object.keys(merged.unpinned)).toHaveLength(MAX_TOMBSTONES);
    expect(merged.unpinned['session:s0']).toBeUndefined();
    expect(merged.unpinned[`session:s${MAX_TOMBSTONES + 9}`]).toBe(MAX_TOMBSTONES + 10);
  });
});

describe('a computer’s own pins and the account’s', () => {
  it('renames pins and unpins, dropping what stays here', () => {
    const own = state([pin('session', 'a', 1), pin('group', 'g', 2), pin('project', 'p1', 3)], { 'project:p2': 4, 'group:g2': 5 }, 6);
    const renamed = renamePins(own, (ref) => (ref.kind === 'group' ? null : ref.kind === 'project' ? `account|${ref.id}` : ref.id));
    expect(renamed).toEqual(state([pin('session', 'a', 1), pin('project', 'account|p1', 3)], { 'project:account|p2': 4 }, 6));
  });

  it('puts the travelling pins in the places such pins held, and keeps what stays here where it was', () => {
    const own = state([pin('session', 'a', 1), pin('group', 'g', 2), pin('session', 'b', 3)], { 'group:old': 4 }, 5);
    const shared = state([pin('session', 'b', 3), pin('session', 'c', 6), pin('session', 'a', 1)], { 'session:z': 7 }, 8);
    const stays = (ref: { kind: PinKind }) => ref.kind === 'group';
    expect(withShared(own, shared, stays)).toEqual(state([pin('session', 'b', 3), pin('group', 'g', 2), pin('session', 'c', 6), pin('session', 'a', 1)], { 'group:old': 4, 'session:z': 7 }, 8));
  });
});

describe('as fields of the arrangement', () => {
  it('comes back as it went, and stored pins keep only what is well formed', () => {
    const s = state([pin('session', 'a', 1), pin('review', 'github.com/acme/shop/1', 2)], { 'project:account|x': 3 }, 4);
    expect(pinsOfFields(JSON.parse(JSON.stringify(fieldsOfPins(s))))).toEqual(s);
    expect(fieldsOfPins(s)['o|pins']).toEqual([4, ['session:a', 'review:github.com/acme/shop/1']]);
    expect(asPinsState({ pins: [{ kind: 'tag', id: 'x', pinnedAt: 1 }, { kind: 'session', id: 'a', pinnedAt: -1 }, pin('session', 'b', 1), pin('session', 'b', 2)], unpinned: { nonsense: 1, 'session:c': 'x', 'group:g': 2 }, orderAt: 'soon' })).toEqual(state([pin('session', 'b', 1)], { 'group:g': 2 }, 0));
  });
});
