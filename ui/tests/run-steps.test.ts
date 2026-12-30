// The steps after a stage on a run's screens: its status card, its Stage flow and split, its controls and its history,
// each drawn from a run the real engine walked there.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { asRun, newRun, parseWorkflow, runJson, stepUnderWay, workflowStep, type AfterResult, type Run, type RunEvent } from '@kestrel/agent-contract/workflows';
import { canStopRun, failedOnTheWay, finishedWords, listingControl, runShown, runStatus } from '../src/factories/floorModel.ts';
import { historyOf } from '../src/factories/runHistory.ts';
import { stepTone, traceOf } from '../src/factories/runTrace.ts';
import { isCurrentVisit, visitActions } from '../src/factories/stageSplitModel.ts';

const g = globalThis as Record<string, unknown>;
g.window ??= { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };
g.WebSocket ??= class { close() {} send() {} };
g.fetch = () => new Promise(() => {});
const vite = await createServer({
  configFile: false, esbuild: { jsx: 'automatic' }, root: fileURLToPath(new URL('..', import.meta.url)),
  server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true }, css: { postcss: { plugins: [] } },
});
after(() => vite.close());
const { RunStatusCard, failedStepVisit, standingWords } = await vite.ssrLoadModule('/src/factories/RunStatusCard.tsx');
const { StageFlow, flowEvents } = await vite.ssrLoadModule('/src/factories/StageFlow.tsx');
const { StageSplit } = await vite.ssrLoadModule('/src/factories/StageSplit.tsx');
const { RunControls } = await vite.ssrLoadModule('/src/factories/RunFloor.tsx');
const { RunHistoryList } = await vite.ssrLoadModule('/src/factories/RunHistoryList.tsx');
const { WorkflowRunRow } = await vite.ssrLoadModule('/src/factories/WorkflowRuns.tsx');
const { RunRow } = await vite.ssrLoadModule('/src/factories/Queue.tsx');
const { OverviewRow } = await vite.ssrLoadModule('/src/factories/OverviewRuns.tsx');
const { runResult, workflowWords } = await vite.ssrLoadModule('/src/factories/runReview.tsx');

const parsed = parseWorkflow({ name: 'Release the app', start: 'build', stages: {
  build: { name: 'Build the app', does: { command: './build' }, retries: 0, to: [{ stage: 'ship' }] },
  ship: { name: 'Deploy to production', does: { command: './deploy' }, retries: 0, to: [{ stage: 'end' }], after: [
    { action: 'notify', channel: '#releases', text: 'Live.', retries: 0 },
    { action: 'notify', channel: '#ops', text: 'Failed.', on: 'fail' },
    { action: 'store', collection: 'releases', id: '{{this.key}}', write: { ended: '{{this.endedAt}}' }, on: 'always', name: 'Record finish time' },
  ] },
} }, { roles: BUILT_IN_ROLES, agents: [] });
assert.ok(parsed.ok, parsed.ok ? '' : parsed.problem);
const go = (run: Run, event: RunEvent): Run => workflowStep(run, event, run.updatedAt + 60_000).run;
const exit = (stage: string, code = 0): RunEvent => ({ type: 'exit', stage, code, output: `${stage} output` });
const step = (run: Run, result: AfterResult): Run => {
  const at = stepUnderWay(run)!;
  return go(run, { type: 'step', stage: at.stage, attempt: at.attempt, step: at.id, try: at.try, result });
};
const deploying = go(go(newRun({ id: 'r', workflow: { id: 'w', version: 1, name: 'Release the app' }, def: parsed.workflow, machine: 'm', lead: 'l', project: null, input: { kind: 'session', text: 'Release 2.8.0', session: 'l' } }, 1_000), { type: 'started' }), exit('build'));
const deployed = go(deploying, exit('ship'));
const messageFailed = step(deployed, { outcome: 'failed', reason: '#releases timed out' });
const finished = step(messageFailed, { outcome: 'done', line: 'Wrote ended' });
const stopping = go(deploying, { type: 'stop', reason: 'Stopped by you.' });
const stopped = step(stopping, { outcome: 'done', line: 'Wrote ended' });

const html = (component: unknown, props: Record<string, unknown>): string => renderToStaticMarkup(createElement(component as never, props as never));
const text = (markup: string): string => markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const selection = (open = '') => ({ open, show() {}, close() {} });
const card = (run: Run): string => html(RunStatusCard, { run, last: flowEvents(run).at(-1), selection: selection() });
const split = (run: Run): string => html(StageSplit, { run, selection: selection(flowEvents(run).at(-1).key) });

test('a finished run with a failed step says so, warns in grey, and opens the visit it failed after', () => {
  assert.equal(finished.state, 'ended');
  assert.equal(failedOnTheWay(finished), '1 failed step');
  assert.equal(workflowWords(finished), 'Workflow finished · 1 failed step');
  assert.deepEqual(runResult(finished), { tone: 'warned', words: 'Finished · 1 failed step' });
  const shown = card(finished);
  assert.match(text(shown), /Finished · 1 failed step The step Notify #releases after Deploy to production failed\. View failed step/);
  assert.match(shown, /run-mark warned/);
  assert.equal(failedStepVisit(finished, flowEvents(finished)).stage, 'ship');
  // The visit keeps its own result: the work passed.
  const flow = html(StageFlow, { run: finished, selection: selection() });
  assert.match(text(flow), /Passed 1 failed step/);
  assert.match(flow, /data-failed="true"/);
  assert.match(text(split(finished)), /After Notify #releases · Failed · #releases timed out Notify #ops · Left out · the stage passed Record finish time · Wrote ended/);
});

test('every list of runs says it in the card\'s words, on the computer that ran it and on another, and a clean run reads as before', () => {
  const clean = step(step(deployed, { outcome: 'done', line: 'Sent' }), { outcome: 'done', line: 'Wrote ended' });
  // As another computer of the account reads it: the run's own JSON, read back.
  const elsewhere = asRun(JSON.parse(JSON.stringify(runJson({ ...finished, machine: 'another computer' }))))!;
  const row = (run: Run) => ({ run, kind: 'Completed', isNew: false, at: run.updatedAt });
  const none = { checked: false, toggle() {}, factoryName: null };
  const tr = (component: unknown, props: Record<string, unknown>) => renderToStaticMarkup(createElement('table', null, createElement('tbody', null, createElement(component as never, props as never))));
  const lists = (run: Run) => [
    tr(WorkflowRunRow, { run, title: 'Release 2.8.0', project: '', ...none, onOpen() {} }),
    tr(RunRow, { run, ...none }),
    tr(OverviewRow, { row: row(run), now: run.updatedAt, busy: false, acknowledge() {}, ...none }),
  ];
  for (const run of [finished, elsewhere]) {
    assert.match(text(card(run)), /^Finished · 1 failed step /);
    for (const list of lists(run)) {
      // Once in a row's text, and never beside a plain success.
      assert.equal(text(list).split('1 failed step').length - 1, 1);
      assert.match(text(list), /Finished · 1 failed step/);
      assert.doesNotMatch(text(list), /Succeeded|Completed/);
    }
  }
  assert.equal(finishedWords(clean), null);
  assert.deepEqual(runResult(clean), { tone: 'done', words: 'Succeeded' });
  const said = lists(clean).map(text);
  assert.match(said[0]!, /Succeeded Finished$/);
  assert.match(said[1]!, / Finished$/);
  assert.match(said[2]!, / Completed /);
  for (const words of said) assert.doesNotMatch(words, /failed/);
  // One that is stopping says so in all three, never Running.
  for (const list of [...lists(stopping).slice(0, 2), tr(OverviewRow, { row: { ...row(stopping), kind: 'Running' }, now: stopping.updatedAt, busy: false, acknowledge() {}, ...none })]) {
    assert.match(text(list), /Stopping/);
    assert.doesNotMatch(text(list), /Running/);
  }
});

test('a run stopped in the middle of its work reads Stopping, its stage Stopped, and offers only Stop now', () => {
  assert.equal(runStatus(stopping), 'Stopping');
  assert.equal(standingWords(stopping), 'Stopping');
  assert.match(text(card(stopping)), /Stopping · finishing its steps \(0 of 1 done\) Deploy to production · Record finish time View stage/);
  const flow = text(html(StageFlow, { run: stopping, selection: selection() }));
  assert.match(flow, /2 visits/);
  assert.match(flow, /Stopped Finishing steps/);
  assert.match(text(split(stopping)), /Notify #releases · Left out · the run was stopped Notify #ops · Left out · the run was stopped Record finish time · Under way/);
  assert.equal(text(html(RunControls, { run: stopping })), 'Stop now');
  assert.equal(listingControl(stopping), undefined);
  assert.ok(canStopRun(stopping) && runShown(stopping, 'Running') && !runShown(stopping, 'Stopped'));
  const events = flowEvents(stopping);
  assert.deepEqual(visitActions(stopping, isCurrentVisit(stopping, events, events.length - 1), true), { retry: false, skip: false, primaryRetry: false });
});

test('a stage whose steps are under way is one visit, and one still when the run was stopped after them', () => {
  assert.equal(runStatus(deployed), 'Running');
  assert.deepEqual(historyOf(deployed).map((h) => [h.stage, h.tries]), [['build', 1], ['ship', 1]]);
  assert.match(text(card(deployed)), /Running · finishing its steps \(0 of 2 done\) Deploy to production · Notify #releases/);
  assert.equal(text(html(RunControls, { run: deployed })), 'Pause workflow Stop workflow');
  assert.equal(stopped.state, 'stopped');
  assert.deepEqual(traceOf(stopped).map((e) => [e.stage, e.outcome, e.live]), [['build', 'Passed', false], ['ship', 'Stopped', false]]);
  assert.equal(stepTone('stopped'), 'quiet');
  // The visit keeps its key from its work through its steps to the end, so the split stays open on it.
  const keys = [deploying, stopping, stopped].map((run) => traceOf(run).at(-1)!.key);
  assert.equal(new Set(keys).size, 1);
  // Tried again, it is a new visit.
  assert.deepEqual(traceOf(go(stopped, { type: 'retry' })).map((e) => [e.stage, e.live, e.attempt]), [['build', false, 1], ['ship', false, 1], ['ship', true, 2]]);
});

test('the history lists each step under the visit it belongs to', () => {
  assert.match(text(html(RunHistoryList, { run: finished })), /Deploy to production .*Notify #releases · Failed · #releases timed out/);
});
