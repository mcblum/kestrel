// The followup a workflow keeps: made once per factory and key, brought up to date by every later run, and what the user
// did to it left as it is. Through the real book, the user's own writes included.
import { describe, expect, it } from 'vitest';
import type { WorkspaceState } from '@kestrel/agent-contract/core';
import { FOLLOWUP_STEP_ITEMS_MAX } from '@kestrel/agent-contract/workflows';
import { mergeFields, stampSet } from '@kestrel/agent-contract/sidebar';
import { itemDraft, itemNote, itemPrompt, REPORTED_ITEM_WORDS, type FollowupRow } from '@kestrel/factories';
import { memoryPersistence } from '../persistence/memory.ts';
import { bookKept, bookWithNew, factoryOfFollowup, keptFollowupId, travelling, withdrawnField, type FollowupNames } from '../shared/account-followups.ts';
import { FollowupBook } from './book.ts';
import { bookWithKept, FINISHED_KEPT, PRIVATE_ELSEWHERE, reportedItems, RUN_STAYS_HERE, type KeptFollowup, type ReportedItem } from './from-run.ts';
import { FollowupsService, WORKFLOW_KEEPS_PROJECT } from './service.ts';

const DAY = 86_400_000;
const START = Date.UTC(2026, 11, 1, 12);
const ID = keptFollowupId('f1', 'daily');
const item = (id: string, over: Partial<ReportedItem> = {}): ReportedItem => ({ id, text: `Look at ${id}`, ...over });

function setup() {
  let now = START;
  const db = memoryPersistence();
  const book = new FollowupBook(db, () => now);
  const state = { projects: [{ id: 'p1' }], sessions: [], archived: { sessions: [], projects: [] } } as unknown as WorkspaceState;
  const service = new FollowupsService({ book, workspace: { view: async () => state, onChange: () => () => undefined }, runtime: { onFollowup: () => () => undefined } });
  const run = (items: ReportedItem[], over: Partial<KeptFollowup> = {}) => {
    now += DAY;
    return book.change((fields, at) => bookWithKept(fields, { factory: 'f1', key: 'daily', title: 'Daily report', project: 'p1', workflow: 'Daily', items, ...over }, at));
  };
  const rows = async () => (await service.view()).rows;
  const row = async () => (await rows())[0]!;
  const check = async (index: number, checked: boolean) => void (await service.saveManual(ID, { item: index, checked }));
  /** The editor's save: the items kept, by where they were, with their words. */
  const edit = async (kept: [origin: number | null, text?: string][], title?: string) => {
    const now_ = await row();
    await service.saveManual(ID, {
      original: { title: now_.title, description: now_.description, items: now_.items },
      edit: { title: title ?? now_.title, description: now_.description, items: kept.map(([origin, text]) => ({ text: text ?? now_.items[origin!]!.text, checked: origin === null ? false : now_.items[origin]!.checked, depth: 0 })) },
      itemOrigins: kept.map(([origin]) => origin),
    });
  };
  const shown = async () => (await row()).items.map((i) => `${i.checked ? 'x' : ' '} ${i.text}`);
  return { book, service, run, rows, row, check, edit, shown };
}

describe('the followup a workflow keeps', () => {
  it('is made by the first run with something to list and updated by the next, never a second one', async () => {
    const t = setup();
    expect(await t.run([])).toMatch(/Nothing to list/);
    expect(await t.rows()).toEqual([]);
    expect(await t.run([item('a', { context: 'From the log.' }), item('b')])).toBe('Made the followup “Daily report” with 2 items.');
    expect(await t.row()).toMatchObject({ id: ID, turn: ID, sessionId: null, projectId: 'p1', title: 'Daily report', items: [{ text: 'Look at a', context: 'From the log.', checked: false }, { text: 'Look at b' }] });
    expect(await t.run([item('a', { text: 'Look at a again', context: 'New log.' }), item('b'), item('c')])).toBe('Updated the followup “Daily report”: 1 new, 1 changed.');
    expect((await t.rows()).length).toBe(1);
    expect((await t.row()).items).toMatchObject([{ text: 'Look at a again', context: 'New log.' }, { text: 'Look at b' }, { text: 'Look at c' }]);
    await t.run([item('a')], { key: 'weekly', title: 'Weekly' });
    await t.run([item('a')], { factory: 'f2' });
    expect((await t.rows()).length).toBe(3);
  });

  it('makes one followup when runs of one computer overlap, and changes nothing when nothing did', async () => {
    const t = setup();
    await Promise.all([t.run([item('a')]), t.run([item('a'), item('b')])]);
    expect((await t.rows()).length).toBe(1);
    expect(await t.shown()).toEqual(['  Look at a', '  Look at b']);
    const before = await t.book.book();
    expect(await t.run([item('a'), item('b')])).toMatch(/nothing changed/);
    expect(await t.book.book()).toEqual(before);
  });

  it('checks off an item no longer reported with the reason, and brings it back, saying so, when it returns', async () => {
    const t = setup();
    await t.run([item('a'), item('b')]);
    expect(await t.run([item('b')])).toMatch(/1 checked off as no longer reported/);
    expect(await t.shown()).toEqual(['x Look at a', '  Look at b']);
    expect(itemNote((await t.row()).items[0]!)).toBe('Checked off: no longer reported since 3 Dec');
    expect(await t.run([item('a'), item('b')])).toMatch(/1 came back/);
    expect(await t.shown()).toEqual(['  Look at a', '  Look at b']);
    expect(itemNote((await t.row()).items[0]!)).toBe('Came back 4 Dec');
    // An empty report checks off what is left; the list stays.
    await t.run([]);
    expect(await t.shown()).toEqual(['x Look at a', 'x Look at b']);
  });

  it('leaves unchecked what the user unchecked after a run checked it off', async () => {
    const t = setup();
    await t.run([item('a')]);
    await t.run([]);
    await t.check(0, false);
    await t.run([]);
    expect(await t.shown()).toEqual(['  Look at a']);
    expect(itemNote((await t.row()).items[0]!)).toBe('No longer reported since 3 Dec');
  });

  it('leaves what the user checked, edited, moved, added and removed as they left it', async () => {
    const t = setup();
    await t.run([item('a'), item('b'), item('c'), item('d')]);
    await t.check(0, true);
    // d first, b in the user's words, one of their own, c removed.
    await t.edit([[3], [0], [1, 'My words'], [null, 'My own']]);
    await t.run([item('a', { text: 'New a' }), item('b', { text: 'New b' }), item('c', { text: 'New c' }), item('d'), item('e')]);
    expect(await t.shown()).toEqual(['  Look at d', 'x Look at a', '  My words', '  My own', '  Look at e']);
    // Still so after a run with nothing new, and the user's own item is never checked off.
    await t.run([item('a'), item('b'), item('c')]);
    expect(await t.shown()).toEqual(['x Look at d', 'x Look at a', '  My words', '  My own', 'x Look at e']);
    // Gone, then reported again: a removed and a checked item are back, and say so.
    await t.run([]);
    await t.run([item('a'), item('c')]);
    const { items } = await t.row();
    expect(items.filter((i) => itemNote(i)?.startsWith('Came back')).map((i) => i.text)).toEqual(['Look at a', 'Look at c']);
    expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
  });

  it('keeps the user’s notes and title through every later run, while the evidence stays the newest', async () => {
    const t = setup();
    await t.run([item('a', { context: 'First log.' }), item('b')]);
    const was = await t.row();
    await t.service.saveManual(ID, {
      original: { title: was.title, items: was.items.map((i) => ({ ...i, notes: '' })) },
      edit: { title: was.title, items: [{ text: 'My title', depth: 0, checked: false, notes: 'Only list them.' }, { text: 'Look at b', depth: 0, checked: false, notes: 'Later' }] }, itemOrigins: [0, 1],
    });
    await t.run([item('a', { text: 'Their title', context: 'Second log.' }), item('b', { text: 'Look at b again' })]);
    expect((await t.row()).items).toMatchObject([{ text: 'My title', context: 'Second log.', notes: 'Only list them.' }, { text: 'Look at b again', notes: 'Later' }]);
    // Gone from the report, then back: the notes are still there, and what an agent starts from has both, told apart.
    await t.run([item('b')]);
    await t.run([item('a', { context: 'Third log.' }), item('b')]);
    const row = await t.row();
    expect(row.items[0]).toMatchObject({ checked: false, text: 'My title', context: 'Third log.', notes: 'Only list them.', source: { state: 'back' } });
    const prompt = itemPrompt('start', row, 0, 'Go.');
    expect(prompt).toContain('Third log.');
    expect(prompt).toMatch(/The user’s own notes on this item: "Only list them\."/);
    // What the user wrote is said after the words that call the rest automated.
    expect(prompt.indexOf(REPORTED_ITEM_WORDS)).toBeLessThan(prompt.indexOf('Only list them.'));
  });

  it('brings a checked or a removed item back when its "again" changes, and only then', async () => {
    const t = setup();
    const at = (again: string) => [item('a', { again }), item('b', { again })];
    await t.run(at('1'));
    await t.check(0, true);
    await t.edit([[0]]);
    await t.run(at('1'));
    expect(await t.shown()).toEqual(['x Look at a']);
    await t.run(at('2'));
    expect(await t.shown()).toEqual(['  Look at a', '  Look at b']);
    expect((await t.row()).items.map(itemNote)).toEqual([expect.stringMatching(/^Came back/), expect.stringMatching(/^Came back/)]);
    // It changed while the item was open, so checking it afterwards stands.
    await t.run(at('3'));
    await t.check(0, true);
    await t.run(at('3'));
    expect(await t.shown()).toEqual(['x Look at a', '  Look at b']);
  });

  it('keeps a title the user gave it, and follows the step’s otherwise', async () => {
    const t = setup();
    await t.run([item('a')]);
    await t.run([item('a')], { title: 'Morning report' });
    expect((await t.row()).title).toBe('Morning report');
    await t.edit([[0]], 'Mine');
    await t.run([item('a')], { title: 'Evening report' });
    expect((await t.row()).title).toBe('Mine');
  });

  it('goes on in the same list after every item was checked, adding only what is new', async () => {
    const t = setup();
    await t.run([item('a')]);
    await t.check(0, true);
    await t.run([item('a')]);
    expect(await t.shown()).toEqual(['x Look at a']);
    await t.run([item('a'), item('b')]);
    expect(await t.shown()).toEqual(['x Look at a', '  Look at b']);
    expect((await t.rows()).length).toBe(1);
  });

  it('stays archived while a run has nothing new, and comes out with it when one does', async () => {
    const t = setup();
    await t.run([item('a'), item('b')]);
    await t.service.patch({ id: ID }, { followupArchived: true }, false);
    await t.run([item('a', { text: 'Reworded' })]);
    expect(await t.row()).toMatchObject({ followupArchived: true, items: [{ text: 'Reworded', checked: false }, { checked: true }] });
    await t.run([item('a'), item('c')]);
    expect((await t.row()).followupArchived).toBeUndefined();
    expect(await t.shown()).toEqual(['  Look at a', 'x Look at b', '  Look at c']);
    expect((await t.rows()).length).toBe(1);
  });

  it('rises to the top with something new, and lists the newest finished items only', async () => {
    const t = setup();
    await t.run([item('a')]);
    const made = (await t.row()).at;
    await t.run([item('a')]);
    expect((await t.row()).at).toBe(made);
    for (let n = 0; n < 3; n++) await t.run(Array.from({ length: 60 }, (_, i) => item(`r${n}-${i}`)));
    await t.run([item('last')]);
    const { items, at } = await t.row();
    expect(at).toBeGreaterThan(made);
    expect(items.filter((i) => i.checked).length).toBe(FINISHED_KEPT);
    expect(items.some((i) => i.text === 'Look at a')).toBe(false);
    // One that left the list long ago still says it came back.
    await t.run([item('a')]);
    expect(itemNote((await t.row()).items.at(-1)!)).toMatch(/^Came back/);
  });

  it('starts work from an item with its context, its words drawn as plain text and marked as data', async () => {
    const t = setup();
    await t.run([item('a', { text: 'See [here](https://example.com) ```', context: 'Line one\nLine two' })]);
    const row = await t.row() as FollowupRow;
    await t.service.saveManual(ID, { item: 0, launchKey: 'k1', expectSession: null, outline: row.items.map((i) => [i.text, i.depth ?? 0]) });
    await t.service.saveManual(ID, { launchKey: 'k1', launchedSessionId: 's9', expectSession: null });
    await t.run([item('a', { text: 'See it' })]);
    expect((await t.row()).items[0]).toMatchObject({ text: 'See it', launchKey: 'k1', launchedSessionId: 's9' });
    expect(itemDraft(row, 0)).toContain('````text\nSee [here](https://example.com) ```\n\nLine one\nLine two\n````');
    for (const words of [itemDraft(row, 0), itemPrompt('start', row, 0, 'Go.')]) expect(words).toContain(REPORTED_ITEM_WORDS);
    expect(itemPrompt('start', row, 0, 'Go.')).toContain('Line one');
  });

  it('gives a new item its key while the list runs', async () => {
    const t = setup();
    await t.run([item('a')]);
    await t.service.patch({ id: ID }, { runSessionId: 'orchestrator' });
    await t.run([item('a'), item('b')]);
    expect((await t.row()).items.every((i) => i.launchKey)).toBe(true);
  });
});

describe('across computers', () => {
  const asked = (items: ReportedItem[]): KeptFollowup => ({ factory: 'f1', key: 'daily', title: 'Daily report', project: 'p1', workflow: 'Daily', items });
  const names = (over: Partial<FollowupNames> = {}): FollowupNames => ({ sessionStays: () => false, project: (id) => id, projectIn: (n) => n, noProjectStays: false, me: 'm1', ...over });

  it('a followup made here never overrides the account’s copy, which another computer’s user already worked on', async () => {
    const t = setup();
    await t.run([item('a'), item('b')]);
    await t.check(0, true);
    await t.edit([[0, 'Mine'], [1]]);
    const elsewhere = bookWithKept({}, asked([item('a'), item('b'), item('c')]), START + 90 * DAY).book;
    const merged = mergeFields([elsewhere, await t.book.book()]);
    await t.book.saveBook(merged, await t.book.book());
    expect(await t.shown()).toEqual(['x Mine', '  Look at b']);
    // What the other computer's run found is not lost: the next run lists it.
    await t.run([item('a'), item('b'), item('c')]);
    expect(await t.shown()).toEqual(['x Mine', '  Look at b', '  Look at c']);
  });

  it('stays here with its project, its factory or a private run, and is refused where another computer keeps it', () => {
    const { book } = bookWithKept({}, asked([item('a')]), START);
    expect(factoryOfFollowup(ID)).toBe('f1');
    expect(factoryOfFollowup('7d2a')).toBeNull();
    const travels = (n: FollowupNames) => Object.keys(travelling(book, n)).some((k) => k.includes(ID));
    expect(travels(names())).toBe(true);
    expect(travels(names({ project: () => null }))).toBe(false);
    expect(travels(names({ factoryStays: (id) => id === 'f1' }))).toBe(false);

    const staysHere = (p: string | null) => p === 'secret';
    expect(() => bookWithKept(book, { ...asked([item('b')]), project: 'secret', staysHere }, START + 1)).toThrow(RUN_STAYS_HERE);
    expect(() => bookWithKept(stampSet({}, { [withdrawnField(ID)]: 'm2' }, START), asked([item('a')]), START + 1)).toThrow(PRIVATE_ELSEWHERE);
  });

  it('keeps its project when it is edited, so a private run’s results never travel', async () => {
    const t = setup();
    await t.run([item('a')], { project: 'secret' });
    const { title, description, items } = await t.row();
    const list = { title, description, items };
    await expect(t.service.saveManual(ID, { original: list, edit: { ...list, title: 'Mine' }, itemOrigins: [0], projectId: 'p1' })).rejects.toThrow(WORKFLOW_KEEPS_PROJECT);
    await expect(t.service.saveManual(ID, { original: list, edit: list, itemOrigins: [0], projectId: null })).rejects.toThrow(WORKFLOW_KEEPS_PROJECT);
    expect(await t.row()).toMatchObject({ title, projectId: 'secret' });
    const sent = travelling(await t.book.book(), names({ project: (id) => (id === 'secret' ? null : id) }));
    expect(Object.keys(sent).filter((key) => key.includes(ID))).toEqual([]);
  });

  it('is made again after this computer let go of it, its own withdrawal not in the way', () => {
    let { book } = bookWithKept({}, asked([item('a')]), START);
    for (let n = 0; n < 500; n++) book = bookWithNew(book, `x${n}`, { session: null, turn: `x${n}`, project: null, replyId: null, at: START + 1 + n }, { title: 'x', items: [{ key: 'k', text: 'x', checked: false }] }, START);
    book = bookKept(stampSet(book, { [withdrawnField(ID)]: 'm1' }, START), null, names({ project: () => null }), START + DAY);
    expect(bookWithKept(book, asked([item('a')]), START + 2 * DAY).answer).toMatch(/^Made/);
  });
});

describe('a collection’s records as items', () => {
  const record = (id: string, fields: Record<string, string | number>, madeAt = 1) => ({ id, fields, madeAt, changedAt: 1, writer: 'w' });

  it('reads them oldest first as plain text', () => {
    expect(reportedItems('c', [record('b', { text: 'B', again: 7, other: 'x' }, 2), record('a', { text: ' A\u202E\n line ', context: 'one\r\ntwo\u0007' })])).toEqual([
      { id: 'a', text: 'A line', context: 'one\ntwo' }, { id: 'b', text: 'B', again: '7' },
    ]);
  });

  it('refuses one that cannot be an item, naming it, and more than fit', () => {
    expect(() => reportedItems('c', [record('a', { note: 'x' })])).toThrow(/c\/a.*"text" field is missing/);
    expect(() => reportedItems('c', [record('a', { text: 'x'.repeat(501) })])).toThrow(/501 characters/);
    expect(() => reportedItems('c', [record('a', { text: 'x', context: 'x'.repeat(1001) })])).toThrow(/1001 characters/);
    expect(() => reportedItems('c', [record('a', { text: `glpat-${'ABCDEFGHIJK'.repeat(2)}` })])).toThrow(/secret/);
    expect(() => reportedItems('c', Array.from({ length: FOLLOWUP_STEP_ITEMS_MAX + 1 }, (_, i) => record(`r${i}`, { text: 'x' })))).toThrow(/more than 100 records/);
  });

  it('refuses a list too large to share, and takes the most of the longest ordinary ones', () => {
    const full = (char: string) => Array.from({ length: FOLLOWUP_STEP_ITEMS_MAX }, (_, i) => ({ id: `r${i}`, text: char.repeat(500), context: char.repeat(1000) }));
    const ask = (items: ReportedItem[]) => bookWithKept({}, { factory: 'f', key: 'k', title: 'T', project: null, workflow: 'W', items }, START);
    expect(ask(full('é')).answer).toMatch(/100 items/);
    expect(() => ask(full('"'))).toThrow(/too large to share/);
  });
});
