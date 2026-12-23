import assert from 'node:assert/strict';
import { test } from 'node:test';
import { showsImportOnboarding } from '../src/pages/overviewOnboarding.ts';

test('offers import in a workspace with no sessions', () => {
  assert.equal(showsImportOnboarding({ sessions: [], archived: { sessions: [] } }), true);
});

test('hides import when the workspace has a session locally or on another computer', () => {
  const local = { id: 'local-session' };
  const remote = { id: 'remote-session', runsOn: 'other-computer' };
  assert.equal(showsImportOnboarding({ sessions: [local], archived: { sessions: [] } }), false);
  assert.equal(showsImportOnboarding({ sessions: [remote], archived: { sessions: [] } }), false);
});

test('hides import when the workspace has only archived sessions', () => {
  assert.equal(showsImportOnboarding({ sessions: [], archived: { sessions: [{ id: 'archived-session' }] } }), false);
});

test('sample sessions leave first-run import available until someone continues one', () => {
  const sample = { purpose: 'onboarding' };
  assert.equal(showsImportOnboarding({ sessions: [sample], archived: { sessions: [sample] } }), true);
  assert.equal(showsImportOnboarding({ sessions: [{ purpose: 'onboarding-live' }], archived: { sessions: [] } }), false);
});
