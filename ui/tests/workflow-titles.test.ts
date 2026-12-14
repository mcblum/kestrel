import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listTitles } from '../src/workflowTitles.ts';

test('a ticket key every request shares is left off each row', () => {
  assert.deepEqual(listTitles(['LH-142729: Record every deployment', 'LH-142729: Deprecate the logs']),
    ['Record every deployment', 'Deprecate the logs']);
});

test('titles stay whole when the shared part does not end at a break', () => {
  const titles = ['Report per service', 'Report per component'];
  assert.deepEqual(listTitles(titles), titles);
});

test('titles stay whole when what is left would be the same or say nothing', () => {
  assert.deepEqual(listTitles(['LH-1: Fix it', 'LH-1: Fix it']), ['LH-1: Fix it', 'LH-1: Fix it']);
  assert.deepEqual(listTitles(['LH-1: 2', 'LH-1: 3']), ['LH-1: 2', 'LH-1: 3']);
});

test('a prefix only some titles have changes nothing', () => {
  const titles = ['LH-1: Record', 'LH-2: Deprecate'];
  assert.deepEqual(listTitles(titles), titles);
});

test('one title is never shortened', () => {
  assert.deepEqual(listTitles(['LH-1: Record']), ['LH-1: Record']);
});
