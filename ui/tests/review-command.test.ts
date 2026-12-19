import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatMessage } from '@kestrel/agent-contract/model';
import { commandRunning } from '../src/reviewCommand.ts';

const agent = (fields: Partial<ChatMessage>): ChatMessage => ({ author: 'agent', time: '10:00', text: '', ...fields });
const step = (text: string, status?: 'running' | 'done') => ({ icon: 'terminal' as const, text, status });

test('the command running now is shown', () => {
  assert.equal(commandRunning([agent({ activity: [step('git diff main...HEAD', 'running')] })]), 'git diff main...HEAD');
});

test('a finished command leaves the region saying none is running', () => {
  assert.equal(commandRunning([agent({ activity: [step('git diff main...HEAD', 'done')] })]), null);
  assert.equal(commandRunning([agent({ text: 'Reading the change.' })]), null);
  assert.equal(commandRunning([]), null);
});

test('a step with no status counts as running only while its message streams', () => {
  assert.equal(commandRunning([agent({ streaming: true, activity: [step('pnpm test')] })]), 'pnpm test');
  assert.equal(commandRunning([agent({ activity: [step('pnpm test')] })]), null);
});

test('with no conversation known nothing can be said', () => {
  assert.equal(commandRunning(undefined), undefined);
});
