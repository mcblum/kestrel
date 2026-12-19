// A session's archive as the account's (issue 123): the one rule every device draws a session by, what the computer it
// runs on carries out to match, and the field set back when that computer cannot.
import { describe, expect, it } from 'vitest';
import { accountArchive, agreedOf, ARCHIVE_AGREED_MAX, archiveActions, archivedField, archivedValue, archivedWithOf, archiveMeaning, keepArchivedValues, ownArchiveValue, type ArchiveFact } from './account-archive.ts';
import { stampChanges, type Fields } from '@kestrel/agent-contract/shared/arrangement';
import { asSetBack, keepSetBacks, setBack, setBackValue, SET_BACK_REASON_MAX, SET_BACK_WITHHELD } from './arrangement-setback.ts';

const MINI = 'mini-1';
const delegate = (parentId: string, childId: string) => ({ parentId, childId, kind: 'delegate' as const });
const facts = (entries: Record<string, ArchiveFact>): Map<string, ArchiveFact> => new Map(Object.entries(entries).map(([id, f]) => [id, { on: MINI, ...f }]));

describe('what the field says', () => {
  it('true is archived; a clear or a set-back is not; no entry, or a value no rule knows, says nothing', () => {
    expect(archiveMeaning(true)).toBe(true);
    expect(archiveMeaning(null)).toBe(false);
    expect(archiveMeaning(setBackValue('Busy.', 'Mac mini'))).toBe(false);
    expect(archiveMeaning(undefined)).toBeUndefined();
    expect(archiveMeaning('archived')).toBeUndefined();
  });
});

describe('the one rule every device draws by', () => {
  it('with no entry, what the session’s computer says', () => {
    const drawn = accountArchive(null, facts({ a: { archived: true }, b: {} }), []);
    expect([drawn('a'), drawn('b')]).toEqual([true, false]);
  });

  it('out of sight with its archived project or group stays so whatever its own field says (a Restore of it earlier)', () => {
    const fields: Fields = { [archivedField('a')]: [10, null] };
    const drawn = accountArchive(fields, facts({ a: { archived: true, withContainer: true }, b: { archived: true } }), []);
    expect([drawn('a'), drawn('b')]).toEqual([true, true]);
    // And it is not an archive in its own right: nothing under it follows it.
    const under = accountArchive(null, facts({ a: { archived: true, withContainer: true }, c: {} }), [delegate('a', 'c')]);
    expect(under('c')).toBe(false);
  });

  it('an archive agreed for a list draws only those archived: one under it that is not on the list stays in sight', () => {
    const fields: Fields = { [archivedField('top')]: [10, archivedValue(['top', 'c1'])] };
    const drawn = accountArchive(fields, facts({ top: {}, c1: {}, c2: {} }), [delegate('top', 'c1'), delegate('top', 'c2')]);
    expect([drawn('top'), drawn('c1'), drawn('c2')]).toEqual([true, true, false]);
  });

  it('archived itself and out of sight with its project too: a Restore of it does not draw it back while the project is archived', () => {
    const fields: Fields = { [archivedField('a')]: [20, null] };
    expect(accountArchive(fields, facts({ a: { archived: true, withContainer: true } }), [])('a')).toBe(true);
  });

  it('an agreed list is never shortened, in the value or as it is read', () => {
    const many = Array.from({ length: ARCHIVE_AGREED_MAX + 50 }, (_, i) => `s-${i}`);
    expect(agreedOf(archivedValue(many))).toEqual(many);
  });

  it('an archive agreed for a list is archived, and names the list', () => {
    expect(archiveMeaning(archivedValue(['a', 'b']))).toBe(true);
    expect(agreedOf(archivedValue(['a', 'b']))).toEqual(['a', 'b']);
    expect(agreedOf(true)).toBeNull();
    expect(archivedValue()).toBe(true);
    const fields: Fields = { [archivedField('a')]: [10, archivedValue(['a'])] };
    expect(archiveActions(fields, [{ id: 'a' }], () => false)).toEqual([{ id: 'a', on: true, agreed: ['a'] }]);
    expect(keepArchivedValues({ [archivedField('a')]: true }, fields)[archivedField('a')]).toEqual({ agreed: ['a'] });
  });

  it('one an archive above took along, whose own field says archived too, is made archived in its own right', () => {
    const fields: Fields = { [archivedField('top')]: [10, true], [archivedField('c')]: [11, true] };
    expect(archiveActions(fields, [{ id: 'top', archived: true }, { id: 'c', archived: true, archivedWith: 'top' }], () => false)).toEqual([{ id: 'c', on: true }]);
  });

  it('an entry wins over the head: archived elsewhere before its computer acted, restored elsewhere before it acted', () => {
    const fields: Fields = { [archivedField('a')]: [10, true], [archivedField('b')]: [10, null] };
    const drawn = accountArchive(fields, facts({ a: {}, b: { archived: true } }), []);
    expect([drawn('a'), drawn('b')]).toEqual([true, false]);
  });

  it('a set-back is not archived', () => {
    const drawn = accountArchive({ [archivedField('a')]: [10, setBackValue('Busy.', 'Mac mini')] }, facts({ a: {} }), []);
    expect(drawn('a')).toBe(false);
  });

  it('the sessions under a top archived elsewhere go with it, by delegate links on the same computer only', () => {
    const fields: Fields = { [archivedField('top')]: [20, true], [archivedField('child')]: [5, null], [archivedField('grandchild')]: [5, null] };
    const links = [delegate('top', 'child'), delegate('child', 'grandchild'), { parentId: 'top', childId: 'handed', kind: 'handoff' as const }, delegate('top', 'away')];
    const drawn = accountArchive(fields, new Map([...facts({ top: {}, child: {}, grandchild: {}, handed: {} }), ['away', { on: 'laptop-1' }]]), links);
    expect(['top', 'child', 'grandchild', 'handed', 'away'].map(drawn)).toEqual([true, true, true, false, false]);
  });

  it('the top restored elsewhere before its computer acted: the sessions its archive took are drawn restored with it; one archived on its own stays archived', () => {
    // On the Mac mini the top was archived with `child` along; `alone` had been archived by itself before.
    const heads = facts({ top: { archived: true }, child: { archived: true, archivedWith: 'top' }, alone: { archived: true } });
    const archived: Fields = { [archivedField('top')]: [20, true], [archivedField('alone')]: [10, true], [archivedField('child')]: [5, null] };
    const before = accountArchive(archived, heads, []);
    expect(['top', 'child', 'alone'].map(before)).toEqual([true, true, true]);
    const restored = accountArchive({ ...archived, [archivedField('top')]: [30, null] }, heads, []);
    expect(['top', 'child', 'alone'].map(restored)).toEqual([false, false, true]);
  });

  it('one restored by itself after its top’s archive is restored; the top’s archive after its own clear takes it', () => {
    const heads = facts({ top: { archived: true }, child: { archived: true, archivedWith: 'top' } });
    expect(accountArchive({ [archivedField('top')]: [20, true], [archivedField('child')]: [30, null] }, heads, [])('child')).toBe(false);
    expect(accountArchive({ [archivedField('top')]: [20, true], [archivedField('child')]: [10, null] }, heads, [])('child')).toBe(true);
  });

  it('a head from an older computer, with no word of its top, is taken at its word', () => {
    expect(accountArchive({ [archivedField('top')]: [30, null] }, facts({ top: {}, child: { archived: true } }), [])('child')).toBe(true);
    expect(accountArchive(null, facts({ child: { archived: true, archivedWith: 'unpublished' } }), [])('child')).toBe(true);
  });
});

describe('what the session’s own computer carries out', () => {
  const none = () => false;

  it('archives a session the account archived, and only the top: those under it go by its plan', () => {
    const fields: Fields = { [archivedField('top')]: [20, true], [archivedField('child')]: [5, null] };
    expect(archiveActions(fields, [{ id: 'top' }, { id: 'child' }], none)).toEqual([{ id: 'top', on: true }]);
  });

  it('restores one the account restored, and one restored alone that an archive took along; nothing for a session kept off', () => {
    const fields: Fields = { [archivedField('top')]: [20, null], [archivedField('kept')]: [20, true], [archivedField('mine')]: [40, null], [archivedField('other')]: [20, true] };
    const sessions = [
      { id: 'top', archived: true },
      { id: 'child', archived: true, archivedWith: 'top' },
      { id: 'kept' },
      { id: 'other', archived: true },
      { id: 'mine', archived: true, archivedWith: 'other' },
    ];
    expect(archiveActions(fields, sessions, (id) => id === 'kept')).toEqual([
      { id: 'top', on: false },
      { id: 'child', on: false },
      { id: 'mine', on: false },
    ]);
  });

  it('nothing when the account says what it has; a set-back is not archived', () => {
    const fields: Fields = { [archivedField('a')]: [20, true], [archivedField('b')]: [20, setBackValue('Busy.', 'Mac mini')] };
    expect(archiveActions(fields, [{ id: 'a', archived: true }, { id: 'b' }], none)).toEqual([]);
  });

  it('its own fields: true in its own right, null when not, nothing for one another archive took along', () => {
    expect([ownArchiveValue({ archived: true }), ownArchiveValue({}), ownArchiveValue({ archived: true, archivedWith: 'top' })]).toEqual([true, null, undefined]);
    expect(archivedWithOf({ top: ['a', 'b'], other: ['c'] })).toEqual(new Map([['a', 'top'], ['b', 'top'], ['c', 'other']]));
  });
});

describe('a field set back (not archive-specific)', () => {
  it('is stamped past the request it answers and names the computer', () => {
    const fields = setBack({ k: [100, true] }, 'k', '"Fix the cart" is still working. Stop it before archiving.', 'Mac mini', 50);
    expect(fields.k![0]).toBe(101);
    expect(asSetBack(fields.k![1])).toEqual({ refused: '"Fix the cart" is still working. Stop it before archiving.', by: 'Mac mini' });
  });

  it('a reason is bounded, and one with a key shape in it is replaced, not dropped', () => {
    expect(setBackValue('x'.repeat(1000), 'Mac mini').refused.length).toBeLessThanOrEqual(SET_BACK_REASON_MAX);
    expect(setBackValue(`Script failed: ${'ghp_' + 'a1B2'.repeat(9)}`, 'Mac mini')).toEqual({ refused: SET_BACK_WITHHELD, by: 'Mac mini' });
  });

  it('a later comparison never stamps a clear over a set-back that already says what this computer has', () => {
    const book: Fields = { k: [100, setBackValue('Busy.', 'Mac mini')], other: [100, true] };
    const current = keepSetBacks({ k: null, other: null }, book);
    expect(current.k).toEqual(book.k![1]);
    const stamped = stampChanges(book, current, () => true, 500);
    expect(stamped.k).toBe(book.k);
    expect(stamped.other).toEqual([500, null]);
    // Archived here since: stamped as the later change.
    expect(stampChanges(book, keepSetBacks({ k: true }, book), () => true, 600).k).toEqual([600, true]);
  });
});
