import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NOBODY, ROLE_ROWS, rowList } from '@kestrel/agent-contract';
import { applyPlan, readPlan } from '../src/onboarding/roles.ts';

const build = { codex: 'x', claude: 'y' };
const review = { claude: 'z', codex: 'x' };
const proposed = { orchestrate: build, design: review, build, review };
const catalog = { claude: ['y', 'z'], codex: ['x'] };

test('each role uses one model per provider in suggested order, preserving existing settings and reusing presets', () => {
  const plan = readPlan(JSON.stringify(proposed))!;
  const stored = { ...NOBODY, instruction: 'Keep this', reviewAuto: false };
  const next = applyPlan(stored, plan, catalog);
  assert.equal(next.presets.length, 3);
  assert.equal(next.instruction, 'Keep this');
  assert.equal(next.reviewAuto, false);
  for (const role of ROLE_ROWS) {
    const chosen = rowList(next, role).map(id => next.presets.find(p => p.id === id)!);
    assert.deepEqual(chosen.map(p => [p.agent, p.model]), Object.entries(proposed[role]));
  }
  assert.deepEqual(applyPlan(next, plan, catalog), next);
  assert.equal(stored.presets.length, 0);
});

test('invalid, incomplete, stale and unrecognized proposals cannot change settings', () => {
  assert.equal(readPlan('{'), null);
  assert.equal(readPlan('{}'), null);
  assert.equal(readPlan(JSON.stringify({ ...proposed, review: { unknown: 'x' } })), null);
  for (const design of [{ codex: 'x' }, { ...build, claude: 'invented' }]) {
    const plan = readPlan(JSON.stringify({ ...proposed, design }))!;
    assert.throws(() => applyPlan(NOBODY, plan, catalog), /connected providers/);
  }
  assert.throws(() => applyPlan(NOBODY, readPlan(JSON.stringify(proposed))!, { codex: ['x'] }), /connected providers/);
});

test('one connected provider can use different models for building and reviewing', () => {
  const plan = readPlan(JSON.stringify({ orchestrate: { claude: 'y' }, design: { claude: 'y' }, build: { claude: 'y' }, review: { claude: 'z' } }))!;
  const next = applyPlan(NOBODY, plan, { claude: ['y', 'z'] });
  assert.notEqual(next.roles.build, next.roles.review);
});
