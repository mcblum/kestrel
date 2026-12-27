import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../core/model.ts';
import { asLastReply, endOfReply, LAST_REPLY_MAX, lastReplyOf } from './last-reply.ts';
import { asksOf } from './session-asks.ts';

const msg = (id: string, author: 'you' | 'agent', text: string, more: Partial<ChatMessage> = {}): ChatMessage => ({ id, author, text, time: '', ...more });

describe('the end of the last reply', () => {
  it('is the last words of the last turn, never those of a turn before it', () => {
    const turn = [msg('u', 'you', 'Go'), msg('a', 'agent', 'Working.'), msg('b', 'agent', 'Which database should I use?'), msg('n', 'agent', 'Kestrel says', { notice: 'info' })];
    expect(lastReplyOf(turn)).toEqual({ id: 'b', text: 'Which database should I use?' });
    expect(lastReplyOf([...turn, msg('m', 'you', 'Also this', { midTurn: 'sent' as ChatMessage['midTurn'] })])?.id).toBe('b');
    expect(lastReplyOf([...turn, msg('u2', 'you', 'SQLite')])).toBeUndefined();
    expect(lastReplyOf([])).toBeUndefined();
  });

  it('keeps the end of a long one within its limit, in whole words', () => {
    const cut = endOfReply(`${'word '.repeat(500)}Which one?`);
    expect(cut.length).toBeLessThanOrEqual(LAST_REPLY_MAX);
    expect(cut).toMatch(/^…word .* Which one\?$/);
    const emoji = endOfReply('😀'.repeat(LAST_REPLY_MAX));
    expect(emoji.length).toBeLessThanOrEqual(LAST_REPLY_MAX);
    expect(JSON.parse(JSON.stringify(emoji))).toMatch(/^…(😀)+$/u);
  });

  it('is left out when any of it looks like a key, also above the cut', () => {
    expect(lastReplyOf([msg('a', 'agent', `ghp_${'a1B2'.repeat(9)} ${'word '.repeat(500)}`)])).toBeUndefined();
  });

  it('is read back only when it is one', () => {
    expect(asLastReply(JSON.parse(JSON.stringify({ id: 'b', text: 'Which?' })))).toEqual({ id: 'b', text: 'Which?' });
    for (const bad of [null, 'x', { id: 'b' }, { id: '', text: 'x' }, { id: 'b', text: ' ' }]) expect(asLastReply(bad)).toBeNull();
  });
});

describe('what a session asks', () => {
  it('is what it holds open, and never what it only wrote', () => {
    expect(asksOf({ state: 'done', note: 'Which one?' })).toEqual([]);
    expect(asksOf({ state: 'attention', note: 'Needs you', pendingInputIds: ['q'], openCards: { next: 'n' } })).toEqual([{ type: 'input', id: 'q' }]);
    expect(asksOf({ state: 'done', note: '', openCards: { next: 'n', suggestions: [{ id: 'tag', kind: 'tag' }, { id: 'g', kind: 'factory-gate' }], reviews: [{ reviewerId: 'r', cardId: 'c' }] } }))
      .toEqual([{ type: 'review', reviewerId: 'r', cardId: 'c' }, { type: 'card', id: 'g', card: 'factory-gate' }, { type: 'next', messageId: 'n' }]);
    expect(asksOf({ state: 'running', note: '', openCards: { next: 'n' } })).toEqual([]);
    expect(asksOf({ state: 'attention', note: 'Needs you · Findings' })).toEqual([{ type: 'waiting' }]);
    expect(asksOf({ state: 'attention', note: 'Failed · it broke' })).toEqual([]);
  });
});
