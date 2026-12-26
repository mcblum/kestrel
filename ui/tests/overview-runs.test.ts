// The rows of the overviews' one runs table (factories/overviewRuns.ts): what is listed, in which order and view.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Run } from '@kestrel/agent-contract/workflows';
import { PR_WORKFLOW_ID } from '@kestrel/agent-contract/reviews';
import { workflowSeenKey } from '@kestrel/agent-contract/sidebar';
import { runSeenRef } from '@kestrel/factories';
import { inOverviewView, overviewRuns } from '../src/factories/overviewRuns.ts';

const NOW = 10_000;
const run = (id: string, over: object = {}, workflow = 'checks'): Run => ({
  id, lead: `lead-${id}`, state: 'ended', endedAs: 'done', endedAt: 100, updatedAt: 100, at: null, history: [], data: {},
  workflow: { id: workflow, version: 1, name: workflow }, def: { stages: { s: { name: 'S', does: { role: 'build' } } } }, ...over,
}) as unknown as Run;
const failed = (id: string, endedAt: number, workflow?: string): Run => run(id, { endedAs: 'failed', endedAt }, workflow);
const running = run('go', { state: 'running', at: 's', endedAs: undefined, endedAt: undefined, updatedAt: 5_000 });
const ids = (rows: ReturnType<typeof overviewRuns>): string[] => rows.map((row) => row.run.id);

test('failures come first, then what runs, then what completed, each newest first', () => {
  const rows = overviewRuns([run('done', { endedAt: 9_000 }), failed('old', 200), running, failed('late', 300)], NOW, {});
  assert.deepEqual(ids(rows), ['late', 'old', 'go', 'done']);
  assert.deepEqual(ids(rows.filter((row) => inOverviewView(row, 'Failed'))), ['late', 'old']);
  assert.deepEqual(ids(rows.filter((row) => inOverviewView(row, 'Running'))), ['go']);
  assert.deepEqual(ids(rows.filter((row) => inOverviewView(row, 'All'))), ids(rows));
});

test('acknowledging a failure leaves its row where it is', () => {
  const late = failed('late', 300);
  const runs = [failed('old', 200), late, running];
  const [before, after] = [overviewRuns(runs, NOW, {}), overviewRuns(runs, NOW, { [workflowSeenKey(runSeenRef(late)!)]: 300 })];
  assert.deepEqual(ids(after), ids(before));
  assert.deepEqual([before[0]!.isNew, after[0]!.isNew, after[1]!.isNew], [true, false, true]);
});

test("only The Nest's page lists the pull request workflow's ended runs", () => {
  const runs = [run('merged', {}, PR_WORKFLOW_ID), failed('broken', 200, PR_WORKFLOW_ID)];
  assert.deepEqual(ids(overviewRuns(runs, NOW, {})), []);
  assert.deepEqual(ids(overviewRuns(runs, NOW, {}, true)), ['broken', 'merged']);
});
