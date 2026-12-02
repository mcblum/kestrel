import { expect, test } from 'vitest';
import type { ChatMessage } from '../model.ts';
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
