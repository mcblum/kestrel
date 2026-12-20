// The workflow cards as Design drew them (design/workflow-inputs; src/components/WorkflowAskCard.tsx): each drawn state
// rendered, the draft (gateDraft.ts) filled from what was answered and the defaults, kept per card and swept once the
// run no longer waits on that card, and the plain card's remembered drafts cleaned up.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { unanswered, type Field } from '@kestrel/agent-contract/shared/workflow-fields';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
// The card reads the store, which wants a page: a quiet one is enough to draw markup.
const g = globalThis as Record<string, unknown>;
g.window ??= { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };
g.WebSocket ??= class { close() {} send() {} };
g.fetch = () => new Promise(() => {});

import { answersOf, askDraftId, ASK_DRAFT_KEEP_MS, firstDraft, readDraft, readStoredAskDraft, staleAskDrafts, storedAskDraft } from '../src/components/gateDraft.ts';

const form: Field[] = [
  { id: 'order', label: 'Order', kind: 'choice', values: [{ id: 'draft', label: 'Draft first' }, { id: 'review', label: 'Review first' }], required: true },
  { id: 'note', label: 'Note', kind: 'text' },
  { id: 'count', label: 'Reviewers', kind: 'number', default: 2 },
  { id: 'areas', label: 'Areas', kind: 'choices', values: [{ id: 'ui', label: 'UI' }, { id: 'server', label: 'Server' }] },
];

test('a card opens with what was answered and the defaults', () => {
  assert.deepEqual(firstDraft(form, { order: 'draft' }), { order: 'draft', count: '2' });
});

test('empty answers are left out and a number is read from its text', () => {
  assert.deepEqual(answersOf(form, { order: 'review', note: '', count: '3', areas: [] }), { order: 'review', count: 3 });
});

test('a required field left empty is what blocks the answer', () => {
  assert.deepEqual(unanswered(form, answersOf(form, { note: 'x' })).map((f) => f.id), ['order']);
  assert.deepEqual(unanswered(form, answersOf(form, { order: 'draft' })), []);
});

test('a draft that cannot be read starts empty', () => {
  assert.deepEqual(readDraft('not json'), {});
  assert.deepEqual(readDraft('[1]'), {});
  assert.equal(readStoredAskDraft('nope'), null);
  assert.equal(readStoredAskDraft(''), null);
});

test('a draft is kept per run and stage, the same id wherever the card is drawn', () => {
  assert.equal(askDraftId('r1', 'brief'), 'workflow-ask:r1:brief');
  assert.equal(askDraftId('r1', ''), 'workflow-ask:r1:options');
  assert.deepEqual(readStoredAskDraft(storedAskDraft({ order: 'review' }, 5)), { at: 5, values: { order: 'review' } });
});

// ---- the sweep ---------------------------------------------------------------------------------------------------------

const ORDER: Field = { id: 'order', label: 'Order', kind: 'choice', values: [{ id: 'draft', label: 'Draft first' }, { id: 'review', label: 'Review first' }], required: true };

function run(id: string, over: Partial<Run> = {}): Run {
  return {
    id, workflow: { id: 'w', version: 1, name: 'Pull request review' }, inFactory: null, machine: 'm', lead: 's', project: 'p',
    input: { kind: 'session', text: 'Update the station picker', session: 's' }, state: 'waiting', at: 'brief', stages: {}, deadline: null, visits: 1,
    activeMs: 0, since: 0, startedAt: 0, updatedAt: 0, paused: null, held: null, reason: null, history: [], data: {}, route: null, wait: null, ask: null,
    quiet: false, options: {}, answers: {}, startWait: null,
    def: { name: 'Pull request review', project: 'all', computers: [], start: 'brief', options: [ORDER], limits: { stages: 20, minutes: 60 }, stages: {
      brief: { name: 'Review brief', does: { gate: true }, prompt: 'What should the reviewer check?', same: null, retries: 0, timeoutMinutes: 60, to: [{ stage: 'review', when: '' }], form: [{ id: 'focus', label: 'Review focus', kind: 'text', required: true }] },
      review: { name: 'Review changes', does: { role: 'review' }, prompt: 'Review.', same: null, retries: 0, timeoutMinutes: 60, to: [{ stage: 'end', when: '' }] },
    } },
    ...over,
  } as unknown as Run;
}

test('a draft goes once its card is answered, withdrawn or its run ends; a run not held here keeps it a while', () => {
  const now = 10 * ASK_DRAFT_KEEP_MS;
  const stored = new Map<string, string>([
    ['workflow-ask:waiting:brief', storedAskDraft({ focus: 'x' }, now)],
    ['workflow-ask:moved:brief', storedAskDraft({ focus: 'x' }, now)],
    ['workflow-ask:ended:brief', storedAskDraft({ focus: 'x' }, now)],
    ['workflow-ask:starting:options', storedAskDraft({ order: 'draft' }, now)],
    ['workflow-ask:started:options', storedAskDraft({ order: 'draft' }, now)],
    ['workflow-ask:elsewhere:brief', storedAskDraft({ focus: 'x' }, now - 1000)],
    ['workflow-ask:forgotten:brief', storedAskDraft({ focus: 'x' }, now - ASK_DRAFT_KEEP_MS - 1)],
  ]);
  const runs = [
    run('waiting'),
    run('moved', { at: 'review', state: 'running' }),
    run('ended', { at: null, state: 'ended' }),
    run('starting', { startWait: { given: {}, at: 0 } }),
    run('started', { at: 'review', state: 'running' }),
  ];
  const stale = staleAskDrafts([...stored.keys()], runs, (id) => readStoredAskDraft(stored.get(id) ?? ''), now);
  assert.deepEqual(stale.sort(), ['workflow-ask:ended:brief', 'workflow-ask:forgotten:brief', 'workflow-ask:moved:brief', 'workflow-ask:started:options']);
});

test('the gate kind is drawn by the drawn card, which keeps its draft through the app\'s drafts', () => {
  const dock = readFileSync(new URL('../src/components/SuggestionCard.tsx', import.meta.url), 'utf8');
  const card = readFileSync(new URL('../src/components/WorkflowAskCard.tsx', import.meta.url), 'utf8');
  const drafts = readFileSync(new URL('../src/components/askDrafts.ts', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(dock, /kind === GATE_KIND \? <WorkflowGateCard/);
  assert.match(card, /useAskDraft\(draftId/);
  assert.match(card, /clearAskDraft\(draftId\)/);
  assert.doesNotMatch(card, /useRemembered\(`gate\./);
  assert.match(drafts, /drafts\.set\(id, ''\)/);
  assert.match(drafts, /LEGACY_GATE_PREFIX/);
  assert.match(app, /useAskDraftSweep\(\)/);
});

// ---- each drawn state, rendered --------------------------------------------------------------------------------------

async function renderCard(name: string, props: Record<string, unknown>): Promise<string> {
  const { createServer } = await import('vite');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { fileURLToPath } = await import('node:url');
  const vite = await createServer({
    configFile: false,
    esbuild: { jsx: 'automatic' },
    root: fileURLToPath(new URL('..', import.meta.url)),
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    css: { postcss: { plugins: [] } },
  });
  try {
    const mod = await vite.ssrLoadModule('/src/components/WorkflowAskCard.tsx');
    return renderToStaticMarkup(createElement(mod[name], props));
  } finally {
    await vite.close();
  }
}

const noop = () => {};
const gate = (over: Record<string, unknown> = {}) => ({ runId: 'r1', workflow: 'Pull request review', stage: 'handoff', stageName: 'Review handoff', question: 'Ready to send these changes to review?\nReturn the changes to the builder, or hand them to the reviewer.', choices: [{ stage: 'review', when: 'Start review' }, { stage: 'build', when: 'Return to build' }], ...over });

test('only ways out and nothing to fill in: as light as a yes or no', async () => {
  const html = await renderCard('AskCard', { gate: gate(), run: undefined, docked: false, onAnswer: noop, onExit: noop });
  assert.match(html, /interaction-card-label">Workflow gate</);
  assert.match(html, /role="heading" aria-level="2">Ready to send these changes to review\?</);
  assert.match(html, /<p>Return the changes to the builder, or hand them to the reviewer\.<\/p>/);
  assert.match(html, /wa-signal wa-waiting">Waiting on you/);
  // Secondary first, the primary last; no field and no Next line.
  assert.match(html, /secondary-button">Return to build<\/button><button type="button" class="primary-button">Start review<\/button>/);
  assert.doesNotMatch(html, /wa-field|wa-foot-next/);
});

test('docked in the conversation it is compact, with no label', async () => {
  const html = await renderCard('AskCard', { gate: gate(), run: undefined, docked: true, onAnswer: noop, onExit: noop });
  assert.match(html, /interaction-card-compact/);
  assert.doesNotMatch(html, /interaction-card-label/);
});

const choiceGate = () => gate({ question: 'When should the request open?', choices: [{ stage: 'draft', when: '' }, { stage: 'ready', when: '' }], auto: true, form: [{ ...ORDER, values: [{ id: 'draft', label: 'Draft first', help: 'Open a draft now. Mark it ready after review passes.' }, { id: 'review', label: 'Review first', help: 'Review the changes, then open a ready request.' }] }] });

test('one choice that decides the way: its values as rows with their help, one Continue', async () => {
  const html = await renderCard('AskCard', { gate: choiceGate(), run: undefined, docked: false, onAnswer: noop, onExit: noop });
  assert.match(html, /<legend>Order<small class="wa-required wa-error">Required<\/small><\/legend>/);
  assert.match(html, /<b>Draft first<\/b><small>Open a draft now\. Mark it ready after review passes\.<\/small>/);
  assert.match(html, /Choose an order to continue/);
  assert.match(html, /class="primary-button" disabled="">Continue</);
});

test('a mixed form with a required field: each kind drawn, the toggle as a checkbox labelled On or Off, Continue held while it is empty', async () => {
  const brief = [
    { id: 'focus', label: 'Review focus', kind: 'text', required: true, help: 'What should the reviewer pay particular attention to?' },
    { id: 'checks', label: 'Checks', kind: 'choices', values: [{ id: 'a11y', label: 'Accessibility' }, { id: 'visual', label: 'Visual changes' }] },
    { id: 'compare', label: 'Compare with the previous version', kind: 'toggle', default: true },
    { id: 'rounds', label: 'Maximum review rounds', kind: 'number', min: 1, max: 5, whole: true, default: 2 },
    { id: 'note', label: 'Reviewer note', kind: 'text', multiline: true },
  ];
  const html = await renderCard('AskCard', { gate: gate({ question: 'What should the reviewer check?', choices: [{ stage: 'review', when: '' }], auto: true, form: brief }), run: undefined, docked: false, onAnswer: noop, onExit: noop });
  assert.match(html, /<small class="wa-hint">What should the reviewer pay particular attention to\?<\/small>/);
  assert.match(html, /aria-label="Review focus" aria-required="true" aria-invalid="true"/);
  assert.match(html, /type="checkbox" aria-label="Compare with the previous version" checked=""\/>On</);
  assert.match(html, /type="number" min="1" max="5" step="1" value="2"/);
  assert.match(html, /<textarea class="wa-entry" aria-label="Reviewer note"/);
  assert.match(html, /class="primary-button" disabled="">Continue</);
  assert.doesNotMatch(html, /wa-count/);
});

test('a long form says how many fields it has above them', async () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ id: `f${i}`, label: `Field ${i}`, kind: 'text' }));
  const html = await renderCard('AskCard', { gate: gate({ stageName: 'Review brief', choices: [{ stage: 'review', when: '' }], auto: true, form: many }), run: undefined, docked: false, onAnswer: noop, onExit: noop });
  assert.match(html, /wa-count">Review brief · 12 fields</);
});

test('the options a run waits for: Run options, Start run, Cancel before start', async () => {
  const html = await renderCard('AskCard', { gate: gate({ stage: '', stageName: 'Start options', question: 'Choose how this run starts', choices: [], options: true, form: [ORDER] }), run: undefined, docked: false, onAnswer: noop, onExit: noop });
  assert.match(html, /interaction-card-label">Run options</);
  assert.match(html, /aria-label="Cancel before start"/);
  assert.match(html, /disabled="">Start run</);
});

test('a run on another computer is answered on its card like any other: no "Open this run on" card', async () => {
  const html = await renderCard('AskCard', { gate: gate(), run: run('r1', { machine: 'studio-desktop' }), docked: false, onAnswer: noop, onExit: noop });
  assert.doesNotMatch(html, /Open this run on|Waiting on studio/i);
  assert.match(html, /Waiting on you/);
  assert.match(html, /primary-button/);
  assert.equal(readFileSync(new URL('../src/components/WorkflowAskCard.tsx', import.meta.url), 'utf8').includes('RemoteAskCard'), false);
});

test('answered and read-only: what was chosen, by whom, when, and where the run went', async () => {
  const at = new Date().setHours(10, 42, 0, 0);
  const r = run('r1', { at: 'review', state: 'running', answers: { brief: { focus: 'Keyboard access to the station picker' } }, history: [{ stage: 'brief', at, outcome: 'answered', to: 'review', summary: '' }] });
  const html = await renderCard('GateReceipt', { run: r, step: r.history[0], docked: false, history: { shown: false, toggle: noop } });
  assert.match(html, /role="heading" aria-level="2">Answers recorded</);
  assert.match(html, /wa-signal">Recorded</);
  assert.match(html, /<p class="wa-by">You · Today, 10:42/);
  assert.match(html, /<dt>Review focus<\/dt><dd>Keyboard access to the station picker<\/dd>/);
  assert.match(html, /Next <b>Review changes<\/b>/);
  assert.match(html, />View run history</);
  assert.doesNotMatch(html, /data-color="red"/);
});

test('paused at the gate: Resume at it', async () => {
  const html = await renderCard('PausedAskCard', { gate: gate(), run: undefined, docked: false, onResume: noop });
  assert.match(html, /aria-level="2">Run paused</);
  assert.match(html, /Resume to return to this decision with your answers\./);
  assert.match(html, />Resume at Review handoff</);
});

// ---- a finished run's stage flow (Matt's example: one review workflow started "draft first" and "review first") ----------

test('a finished run lists each stage it came to; one its options left out says so and why', async () => {
  const { stageFlowOf } = await import('../src/factories/floorModel.ts');
  const def = { ...run('x').def, options: [ORDER], stages: {
    openDraft: { name: 'Open draft', does: { command: 'x' }, prompt: '', same: null, retries: 0, timeoutMinutes: 5, to: [{ stage: 'review', when: '' }] },
    review: { name: 'Review changes', does: { role: 'review' }, prompt: '', same: null, retries: 0, timeoutMinutes: 5, to: [{ stage: 'markReady', when: '', if: { field: 'order', equals: 'draft' } }, { stage: 'end', when: '', if: { field: 'order', equals: 'review' } }] },
    markReady: { name: 'Mark draft ready', does: { role: 'build' }, prompt: '', same: null, retries: 0, timeoutMinutes: 5, only: { field: 'order', equals: 'draft' }, to: [{ stage: 'end', when: '' }] },
  } };
  const finished = run('r', { def, state: 'ended', at: null, options: { order: 'review' }, history: [
    { stage: 'openDraft', at: 1, outcome: 'left out', to: 'review', summary: 'Left out · Order is Review first. This stage requires Draft first.' },
    { stage: 'review', at: 2, outcome: 'done', to: 'end', summary: 'Review passed' },
  ] } as Partial<Run>);
  const { flow, options } = stageFlowOf(finished);
  assert.equal(options, 'Order: Review first');
  assert.deepEqual(flow.map((s) => [s.name, s.leftOut, s.text]), [
    ['Open draft', true, 'Left out · Order is Review first. This stage requires Draft first.'],
    ['Review changes', false, 'Review passed'],
    // Never reached: the answers closed the way to it, and the finished run says why, as the drawing does.
    ['Mark draft ready', true, 'Left out · Order is Review first. This stage requires Draft first.'],
  ]);
  assert.deepEqual(flow.map((s) => s.failed), [false, false, false]);
  const stopped = stageFlowOf({ ...finished, history: [{ stage: 'review', at: 3, outcome: 'exited', to: null, summary: 'Exit 1.' }] });
  assert.equal(stopped.flow[0]!.failed, true);
  // A run still under way names only what it came to.
  assert.deepEqual(stageFlowOf({ ...finished, state: 'running' }).flow.map((s) => s.name), ['Open draft', 'Review changes']);
});
