// A workflow's own page (`#/factories/w/<id>`): its routes, the picture from the one layout, a run's history, the
// controls on the runner's routes, a gate answered with its card's choices, what asks first, and what is remembered.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseViewPath, selectsRow, viewPath } from '@kestrel/server/routes';
import { parseWorkflow } from '@kestrel/server/workflow';
import { workflowStep, newRun, type Run, type RunEvent } from '@kestrel/server/workflow-run';
import { BUILT_IN_ROLES } from '@kestrel/server/roles';
import { historyOf, waitedText } from '../src/factories/runHistory.ts';
import { endedInFailure, traceOf } from '../src/factories/runTrace.ts';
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

test('the controls are the runner\'s routes; a gate is answered with its card\'s choices; Stop asks first and a historical definition becomes a draft', () => {
  const data = source('workflowPageData.ts');
  assert.match(data, /\/api\/runs\/\$\{encodeURIComponent\(id\)\}\/\$\{what\}/);
  assert.match(data, /runPath\(id, 'answer'\)/);
  const page = source('RunFloor.tsx');
  // The gate is the drawn card (WorkflowAskCard.tsx), built from the run as its conversation's card is.
  assert.match(page, /gatePayloadOf\(w, /);
  assert.match(page, /answerGate\(/);
  assert.match(page, /confirming \? run\('stop'\) : setConfirming\(true\)/);
  assert.match(page, /Confirm stop/);
  assert.match(source('DefinitionTab.tsx'), /setRaw\(workflowText\(def\)\)/);
  // Another computer's run is read here and its controls replaced by where it is controlled.
  assert.match(page, /here && !onCard && <Controls/);
  assert.match(page, /Control this run on \{elsewhere\}/);
  assert.match(source('WorkflowPage.tsx'), /Read only here · Control on/);
  // The built-in pull request workflow: its runs are controlled from their card, and the workflow is not changed.
  assert.match(page, /const onCard = isBuiltInWorkflow\(w\.workflow\.id\)/);
  assert.match(page, /PR_CONTROL_REFUSAL/);
  assert.match(source('WorkflowPage.tsx'), /!workflow\.builtIn && <button.*>Ask an agent</);
  assert.match(source('WorkflowPage.tsx'), /BUILT_IN_REFUSAL/);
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
  assert.match(source('RunFloor.tsx'), /useRemembered\(`run-history\.\$\{/);
  assert.match(source('RunFloor.tsx'), /useRemembered\(`ask\.\$\{w\.id\}\.\$\{ask\.at\}`/);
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
