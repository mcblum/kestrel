import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setupNext } from '../src/onboarding/account-setup.ts';

test('the overview and three decisions advance without publishing permissions', () => {
  assert.equal(setupNext(0, ' ', {}, false), null);
  assert.deepEqual(setupNext(0, 'Personal', {}, false), { page: 1 });
  assert.equal(setupNext(1, 'Personal', {}, false), null);
  assert.deepEqual(setupNext(1, 'Personal', { syncSettings: false }, false), { page: 2 });
  assert.equal(setupNext(2, 'Personal', { syncSettings: false }, false), null);
  assert.deepEqual(setupNext(2, 'Personal', { allowJobs: true }, false), { page: 3 });
  assert.equal(setupNext(3, 'Personal', { allowJobs: true }, false), null);
  assert.deepEqual(setupNext(3, 'Personal', { adoptProjects: false }, false), { page: 4 });
});

test('review sends all three permissions together only after joining', () => {
  const choices = { syncSettings: false, allowJobs: true, adoptProjects: false };
  assert.equal(setupNext(4, 'Personal', choices, false), null);
  assert.equal(setupNext(4, 'Personal', { allowJobs: true }, true), null);
  assert.deepEqual(setupNext(4, 'Personal', choices, true), { permissions: choices });
  assert.equal(setupNext(6, 'Personal', choices, true), null);
});

test('Leave setup discards the local nickname and choices without calling the server', () => {
  const wizard = readFileSync(new URL('../src/onboarding/AccountSetupWizard.tsx', import.meta.url), 'utf8');
  assert.match(wizard, /const leave = \(\) => \{\s*setNickname\(null\);\s*setDraft\(\{\}\);\s*setPage\(5\);\s*\};/);
  assert.match(wizard, /onClick=\{leave\}>Leave setup/);
  assert.match(wizard, /step === 5.*<div className="account-setup-actions">/);
  assert.match(wizard, /setPage\(0\)\}>Return to overview/);
});
