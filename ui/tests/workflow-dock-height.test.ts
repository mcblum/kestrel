// The pull request workflow card keeps the tallest height it has shown, so it does not jump as steps change; Start
// on a plan is the one change that lets it shrink to the tallest content left (Matt, 2026-12-17).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DockWorkflow } from '@kestrel/agent-contract/shared/pr-workflow';
import { awaitingRefs, startedSince } from '../src/workflowDock.ts';

const entry = (ref: string, awaitingStart: boolean): DockWorkflow => ({ ref, sessionId: 's', sessionTitle: 'S', progress: { awaitingStart } } as unknown as DockWorkflow);

test('the workflows waiting for Start are one key', () => {
  assert.equal(awaitingRefs([entry('a', true), entry('b', false), entry('c', true)]), 'a\nc');
  assert.equal(awaitingRefs([entry('a', false)]), '');
});

test('the card may shrink once a workflow that waited for Start no longer does', () => {
  assert.equal(startedSince('a', ''), true, 'the only plan was started');
  assert.equal(startedSince('a\nb', 'b'), true, 'one of several plans was started');
  assert.equal(startedSince('a', 'a\nb'), false, 'a new plan arrived: nothing started');
  assert.equal(startedSince('', 'a'), false);
  assert.equal(startedSince('a', 'a'), false);
});
