import { describe, expect, it } from 'vitest';
import type { Followup } from '@kestrel/agent-contract/core';
import { MAX_FIELDS, MAX_VALUE, mergeFields, type Fields } from '@kestrel/agent-contract/sidebar';
import { parseBook } from '../field-book.ts';
import { changeChecklist } from '../followups/edit.ts';
import {
  arriving, bookKept, bookWithChange, bookWithEntries, bookWithNew, bookWithRunner, runnerField, runnerOf, letGoOf, followupIds, followupOf, followupOfField,
  headField, letGoField, MAX_FOLLOWUPS, PIN_FIELD, RECORD_BYTES, withdrawnField, withinBytesForTest, pinnedOf, placeKey, travelling, withKeys, type FollowupNames,
} from './account-followups.ts';
import { followupId } from '@kestrel/factories';
import { asFieldRecord, fieldRecordOf } from '../connect/link/book-sync.ts';

const list: Followup = { title: 'Release', items: [{ text: 'Merge the schema', checked: false }, { text: 'Merge the server', checked: false }, { text: 'Tag', checked: false, depth: 1, context: 'After CI' }] };
const keyed = withKeys(list, placeKey);
const head = { session: 's1', turn: 't1', project: null, replyId: 'r1', at: 100 };
const id = followupId('s1', 't1');
const made = bookWithNew({}, id, head, keyed, 1);

const names = (over: Partial<FollowupNames> = {}): FollowupNames => ({
  sessionStays: () => false,
  project: (p) => (p === 'off' ? null : `account|${p}`),
  projectIn: (n) => (n.startsWith('account|') ? n.slice('account|'.length) : n),
  noProjectStays: false,
  ...over,
});

const check = (book: Fields, index: number, checked: boolean, now: number): Fields => {
  const current = followupOf(book, id)!.followup;
  return bookWithChange(book, id, current, changeChecklist(current, { item: index, checked }), now);
};

/** Several fill a record to its bounds: a second or two of plain work, and several times that on a busy CI runner. */
const FULL_RECORD_MS = 30_000;

describe('the account’s followups', { timeout: FULL_RECORD_MS }, () => {
  it('reads back what it was made from, with a key on every item and nothing stored for what is unset', () => {
    expect(followupOf(made, id)).toEqual({ id, head, followup: keyed });
    expect(followupIds(made)).toEqual([id]);
    // The head and the outline; no field for an unchecked item, an absent run or archive.
    expect(Object.keys(made)).toEqual([headField(id), `f|${id}|list`]);
  });

  it('syncs a description independently of item edits and preserves it for older editors', () => {
    const description = 'The client rollout depends on the schema migration.';
    const described = bookWithChange(made, id, keyed, { ...keyed, description }, 10);
    const synced = mergeFields([travelling(described, names()), check(made, 0, true, 11)]);
    const current = followupOf(synced, id)!.followup;
    expect(current.description).toBe(description);
    expect(current.items[0]!.checked).toBe(true);
    const original = { title: current.title, items: current.items };
    expect(changeChecklist(current, { original, edit: original, itemOrigins: [0, 1, 2] }).description).toBe(description);
    const edit = { ...original, description: '' };
    expect(() => changeChecklist(current, { original, edit })).toThrow('changed');
    const cleared = changeChecklist(current, { original: { ...original, description }, edit, itemOrigins: [0, 1, 2] });
    expect(followupOf(bookWithChange(synced, id, current, cleared, 12), id)!.followup.description).toBeUndefined();
  });

  it('keeps the notes on an item in a field of their own, through an older Kestrel’s rewrite of the list, and withholds a key in them', () => {
    const current = followupOf(made, id)!.followup;
    const noted = { ...current, items: current.items.map((i, n) => (n === 0 ? { ...i, notes: 'Two\nlines' } : i)) };
    const book = bookWithChange(made, id, current, noted, 5);
    const field = `f|${id}|notes:${current.items[0]!.key}`;
    expect(followupOfField(field)).toBe(id);
    expect(book[field]).toEqual([5, 'Two\nlines']);
    expect(followupOf(book, id)!.followup.items[0]!.notes).toBe('Two\nlines');
    // One that knows no notes writes the outline and leaves the field, as it does any it does not know.
    const old = bookWithChange(made, id, current, { ...current, items: current.items.map((i, n) => (n === 0 ? { ...i, text: 'Reworded there' } : i)) }, 9);
    expect(followupOf(mergeFields([book, old]), id)!.followup.items[0]).toMatchObject({ text: 'Reworded there', notes: 'Two\nlines' });
    const cleared = bookWithChange(book, id, noted, current, 12);
    expect(followupOf(mergeFields([book, cleared]), id)!.followup.items[0]!.notes).toBeUndefined();
    const manual = (notes: string) => bookWithNew({}, 'm', { session: null, turn: 'm', project: 'p1', replyId: null, at: 5 }, { ...current, items: [{ ...current.items[0]!, notes }] }, 1);
    expect(followupIds(travelling(manual('fine'), names()))).toEqual(['m']);
    expect(followupIds(travelling(manual(`token ${'ghp_' + 'a'.repeat(36)}`), names()))).toEqual([]);
  });

  it('merges two devices checking different items at once without losing either', () => {
    const laptop = check(made, 0, true, 10);
    const phone = check(made, 1, true, 10);
    const merged = mergeFields([laptop, phone]);
    expect(followupOf(merged, id)!.followup.items.map((i) => i.checked)).toEqual([true, true, false]);
  });

  it('lets the later of two changes to one item win, and an uncheck travels as a cleared field', () => {
    const on = check(made, 0, true, 10);
    const off = check(on, 0, false, 20);
    expect(off[`f|${id}|i|n0|checked`]).toEqual([20, null]);
    expect(followupOf(mergeFields([on, off]), id)!.followup.items[0]!.checked).toBe(false);
    expect(followupOf(mergeFields([off, check(made, 0, true, 30)]), id)!.followup.items[0]!.checked).toBe(true);
  });

  it('keeps a check on its item when another device moves the items', () => {
    const current = followupOf(made, id)!.followup;
    const moved = changeChecklist(current, { original: list, edit: { title: 'Release', items: [{ text: 'Merge the server', checked: false }, { text: 'Merge the schema', checked: false }, { text: 'Tag', checked: false, depth: 1 }] }, itemOrigins: [1, 0, 2] });
    const reordered = bookWithChange(made, id, current, withKeys(moved, () => 'new'), 10);
    const checked = check(made, 0, true, 11);
    const merged = followupOf(mergeFields([reordered, checked]), id)!.followup;
    expect(merged.items.map((i) => [i.text, i.checked])).toEqual([['Merge the server', false], ['Merge the schema', true], ['Tag', false]]);
    expect(merged.items[2]!.context).toBe('After CI');
  });

  it('takes a transcript’s checklist in once, stamped as from before the account, the same on any computer', () => {
    const entry = { ...list, sessionId: 's1', turn: 't1', replyId: 'r1', at: 100 };
    const first = bookWithEntries({}, [entry]);
    expect(first).toEqual(bookWithEntries({}, [entry]));
    expect(first[headField(id)]![0]).toBe(1);
    const changed = check(first, 0, true, 50);
    // Already held: a later copy of the transcript changes nothing.
    expect(bookWithEntries(changed, [entry])).toBe(changed);
  });

  it('leaves at home a followup of a session kept off, one of a project kept off, one holding a key, and the pin on one', () => {
    const manualOff = bookWithNew({}, 'm1', { session: null, turn: 'm1', project: 'off', replyId: null, at: 5 }, keyed, 1);
    const manualOn = bookWithNew({}, 'm2', { session: null, turn: 'm2', project: 'p1', replyId: null, at: 6 }, keyed, 1);
    const secret = bookWithNew({}, 'm3', { session: null, turn: 'm3', project: null, replyId: null, at: 7 }, withKeys({ title: 'Rotate', items: [{ text: `token ${'ghp_' + 'a'.repeat(36)}`, checked: false }] }, placeKey), 1);
    const book = { ...mergeFields([made, manualOff, manualOn, secret]), [PIN_FIELD]: [2, 'm1'] as const };
    const sent = travelling(book, names({ sessionStays: (s) => s === 's1' }));
    expect(followupIds(sent)).toEqual(['m2']);
    expect(followupOf(sent, 'm2')!.head.project).toBe('account|p1');
    expect(sent[PIN_FIELD]).toBeUndefined();
    expect(Object.keys(sent).every((k) => followupOfField(k) === 'm2')).toBe(true);
    // A followup with no session and no project stays when no project is kept off.
    expect(followupIds(travelling(secret, names({ noProjectStays: true })))).toEqual([]);
    // Back on another computer, the project is that computer's own.
    expect(followupOf(arriving(sent, names()), 'm2')!.head.project).toBe('p1');
  });

  it('drops the followups of sessions that are nowhere, and bounds the book to the newest', () => {
    const manual = bookWithNew({}, 'm1', { session: null, turn: 'm1', project: null, replyId: null, at: 5 }, keyed, 1);
    const book = mergeFields([check(made, 0, true, 5), manual]);
    expect(bookKept(book, null)).toBe(book);
    const kept = bookKept(book, new Set(['other']));
    expect(followupIds(kept)).toEqual(['m1']);
    expect(Object.keys(kept).some((k) => followupOfField(k) === id)).toBe(false);
    let many: Fields = {};
    for (let n = 0; n < MAX_FOLLOWUPS + 2; n++) many = bookWithNew(many, `x${n}`, { session: null, turn: `x${n}`, project: null, replyId: null, at: n }, keyed, 1);
    const bounded = followupIds(bookKept(many, null));
    expect(bounded).toHaveLength(MAX_FOLLOWUPS);
    expect(bounded).not.toContain('x0');
  });

  it('names the followup of every field, and the pin', () => {
    expect(followupOfField(headField(id))).toBe(id);
    expect(followupOfField(`f|${id}|list`)).toBe(id);
    expect(followupOfField(`f|${id}|i|n2|checked`)).toBe(id);
    expect(followupOfField(PIN_FIELD)).toBeNull();
    expect(pinnedOf({ [PIN_FIELD]: [1, 'm1'] })).toBe('m1');
  });

  it('opens only a followups record that names its computer', () => {
    expect(asFieldRecord('followups', fieldRecordOf('followups', { id: 'mac', name: 'Mac' }, made))).toEqual({ machineId: 'mac', fields: made });
    expect(asFieldRecord('followups', { kind: 'arrangement', machine: { id: 'mac' }, fields: {} })).toBeNull();
    expect(asFieldRecord('followups', { kind: 'followups', fields: {} })).toBeNull();
  });

  it('lets go of a followup past the limit here only: a transcript’s copy is never taken in again, and no computer loses its own', () => {
    let many: Fields = {};
    for (let n = 0; n < MAX_FOLLOWUPS + 1; n++) many = bookWithNew(many, followupId(`s${n}`, 't'), { session: `s${n}`, turn: 't', project: null, replyId: null, at: n }, keyed, 1);
    const kept = bookKept(many, null, null, 50);
    const oldest = followupId('s0', 't');
    expect(followupIds(kept)).toHaveLength(MAX_FOLLOWUPS);
    expect(kept[letGoField(oldest)]).toEqual([50, { session: 's0', project: null }]);
    expect(Object.keys(kept).filter((k) => followupOfField(k) === oldest)).toEqual([]);
    // Nothing of the letting go travels. Here 500 newer private checklists pushed out the shared one: the computer that
    // also has it keeps it.
    const private_ = names({ sessionStays: (sid) => sid !== 's0' });
    const sent = travelling(bookKept(many, null, private_, 50), private_);
    expect(Object.keys(sent).some((k) => k.includes(oldest))).toBe(false);
    const peer = bookWithNew({}, oldest, { session: 's0', turn: 't', project: null, replyId: null, at: 0 }, keyed, 1);
    expect(followupIds(bookKept(mergeFields([peer, sent]), null, names({ me: 'mini' }), 51))).toEqual([oldest]);
    // The transcript still has it: not taken in again, so nothing comes back and nothing is pruned again.
    const entry = { ...list, sessionId: 's0', turn: 't', replyId: null, at: 0 };
    expect(bookWithEntries(kept, [entry])).toBe(kept);
    expect(bookKept(kept, null, null, 60)).toBe(kept);
  });

  it('withdraws a shared followup that becomes private: other computers drop their copy and send it no more', () => {
    const manual = bookWithNew({}, 'm1', { session: null, turn: 'm1', project: 'p1', replyId: null, at: 5 }, keyed, 1);
    // Shared from the laptop, and on the Mac mini since.
    const onMini = arriving(travelling(manual, names({ me: 'laptop' })), names({ me: 'mini' }));
    expect(followupIds(onMini)).toEqual(['m1']);
    // The laptop keeps its project off: it keeps the followup and marks it withdrawn, and only the mark travels.
    const off = names({ me: 'laptop', project: () => null });
    const laptop = bookKept(manual, null, off, 10);
    expect(followupOf(laptop, 'm1')).not.toBeNull();
    expect(laptop[withdrawnField('m1')]).toEqual([10, 'laptop']);
    const sent = travelling(laptop, off);
    expect(Object.keys(sent)).toEqual([withdrawnField('m1')]);
    // The Mac mini drops its copy, keeps the mark, and sends nothing of it on.
    const mini = bookKept(mergeFields([onMini, sent]), null, names({ me: 'mini' }), 11);
    expect(followupIds(mini)).toEqual([]);
    expect(Object.keys(travelling(mini, names({ me: 'mini' })))).toEqual([withdrawnField('m1')]);
    // A copy still in a third computer's older record does not bring it back.
    expect(followupIds(bookKept(mergeFields([mini, onMini]), null, names({ me: 'mini' }), 12))).toEqual([]);
    // Shared again: the laptop clears its mark, and the list arrives on the Mac mini once more.
    const again = bookKept(laptop, null, names({ me: 'laptop' }), 20);
    expect(again[withdrawnField('m1')]).toEqual([20, null]);
    const back = bookKept(mergeFields([mini, arriving(travelling(again, names({ me: 'laptop' })), names({ me: 'mini' }))]), null, names({ me: 'mini' }), 21);
    expect(followupIds(back)).toEqual(['m1']);
  });

  it('keeps every checklist in this computer’s store, and sends only what fits a record, whole', () => {
    const long = withKeys({ title: 'Long', items: [{ text: 'x'.repeat(MAX_VALUE + 10), checked: false }] }, placeKey);
    const book = mergeFields([made, bookWithNew({}, 'big', { session: null, turn: 'big', project: null, replyId: null, at: 7 }, long, 1)]);
    // Stored and read back: nothing lost.
    expect(followupOf(parseBook(JSON.stringify(book)), 'big')?.followup.items[0]!.text).toHaveLength(MAX_VALUE + 10);
    // Too large to travel: left out whole, the rest sent.
    const sent = travelling(book, names());
    expect(followupIds(sent)).toEqual([id]);
    expect(Object.keys(sent).some((k) => followupOfField(k) === 'big')).toBe(false);
    // Past a record's count of fields, the oldest followups are left out whole.
    // Each followup made on its own and merged once: the book is large, and building it one merge at a time is slow.
    const items = withKeys({ title: 'Many', items: Array.from({ length: 400 }, (_, n) => ({ text: `i${n}`, checked: false })) }, placeKey);
    const allChecked = { ...items, items: items.items.map((i) => ({ ...i, checked: true })) };
    const many = mergeFields(Array.from({ length: Math.ceil(MAX_FIELDS / 400) + 3 }, (_, n) => {
      const one = bookWithNew({}, `m${n}`, { session: null, turn: `m${n}`, project: null, replyId: null, at: n }, items, 1);
      return bookWithChange(one, `m${n}`, items, allChecked, 2);
    }));
    expect(Object.keys(parseBook(JSON.stringify(many))).length).toBe(Object.keys(many).length);
    const bounded = travelling(many, names());
    expect(Object.keys(bounded).length).toBeLessThanOrEqual(MAX_FIELDS);
    for (const fid of followupIds(bounded)) expect(followupOf(bounded, fid)!.followup.items.every((i) => i.checked)).toBe(true);
    expect(followupIds(bounded)).not.toContain('m0');
  });

  it('keeps a record within its bytes by whole followups, the newest first, and always sends the withdrawal marks', () => {
    const big = (n: number) => withKeys({ title: `Big ${n}`, items: [{ text: 'é'.repeat(20_000), checked: false }] }, placeKey);
    let book: Fields = {};
    for (let n = 0; n < 10; n++) book = bookWithNew(book, `b${n}`, { session: null, turn: `b${n}`, project: null, replyId: null, at: n }, big(n), 1);
    book = mergeFields([book, { [withdrawnField('gone')]: [5, 'laptop'] as const }]);
    // Each list is 40 KB as UTF-8 (é is two bytes): room for three.
    const sent = withinBytesForTest(book, 130_000);
    expect(followupIds(sent).sort()).toEqual(['b7', 'b8', 'b9']);
    expect(sent[withdrawnField('gone')]).toEqual([5, 'laptop']);
    for (const id of followupIds(sent)) expect(followupOf(sent, id)!.followup.items[0]!.text).toHaveLength(20_000);
    // With no room for any followup, the marks still go.
    expect(Object.keys(withinBytesForTest(book, 200))).toEqual([withdrawnField('gone')]);
  });

  it('keeps who runs a list through every trim of its checklist, and drops it only with the session or for privacy', () => {
    const runner = { session: 'run', machine: 'laptop' };
    const run = bookWithRunner(made, id, runner, 5);
    expect(bookWithRunner(run, id, runner, 9)).toBe(run);
    // No room for the checklist, or one too large to send: who runs it still goes.
    expect(Object.keys(withinBytesForTest(run, 60))).toEqual([runnerField(id)]);
    const large = travelling(mergeFields([run, { [`f|${id}|description`]: [6, 'x'.repeat(MAX_VALUE + 10)] as const }]), names());
    expect(followupIds(large)).toEqual([]);
    expect(runnerOf(large, id)).toEqual(runner);
    // Let go of here past the limit.
    let many = run;
    for (let n = 0; n < MAX_FOLLOWUPS; n++) many = bookWithNew(many, `x${n}`, { session: null, turn: `x${n}`, project: null, replyId: null, at: 1_000 + n }, keyed, 1);
    const kept = bookKept(many, new Set(['s1']));
    expect(followupIds(kept)).not.toContain(id);
    expect(runnerOf(travelling(kept, names()), id)).toEqual(runner);
    // Its session is nowhere, or it is kept off Connect.
    expect(runnerOf(bookKept(kept, new Set()), id)).toBeNull();
    expect(runnerOf(travelling(run, names({ sessionStays: () => true })), id)).toBeNull();
    const withdrawn = mergeFields([run, { [withdrawnField(id)]: [7, 'laptop'] as const }]);
    expect(runnerOf(bookKept(withdrawn, null, names({ me: 'mini' })), id)).toBeNull();
  });

  it('judges who runs a list it let go of by where the list came from: withdrawn when that is kept off, sent again after', () => {
    const letGo = (source: { session: string | null; project: string | null }, followup = keyed) => {
      let book = bookWithRunner(bookWithNew({}, 'old', { session: source.session, turn: 't', project: source.project, replyId: null, at: 1 }, followup, 1), 'old', { session: 'run', machine: 'laptop' }, 2);
      for (let n = 0; n < MAX_FOLLOWUPS; n++) book = bookWithNew(book, `x${n}`, { session: null, turn: `x${n}`, project: null, replyId: null, at: 1_000 + n }, keyed, 1);
      const kept = bookKept(book, null, names({ me: 'laptop' }), 50);
      expect(followupIds(kept)).not.toContain('old');
      return kept;
    };
    const cases = [
      { book: letGo({ session: null, project: 'shop' }), off: names({ me: 'laptop', project: (p) => (p === 'shop' ? null : p) }) },
      { book: letGo({ session: 's9', project: null }), off: names({ me: 'laptop', sessionStays: (s) => s === 's9' }) },
      { book: letGo({ session: null, project: null }), off: names({ me: 'laptop', noProjectStays: true }) },
    ];
    for (const { book, off } of cases) {
      expect(runnerOf(travelling(book, names()), 'old')).not.toBeNull();
      // Kept off, before a pass has marked it and after.
      expect(runnerOf(travelling(book, off), 'old')).toBeNull();
      const marked = bookKept(book, null, off, 60);
      const sent = travelling(marked, off);
      expect(runnerOf(sent, 'old')).toBeNull();
      expect(sent[withdrawnField('old')]).toEqual([60, 'laptop']);
      // Another computer, with the run and no checklist, drops it; and none sends on what it cannot judge.
      const mini = mergeFields([{ [runnerField('old')]: book[runnerField('old')]! }, sent]);
      expect(runnerOf(travelling(mini, names({ me: 'mini' })), 'old')).toBeNull();
      expect(runnerOf(bookKept(mini, null, names({ me: 'mini' }), 61), 'old')).toBeNull();
      // Allowed again: no longer withdrawn, and who runs it goes again.
      const again = travelling(bookKept(marked, null, names({ me: 'laptop' }), 70), names({ me: 'laptop' }));
      expect(again[withdrawnField('old')]).toEqual([70, null]);
      expect(runnerOf(again, 'old')).toEqual({ session: 'run', machine: 'laptop' });
    }
  });

  it('keeps a followup withdrawn for its key shape withdrawn once it is let go of', () => {
    const secret = withKeys({ title: 'Deploy', items: [{ text: `use ${'ghp_' + 'a'.repeat(36)}`, checked: false }] }, placeKey);
    const me = names({ me: 'laptop' });
    let book = bookWithRunner(bookWithNew({}, 'old', { session: null, turn: 't', project: null, replyId: null, at: 1 }, secret, 1), 'old', { session: 'run', machine: 'laptop' }, 2);
    book = bookKept(book, null, me, 3);
    expect(book[withdrawnField('old')]).toEqual([3, 'laptop']);
    for (let n = 0; n < MAX_FOLLOWUPS; n++) book = bookWithNew(book, `x${n}`, { session: null, turn: `x${n}`, project: null, replyId: null, at: 1_000 + n }, keyed, 1);
    book = bookKept(book, null, me, 50);
    expect(letGoOf(book, 'old')).toEqual({ session: null, project: null, key: true, archived: false });
    const sent = travelling(bookKept(book, null, me, 60), me);
    expect(sent[withdrawnField('old')]).toEqual([3, 'laptop']);
    expect(runnerOf(sent, 'old')).toBeNull();
  });

  it('sends a book of large checklists as one record Kestrel Connect takes', () => {
    let book: Fields = {};
    const list = withKeys({ title: 'Large', items: Array.from({ length: 10 }, (_, n) => ({ text: `${n}`.padEnd(9_000, 'x'), checked: false })) }, placeKey);
    for (let n = 0; n < 400; n++) book = bookWithNew(book, `L${n}`, { session: null, turn: `L${n}`, project: null, replyId: null, at: n }, list, 1);
    expect(Buffer.byteLength(JSON.stringify(book))).toBeGreaterThan(RECORD_BYTES);
    const sent = travelling(book, names());
    expect(Buffer.byteLength(JSON.stringify(sent))).toBeLessThanOrEqual(RECORD_BYTES);
    expect(followupIds(sent)).toContain('L399');
    expect(followupIds(sent)).not.toContain('L0');
  });
});
