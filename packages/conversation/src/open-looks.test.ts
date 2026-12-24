import { describe, expect, it } from 'vitest';
import type { Link, SessionState } from '@kestrel/agent-contract/core';
import { OpenLooks } from './open-looks.ts';

const link = (parentId: string, childId: string): Link => ({ id: `${parentId}-${childId}`, parentId, childId, kind: 'delegate' });
const session = (id: string, activity: number, state: SessionState = 'done') => ({ id, state, updatedAt: activity, lastActivityAt: activity });
const input = (top = 10, a = 20) => ({ sessions: [session('top', top), session('a', a), session('other', 5)], links: [link('top', 'a')], workstreams: [] });
const READ = { top: 10, a: 20, other: 5 };

/** A window that opened `top` and whose looks the record has taken. */
function opened(): OpenLooks {
  const looks = new OpenLooks();
  expect(looks.next('top', true, input(), { other: 5 }).ids).toEqual(['top', 'a']);
  expect(looks.next('top', true, input(), READ).ids).toEqual([]);
  return looks;
}

describe('what a window asks the seen record to mark', () => {
  it('leaves a session marked unread from another device unread while its tab stays in front, and reads it when reopened', () => {
    const looks = opened();

    // The synced unread mark arrives with the tab still focused, then other pushes follow.
    expect(looks.next('top', true, input(), { ...READ, top: 0 }).ids).toEqual([]);
    expect(looks.next('top', true, input(), { ...READ, top: 0 }).ids).toEqual([]);
    // Switched away and reopened, with no new activity: read again.
    expect(looks.next('other', true, input(), { ...READ, top: 0 }).ids).toEqual([]);
    expect(looks.next('top', true, input(), { ...READ, top: 0 }).ids).toEqual(['top']);
  });

  it('does the same for a session under the one in front, and still reads what is new', () => {
    const looks = opened();

    expect(looks.next('top', true, input(), { ...READ, a: 0 }).ids).toEqual([]);
    // The lead does something more: that is read; the child stays as it was marked.
    expect(looks.next('top', true, input(15), { ...READ, a: 0 }).ids).toEqual(['top']);
    // The child does something more: it is new output, and read.
    expect(looks.next('top', true, input(15, 25), { top: 15, a: 0, other: 5 }).ids).toEqual(['a']);
  });

  it('still reads a child that finishes while the lead in front is held unread', () => {
    const looks = opened();

    expect(looks.next('top', true, input(), { ...READ, top: 0 }).ids).toEqual([]);
    // The child finishes; the lead's activity is unchanged, and it stays unread.
    expect(looks.next('top', true, input(10, 25), { ...READ, top: 0 }).ids).toEqual(['a']);
    expect(looks.next('top', true, input(10, 25), { top: 0, a: 25, other: 5 }).ids).toEqual([]);

    // Marked unread by hand here, the same.
    const mine = opened();
    mine.markedByHand('top', true);
    expect(mine.next('top', true, input(10, 25), { ...READ, top: 0 }).ids).toEqual(['a']);
  });

  it('reads a session marked unread elsewhere while another page was in front', () => {
    const looks = opened();

    expect(looks.next(null, true, input(), READ).ids).toEqual([]);
    expect(looks.next(null, true, input(), { ...READ, top: 0 }).ids).toEqual([]);
    expect(looks.next('top', true, input(), { ...READ, top: 0 }).ids).toEqual(['top']);
  });

  it('keeps a mark made from elsewhere while the window had no focus, with the tab still in front', () => {
    const looks = opened();

    expect(looks.next('top', false, input(), { ...READ, top: 0 }).ids).toEqual([]);
    expect(looks.next('top', true, input(), { ...READ, top: 0 }).ids).toEqual([]);
  });

  it('still reads a tab that came in front while the window had no focus', () => {
    const looks = new OpenLooks();

    expect(looks.next('top', false, input(), { top: 0, a: 20, other: 5 }).ids).toEqual([]);
    expect(looks.next('top', true, input(), { top: 0, a: 20, other: 5 }).ids).toEqual(['top']);
  });

  it('asks once while a request is out, again when it failed, and holds what is marked unread by hand here', () => {
    const looks = new OpenLooks();

    const first = looks.next('top', true, input(), {});
    expect(first.ids).toEqual(['top', 'a']);
    expect(looks.next('top', true, input(), {}).ids).toEqual([]);
    looks.failed(first.keys);
    expect(looks.next('top', true, input(), {}).ids).toEqual(['top', 'a']);

    looks.markedByHand('a', true);
    expect(looks.next('top', true, input(), { top: 10, a: 0 }).ids).toEqual([]);
    looks.markedByHand('a', false);
    expect(looks.next('top', true, input(), { top: 10, a: 0 }).ids).toEqual(['a']);
  });
});
