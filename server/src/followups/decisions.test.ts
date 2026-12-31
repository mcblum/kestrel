// Decisions in a followup through the real book, runs and tools (docs/designs/followup-decisions.md).
import { describe, expect, it } from 'vitest';
import type { Followup, FollowupPlan, WorkspaceState } from '@kestrel/agent-contract/core';
import { mergeFields, stampSet, type Fields } from '@kestrel/agent-contract/sidebar';
import { boxesToStart, BY_HAND_MS, choiceMark, layoutOf, decisionRev, followupId, itemsToPlan, needsDecision, OPTIONS_MISSING } from '@kestrel/factories';
import { memoryPersistence } from '../persistence/memory.ts';
import { ASKS_THE_USER, bookWithChange, bookWithNew, bookWithout, followupOf, followupOfField, holdsAKey, keptFollowupId } from '../shared/account-followups.ts';
import { bookWithByHand, bookWithPlan, planOf } from '../shared/followup-plan-fields.ts';
import { followupKind } from '../suggestions/followup-kind.ts';
import { followupTools } from './agent-tools.ts';
import { FollowupBook } from './book.ts';
import { ASKED_ANEW, CHOICE_IN_USE, CHOOSE_FIRST } from './edit.ts';
import { bookWithKept, reportedItems, type KeptFollowup, type ReportedItem } from './from-run.ts';
import { ask, confirm, keyOf, planDesk, reviewed, rowOf, settle, type PlanDesk } from './plan-test-support.ts';
import { CHOICE_IN_PLAN, FollowupsService, WAS_A_QUESTION } from './service.ts';

const MEMORY = { topic: 'memory pressure', options: [{ id: 'expand', label: 'Increase RAM to 24 GiB', detail: 'Restarts the worker.' }, { id: 'reduce', label: 'Limit it to two jobs' }] };
const QUESTION = 'How should we ease memory pressure?';
const ID = keptFollowupId('f1', 'daily');
const memory = (over: Partial<ReportedItem> = {}): ReportedItem => ({ id: 'memory', text: QUESTION, context: 'It used 94%.', decision: MEMORY, ...over });
const plain = (id: string): ReportedItem => ({ id, text: `Look at ${id}` });

function setup(db = memoryPersistence()) {
  let now = Date.UTC(2026, 11, 1);
  const book = new FollowupBook(db, () => (now += 1000));
  const state = { projects: [], sessions: [{ id: 'live' }], archived: { sessions: [{ id: 'old' }], projects: [] } } as unknown as WorkspaceState;
  const service = new FollowupsService({ book, workspace: { view: async () => state, onChange: () => () => undefined }, runtime: { onFollowup: () => () => undefined } });
  const run = (...items: ReportedItem[]) => book.change((fields, at) => bookWithKept(fields, { factory: 'f1', key: 'daily', title: 'Daily', project: null, workflow: 'Daily', items } satisfies KeptFollowup, at));
  const row = async () => (await service.view()).rows[0]!;
  const item = async () => (await row()).items[0]!;
  const choose = async (option: string | null, rev?: string) => {
    const asked = await item();
    await service.saveManual(ID, { choose: { key: asked.key, option, rev: rev ?? decisionRev(asked) } });
  };
  return { db, book, service, run, row, item, choose };
}

describe('a decision a workflow reports', () => {
  it('is read from a record’s object, and refused naming the record', () => {
    const record = (fields: Record<string, unknown>) => [{ id: 'memory', fields, madeAt: 1, changedAt: 1, writer: 'w' }] as unknown as Parameters<typeof reportedItems>[1];
    expect(reportedItems('issues', record({ text: QUESTION, context: 'It used 94%.', decision: MEMORY }))).toEqual([memory()]);
    expect(reportedItems('issues', record({ text: 'Look', decision: null }))).toEqual([{ id: 'memory', text: 'Look' }]);
    expect(() => reportedItems('issues', record({ text: QUESTION, decision: JSON.stringify(MEMORY) }))).toThrow(/record issues\/memory cannot be a followup item: Its decision must be an object/);
    expect(() => reportedItems('issues', record({ text: QUESTION, decision: { ...MEMORY, default: 'expand' } }))).toThrow(/issues\/memory.*"default"/);
  });

  it('keeps the choice through a restart and through runs that report the same question', async () => {
    const t = setup();
    await t.run(memory(), plain('b'));
    await t.choose('reduce');
    const again = setup(t.db);
    expect((await again.item()).choice).toMatchObject({ option: 'reduce', label: 'Limit it to two jobs' });
    await again.run(memory({ context: 'It used 97%.', decision: { topic: 'memory', options: [...MEMORY.options].reverse() } }), plain('b'));
    expect(needsDecision(await again.item())).toBe(false);
    expect((await again.item()).context).toBe('It used 97%.');
    await again.choose(null);
    expect((await setup(t.db).item()).choice).toBeUndefined();
  });

  it('asks again when the question, an option or the occurrence changes, or it comes back', async () => {
    for (const next of [memory({ text: 'What about memory?' }), memory({ decision: { options: [MEMORY.options[0]!, { id: 'reduce', label: 'Limit it to one job' }] } }), memory({ again: '2' })]) {
      const t = setup();
      await t.run(memory({ again: '1' }));
      await t.choose('reduce');
      await t.run({ again: '1', ...next });
      expect(needsDecision(await t.item())).toBe(true);
    }
    const t = setup();
    await t.run(memory(), plain('b'));
    await t.choose('reduce');
    await t.run(plain('b'));
    expect((await t.item()).checked).toBe(true);
    await t.run(memory(), plain('b'));
    expect(await t.item()).toMatchObject({ checked: false, source: { state: 'back' } });
    expect((await t.item()).choice).toBeUndefined();
  });

  it('keeps the confirmed action while it is at work and once it is done, though the workflow reports other work', async () => {
    const t = setup();
    await t.run(memory({ again: '1' }), plain('b'));
    await t.choose('expand');
    await t.service.patch({ id: ID }, { runSessionId: 'live' });
    await t.service.saveManual(ID, { launchKey: (await t.item()).launchKey, launchedSessionId: 'live' });
    const other = (over: object = {}) => memory({ text: 'Replace the worker', decision: undefined, again: '1', ...over });
    await t.run(other(), plain('b'));
    expect(await t.item()).toMatchObject({ text: QUESTION, launchedSessionId: 'live', choice: { label: 'Increase RAM to 24 GiB' } });
    // Not once that session was archived: nobody works on it then.
    const archived = bookWithKept(await t.book.book(), { factory: 'f1', key: 'daily', title: 'Daily', project: null, workflow: 'Daily', items: [other(), plain('b')], isArchived: (id) => id === 'live' }, Date.UTC(2027, 0, 1)).book;
    expect(followupOf(archived, ID)!.followup.items[0]!.text).toBe('Replace the worker');
    await t.service.saveManual(ID, { item: 0, checked: true });
    await t.run(other(), plain('b'));
    expect(await t.item()).toMatchObject({ text: QUESTION, checked: true, choice: { label: 'Increase RAM to 24 GiB' } });
    await t.run(other({ again: '2' }), plain('b'));
    expect(await t.item()).toMatchObject({ text: 'Replace the worker', checked: false });
    expect(await t.item()).not.toHaveProperty('decision');
  });

  it('turns an ordinary item into a question and back as the workflow reports it', async () => {
    const t = setup();
    await t.run(memory({ decision: undefined }));
    expect((await t.item()).decision).toBeUndefined();
    await t.run(memory());
    expect((await t.item()).decision).toEqual(MEMORY);
    await t.choose('expand');
    await t.run(memory({ decision: undefined }));
    expect(await t.item()).not.toHaveProperty('choice');
  });
});

describe('an ordinary item that is done', () => {
  it('stays done when the workflow starts to ask about it, until it happens again', async () => {
    const t = setup();
    await t.run(memory({ decision: undefined, again: '1' }), plain('b'));
    await t.service.saveManual(ID, { item: 0, checked: true });
    await t.run(memory({ again: '1' }), plain('b'));
    await t.run(memory({ again: '1' }), plain('b'));
    expect((await t.item()).checked).toBe(true);
    await t.run(memory({ again: '2' }), plain('b'));
    expect(await t.item()).toMatchObject({ checked: false, decision: MEMORY });
  });
});

describe('choosing', () => {
  it('is refused for a question that changed meanwhile, an option it lacks, and one whose work started', async () => {
    const t = setup();
    await t.run(memory(), plain('b'));
    const seen = decisionRev(await t.item());
    await expect(t.choose('other')).rejects.toThrow(ASKED_ANEW);
    await t.run(memory({ text: 'What about memory?' }), plain('b'));
    await expect(t.choose('expand', seen)).rejects.toThrow(ASKED_ANEW);
    await t.choose('expand');
    const start = async (session: string) => { await t.service.saveManual(ID, { item: 0, launchKey: 'k', outline: (await t.row()).items.map((i) => [i.text, 0]) }); await t.service.saveManual(ID, { launchKey: 'k', launchedSessionId: session }); };
    await start('live');
    await expect(t.choose('reduce')).rejects.toThrow(CHOICE_IN_USE);
    await expect(t.choose(null)).rejects.toThrow(CHOICE_IN_USE);
    expect((await t.item()).choice?.option).toBe('expand');
  });

  it('comes before an item is checked off or started, by a person or an agent', async () => {
    const t = setup();
    await t.run(memory(), plain('b'));
    const outline = (await t.row()).items.map((i) => [i.text, 0]);
    await expect(t.service.saveManual(ID, { item: 0, checked: true })).rejects.toThrow(CHOOSE_FIRST);
    await expect(t.service.saveManual(ID, { item: 0, launchKey: 'k', outline })).rejects.toThrow(CHOOSE_FIRST);
    await expect(t.service.holdByHand(ID, (await t.item()).key!, 'try')).rejects.toThrow(CHOOSE_FIRST);
    const { title, description, items } = await t.row();
    const edited = { title, description, items: items.map((i, n) => ({ text: i.text, depth: 0, checked: n === 0 })) };
    await expect(t.service.saveManual(ID, { original: { title, description, items }, edit: edited, itemOrigins: [0, 1] })).rejects.toThrow(/Choose an option/);
    await t.choose('expand');
    await t.service.saveManual(ID, { item: 0, checked: true });
    expect(await t.item()).toMatchObject({ checked: true, choice: { option: 'expand' } });
  });

  it('survives an edit of the rest of the list, and asks again when the question is edited', async () => {
    const t = setup();
    await t.run(memory(), plain('b'));
    await t.choose('expand');
    const save = async (words: [string, string]) => {
      const { title, description, items } = await t.row();
      await t.service.saveManual(ID, { original: { title, description, items }, edit: { title, description, items: words.map((text) => ({ text, depth: 0, checked: false })) }, itemOrigins: [0, 1] });
    };
    await save([QUESTION, 'Look at b twice']);
    expect(needsDecision(await t.item())).toBe(false);
    await save(['Which one?', 'Look at b twice']);
    expect(needsDecision(await t.item())).toBe(true);
    const { title, description, items } = await t.row();
    await expect(t.service.saveManual(ID, { original: { title, description, items }, edit: { title, description, items: [{ text: 'Which one?', depth: 0, checked: false }, { text: 'Look at b twice', depth: 1, checked: false }] }, itemOrigins: [0, 1] })).rejects.toThrow(/no item can be under it/);
  });
});

// A window, phone or tool that knows no questions sees an ordinary item and may ask for anything it could ask of one.
describe('a client from before questions', () => {
  const running = async () => {
    const t = setup();
    await t.run(memory(), plain('b'));
    // As a run does: every item gets a launch key, the question too.
    await t.service.patch({ id: ID }, { runSessionId: 'live' });
    return { ...t, launchKey: async () => (await t.item()).launchKey! };
  };

  it('cannot put a session it started on an unanswered question, though a run gave the item its key', async () => {
    const t = await running();
    const launchKey = await t.launchKey();
    expect(launchKey).toBeTruthy();
    await expect(t.service.saveManual(ID, { launchKey, launchedSessionId: 'live' })).rejects.toThrow(CHOOSE_FIRST);
    expect(await t.item()).not.toHaveProperty('launchedSessionId');
    await t.choose('expand');
    await t.service.saveManual(ID, { launchKey, launchedSessionId: 'live' });
    expect((await t.item()).launchedSessionId).toBe('live');
  });

  it('cannot use a choice that went stale', async () => {
    const t = await running();
    await t.choose('expand');
    await t.run(memory({ text: 'What about memory?' }), plain('b'));
    await expect(t.service.saveManual(ID, { launchKey: await t.launchKey(), launchedSessionId: 'live' })).rejects.toThrow(CHOOSE_FIRST);
    await expect(t.service.saveManual(ID, { item: 0, checked: true })).rejects.toThrow(CHOOSE_FIRST);
  });

  it('cannot replace the whole list by the edit from before origins', async () => {
    const t = setup();
    await t.run(memory({ context: undefined }), plain('b'));
    const { title, description, items } = await t.row();
    const edit = { title, description, items: items.map((i) => ({ text: i.text, depth: 0, checked: true })) };
    await expect(t.service.saveManual(ID, { original: { title, description, items }, edit })).rejects.toThrow(/Reopen the editor/);
    expect(await t.item()).toMatchObject({ checked: false, decision: MEMORY });
  });

  it('leaves a question open when a plan or a session reports work nobody chose', async () => {
    const t = await running();
    const [asked, other] = (await t.row()).items;
    const keys = [asked!.key!, other!.key!];
    await expect(t.service.patch({ id: ID }, { planLaunch: { keys, session: 'live', tries: [] } })).rejects.toThrow(CHOOSE_FIRST);
    await t.service.patch({ id: ID }, { planDone: { keys, title: 'Infrastructure' } });
    expect((await t.row()).items.map((i) => i.checked)).toEqual([false, true]);
    expect(await t.item()).not.toHaveProperty('agentCompletion');
    // One an older Kestrel started is shown, and still does not answer the question.
    await t.service.patch({ id: ID }, { planLaunch: { keys, session: 'live', tries: [], exists: true } });
    expect((await t.item()).launchedSessionId).toBe('live');
    await expect(t.service.patch({ id: ID }, { completion: { key: await t.launchKey(), worker: 'live', title: 'S' } })).rejects.toThrow(CHOOSE_FIRST);
    await expect(t.service.saveManual(ID, { item: 0, checked: true })).rejects.toThrow(CHOOSE_FIRST);
  });

  it('does not stand in the way of finishing work that was chosen and started before the question was reworded', async () => {
    for (const finish of ['person', 'editor', 'session'] as const) {
      const t = await running();
      await t.choose('expand');
      const launchKey = await t.launchKey();
      await t.service.saveManual(ID, { launchKey, launchedSessionId: 'live' });
      await t.run(memory({ decision: { options: [...MEMORY.options, { id: 'wait', label: 'Wait' }] } }), plain('b'));
      await expect(t.choose('expand')).rejects.toThrow(CHOICE_IN_USE);
      const { title, description, items } = await t.row();
      if (finish === 'person') await t.service.saveManual(ID, { item: 0, checked: true });
      else if (finish === 'editor') await t.service.saveManual(ID, { original: { title, description, items }, edit: { title, description, items: items.map((i, n) => ({ text: i.text, depth: 0, checked: n === 0 })) }, itemOrigins: [0, 1] });
      else await t.service.patch({ id: ID }, { completion: { key: launchKey, worker: 'live', title: 'S' } });
      expect((await t.item()).checked).toBe(true);
    }
  });
});

describe('the account’s book', () => {
  const followup: Followup = { title: 'T', items: [{ key: 'q', text: QUESTION, context: 'It used 94%.', checked: false, decision: MEMORY }, { key: 'b', text: 'B', checked: false }] };
  const made = () => bookWithNew({}, 'f1', { session: null, turn: 'f1', project: null, replyId: null, at: 1 }, followup, 10);
  const choice = { option: 'expand', rev: decisionRev(followup.items[0]!), label: 'Increase RAM to 24 GiB', detail: 'Restarts the worker.' };
  const withChoice = (at: number): Fields => bookWithChange(made(), 'f1', followup, { ...followup, items: [{ ...followup.items[0]!, choice }, followup.items[1]!] }, at);

  it('gives back what it was given, and drops all of it with the followup', () => {
    const book = JSON.parse(JSON.stringify(withChoice(20))) as Fields;
    expect(followupOf(book, 'f1')!.followup.items).toEqual([{ ...followup.items[0], choice }, followup.items[1]]);
    expect(Object.keys(book).map(followupOfField).every((id) => id === 'f1')).toBe(true);
    expect(bookWithout(book, new Set(['f1']))).toEqual({});
  });

  it('merges a choice on one computer with a check on another', () => {
    const checked = bookWithChange(made(), 'f1', followup, { ...followup, items: [followup.items[0]!, { ...followup.items[1]!, checked: true }] }, 21);
    expect(followupOf(mergeFields([withChoice(20), checked]), 'f1')!.followup.items).toMatchObject([{ choice }, { checked: true }]);
  });

  it('keeps question and choice when a Kestrel from before decisions rewrites the list, and tells it what the item is', () => {
    const book = withChoice(20);
    const list = book['f|f1|list']![1] as { items: Record<string, unknown>[] };
    // What the older one shows and hands to an agent with the item.
    expect(list.items[0]!.context).toBe(`${ASKS_THE_USER}It used 94%.`);
    expect(list.items[1]).not.toHaveProperty('context');
    const theirs = stampSet(book, { 'f|f1|list': { title: 'Renamed', items: list.items.map(({ key, text, context }) => ({ key, text, ...(context ? { context } : {}) })) } as never }, 30);
    expect(followupOf(theirs, 'f1')!.followup).toMatchObject({ title: 'Renamed', items: [{ context: 'It used 94%.', decision: MEMORY, choice }, {}] });
  });

  const readChecked = (book: Fields) => followupOf(book, 'f1')!.followup.items[0]!.checked;
  /** What a Kestrel from before questions writes when the item is checked there. */
  const oldCheck = (book: Fields, at: number) => stampSet(book, { 'f|f1|i|q|checked': true }, at);
  const save = (book: Fields, over: object, at: number) => {
    const before = followupOf(book, 'f1')!.followup;
    return bookWithChange(book, 'f1', before, { ...before, items: [{ ...before.items[0]!, ...over }, before.items[1]!] }, at);
  };

  it('does not count an older Kestrel’s check of an unanswered question, nor once it is answered', () => {
    const checked = oldCheck(made(), 20);
    expect(checked['f|f1|i|q|checked']![1]).toBe(true);
    expect(readChecked(checked)).toBe(false);
    const answered = save(checked, { choice }, 30);
    expect(followupOf(answered, 'f1')!.followup.items[0]).toMatchObject({ checked: false, choice });
    const done = save(answered, { checked: true }, 40);
    expect(readChecked(done)).toBe(true);
    expect(readChecked(save(done, { checked: false }, 50))).toBe(false);
    // An answered one is ordinary work to the older one too.
    expect(readChecked(oldCheck(withChoice(20), 30))).toBe(true);
  });

  it('counts a check made after the answer where the answer came from a clock that is ahead', () => {
    expect(readChecked(save(withChoice(9_000), { checked: true }, 40))).toBe(true);
  });

  it('keeps a workflow’s own end of a question nobody answered', () => {
    expect(readChecked(save(made(), { checked: true, source: { id: 'q', state: 'done', at: 20 } }, 20))).toBe(true);
  });

  it.each<[string, (book: Fields) => Fields]>([
    ['are missing', ({ [`f|${ID}|i|q|ask`]: _lost, ...book }) => book],
    ['cannot be read', (book) => stampSet(book, { [`f|${ID}|i|q|ask`]: { options: [], ways: ['a newer Kestrel'] } as never }, 20)],
    ['cannot be read, and the outline does not say it is a question', (book) => {
      const list = book[`f|${ID}|list`]![1] as { items: Record<string, unknown>[] };
      return stampSet(book, { [`f|${ID}|i|q|ask`]: 'later', [`f|${ID}|list`]: { ...list, items: list.items.map(({ context: _context, ...item }) => item) } as never }, 20);
    }],
  ])('never makes ordinary work of a question whose options %s', async (_what, broken) => {
    const t = setup();
    await t.book.change((_fields, at) => ({ book: broken(bookWithNew({}, ID, { session: null, turn: ID, project: null, replyId: null, at }, followup, 10)), answer: undefined }));
    const asks = async () => Object.entries(await t.book.change((fields) => ({ book: fields, answer: fields }))).filter(([key]) => key.endsWith('|ask'));
    const stored = await asks();
    const row = await t.row();
    expect(needsDecision(row.items[0]!)).toBe(true);
    expect(row.items[0]!.context ?? '').not.toContain('This is a question for the user');
    expect(itemsToPlan(row, () => null).map(({ item }) => item.key)).toEqual(['b']);
    await expect(t.service.saveManual(ID, { launchKey: 'k', itemKey: 'q', item: 0 })).rejects.toThrow();
    await expect(t.service.saveManual(ID, { item: 0, launchedSessionId: 'live' })).rejects.toThrow();
    await expect(t.service.saveManual(ID, { item: 0, checked: true })).rejects.toThrow(OPTIONS_MISSING);
    await expect(t.choose('expand')).rejects.toThrow(ASKED_ANEW);
    // Other changes to the list leave what this Kestrel could not read as it was.
    await t.service.saveManual(ID, { item: 1, checked: true });
    expect(await asks()).toEqual(stored);
    expect(needsDecision((await t.row()).items[0]!)).toBe(true);
    expect((await followupTools('s1', { view: async () => ({ rows: [{ ...(await t.row()), sessionId: 's1' }] as never }), patch: async () => undefined, titleOf: async () => 'S' }).followupRead()).text).toContain(OPTIONS_MISSING);
  });

  it('blocks a chosen question at work once its options are gone, until they are back', async () => {
    const t = setup();
    await t.run(memory(), plain('b'));
    await t.choose('expand');
    await t.service.patch({ id: ID }, { runSessionId: 'live' });
    const { key, launchKey } = await t.item();
    await t.service.saveManual(ID, { launchKey, launchedSessionId: 'live' });
    const field = `f|${ID}|i|${key}|ask`;
    const ask = (await t.book.book())[field]!;
    await t.book.change((fields) => { const { [field]: _lost, ...book } = fields; return { book, answer: undefined }; });
    const item = await t.item();
    expect(item.choice).toMatchObject({ option: 'expand' });
    expect(needsDecision(item, true)).toBe(true);
    await expect(t.service.saveManual(ID, { item: 0, checked: true })).rejects.toThrow(OPTIONS_MISSING);
    await expect(t.service.patch({ id: ID }, { completion: { key: launchKey, worker: 'live', title: 'S' } })).rejects.toThrow(OPTIONS_MISSING);
    await t.book.change((fields) => ({ book: { ...fields, [field]: ask }, answer: undefined }));
    await t.service.saveManual(ID, { item: 0, checked: true });
    expect((await t.item()).checked).toBe(true);
  });

  it('asks again as soon as the workflow reports the options once more', async () => {
    const t = setup();
    await t.run(memory(), plain('b'));
    const { key } = await t.item();
    await t.book.change((fields) => { const { [`f|${ID}|i|${key}|ask`]: _lost, ...book } = fields; return { book, answer: undefined }; });
    await t.run(memory(), plain('b'));
    await t.choose('reduce');
    expect((await t.item()).choice).toMatchObject({ option: 'reduce' });
  });

  it('keeps a followup here whose option has a key shape', () => {
    const keyed = { ...followup, items: [{ ...followup.items[0]!, decision: { options: [MEMORY.options[0]!, { id: 'b', label: `Use ghp_${'a1B2'.repeat(9)}` }] } }] };
    expect(holdsAKey(followup)).toBe(false);
    expect(holdsAKey(keyed)).toBe(true);
  });
});

describe('an agent', () => {
  const session = { id: 's1' };
  const ctx = { messages: [{ id: 'm1', author: 'you', text: 'Go', time: '' }], sessionId: 's1', workspace: { state: async () => ({ sessions: [session], archived: { sessions: [] } }) } } as never;

  it('offers a question, and what is saved asks it', async () => {
    let kept: Followup | null = null;
    const kind = followupKind(async (_session, _turn, list) => void (kept = list));
    const offered = await kind.propose(ctx, { title: 'Next', description: 'Why.', items: [{ text: QUESTION, context: 'It used 94%.', decision: MEMORY }, 'Look'] }) as { type: 'show'; draft: { title: string; payload: Record<string, unknown> } };
    await kind.press(ctx, JSON.parse(JSON.stringify(offered.draft)), 'save', {} as never);
    expect(kept!.items).toEqual([{ text: QUESTION, context: 'It used 94%.', checked: false, decision: MEMORY }, { text: 'Look', checked: false }]);
    expect(await kind.propose(ctx, { title: 'Next', description: 'Why.', items: [{ text: QUESTION, decision: { ...MEMORY, recommended: 'expand' } }] })).toMatchObject({ type: 'refuse', reason: expect.stringContaining('Only the user chooses') });
  });

  it('reads the options and the user’s choice, and cannot answer or check off an open question', async () => {
    const item = { key: 'q', text: QUESTION, checked: false, decision: MEMORY };
    const row = { id: followupId('s1', 'm1'), sessionId: 's1', turn: 'm1', title: 'Next', items: [item] };
    const patched: unknown[] = [];
    const tools = (items: Followup['items']) => followupTools('s1', { view: async () => ({ rows: [{ ...row, items }] as never }), patch: async (_row, body) => void patched.push(body), titleOf: async () => 'S' });
    const open = (await tools([item]).followupRead()).text;
    expect(open).toContain('only the user answers');
    expect(open).toContain('- Limit it to two jobs');
    expect(await tools([item]).followupCheck({ followup: row.id, item: 'q' })).toMatchObject({ isError: true, text: expect.stringContaining('has not chosen an option') });
    expect(patched).toEqual([]);
    const chosen = { ...item, choice: { option: 'reduce', rev: decisionRev(item), label: 'Limit it to two jobs' } };
    expect((await tools([chosen]).followupRead()).text).toContain('- Limit it to two jobs (chosen by the user)');
  });
});

describe('a run', () => {
  async function asked(d: PlanDesk): Promise<{ id: string; choose(text: string, option: string | null): Promise<unknown> }> {
    const id = ID;
    const items = [plain('a'), { ...memory(), id: 'q' }, { ...memory({ text: 'Where do the replicas go?' }), id: 'd' }];
    await d.workspace.followups.change((fields, at) => bookWithKept(fields, { factory: 'f1', key: 'daily', title: 'Daily', project: null, workflow: 'Daily', items }, at));
    return { id, choose: async (text, option) => {
      const item = (await rowOf(d, id)).items.find((i) => i.text === text)!;
      return d.service.saveManual(id, { choose: { key: item.key, option, rev: decisionRev(item) } });
    } };
  }
  const first = (d: PlanDesk) => d.fake.turns.map((t) => (t as unknown as { text?: string }).text ?? JSON.stringify(t));

  it('starts the chosen work alone, leaves the open question open, and takes a later answer only when added', async () => {
    const d = planDesk();
    const t = await asked(d);
    await t.choose(QUESTION, 'reduce');
    await reviewed(d, t.id, { tracks: [{ steps: [{ name: 'Look first', by: 'session', items: ['Look at a'] }] }, { steps: [{ name: 'Ease the memory', by: 'session', items: [QUESTION] }] }] });
    await expect(t.choose(QUESTION, 'expand')).rejects.toThrow(CHOICE_IN_PLAN);
    await confirm(d, t.id);
    const started = (await rowOf(d, t.id)).items.filter((i) => i.launchedSessionId).map((i) => i.text);
    expect(started.sort()).toEqual([QUESTION, 'Look at a'].sort());
    const said = first(d).join('\n');
    expect(said).toContain('Limit it to two jobs');
    expect(said).not.toContain('Increase RAM');
    expect(said).not.toContain('Where do the replicas go?');
    await expect(t.choose(QUESTION, 'expand')).rejects.toThrow();
    const before = (await rowOf(d, t.id)).items.filter((i) => i.launchedSessionId).length;
    await t.choose('Where do the replicas go?', 'expand');
    await settle(d);
    expect((await rowOf(d, t.id)).items.filter((i) => i.launchedSessionId).length).toBe(before);
    const row = await rowOf(d, t.id);
    const key = keyOf(row, 'Where do the replicas go?');
    await ask(d, t.id, { do: 'move', item: key, to: { track: '+' } });
    expect((await rowOf(d, t.id)).plan!.chose![key]).toBe(choiceMark(row.items.find((i) => i.key === key)!));
    await confirmOne(d, t.id, key);
    expect((await rowOf(d, t.id)).items.find((i) => i.key === key)!.launchedSessionId).toBeDefined();
  });

  const confirmOne = async (d: PlanDesk, id: string, key: string) => { await ask(d, id, { do: 'start', items: [key] }); await settle(d); };

  /** A run of `Look at a` alone, the two questions outside it. */
  const reviewedOne = async () => {
    const d = planDesk();
    const t = await asked(d);
    await reviewed(d, t.id, { tracks: [{ steps: [{ name: 'Look first', by: 'session', items: ['Look at a'] }] }] });
    const row = await rowOf(d, t.id);
    return { d, t, row, q: keyOf(row, QUESTION), box: row.plan!.places[keyOf(row, 'Look at a')]!.box };
  };
  const untouched = async (d: PlanDesk) => {
    const item = (await rowOf(d, ID)).items.find((i) => i.text === QUESTION)!;
    expect(item).toMatchObject({ checked: false, decision: { topic: MEMORY.topic } });
    expect(item.launchedSessionId).toBeUndefined();
  };

  it('starts no question, whatever a stale plan page asks for', async () => {
    const { d, t, q, box } = await reviewedOne();
    const turns = d.fake.turns.length;
    const asks = [
      { do: 'start', items: [q] }, { do: 'move', item: q, to: { box, at: 0 } }, { do: 'move', item: q, to: { track: '+' } }, { do: 'anyway', item: q },
      { do: 'restore', item: q, pick: 'go', place: { box, at: 0 }, waited: [], skipped: [] },
    ];
    for (const change of asks) {
      await ask(d, t.id, change as never).catch(() => undefined);
      await settle(d);
      await untouched(d);
    }
    expect(d.fake.turns).toHaveLength(turns);
    // And one whose plan has it confirmed, as an older Kestrel would have written it.
    await d.service.plan(t.id, (plan) => ({ ...plan!, picks: { ...plan!.picks, [q]: 'go' }, places: { ...plan!.places, [q]: { box, at: 0 } } }));
    await settle(d);
    await d.runs.engine.run();
    await untouched(d);
    expect(d.fake.turns).toHaveLength(turns);
  });

  it.each([['started', QUESTION], ['refused', 'Replace the worker']] as const)('a request to a factory that is %s decides whether the chosen action stands when the workflow reports other work', async (state, text) => {
    const { d, t, q, box } = await reviewedOne();
    await t.choose(QUESTION, 'reduce');
    d.service.close();
    await d.service.plan(t.id, (plan) => ({
      ...plan!, picks: { ...plan!.picks, [q]: 'go' }, places: { ...plan!.places, [q]: { box, at: 0 } },
      work: { [box]: [{ id: 'asked', kind: 'request', items: [q], state, at: Date.now() }] },
    }) as never);
    const items = [plain('a'), { id: 'q', text: 'Replace the worker' }, { ...memory({ text: 'Where do the replicas go?' }), id: 'd' }];
    await d.workspace.followups.change((fields, at) => bookWithKept(fields, { factory: 'f1', key: 'daily', title: 'Daily', project: null, workflow: 'Daily', items }, at));
    const said = await d.workspace.followups.change((fields) => ({ book: fields, answer: followupOf(fields, t.id)!.followup.items.find((i) => i.key === q)! }));
    expect(said.text).toBe(text);
    expect(said.choice?.option).toBe(state === 'started' ? 'reduce' : undefined);
  });

  it('takes back a try an older Kestrel left half started on a question', async () => {
    const { d, t, q, box } = await reviewedOne();
    const turns = d.fake.turns.length;
    d.service.close();
    await d.service.plan(t.id, (plan) => ({
      ...plan!, picks: { ...plan!.picks, [q]: 'go' }, places: { ...plan!.places, [q]: { box, at: 0 } },
      work: { [box]: [{ id: 'left', kind: 'session', items: [q], state: 'starting', at: Date.now() }] },
    }) as never);
    const again = (d as ReturnType<typeof planDesk>).restarted();
    await again.runs.engine.run();
    await settle(again);
    await untouched(again);
    expect(again.fake.turns).toHaveLength(turns);
    expect((await rowOf(again, t.id)).plan!.work[box] ?? []).toEqual([]);
  });

  it('sends no try it had reserved once the options of its question are gone, though the choice is still there', async () => {
    const { d, t, q, box } = await reviewedOne();
    await t.choose(QUESTION, 'reduce');
    const chose = choiceMark((await rowOf(d, t.id)).items.find((i) => i.key === q)!)!;
    const turns = d.fake.turns.length;
    d.service.close();
    await d.service.plan(t.id, (plan) => ({
      ...plan!, chose: { [q]: chose }, picks: { ...plan!.picks, [q]: 'go' }, places: { ...plan!.places, [q]: { box, at: 0 } },
      work: { [box]: [{ id: 'left', kind: 'session', items: [q], state: 'starting', at: Date.now() }] },
    }) as never);
    await d.workspace.followups.change((fields) => { const { [`f|${ID}|i|${q}|ask`]: _lost, ...book } = fields; return { book, answer: undefined }; });
    const again = (d as ReturnType<typeof planDesk>).restarted();
    await again.runs.engine.run();
    await settle(again);
    expect(again.fake.turns).toHaveLength(turns);
    expect((await rowOf(again, t.id)).items.find((i) => i.key === q)!.launchedSessionId).toBeUndefined();
    expect((await rowOf(again, t.id)).plan!.work[box] ?? []).toEqual([]);
  });

  it.each([['holds', 0, QUESTION], ['has expired', BY_HAND_MS + 1, 'Replace the worker']] as const)('a start by hand that %s decides whether the chosen action stands when the workflow reports other work', async (_what, age, text) => {
    const { d, t, q, box } = await reviewedOne();
    await t.choose(QUESTION, 'reduce');
    const chose = choiceMark((await rowOf(d, t.id)).items.find((i) => i.key === q)!)!;
    d.service.close();
    const at = Date.now();
    const { answer: said, layout } = await d.workspace.followups.change((fields) => {
      const plan = { ...planOf(fields, t.id)!, chose: { [q]: chose }, picks: { [q]: 'go' as const }, places: { [q]: { box, at: 0 } } } as FollowupPlan;
      const held = bookWithByHand(bookWithPlan(fields, t.id, planOf(fields, t.id), plan, at), t.id, q, 'h', { id: 'h', at: at - age }, at);
      const items = [plain('a'), { id: 'q', text: 'Replace the worker' }, { ...memory({ text: 'Where do the replicas go?' }), id: 'd' }];
      const { book } = bookWithKept(held, { factory: 'f1', key: 'daily', title: 'Daily', project: null, workflow: 'Daily', items }, at);
      const list = followupOf(book, t.id)!.followup;
      return { book, answer: { answer: list.items.find((i) => i.key === q)!, layout: layoutOf(planOf(book, t.id)!, list, { now: at, sessionOf: () => null }) } };
    });
    expect(said.text).toBe(text);
    if (age) {
      expect(layout.outside.find((o) => o.key === q)).toMatchObject({ why: 'later' });
      expect(boxesToStart(layout, at)).toEqual([]);
    }
  });

  it('refuses Undo of a deleted question from a window that sends it back without its options', async () => {
    const { d, t, q } = await reviewedOne();
    await ask(d, t.id, { do: 'remove', item: q, delete: true });
    const undo = (over: object) => ask(d, t.id, { do: 'restore', item: q, pick: 'off', waited: [], skipped: [], deleted: { rows: [{ key: q, text: QUESTION, after: null, ...over }], needs: [] } });
    await expect(undo({})).rejects.toThrow(WAS_A_QUESTION);
    expect((await rowOf(d, t.id)).items.some((i) => i.key === q)).toBe(false);
    await undo({ decision: MEMORY });
    expect((await rowOf(d, t.id)).items.find((i) => i.key === q)).toMatchObject({ checked: false, decision: MEMORY });
    // Ordinary work comes back as ever.
    const a = keyOf(await rowOf(d, t.id), 'Look at a');
    await ask(d, t.id, { do: 'remove', item: a, delete: true });
    await ask(d, t.id, { do: 'restore', item: a, pick: 'off', waited: [], skipped: [], deleted: { rows: [{ key: a, text: 'Look at a', after: null }], needs: [] } });
    expect((await rowOf(d, t.id)).items.some((i) => i.key === a)).toBe(true);
  });

  it('has nothing to review while every item is an open question', async () => {
    const d = planDesk();
    await d.workspace.followups.change((fields, at) => bookWithKept(fields, { factory: 'f1', key: 'daily', title: 'Daily', project: null, workflow: 'Daily', items: [memory()] }, at));
    await expect(d.runtime.held.perform('followups.run', { id: ID })).rejects.toThrow(/no unchecked, unassigned items/);
  });
});
