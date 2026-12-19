// Who does what as fields of the account's book (account-who.ts): saved field by field, merged per field, the first
// reading of a computer's old setting taken in without replacing what the account has, the same preset folded into one,
// and the limits held on the merged result.
import { describe, expect, it } from 'vitest';
import { mergeFields, NO_FIELDS, type Fields } from '@kestrel/agent-contract/shared/arrangement';
import { bookWithOldWho, bookWithWho, keptWho, movedOf, travellingWho, waitingPresets, whoOf } from './account-who.ts';
import { cleanWhoDoesWhat, MAX_PRESETS, NOBODY, rowList, whoDoesWhatProblem, withRowList, type ModelPreset, type WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';

const preset = (id: string, name: string, extra: Partial<ModelPreset> = {}): ModelPreset => ({ id, name, agent: 'claude', model: 'opus', effort: '', fast: false, ...extra });
const who = (value: Partial<WhoDoesWhat>): WhoDoesWhat => cleanWhoDoesWhat({ ...NOBODY, ...value }, () => 'x');
const everyday = preset('everyday', 'Everyday', { model: 'sonnet' });
const deep = preset('deep', 'Deep');
const review = preset('review', 'Review', { agent: 'codex', model: 'gpt-6.2-sol' });
const table = who({ presets: [everyday, deep, review], roles: { design: 'deep', build: 'everyday', review: 'review' }, fallbacks: { design: ['everyday'], build: [] }, reviewers: ['review', 'deep'], modes: { design: 'auto', build: 'ask', review: 'auto' }, instruction: 'Codex reviews.', reviewAuto: true, usageRouting: { build: true }, usageBalance: 'even' });

describe('who does what as fields', () => {
  it('syncs the orchestrator opt-out independently of presets and restores the default', () => {
    const laptop = bookWithWho(NO_FIELDS, who({ suggestOrchestrator: false }), 10);
    const worker = mergeFields([travellingWho(laptop), bookWithWho(NO_FIELDS, table, 20)]);
    expect(whoOf(worker)).toEqual({ ...table, suggestOrchestrator: false });
    const enabled = bookWithWho(worker, table, 30);
    expect(whoOf(mergeFields([laptop, travellingWho(enabled)]))).toEqual(table);
  });

  it('keeps presets whose ids are any text the table accepts, saved now or the old way, with their roles and reviewers', () => {
    const spaced = who({ presets: [preset('Codex X', 'Codex X', { agent: 'codex', model: 'x' }), preset('Claude Opus', 'Claude Opus')], roles: { design: null, build: 'Claude Opus', review: 'Codex X' }, reviewers: ['Codex X'] });
    for (const book of [bookWithWho(NO_FIELDS, spaced, 10), bookWithOldWho(NO_FIELDS, spaced)]) {
      const read = whoOf(book);
      expect(read.presets.map((p) => p.id)).toEqual(['Codex X', 'Claude Opus']);
      expect(read.roles).toMatchObject({ build: 'Claude Opus', review: 'Codex X' });
      expect(read.reviewers).toEqual(['Codex X']);
    }
  });

  it('reads back what was saved, and a save stamps only the fields that changed', () => {
    const book = bookWithWho(NO_FIELDS, table, 10);
    expect(whoOf(book)).toEqual(table);
    expect(bookWithWho(book, table, 20)).toBe(book);
    const renamed = bookWithWho(book, { ...table, presets: [everyday, { ...deep, name: 'Deeper' }, review] }, 20);
    expect(Object.keys(renamed).filter((key) => renamed[key]![0] === 20)).toEqual(['p|deep']);
  });

  it('keeps the edits two computers made to different presets at the same time, and both presets they added', () => {
    const account = bookWithWho(NO_FIELDS, table, 10);
    const laptop = bookWithWho(account, { ...table, presets: [{ ...everyday, effort: 'high' }, deep, review, preset('fast', 'Fast', { fast: true })] }, 20);
    const mini = bookWithWho(account, { ...table, presets: [everyday, { ...deep, model: 'fable' }, review, preset('cheap', 'Cheap', { model: 'haiku' })] }, 21);
    const merged = whoOf(mergeFields([laptop, mini]));
    expect(merged.presets.map((p) => [p.name, p.model, p.effort])).toEqual([['Everyday', 'sonnet', 'high'], ['Deep', 'fable', ''], ['Review', 'gpt-6.2-sol', ''], ['Cheap', 'haiku', ''], ['Fast', 'opus', '']]);
    expect(rowList(merged, 'design')).toEqual(['deep', 'everyday']);
    expect(whoDoesWhatProblem(merged)).toBeNull();
  });

  it('holds the limits on the merged result: a preset past the twelfth, or a second of one name, waits in the book', () => {
    const eleven = Array.from({ length: MAX_PRESETS - 1 }, (_, i) => preset(`p${i}`, `Preset ${i}`, { model: `m${i}` }));
    const account = bookWithWho(NO_FIELDS, who({ presets: eleven }), 10);
    const laptop = bookWithWho(account, who({ presets: [...eleven, preset('a', 'Twelfth A')] }), 20);
    const mini = bookWithWho(account, who({ presets: [...eleven, preset('b', 'Twelfth B')] }), 21);
    const merged = mergeFields([laptop, mini]);
    expect(whoOf(merged).presets).toHaveLength(MAX_PRESETS);
    // The order saved last is the mini's, so its preset is the twelfth and the laptop's waits.
    expect(whoOf(merged).presets.at(-1)!.name).toBe('Twelfth B');
    expect(waitingPresets(merged)).toEqual(['Twelfth A']);
    expect(whoDoesWhatProblem(whoOf(merged))).toBeNull();
    // Saving what is shown leaves the waiting one where it is; removing one makes room for it.
    expect(bookWithWho(merged, whoOf(merged), 30)['p|a']![1]).not.toBeNull();
    expect(whoOf(bookWithWho(merged, { ...whoOf(merged), presets: whoOf(merged).presets.filter((p) => p.id !== 'p0') }, 30)).presets.at(-1)!.name).toBe('Twelfth A');

    const twins = mergeFields([bookWithWho(NO_FIELDS, who({ presets: [preset('a', 'Fast', { model: 'a' })] }), 20), bookWithWho(NO_FIELDS, who({ presets: [preset('b', 'fast', { model: 'b' })] }), 21)]);
    expect(whoOf(twins).presets.map((p) => p.id)).toEqual(['b']);
    expect(waitingPresets(twins)).toEqual(['Fast']);
  });

  it('folds the same preset made on two computers into one, and points every row at it', () => {
    const laptop = bookWithWho(NO_FIELDS, who({ presets: [preset('l1', 'Everyday')], roles: { design: 'l1', build: null, review: null } }), 20);
    const mini = bookWithWho(NO_FIELDS, who({ presets: [preset('m1', 'Everyday')], roles: { design: null, build: 'm1', review: null } }), 21);
    const settled = keptWho(mergeFields([laptop, mini]), 30);
    expect(whoOf(settled).presets.map((p) => p.id)).toEqual(['m1']);
    expect(movedOf(settled)).toEqual(new Map([['l1', 'm1']]));
    expect(whoOf(settled).roles).toEqual({ design: 'm1', build: 'm1', review: null });
    expect(keptWho(settled, 40)).toBe(settled);
  });
});

describe('the first reading of a computer’s old setting', () => {
  const account = bookWithWho(NO_FIELDS, who({ presets: [preset('acct-everyday', 'Everyday', { model: 'sonnet' }), preset('acct-fast', 'Fast', { model: 'haiku' })], roles: { design: null, build: 'acct-everyday', review: null } }), 100);
  const old = who({
    presets: [preset('old-everyday', 'Everyday', { model: 'sonnet' }), preset('old-fast', 'Fast', { model: 'opus' }), preset('old-review', 'Review', { agent: 'codex', model: 'gpt-6.2-sol' })],
    roles: { design: 'old-everyday', build: 'old-fast', review: 'old-review' },
    reviewers: ['old-review'],
    instruction: 'Codex reviews.',
  });

  it('adds what the account lacks and replaces nothing it has, folding the same preset into the account’s', () => {
    const settled = keptWho(bookWithOldWho(account, old), 200);
    const merged = whoOf(settled);
    expect(merged.presets.map((p) => `${p.name}:${p.id}`)).toEqual(['Everyday:acct-everyday', 'Fast:acct-fast', 'Review:old-review']);
    // The account had Build; Design and Review came from here, pointed at the account's presets.
    expect(merged.roles).toEqual({ design: 'acct-everyday', build: 'acct-everyday', review: 'old-review' });
    expect(merged.instruction).toBe('Codex reviews.');
    // Where this computer's ids went: the same preset to the account's, a name the account has to the account's.
    expect(movedOf(settled)).toEqual(new Map([['old-everyday', 'acct-everyday'], ['old-fast', 'acct-fast']]));
  });

  it('is safe to take in twice, and on a computer with no account its table is the book as it was', () => {
    const once = bookWithOldWho(account, old);
    expect(bookWithOldWho(once, old)).toEqual(once);
    expect(whoOf(keptWho(bookWithOldWho(NO_FIELDS, old), 1))).toEqual(old);
  });

  it('never brings back what the account removed since', () => {
    const removed: Fields = bookWithWho(account, { ...whoOf(account), presets: [] }, 150);
    const merged = whoOf(keptWho(bookWithOldWho(removed, who({ presets: [preset('acct-fast', 'Fast', { model: 'haiku' })] })), 200));
    expect(merged.presets).toEqual([]);
  });
});

describe('what travels', () => {
  it('keeps a preset or the instruction with a key shape in it on this computer', () => {
    // A key's shape, put together here so the source itself holds none (scripts/public/sync-github.sh --check).
    const key = ['sk-ant-api03', 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'].join('-');
    const book = bookWithWho(NO_FIELDS, who({ presets: [everyday, preset('leaky', 'Leaky', { model: key })], instruction: `Use ${key}.` }), 10);
    const sent = travellingWho(book);
    expect(Object.keys(sent)).not.toContain('p|leaky');
    expect(Object.keys(sent)).not.toContain('instruction');
    expect(whoOf(sent).presets.map((p) => p.name)).toEqual(['Everyday']);
    expect(JSON.stringify(sent)).not.toContain(key);
    expect(whoOf(book).presets).toHaveLength(2);
  });

  it('a row is one field, so its own bounds hold as written', () => {
    const many = who({ presets: [everyday, deep, review, preset('a', 'A'), preset('b', 'B')] });
    const book = bookWithWho(NO_FIELDS, withRowList(many, 'review', ['everyday', 'deep', 'review', 'a', 'b']), 10);
    expect(whoOf(book).reviewers).toHaveLength(4);
  });
});
