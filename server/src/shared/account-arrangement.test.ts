import { describe, expect, it } from 'vitest';
import { accountNames, arrangedElsewhere, arrangementPlan, emptyPlan, fieldsOfLocal, ownsField, placeShared, sendable, setAtOf, withoutGone, type LocalArrangement } from './account-arrangement.ts';
import { mergeFields, stampChanges, stampSet, type Fields } from './arrangement.ts';
import { DEFAULT_COLOURS } from './colours.ts';

const REPO = 'github.com/acme/shop';
const places = {
  sessions: [
    { id: 's1', project: 'shop', aside: false },
    { id: 'hidden', project: 'secret', aside: false },
    { id: 'side', project: 'shop', aside: true },
  ],
  projects: [
    { id: 'shop', repos: [REPO] },
    { id: 'secret', repos: ['github.com/acme/secret'] },
    { id: 'notes', repos: [] },
  ],
  groups: [
    { id: 'g1', projectId: null },
    { id: 'gs', projectId: 'secret' },
  ],
};
const names = accountNames(places, 'mini-1', ['secret']);

const local = (over: Partial<LocalArrangement> = {}): LocalArrangement => ({
  groups: [
    { id: 'g1', name: 'Launch', auto: false, createdAt: 5, projectId: null, archived: false },
    { id: 'gs', name: 'Secret plans', auto: false, createdAt: 6, projectId: 'secret', archived: false },
  ],
  sessions: [
    { id: 's1', groupId: 'g1', tags: ['PLAT-1'], title: 'Fix the cart', createdAt: 100 },
    { id: 'hidden', groupId: 'gs', tags: ['secret'], title: 'Secret work', createdAt: 101 },
    { id: 'side', groupId: null, tags: [], title: 'A sidebar', createdAt: 102 },
  ],
  orders: { order: ['g1', 'hidden', 's1'], projectOrder: ['secret', 'shop', 'notes'], sessionOrder: 'custom' },
  colours: { ...DEFAULT_COLOURS, projects: { shop: 'blue', secret: 'pink' }, tags: { 'plat-1': 'teal' } },
  dismissed: ['github.com/acme/shop/3', 'github.com/acme/secret/4'],
  ...over,
});

describe('names on the account', () => {
  it('names a project by its repository, a plain folder by its computer, and keeps what is kept off here', () => {
    expect(names.project('shop')).toBe(`account|${REPO}`);
    expect(names.project('notes')).toBe('machine|mini-1|notes');
    expect(names.project('secret')).toBeNull();
    expect(names.projectIn(`account|${REPO}`)).toBe('shop');
    expect(names.projectIn('account|github.com/acme/other')).toBe('account|github.com/acme/other');
    expect(names.sessionStays('hidden')).toBe(true);
    expect(names.sessionStays('side')).toBe(true);
    expect(names.sessionStays('elsewhere')).toBe(false);
    expect(names.groupStays('gs')).toBe(true);
    expect(names.pin({ kind: 'group', id: 'g1' })).toBe('g1');
    expect(names.pin({ kind: 'group', id: 'gs' })).toBeNull();
  });
});

describe('this computer’s fields', () => {
  it('carry groups, memberships, tags, titles, orders, colours and dismissals, and nothing kept off', () => {
    const fields = fieldsOfLocal(local(), names);
    expect(fields['g|g1|name']).toBe('Launch');
    expect(fields['s|s1|group']).toBe('g1');
    expect(fields['s|s1|tags']).toEqual(['PLAT-1']);
    expect(fields['s|s1|title']).toBe('Fix the cart');
    expect(fields['o|order']).toEqual(['g1', 's1']);
    expect(fields['o|projects']).toEqual([`account|${REPO}`, 'machine|mini-1|notes']);
    expect(fields['o|mode']).toBe('custom');
    expect(fields[`c|p|account|${REPO}`]).toBe('blue');
    expect(fields['c|t|plat-1']).toBe('teal');
    expect(fields['d|github.com/acme/shop/3']).toBe(true);
    // A group of a project kept off is cleared on the account, by its id alone.
    expect(fields['g|gs']).toBeNull();
    const text = JSON.stringify(fields);
    for (const secret of ['Secret plans', 'Secret work', 'hidden', 'secret', 'A sidebar']) expect(text).not.toContain(secret);
  });

  it('clears only what this computer holds and is on the account', () => {
    const l = local();
    expect(ownsField('g|g1|name', l, names)).toBe(true);
    expect(ownsField('s|s1|tags', l, names)).toBe(true);
    expect(ownsField('s|elsewhere|tags', l, names)).toBe(false);
    expect(ownsField('s|hidden|tags', l, names)).toBe(false);
    expect(ownsField('o|order', l, names)).toBe(false);
    expect(ownsField('c|t|x', local({ colours: null }), names)).toBe(false);
  });

  it('sends no text with a key shape in it', () => {
    const key = ['sk', 'ant', 'api03', 'A'.repeat(40)].join('-');
    expect(sendable('s|s1|title', [1, `use ${key}`], names)).toBe(false);
    expect(sendable('s|s1|title', [1, 'Fix the cart'], names)).toBe(true);
    expect(sendable('s|hidden|title', [1, 'x'], names)).toBe(false);
  });
});

describe('the account’s arrangement, taken here', () => {
  it('makes, renames, moves and deletes groups, and leaves a group of a project kept off alone', () => {
    const merged: Fields = {
      'g|g2': [10, { createdAt: 9, auto: false }],
      'g|g2|name': [10, 'Ship'],
      'g|g2|project': [10, `account|${REPO}`],
      'g|g1': [11, null],
      'g|gs': [12, null],
    };
    const plan = arrangementPlan(merged, local(), names);
    expect(plan.groups.put).toEqual([{ id: 'g2', name: 'Ship', auto: false, createdAt: 9, projectId: 'shop', archived: false }]);
    expect(plan.groups.remove).toEqual(['g1']);
    // Its group gone, s1 is in none.
    expect(plan.sessions).toEqual([{ id: 's1', groupId: null }]);
  });

  it('moves, tags and renames this computer’s sessions, never one kept off', () => {
    const merged: Fields = { 's|s1|group': [3, null], 's|s1|tags': [3, ['a', 'A', 'b']], 's|s1|title': [3, 'Checkout'], 's|hidden|title': [3, 'Leaked'] };
    expect(arrangementPlan(merged, local(), names).sessions).toEqual([{ id: 's1', groupId: null, tags: ['a', 'b'], title: 'Checkout' }]);
  });

  it('puts the account’s order in place, keeping what stays here where it was', () => {
    const merged: Fields = { 'o|order': [3, ['s1', 'g9', 'g1']], 'o|projects': [3, ['machine|mini-1|notes', `account|${REPO}`]] };
    const plan = arrangementPlan(merged, local(), names);
    expect(plan.orders).toEqual({ order: ['s1', 'hidden', 'g9', 'g1'], projectOrder: ['secret', 'notes', 'shop'] });
    expect(placeShared(['a', 'x', 'b'], ['b', 'a'], (id) => id === 'x')).toEqual(['b', 'x', 'a']);
  });

  it('takes colours and dismissals, keeping those of what is kept off', () => {
    const merged: Fields = { [`c|p|account|${REPO}`]: [3, 'indigo'], 'c|t|plat-1': [3, null], 'd|github.com/acme/shop/3': [3, null], 'd|github.com/acme/shop/9': [3, true] };
    const plan = arrangementPlan(merged, local(), names);
    expect(plan.colours?.projects).toEqual({ shop: 'indigo', secret: 'pink' });
    expect(plan.colours?.tags).toEqual({});
    expect(plan.dismissed).toEqual(['github.com/acme/secret/4', 'github.com/acme/shop/9']);
  });

  it('changes nothing when the account says what this computer has', () => {
    const own = stampChanges({}, fieldsOfLocal(local(), names), () => true, 10);
    expect(emptyPlan(arrangementPlan(mergeFields([own]), local(), names))).toBe(true);
  });
});

describe('when this computer’s fields were set', () => {
  it('everything before the account; a session or group the book never saw, when it was made; anything else, now', () => {
    const l = local();
    expect(setAtOf(l, null)('s|s1|title')).toBe(1);
    expect(setAtOf(l, null)('o|order')).toBe(1);
    const fresh = setAtOf(l, {});
    expect(fresh('s|s1|title')).toBe(100);
    expect(fresh('s|s1|tags')).toBe(100);
    expect(fresh('g|g1|name')).toBe(5);
    expect(fresh('g|g1')).toBe(5);
    expect(fresh('o|order')).toBeUndefined();
    expect(fresh('c|t|plat-1')).toBeUndefined();
    expect(fresh('s|elsewhere|title')).toBeUndefined();
    // A first tag on a session the book knows (by any field, a clear included) is a change found now.
    const known = setAtOf(l, { 's|s1|title': [100, 'Fix the cart'], 'g|g1': [5, { createdAt: 5, auto: false }] });
    expect(known('s|s1|tags')).toBeUndefined();
    expect(known('g|g1|archived')).toBeUndefined();
    expect(setAtOf(l, { 's|s1|group': [3, null] })('s|s1|tags')).toBeUndefined();
  });

  // The Mac mini runs s1, made at 100. The laptop renames it at 200, with nothing asked of the Mac mini. However late
  // the Mac mini's pass first finds the title it has had since 100, the rename is the later change.
  const renamedElsewhere = stampSet({}, { 's|s1|title': 'Checkout' }, 200);
  const minisPass = (book: Fields, l: LocalArrangement, now: number) => stampChanges(book, fieldsOfLocal(l, names), (k) => ownsField(k, l, names), now, setAtOf(l, book));
  const titleAfter = (book: Fields) => arrangementPlan(mergeFields([book, renamedElsewhere]), local(), names).sessions.find((s) => s.id === 's1')?.title;

  it('the rename wins when the Mac mini stamped its title before it', () => {
    const book = minisPass({}, local(), 150);
    expect(book['s|s1|title']).toEqual([100, 'Fix the cart']);
    expect(titleAfter(book)).toBe('Checkout');
  });

  it('the rename wins when the Mac mini first stamps its title after it', () => {
    const book = minisPass({}, local(), 300);
    expect(book['s|s1|title']).toEqual([100, 'Fix the cart']);
    expect(titleAfter(book)).toBe('Checkout');
  });

  it('a change made on the Mac mini after the rename still wins, once the book knows the session', () => {
    const before = minisPass({}, local(), 150);
    const renamedHere = local({ sessions: local().sessions.map((s) => (s.id === 's1' ? { ...s, title: 'Local name' } : s)) });
    const book = minisPass(before, renamedHere, 400);
    expect(book['s|s1|title']).toEqual([400, 'Local name']);
    expect(mergeFields([book, renamedElsewhere])['s|s1|title']).toEqual([400, 'Local name']);
  });
});

describe('what is gone, and another computer’s sessions', () => {
  it('drops a cleared group’s fields and a session that is nowhere', () => {
    const fields: Fields = { 'g|a': [2, null], 'g|a|name': [1, 'Old'], 's|x|title': [1, 'X'], 's|y|title': [1, 'Y'] };
    expect(withoutGone(fields, new Set(['y']))).toEqual({ 'g|a': [2, null], 's|y|title': [1, 'Y'] });
    expect(withoutGone(fields, null)).toEqual({ 'g|a': [2, null], 's|x|title': [1, 'X'], 's|y|title': [1, 'Y'] });
  });

  it('says how the account arranges a session another computer runs', () => {
    expect(arrangedElsewhere({ 's|r|group': [1, 'g1'], 's|r|tags': [1, ['x']], 's|r|title': [1, 'Named'] }, 'r')).toEqual({ groupId: 'g1', tags: ['x'], title: 'Named' });
    expect(arrangedElsewhere({}, 'r')).toEqual({});
  });
});
