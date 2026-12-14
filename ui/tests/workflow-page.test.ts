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
  assert.match(page, /here && !over && !onCard && <Controls/);
  assert.match(source('WorkflowPage.tsx'), /Open Kestrel on/);
  // The built-in pull request workflow: its runs are controlled from their card, and the workflow is not changed.
  assert.match(page, /const onCard = isBuiltInWorkflow\(w\.workflow\.id\)/);
  assert.match(page, /PR_CONTROL_REFUSAL/);
  assert.match(source('WorkflowPage.tsx'), /!workflow\.builtIn && <button.*>Ask an agent</);
  assert.match(source('WorkflowPage.tsx'), /BUILT_IN_REFUSAL/);
});

test('run setup, active runs, tab, open stage and version are remembered per workflow', () => {
  const flow = source('FlowTab.tsx');
  for (const key of ['setup', 'runs']) assert.ok(flow.includes('`workflow.${workflow.id}.' + key + '`'));
  for (const key of ['tab', 'stage']) assert.ok(source('WorkflowPage.tsx').includes('`workflow.${workflow.id}.' + key + '`'));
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
