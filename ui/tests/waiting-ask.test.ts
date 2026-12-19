// What a waiting session is asking (src/waitingAsk.ts), as the Needs you queue and the Needs you card quote it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatMessage, InputCard } from '@kestrel/agent-contract/model';
import { askText, excerpt, openCard } from '../src/waitingAsk.ts';

const card = (id: string, extra: Partial<InputCard> = {}): InputCard =>
  ({ id, kind: 'question', title: 'Question', detail: 'Debounce by 250 ms, or on blur?', tool: '', options: [], ...extra });
const msg = (input?: InputCard, question?: ChatMessage['question']): ChatMessage =>
  ({ role: 'agent', text: '', ...(input ? { input } : {}), ...(question ? { question } : {}) }) as ChatMessage;

test('quotes the open question card', () => {
  const messages = [msg(card('a', { resolved: 'x' })), msg(card('b'))];
  assert.equal(askText(openCard(messages), messages, 'Needs you · Question'), 'Debounce by 250 ms, or on blur?');
});

test('quotes an approval by its title', () => {
  const messages = [msg(card('a', { kind: 'approval', title: 'Run npm test', detail: 'npm test' }))];
  assert.equal(askText(openCard(messages), messages, 'Needs you · Run npm test'), 'Run npm test');
});

test('a card answered in the live conversation is not open', () => {
  const messages = [msg(card('a'))];
  assert.equal(openCard(messages, [msg(card('a', { resolved: 'yes' }))]), undefined);
});

test('falls back to a plain question, then the row note without its prefix', () => {
  assert.equal(askText(undefined, [msg(undefined, { text: 'Which repo?', choices: [] })], 'Needs you · X'), 'Which repo?');
  assert.equal(askText(undefined, undefined, 'Needs you · Plan ready'), 'Plan ready');
  assert.equal(askText(undefined, undefined, ''), '');
});

test('an excerpt is one short line', () => {
  assert.equal(excerpt('  two\n\nlines  '), 'two lines');
  const long = excerpt('a'.repeat(300));
  assert.equal(long.length, 160);
  assert.ok(long.endsWith('…'));
});
