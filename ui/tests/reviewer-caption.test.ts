import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reviewerCaption, reviewerName } from '../src/components/reviewerCaption.ts';

const list = (...models: { id: string; label: string; former?: true }[]) => ({ models, fromSdk: true });
const byAgent = { claude: list({ id: 'opus', label: 'Opus 5.6' }), codex: list({ id: 'gpt-6.2', label: 'GPT-6.2' }, { id: 'gpt-5', label: 'GPT-5', former: true }), opencode: list() };
const nothingKnown = { claude: list(), codex: list(), opencode: list() };

test('a round that says its reviewer in parts reads the same on a computer that knows none of the models', () => {
  const round = { reviewer: 'Critic (Codex · GPT-7 · High)', reviewedBy: { agent: 'codex' as const, model: 'GPT-7' } };
  for (const known of [byAgent, nothingKnown]) {
    assert.equal(reviewerCaption(round, known), 'Codex GPT-7');
    assert.equal(reviewerName(round, known), 'Critic (Codex · GPT-7 · High)');
  }
});

test('an effort is never read as the model when the name was not known', () => {
  const round = { reviewer: 'Critic (Codex · High)', reviewedBy: { agent: 'codex' as const } };
  assert.equal(reviewerCaption(round, byAgent), 'Codex');
  assert.equal(reviewerName(round, byAgent), 'Critic (Codex · High)');
});

test('a round from before holds an id: named where it is known, else left out, in both wordings', () => {
  const words = (reviewer: string) => [reviewerCaption({ reviewer }, byAgent), reviewerName({ reviewer }, byAgent)];
  assert.deepEqual(words('Critic (Codex · gpt-6.2)'), ['Codex GPT-6.2', 'Critic (Codex · GPT-6.2)']);
  assert.deepEqual(words('Critic (Codex · gpt-5 · High · Fast)'), ['Codex GPT-5', 'Critic (Codex · GPT-5 · High · Fast)']);
  assert.deepEqual(words('Deep (old) (Claude · opus)'), ['Claude Opus 5.6', 'Deep (old) (Claude · Opus 5.6)']);
  assert.deepEqual(words('Critic (Codex · o9-gone · High)'), ['Codex', 'Critic (Codex · High)']);
  assert.deepEqual(words('Quick (Claude · Default model)'), ['Claude Default model', 'Quick (Claude · Default model)']);
  assert.deepEqual(words('Claude'), ['Claude', 'Claude']);
});
