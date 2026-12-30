// A workflow's own page (`#/factories/w/<id>`): its routes, the picture from the one layout, a run's history, the
// controls on the runner's routes, a gate answered with its card's choices, what asks first, and what is remembered.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseViewPath, selectsRow, viewPath } from '@kestrel/navigation';
import { parseWorkflow } from '@kestrel/agent-contract/workflows';
import { workflowStep, newRun, type Run, type RunEvent } from '@kestrel/agent-contract/workflows';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { historyOf, waitedText } from '../src/factories/runHistory.ts';
import { endedInFailure, stageSessions, traceOf } from '../src/factories/runTrace.ts';
import { runMatches, runReference, runSpan, updatedText } from '../src/factories/runWords.ts';

const dir = new URL('../src/factories/', import.meta.url);
const source = (file: string) => readFileSync(new URL(file, dir), 'utf8');

test("a workflow's page, a stage and a run survive tab and history round trips and select the Factories row", () => {
  for (const path of ['#/factories/w/f1', '#/factories/w/f1/definition', '#/factories/w/f1/stages/try-it', '#/factories/w/f1/runs/w%201']) {
    const view = parseViewPath(path);
    assert.equal(view.kind, 'factories');
    assert.equal(viewPath(view), path);
    assert.equal(selectsRow(view, { kind: 'factories' }), true);
  }
});

test('a path from before the rename (a factory, a workflow of it) still opens the same page in the new words', () => {
  assert.equal(viewPath(parseViewPath('#/factories/f/f1')), '#/factories/w/f1');
  assert.equal(viewPath(parseViewPath('#/factories/f/f1/workflows/w%201')), '#/factories/w/f1/runs/w%201');
});

test('the workflow is opened from its factory\'s list and from a run\'s page', () => {
  assert.match(source('FactoriesRoute.tsx'), /view\.workflow\) return <WorkflowPage/);
  assert.match(source('FactoryPages.tsx'), /kind: 'factories', workflow: /);
  assert.match(source('RunFloor.tsx'), /<To view=\{\{ kind: 'factories', workflow: workflow\.id \}\}>Workflow ↗<\/To>/);
});

test('the proposal picture comes from the one layout, held per definition, and the workflow has a linear stage list', () => {
  assert.match(source('workflowPageData.ts'), /workflowPicture\(def\)/);
  assert.doesNotMatch(source('FlowTab.tsx'), /pictureOf|FlowRail|flowPages/);
  assert.match(source('ProposalFlow.tsx'), /pictureOf\(parsed\.workflow\)/);
  assert.match(readFileSync(new URL('../src/components/FactoryCards.tsx', import.meta.url), 'utf8'), /<ProposalFlow text=\{p\.text\}/);
  assert.equal(existsSync(new URL('../factory-flow.html', import.meta.url)), false);
  assert.equal(existsSync(new URL('../src/preview/factory-flow/main.jsx', import.meta.url)), false);
});

test('the controls are the runner\'s routes, for runs on any computer; a gate is answered with its card\'s choices; Stop asks first and a historical definition becomes a draft', () => {
  const data = source('workflowPageData.ts');
  assert.match(data, /\/api\/runs\/\$\{encodeURIComponent\(id\)\}\/\$\{what\}/);
  assert.match(data, /runPath\(id, 'answer'\)/);
  const page = source('RunFloor.tsx');
  // The gate is the drawn card (WorkflowAskCard.tsx), built from the run as its conversation's card is.
  assert.match(source('RunAsk.tsx'), /gatePayloadOf\(w, /);
  assert.match(source('RunAsk.tsx'), /answerGate\(/);
  assert.match(page, /if \(!confirming\) return setConfirming\(true\); setConfirming\(false\); void controlRun\(w\.id, 'stop', stopping \? \{ now: true \} : \{\}\)/);
  // The workflow's controls sit at the right of the run's title: Pause or Resume workflow and Stop workflow (asked
  // twice), from any computer. Retry and Skip are the stage's, in its split, never in this row.
  assert.match(page, /<StopButton run=\{w\} \/>/);
  assert.match(page, /Confirm stop/);
  assert.match(page, /'Stop workflow'/);
  assert.match(page, /\{!onCard && !isStopping\(w\) && \(w\.state === 'running' \|\| w\.state === 'waiting'\) && <button.*>Pause workflow</);
  assert.match(page, /\{!onCard && w\.state === 'paused' && <button.*>Resume workflow</);
  assert.doesNotMatch(page, /Retry stage|Skip stage/);
  assert.match(source('WorkflowPage.tsx'), /<PageHeader title=\{title\} line=\{line\} actions=\{<RunControls run=\{run\} \/>\} \/>/);
  assert.match(source('DefinitionTab.tsx'), /setDef\(def\)/);
  // Every control works on a run another computer holds (Matt, 2026-12-20): the route carries it there (`run.control`).
  const split = source('StageSplit.tsx');
  const ask = source('RunAsk.tsx');
  for (const text of [page, split, ask, source('WorkflowPage.tsx')]) {
    assert.doesNotMatch(text, /\bhere\b &&|if \(!here\)|RemoteAskCard|Open this run on|Answer on \{|Read only/);
  }
  assert.doesNotMatch(readFileSync(new URL('../src/components/WorkflowAskCard.tsx', import.meta.url), 'utf8'), /Open this run on/);
  // A stopped run offers Retry and Skip in its stage's split, wherever it is held.
  // Retry and Skip on the visit the run is at, and Retry stage on the visit whose failure ended it (isFailedEndVisit).
  assert.match(split, /visitActions\(run, current \|\| isFailedEndVisit\(run, events, at\), !isBuiltInWorkflow\(run\.workflow\.id\)\)/);
  assert.match(split, /controlRun\(run\.id, 'skip'\)\}>Skip stage/);
  assert.match(source('WorkflowPage.tsx'), /<ControlledOn machines=\{elsewhere\} \/>/);
  // The built-in pull request workflow: its runs are controlled from their card, and the workflow is not changed.
  assert.match(page, /const onCard = isBuiltInWorkflow\(w\.workflow\.id\)/);
  assert.match(page, /PR_CONTROL_REFUSAL/);
  assert.match(source('WorkflowPage.tsx'), /!workflow\.builtIn && <button.*>Ask an agent</);
  assert.match(source('WorkflowPage.tsx'), /BUILT_IN_REFUSAL/);
});

test('the Flow view shows successful command exits as routes to Finish', () => {
  assert.match(source('FlowTab.tsx'), /'command' in stage\.does && !!stage\.endSuccessfullyOn\?\.length && <div className="wf-route">\s*<span>Exit \{stage\.endSuccessfullyOn\.join\(', '\)\}<\/span>\s*<ArrowRight[^>]+>\s*<span>Finish<\/span>/);
});

test('run setup, active runs, tab, open stage and version are remembered per workflow', () => {
  const flow = source('FlowTab.tsx');
  for (const key of ['setup', 'runs']) assert.ok(flow.includes('`workflow.${workflow.id}.' + key + '`'));
  assert.ok(source('WorkflowPage.tsx').includes('`workflow.${workflow}.tab`'));
  assert.ok(source('WorkflowPage.tsx').includes('`workflow.${workflow.id}.stage`'));
  assert.ok(flow.includes('`workflow.${workflow.id}.expanded`'));
  for (const key of ['filter', 'search', 'back']) assert.ok(source('WorkflowRuns.tsx').includes('`${page}.runs.' + key + '`'));
  assert.match(source('DefinitionTab.tsx'), /useRemembered\(`factory\.\$\{workflow\.id\}\.version`/);
  assert.match(readFileSync(new URL('../src/components/WorkflowAskCard.tsx', import.meta.url), 'utf8'), /useCardMinimized\(minimizedKey\(gate\)\)/);
  // The stage flow is the run page itself: always shown, with no older history choice that could hide it for good.
  assert.doesNotMatch(source('RunFloor.tsx'), /run-history/);
  assert.match(source('RunFloor.tsx'), /\n    <StageFlow run=\{w\} selection=\{selection\} \/>/);
  assert.doesNotMatch(source('RunAsk.tsx') + source('StageSplit.tsx'), /history=\{/);
  assert.match(source('RunAsk.tsx'), /useRemembered\(`ask\.\$\{w\.id\}\.\$\{ask\.at\}`/);
});

test("a run's history counts each visit to a stage as its try and ends where it is now", () => {
  const parsed = parseWorkflow({
    name: 'Ship',
    stages: {
      build: { does: { role: 'build' }, prompt: 'Build.', retries: 1, to: [{ stage: 'review' }] },
      review: { does: { role: 'review' }, prompt: 'Review.', to: [{ stage: 'decide', when: 'Passed.' }, { stage: 'build', when: 'Fix.' }] },
      decide: { does: { gate: true }, prompt: 'Ship?', to: [{ stage: 'end', when: 'Yes.' }] },
    },
  }, { roles: BUILT_IN_ROLES, agents: [] });
  assert.ok(parsed.ok);
  const done = (stage: string, to: string, summary: string): RunEvent => ({ type: 'report', stage, report: { outcome: 'done', to, summary, evidence: [] } });
  let w: Run = newRun({ id: 'w', workflow: { id: 'f', version: 1, name: 'Ship' }, def: parsed.workflow, machine: 'm', lead: 'l', project: null, input: { kind: 'session', text: '', session: 'l' } }, 0);
  for (const e of [{ type: 'started' }, { type: 'session', stage: 'build', session: 'sb' }, done('build', 'review', 'Built.'), { type: 'session', stage: 'review', session: 'sr' }, done('review', 'build', 'Focus lost.'), done('build', 'review', 'Fixed.'), done('review', 'decide', 'Fine.')] as RunEvent[]) w = workflowStep(w, e, 1).run;
  assert.deepEqual(historyOf(w).map((h) => [h.stage, h.text, h.tries, h.session]), [
    ['build', 'Built.', 1, 'sb'],
    ['review', 'Focus lost.', 1, 'sr'],
    ['build', 'Fixed.', 2, 'sb'],
    ['review', 'Fine.', 2, 'sr'],
    ['decide', 'Waiting on you', 1, null],
  ]);
});

test('a run stopped by its stage\'s last try shows that try once, as Stopped', () => {
  const parsed = parseWorkflow({ name: 'Fix', stages: { build: { does: { role: 'build' }, prompt: 'Build.', retries: 0, to: [{ stage: 'end' }] } } }, { roles: BUILT_IN_ROLES, agents: [] });
  assert.ok(parsed.ok);
  let w: Run = newRun({ id: 'w', workflow: { id: 'f', version: 1, name: 'Fix' }, def: parsed.workflow, machine: 'm', lead: 'l', project: null, input: { kind: 'session', text: '', session: 'l' } }, 0);
  for (const e of [{ type: 'started' }, { type: 'session', stage: 'build', session: 'sb' }, { type: 'report', stage: 'build', report: { outcome: 'failed', to: null, summary: 'It broke.', evidence: [] } }] as RunEvent[]) w = workflowStep(w, e, 1).run;
  assert.equal(w.state, 'stopped');
  assert.deepEqual(historyOf(w).map((h) => [h.stage, h.text, h.tries]), [['build', 'Stopped', 1]]);
});

test('a run the user stopped while a stage ran shows the try it stopped, after the one before', () => {
  const parsed = parseWorkflow({ name: 'Fix', stages: { build: { does: { role: 'build' }, prompt: 'Build.', retries: 1, to: [{ stage: 'end' }] } } }, { roles: BUILT_IN_ROLES, agents: [] });
  assert.ok(parsed.ok);
  let w: Run = newRun({ id: 'w', workflow: { id: 'f', version: 1, name: 'Fix' }, def: parsed.workflow, machine: 'm', lead: 'l', project: null, input: { kind: 'session', text: '', session: 'l' } }, 0);
  const events: [RunEvent, number][] = [[{ type: 'started' }, 1], [{ type: 'session', stage: 'build', session: 'sb' }, 1], [{ type: 'report', stage: 'build', report: { outcome: 'failed', to: null, summary: 'It broke.', evidence: [] } }, 2], [{ type: 'stop', reason: 'Stopped by you.' }, 3]];
  for (const [e, t] of events) w = workflowStep(w, e, t).run;
  assert.equal(w.state, 'stopped');
  assert.deepEqual(historyOf(w).map((h) => [h.text, h.tries]), [['It broke.', 1], ['Stopped', 2]]);
});

test('an ask and its answer are part of the stage in the history: asked, answered after how long, and not a try', () => {
  const parsed = parseWorkflow({ name: 'Bugs', stages: { triage: { does: { role: 'build' }, prompt: 'Triage.', retries: 0, to: [{ stage: 'end' }] } } }, { roles: BUILT_IN_ROLES, agents: [] });
  assert.ok(parsed.ok);
  let w: Run = newRun({ id: 'w', workflow: { id: 'f', version: 1, name: 'Bugs' }, def: parsed.workflow, machine: 'm', lead: 'l', project: null, input: { kind: 'session', text: '', session: 'l' } }, 0);
  const MIN = 60_000;
  const events: [RunEvent, number][] = [
    [{ type: 'started' }, 0], [{ type: 'session', stage: 'triage', session: 'st' }, 0],
    [{ type: 'asking', stage: 'triage', line: 'Which browser?\nI could not tell.', kind: 'question' }, MIN],
    [{ type: 'replied', stage: 'triage' }, 13 * MIN],
  ];
  for (const [e, t] of events) w = workflowStep(w, e, t).run;
  assert.deepEqual(historyOf(w).map((h) => [h.text, h.tries, h.session]), [['Asked you: Which browser?', 1, 'st'], ['You answered after 12 min.', 1, 'st'], ['Running', 1, 'st']]);
  w = workflowStep(w, { type: 'asking', stage: 'triage', line: 'Is this the same as #12?', kind: 'question' }, 14 * MIN).run;
  assert.equal(historyOf(w).at(-1)?.text, 'Waiting on you');
  assert.equal(waitedText(30_000), 'within a minute');
  assert.equal(waitedText(3 * 60 * MIN), 'after 3 h');
});

test("a run's page draws its history oldest first: each visit's attempt, mark, report or that none was recorded, then where it is now", () => {
  const parsed = parseWorkflow({
    name: 'Ship',
    stages: {
      build: { name: 'Build', does: { role: 'build' }, prompt: 'Build.', retries: 1, to: [{ stage: 'review' }] },
      review: { name: 'Review', does: { role: 'review' }, prompt: 'Review.', to: [{ stage: 'end', when: 'Passed.' }, { stage: 'build', when: 'Fix.' }] },
    },
  }, { roles: BUILT_IN_ROLES, agents: [] });
  assert.ok(parsed.ok);
  let w: Run = newRun({ id: 'w', workflow: { id: 'f', version: 1, name: 'Ship' }, def: parsed.workflow, machine: 'm', lead: 'l', project: null, input: { kind: 'session', text: '', session: 'l' } }, 0);
  const events: [RunEvent, number][] = [
    [{ type: 'started' }, 0], [{ type: 'session', stage: 'build', session: 'sb' }, 0],
    [{ type: 'report', stage: 'build', report: { outcome: 'done', to: 'review', summary: 'Built.\nAll 12 tests pass.', evidence: [] } }, 1000],
    [{ type: 'session', stage: 'review', session: 'sr' }, 1000],
    [{ type: 'report', stage: 'review', report: { outcome: 'done', to: 'build', summary: '', evidence: [] } }, 2000],
  ];
  for (const [e, t] of events) w = workflowStep(w, e, t).run;
  assert.deepEqual(stageSessions(w), { lead: 'l', stage: 'sb', requester: null });
  assert.equal(stageSessions({ ...w, input: { kind: 'you', session: null, text: '', data: { fromRun: 'session:caller' } } }).requester, 'caller');
  const trace = traceOf(w);
  assert.deepEqual(trace.map((e) => [e.title, e.attempt, e.tone, e.live, e.at]), [
    ['Build', 1, 'done', false, 1000],
    ['Review', 1, 'done', false, 2000],
    ['Build', 2, 'live', true, 2000],
  ]);
  assert.equal(trace[0]!.line, 'Built.');
  const finished = traceOf({ ...w, state: 'ended', at: null, history: w.history.slice(0, 1) });
  assert.equal(finished[0]!.line, 'Done');
  assert.equal(finished[0]!.report, trace[0]!.report);
  assert.equal(trace[0]!.report, 'Built.\nAll 12 tests pass.');
  assert.equal(trace[0]!.next, 'Review');
  // A visit that reported nothing says so; it never borrows words.
  assert.equal(trace[1]!.report, null);
  assert.equal(trace[1]!.next, 'Build');
  assert.equal(endedInFailure(w), false);
  // Its last retry fails too: the run stops there, and the page says it failed.
  for (const t of [3000, 4000]) w = workflowStep(w, { type: 'report', stage: 'build', report: { outcome: 'failed', to: null, summary: 'It broke.', evidence: [] } }, t).run;
  assert.equal(w.state, 'stopped');
  assert.equal(endedInFailure(w), true);
  assert.deepEqual(traceOf(w).map((e) => [e.title, e.tone, e.live]).at(-1), ['Build', 'failed', false]);
});

test("a workflow's Runs tab finds a run by title, project or request number, and words its times", () => {
  assert.equal(runMatches('', ['anything']), true);
  assert.equal(runMatches('sidebar 482', ['Sidebar row marks', 'Kestrel', '!482']), true);
  assert.equal(runMatches('kestrel ios', ['Sidebar row marks', 'Kestrel', '!482']), false);
  assert.equal(runReference({ data: { request: { number: 482, host: 'gitlab' } } }), '!482');
  assert.equal(runReference({ data: { number: 12 } }), '#12');
  assert.equal(runReference({ data: {} }), '');
  const day = new Date(2026, 11, 14, 14, 2).getTime();
  const later = new Date(2026, 11, 14, 14, 14).getTime();
  const nextDay = new Date(2026, 11, 15, 9, 0).getTime();
  assert.match(runSpan({ state: 'ended', startedAt: day, updatedAt: later }), / – /);
  assert.match(runSpan({ state: 'running', startedAt: day, updatedAt: later }), / · Updated /);
  // Across days the end says its date.
  assert.equal(runSpan({ state: 'ended', startedAt: day, updatedAt: nextDay }).split('–')[1]!.includes(','), true);
  assert.equal(updatedText(later, later + 60_000).includes(','), false);
  assert.equal(updatedText(day, nextDay).includes(','), true);
});

test('a failed command keeps its output out of the history heading and formats complete JSON only', () => {
  const parsed = parseWorkflow({
    name: 'Compatibility',
    stages: { check: { name: 'Check', retries: 0, does: { command: 'check' }, to: [{ stage: 'end' }] } },
  }, { roles: BUILT_IN_ROLES, agents: [] });
  assert.ok(parsed.ok);
  const run = newRun({ id: 'r', workflow: { id: 'w', version: 1, name: 'Compatibility' }, def: parsed.workflow,
    machine: 'm', lead: 'l', project: null, input: { kind: 'session', text: '', session: 'l' } }, 0);
  const started = workflowStep(run, { type: 'started' }, 1).run;
  const exit = (code: number, output: string) =>
    traceOf(workflowStep(started, { type: 'exit', stage: 'check', code, output }, 2).run)[0]!;
  const failure = exit(1, '{"tests":{"failed":2}}');
  assert.equal(failure.line, 'Command output');
  assert.deepEqual(failure.command, { code: '1', output: JSON.stringify({ tests: { failed: 2 } }, null, 2) });
  for (const text of ['plain\noutput', 'tail of log"}]', '{"clipped":…', '']) {
    assert.equal(exit(1, text).command?.output, text);
  }
  assert.equal(exit(0, 'OK').line, 'Command output · Exit code 0');
});

test('a run report reads a command by its own report file, else by whether it passed, never by its output', async () => {
  const { stepReportText } = await import('../src/factories/runTrace.ts');
  const { runStatus } = await import('../src/factories/floorModel.ts');
  const parsed = parseWorkflow({
    name: 'Compatibility',
    stages: {
      check: { name: 'Check', retries: 0, endSuccessfullyOn: [10], does: { command: 'check' }, to: [{ stage: 'end', when: 'Passed', on: 'pass' }, { stage: 'investigate', when: 'Failed', on: 'fail' }] },
      investigate: { does: { role: 'build' }, prompt: 'Look.', retries: 0, to: [{ stage: 'end' }] },
    },
  }, { roles: BUILT_IN_ROLES, agents: [] });
  assert.ok(parsed.ok);
  const run = newRun({ id: 'r', workflow: { id: 'w', version: 1, name: 'Compatibility' }, def: parsed.workflow,
    machine: 'm', lead: 'l', project: null, input: { kind: 'session', text: '', session: 'l' } }, 0);
  const started = workflowStep(run, { type: 'started' }, 1).run;
  const exited = (code: number, report?: string) => workflowStep(started, { type: 'exit', stage: 'check', code, output: 's, and the choices"}]},"ui":{"total":496}}', ...(report ? { report } : {}) }, 2).run;
  const passed = exited(0);
  assert.equal(stepReportText(passed, passed.history.at(-1)!), 'Command passed (exit 0).');
  const idle = exited(10);
  assert.equal(runStatus(idle), 'Finished');
  assert.equal(stepReportText(idle, idle.history.at(-1)!), 'Command passed (exit 10).');
  assert.equal(traceOf(idle)[0]!.headline, 'Command passed');
  const failed = exited(3);
  assert.equal(stepReportText(failed, failed.history.at(-1)!), 'Command failed (exit 3).');
  const written = exited(0, 'All 8 versions passed\nDeferred: 9');
  assert.equal(stepReportText(written, written.history.at(-1)!), 'All 8 versions passed\nDeferred: 9');
  assert.equal(traceOf(written)[0]!.line, 'All 8 versions passed');
  assert.equal(runStatus(passed), 'Finished');
  // The check failed and the investigation reached the end: the run did not pass.
  const investigating = workflowStep(failed, { type: 'report', stage: 'investigate', report: { outcome: 'done', to: 'end', summary: 'Codex regressed.', evidence: [] } } as RunEvent, 3).run;
  assert.equal(investigating.state, 'ended');
  assert.equal(runStatus(investigating), 'Failed');
});

test('a stopped run is never counted as active on the stage flow', async () => {
  const { openRunsLabel } = await import('@kestrel/factories');
  assert.equal(openRunsLabel({ open: 3, stopped: 3 }), '3 stopped');
  assert.equal(openRunsLabel({ open: 3, stopped: 1 }), '2 active · 1 stopped');
  assert.equal(openRunsLabel({ open: 2, stopped: 0 }), '2 active');
});

test('command output is laid out without changing a value the command printed', async () => {
  const { indentJson } = await import('../src/factories/indentJson.ts');
  const text = '{"id":9007199254740993,"big":1e999,"s":"a, \\"b\\": {x}","none":[],"list":[1,{"k":null}]}';
  const out = indentJson(text);
  assert.ok(out.includes('"id": 9007199254740993'));
  assert.ok(out.includes('"big": 1e999'));
  assert.ok(out.includes('"s": "a, \\"b\\": {x}"'));
  assert.ok(out.includes('"none": []'));
  assert.equal(out.replace(/\s+/g, ''), text.replace(/\s+/g, ''));
  assert.equal(indentJson('{"a":[1,2]}'), '{\n  "a": [\n    1,\n    2\n  ]\n}');
});

test('a command report keeps the output’s own leading whitespace: only the engine’s one separator space is taken', () => {
  const trace = readFileSync(new URL('../src/factories/runTrace.ts', import.meta.url), 'utf8');
  const pattern = /const exit = (\/.+\/)\.exec\(summary\)/.exec(trace)?.[1];
  assert.ok(pattern);
  const exit = new RegExp(pattern.slice(1, -1));
  const summary = 'Exit 1. \n\n    indented line\n  next';
  assert.equal(summary.slice(exit.exec(summary)![0].length), '\n\n    indented line\n  next');
  assert.equal('Exit 0.'.slice(exit.exec('Exit 0.')![0].length), '');
});

test("each visit of a run carries one line for its card: the headline it reported, else a clipped first sentence", () => {
  const parsed = parseWorkflow({
    name: 'Ship',
    stages: {
      build: { name: 'Build', does: { role: 'build' }, prompt: 'Build.', to: [{ stage: 'check' }] },
      check: { name: 'Check', does: { command: 'pnpm test' }, to: [{ stage: 'end' }] },
    },
  }, { roles: BUILT_IN_ROLES, agents: [] });
  assert.ok(parsed.ok);
  let w: Run = newRun({ id: 'w', workflow: { id: 'f', version: 1, name: 'Ship' }, def: parsed.workflow, machine: 'm', lead: 'l', project: null, input: { kind: 'session', text: 'Ship it.', session: 'l' } }, 0);
  for (const e of [{ type: 'started' }, { type: 'session', stage: 'build', session: 'sb' },
    { type: 'report', stage: 'build', report: { outcome: 'done', to: 'check', headline: 'Runner 11 found on VM 144', summary: 'I looked.\nIt is there.', evidence: [] } }] as RunEvent[]) w = workflowStep(w, e, 1000).run;
  const reported = traceOf(w);
  assert.deepEqual(reported.map((e) => [e.stage, e.headline, e.step, e.live]), [['build', 'Runner 11 found on VM 144', 'done', false], ['check', '', null, true]]);
  // An older run's visit, with no headline: its first sentence.
  const older = { ...w, history: w.history.map((h) => ({ ...h, headline: undefined, summary: 'Runner 11 is on VM 144. It has 8 GiB of memory.' })) };
  assert.equal(traceOf(older)[0]!.headline, 'Runner 11 is on VM 144');
  // A command without words of its own says how it exited; its own report file's first sentence otherwise.
  const ran = workflowStep(w, { type: 'exit', stage: 'check', code: 3, output: 'boom' }, 2000).run;
  assert.equal(traceOf(ran).find((e) => e.stage === 'check')!.headline, 'Command failed (exit 3)');
  const wrote = workflowStep(w, { type: 'exit', stage: 'check', code: 0, output: 'ok', report: 'All 8 suites passed. Deferred: 9' }, 2000).run;
  const check = traceOf(wrote).find((e) => e.stage === 'check')!;
  assert.equal(check.headline, 'All 8 suites passed');
  assert.equal(check.report, 'All 8 suites passed. Deferred: 9');
});

test('a run that failed is named by the stage that failed; one that succeeded past a failure says so with a warning sign', async () => {
  const { failedOnTheWay, runStage, runStatus } = await import('../src/factories/floorModel.ts');
  const stages = (as?: string) => ({
    review: { name: 'Independent review', retries: 0, does: { command: 'a' }, to: [{ stage: 'deploy', when: 'Clear', on: 'pass' }, { stage: 'deploy', when: 'Fixed', on: 'fail' }] },
    deploy: { name: 'Watch the deployment', retries: 0, does: { command: 'b' }, to: [{ stage: 'end', when: 'Done', on: 'pass', ...(as ? { as } : {}) }] },
  });
  const play = (as?: string, review = 1) => {
    const parsed = parseWorkflow({ name: 'Fix', stages: stages(as) }, { roles: BUILT_IN_ROLES, agents: [] });
    assert.ok(parsed.ok);
    let run = newRun({ id: 'r', workflow: { id: 'w', version: 1, name: 'Fix' }, def: parsed.workflow, machine: 'm', lead: 'l', project: null, input: { kind: 'session', text: '', session: 'l' } }, 0);
    for (const [i, e] of ([{ type: 'started' }, { type: 'exit', stage: 'review', code: review, output: '' }, { type: 'exit', stage: 'deploy', code: 0, output: '' }] as RunEvent[]).entries()) run = workflowStep(run, e, i + 1).run;
    return run;
  };
  const failed = play();
  assert.equal(runStatus(failed), 'Failed');
  assert.equal(runStage(failed), 'Independent review');
  assert.equal(failedOnTheWay(failed), null);
  const well = play('done');
  assert.equal(runStatus(well), 'Finished');
  assert.equal(runStage(well), 'Watch the deployment');
  assert.equal(failedOnTheWay(well), '1 failed stage');
  assert.equal(failedOnTheWay(play('done', 0)), null);
});

test('a gate that rejects after a repaired review is the stage the run failed at, where Retry stage is', async () => {
  const { failedAtStage, runStage } = await import('../src/factories/floorModel.ts');
  const { failedEndStage } = await import('@kestrel/agent-contract/workflows');
  const parsed = parseWorkflow({ name: 'Ship', stages: {
    review: { name: 'Review', retries: 0, does: { command: 'a' }, to: [{ stage: 'recheck', when: 'Clear', on: 'pass' }, { stage: 'recheck', when: 'Fixed', on: 'fail' }] },
    recheck: { name: 'Review again', retries: 0, does: { command: 'b' }, to: [{ stage: 'gate', when: 'Clear', on: 'pass' }] },
    gate: { name: 'Release', does: { gate: true }, prompt: 'Ship it?', to: [{ stage: 'ship', when: 'Ship' }, { stage: 'end', when: 'Reject', as: 'failed' }] },
    ship: { name: 'Ship', does: { command: 'c' }, to: [{ stage: 'end' }] },
  } }, { roles: BUILT_IN_ROLES, agents: [] });
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.problem);
  let run = newRun({ id: 'r', workflow: { id: 'w', version: 1, name: 'Ship' }, def: parsed.workflow, machine: 'm', lead: 'l', project: null, input: { kind: 'session', text: '', session: 'l' } }, 0);
  for (const [i, e] of ([{ type: 'started' }, { type: 'exit', stage: 'review', code: 1, output: '' }, { type: 'exit', stage: 'recheck', code: 0, output: '' }, { type: 'answer', stage: 'gate', to: 'end' }] as RunEvent[]).entries()) run = workflowStep(run, e, i + 1).run;
  assert.equal(run.endedAs, 'failed');
  assert.equal(failedAtStage(run), 'gate');
  assert.equal(failedAtStage(run), failedEndStage(run));
  assert.equal(runStage(run), 'Release');
});

test("a run's page is the drawn status card and Stage flow: one action, the request folded in the card, a split per visit", () => {
  const floor = source('RunFloor.tsx');
  const card = source('RunStatusCard.tsx');
  const flow = source('StageFlow.tsx');
  const split = source('StageSplit.tsx');
  const model = source('stageSplitModel.ts');
  const ask = source('RunAsk.tsx');
  assert.match(floor, /<RunStatusCard run=\{w\}/);
  assert.match(floor, /<StageFlow run=\{w\} selection=\{selection\} \/>/);
  assert.equal(existsSync(new URL('RunTrace.tsx', dir)), false);
  assert.equal(existsSync(new URL('StageDialog.tsx', dir)), false);
  // The original request is folded inside the card, its fold remembered; its one action opens the stage's split.
  assert.match(card, /<details className="run-status-row run-status-request"/);
  assert.match(card, /useRemembered\(`run-request\.\$\{run\.id\}`/);
  assert.match(card, /onClick=\{\(\) => selection\.show\(opens\.key\)\}>\{action\}</);
  for (const words of ['View gate', 'View request', 'View stage']) assert.ok(card.includes(`'${words}'`));
  assert.doesNotMatch(card, /answerGate/);
  // The cards are the Overview canvas's, with its working trace on the card the run is on; the open card is remembered,
  // says it is expanded and names the split it controls.
  assert.match(flow, /className="canvas-card stage-card"/);
  assert.match(flow, /<span className="working-trace" aria-hidden \/>/);
  assert.match(flow, /import '\.\.\/pages\/session-canvas\.css'/);
  assert.match(flow, /useRemembered\(`run-stage-open\.\$\{run\.id\}`/);
  assert.match(flow, /aria-expanded=\{selected\} aria-controls=\{selected \? STAGE_SPLIT_ID : undefined\}/);
  assert.match(flow, /scrollIntoView\(\{ block: 'nearest' \}\)/);
  assert.match(flow, /focus\(\{ preventScroll: true \}\)/);
  // The split is the page's lower pane, sized by the shared DragDivider with its height remembered, under a page that
  // scrolls on its own.
  assert.match(source('WorkflowPage.tsx'), /lower=\{<StageSplit key=\{run\.id\} run=\{run\} selection=\{selection\} \/>\}/);
  assert.match(source('Floor.tsx'), /<main className="page split"><div className="page-upper">\{paper\}<\/div>\{lower\}<\/main>/);
  assert.match(split, /<DragDivider ref=\{marker\} orientation="horizontal" label="Resize stage details"/);
  assert.match(split, /useRemembered\(HEIGHT_KEY, ''\)/);
  assert.match(split, /onReset=\{\(\) => store\(''\)\}/);
  assert.match(split, /e\.key !== 'Escape'/);
  assert.match(split, /<div className="stage-split-steps" role="group" aria-label="Move between stages">/);
  assert.match(split, /<ChevronLeft aria-hidden \/><span>Previous<\/span>/);
  assert.match(split, /<span>Next<\/span><ChevronRight aria-hidden \/>/);
  assert.match(split, /onClick=\{selection\.close\}>Close<\/button>/);
  assert.match(split, /<SessionAccess reach=\{reach\}/);
  assert.doesNotMatch(split, /Read only/);
  // A command's report and its output are two records, drawn side by side and scrolling apart; the report is plain text.
  const css = source('stage-split.css');
  assert.match(split, /<div className="stage-split-command">\s*<div className="stage-split-words"[^>]*><p className="stage-split-text">\{e\.report\}<\/p><\/div>\s*<div className="stage-split-output"/);
  assert.doesNotMatch(split + css, /stage-split-lead/);
  assert.match(css, /\.stage-split-command \{[^}]*grid-template-columns:/);
  assert.match(css, /\.stage-split-words \{[^}]*overflow: auto/);
  // Retry and Skip on the visit the run is at now only, never Retry at a gate, nothing while paused; wherever it is held.
  assert.match(model, /if \(!current \|\| !controllable \|\| run\.closing \|\| run\.state === 'paused'/);
  // A gate is answered in its split (its own answers, or its card); a stage's permission request with the session's own
  // ApprovalDecision, the same card a Needs you row answers.
  assert.match(split, /simpleGateOf\(run\) \? <GateAnswers/);
  assert.match(split, /<StageRequest run=\{run\} session=\{run\.ask\.session\} \/>/);
  assert.match(ask, /<ApprovalDecision sessionId=\{session\} card=\{card\} \/>/);
  assert.match(ask, /answerGate\(run\.id, gate\.stage/);
  assert.match(floor, /!onCard && !atGate\(w\) && <div className="wa-region"><AskHere/);
});
