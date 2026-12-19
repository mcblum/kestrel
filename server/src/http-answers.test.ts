// A question card's answers are keyed by the agent's own question, however long it wrote it.
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { answersOf } from './http.ts';
import { QUESTION_MAX } from '@kestrel/agent-contract/shared/answers';
import { CONNECT_OPS } from '@kestrel/agent-contract/shared/connect-ops';

test('an answer to a long question is accepted', () => {
  const question = `How should I reproduce it?\n${'Pros and cons. '.repeat(120)}`;
  assert.ok(question.length > 500);
  assert.deepEqual(answersOf({ [question]: 'Run without Docker (recommended)' }), { [question]: 'Run without Docker (recommended)' });
});

test('a question past the bound is refused with the bound named', () => {
  assert.throws(() => answersOf({ ['q'.repeat(QUESTION_MAX + 1)]: 'yes' }), new RegExp(`longer than ${QUESTION_MAX} characters`));
});

test('a phone answers the same long question', () => {
  const question = 'Which way? '.repeat(100);
  const checked = CONNECT_OPS['session.answer'].check({ sessionId: 's1', requestId: 'r1', answers: { [question]: 'Wait for Docker' } });
  assert.equal(checked.ok, true);
});
