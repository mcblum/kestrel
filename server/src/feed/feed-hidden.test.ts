// The posts hidden from Kestrel Feed, as this computer keeps them.
import { describe, expect, it } from 'vitest';
import { feedOf, HIDDEN_MAX, hideMarks, keepMark, type FeedSession, type HideMark } from '@kestrel/navigation';
import { FEED_HIDDEN_KEY, FeedHidden } from './feed-hidden.ts';

const row = (id: string, over: Partial<FeedSession> = {}): FeedSession => ({ id, title: id, state: 'done', note: '', request: null, updatedAt: 10, ...over });
const marksOf = (s: FeedSession): HideMark[] => {
  const f = feedOf({ sessions: [s], seen: {}, attention: new Map(), links: [], workstreams: [] });
  return [...f.waiting, ...f.results].flatMap(hideMarks);
};

function store(sessions: FeedSession[], stored: Record<string, string> = {}) {
  const at = { sessions, seen: {}, cardsRead: true };
  const settings = { getSetting: async (k: string) => stored[k] ?? null, putSetting: async (k: string, v: string) => void (stored[k] = v) };
  const make = () => new FeedHidden({ settings, own: async () => at.sessions, seen: async () => at.seen, cardsRead: () => at.cardsRead });
  return { hidden: make(), make, at, stored, settings };
}

describe('posts hidden from Feed', () => {
  it('are kept over a restart, tell the windows and the account once, and are shown again', async () => {
    const s = store([row('a')]);
    const heard: string[] = [];
    s.hidden.onChange(() => heard.push('own'));
    s.hidden.onShown((h) => heard.push(`shown ${Object.keys(h).length}`));
    const marks = marksOf(row('a'));
    await s.hidden.set(marks, true);
    await s.hidden.set(marks, true);
    expect(heard).toEqual(['shown 1', 'own']);
    expect(await s.make().view()).toEqual({ 'a|result': marks[0]!.rev });
    await s.hidden.set(marks, false);
    expect(await s.make().view()).toEqual({});
  });

  it('taken from the account are not a change made here, and lose nothing hidden meanwhile', async () => {
    const s = store([row('a')]);
    let own = 0;
    s.hidden.onChange(() => own++);
    await Promise.all([s.hidden.set(marksOf(row('a')), true), s.hidden.take({ put: marksOf(row('away')), drop: [] })]);
    expect(Object.keys(await s.hidden.view())).toEqual(['a|result', 'away|result']);
    expect(own).toBe(1);
  });

  it('are dropped once over, only for sessions that run here, and not before their cards were read', async () => {
    const s = store([row('a', { openCards: { next: 'n1' } })]);
    await s.hidden.set([...marksOf(s.at.sessions[0]!), ...marksOf(row('away'))], true);
    s.at.sessions = [row('a')];
    s.at.cardsRead = false;
    expect(Object.keys(await s.hidden.current())).toHaveLength(2);
    s.at.cardsRead = true;
    expect(Object.keys(await s.hidden.current())).toEqual(['away|result']);
    expect(Object.keys(JSON.parse(s.stored[FEED_HIDDEN_KEY]!))).toEqual(['away|result']);
  });

  it('past the most kept are refused with the reason; what is hidden stays', async () => {
    const s = store([]);
    const many = Array.from({ length: HIDDEN_MAX }, (_, i) => marksOf(row(`s${i}`))[0]!);
    await s.hidden.set(many, true);
    await expect(s.hidden.set(marksOf(row('one-more')), true)).rejects.toThrow('hidden from Feed already');
    expect(Object.keys(await s.hidden.view())).toHaveLength(HIDDEN_MAX);
  });

  it('a write that failed changes nothing, and the next one goes', async () => {
    const s = store([row('a')]);
    const { putSetting } = s.settings;
    s.settings.putSetting = async () => { throw new Error('disk full'); };
    await expect(s.hidden.set(marksOf(row('a')), true)).rejects.toThrow('disk full');
    expect(await s.hidden.view()).toEqual({});
    s.settings.putSetting = putSetting;
    await s.hidden.set(marksOf(row('a')), true);
    expect(Object.keys(await s.hidden.view())).toEqual(['a|result']);
  });

  it('next steps kept there though read outlast a restart and a read, and end with the step', async () => {
    const step = row('a', { openCards: { next: 'n1' } });
    const s = store([step]);
    s.at.seen = { a: 10 };
    await s.hidden.set([keepMark('a', 'n1'), keepMark('away', 'n9')], true);
    expect(Object.keys(await s.make().current())).toEqual(['a|kept', 'away|kept']);
    s.at.sessions = [row('a', { openCards: { next: 'n2' } })];
    expect(Object.keys(await s.hidden.current())).toEqual(['away|kept']);
  });

  it('those kept have their own bound: neither kind keeps the other out', async () => {
    const s = store([]);
    await s.hidden.set(Array.from({ length: HIDDEN_MAX }, (_, i) => marksOf(row(`s${i}`))[0]!), true);
    await s.hidden.set(Array.from({ length: HIDDEN_MAX }, (_, i) => keepMark(`k${i}`, 'n')), true);
    await expect(s.hidden.set([keepMark('one-more', 'n')], true)).rejects.toThrow('next steps');
    await expect(s.hidden.set(marksOf(row('one-more')), true)).rejects.toThrow('hidden from Feed already');
  });

  it('go with a session that is deleted, and only its own', async () => {
    const s = store([row('a')]);
    await s.hidden.set([...marksOf(row('a')), keepMark('a', 'n1'), keepMark('ab', 'n1')], true);
    await s.hidden.forget(['a']);
    expect(Object.keys(await s.hidden.view())).toEqual(['ab|kept']);
  });
});
