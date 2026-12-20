import { expect, test } from 'vitest';
import type { ChatMessage } from '@kestrel/agent-contract/model';
import { mergeMessages } from './merge-messages.ts';

const message = (text: string, id?: string): ChatMessage => ({ text, id, author: 'agent', time: '' });

test('a batch replaces the first matching id and appends unkeyed messages in order', () => {
  const previous = [message('original', 'a'), message('duplicate', 'a'), message('unchanged', 'b')];
  const updated = message('edited', 'a');
  const first = message('first unkeyed');
  const second = message('second unkeyed');
  const revised = message('last edit', 'c');
  const merged = mergeMessages(previous, [updated, first, message('new', 'c'), second, revised]);
  expect(merged).toEqual([updated, previous[1], previous[2], first, revised, second]);
  expect(merged[1]).toBe(previous[1]);
  expect(merged[2]).toBe(previous[2]);
  expect(previous[0]?.text).toBe('original');
});

test('a stale next step cannot undo a reply or cancellation in a patch or a snapshot', () => {
  const open = { ...message('', 'next-1'), next: { recap: 'Ready', replies: ['Go'] } };
  for (const cancelled of [true, false]) {
    const closed = { ...open, next: { ...open.next, done: true, cancelled } };
    expect(mergeMessages([closed], [open])[0]).toBe(closed);
    expect(mergeMessages([closed], [message('later', 'b'), open])[0]).toBe(closed);
    expect(mergeMessages([open], [closed])[0]).toBe(closed);
  }
});

test('late live patches and snapshots cannot undo submission, but an intentional reopen can', () => {
  const end = { reviewer: 'Reviewer', reviewerId: 'r', rounds: 1, state: 'open' as const };
  const open = { ...message('', 'end'), reviewEnd: end, reviewRevision: 1 };
  const closed = { ...open, reviewEnd: { ...end, state: 'closed' as const }, reviewRevision: 2 };
  const reopened = { ...open, reviewRevision: 3 };
  expect(mergeMessages([closed], [open])).toEqual([closed]);
  expect(mergeMessages([closed], [open, message('later')])).toEqual([closed, message('later')]);
  expect(mergeMessages([closed], [reopened])).toEqual([reopened]);
});
