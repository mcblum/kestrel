// The stages a workflow may now have beside sessions, commands and gates (Factories design, section 15, "Request actions
// in any workflow" and "A workflow stage"): a request action is drawn as the pull request step it is, by the one label;
// a workflow stage with its own icon, what it does, and its target's name as a link to that workflow's page; a run's
// page links to the run that started it and the runs it started.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { actionLabel } from '@kestrel/server/request-actions';

const src = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');

test('a request action is named as its pull request step, on its row and its page', () => {
  assert.equal(actionLabel('open-request'), 'Open PR');
  assert.equal(actionLabel('watch-ci'), 'Watch CI with Autopilot');
  assert.equal(actionLabel('propose-ticket-move'), 'Move ticket');
  assert.match(src('factories/workflowPageData.ts'), /Pull request step: \$\{actionLabel\(does\.action\)\}/);
  assert.match(src('factories/StagePage.tsx'), /actionLabel\(stage\.does\.action\)/);
});

test('a workflow stage has its own icon, says whether it waits, and links to its target', () => {
  assert.match(src('factories/FlowAtoms.tsx'), /icon === 'workflow' \? Workflow/);
  assert.match(src('factories/workflowPageData.ts'), /does\.waits \? 'Runs' : 'Hands over to'/);
  const flow = src('factories/FlowTab.tsx');
  assert.match(flow, /'workflow' in stage.does.*workflow: target/);
  assert.match(flow, /<To view=\{view\}>\{name\}<\/To>/);
});

test('a run links to the run that started it and the runs it started', () => {
  const floor = src('factories/RunFloor.tsx');
  assert.match(floor, /w\.input\.chain && w\.input\.chain\.run !== askedBy && !isSessionOrigin\(w\.input\.chain\.run\) && <RunLink id=\{w\.input\.chain\.run\}/);
  assert.match(floor, /startedRuns\(w\)\.map/);
});

test('a request stage asks another factory: its own icon, whether it waits, and a link to that factory', () => {
  assert.match(src('factories/FlowAtoms.tsx'), /icon === 'request' \? Factory/);
  assert.match(src('factories/workflowPageData.ts'), /does\.waits \? 'Asks and waits on' : 'Asks'/);
  assert.match(src('factories/FlowTab.tsx'), /factory: target/);
});

test('a run links to the run that asked for it and to the factories and runs it asked', () => {
  const floor = src('factories/RunFloor.tsx');
  assert.match(floor, /askedBy && <RunLink id=\{askedBy\}/);
  assert.match(floor, /sentRequests\(w\)\.map\(\(r\) => <AskedLink/);
});
