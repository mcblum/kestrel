// A workflow's options, conditions and gate forms as the definition reads them (shared/workflow.ts), and the pure step
// that follows them (shared/workflow-run.ts): stranded definitions refused, stages left out with the reason, ways offered
// only while their condition holds, a gate's form answered and picking its way, a start that waits for its options, and
// what a design or verify stage came to kept for later conditions.
import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { parseWorkflow, workflowText, type Workflow } from '@kestrel/agent-contract/shared/workflow';
import { newRun, openWays, stageOpening, waitsOn, workflowStep, asRun, runJson, type Run, type RunEvent } from '@kestrel/agent-contract/shared/workflow-run';

const known = { roles: [...BUILT_IN_ROLES], agents: [] };
const parse = (raw: unknown): Workflow => {
  const read = parseWorkflow(raw, known);
  if (!read.ok) throw new Error(read.problem);
  return read.workflow;
};
const problem = (raw: unknown): string => {
  const read = parseWorkflow(raw, known);
  return read.ok ? '' : read.problem;
};

const ORDER = { id: 'order', label: 'Order', kind: 'choice', values: [{ id: 'draft', label: 'Open a draft first' }, { id: 'review', label: 'Review first' }], default: 'draft' };

/** Matt's two paths: open a draft, review, mark it ready; or review, then open the request. */
const reviewFlow = {
  name: 'Review flow',
  options: [ORDER],
  start: 'openDraft',
  stages: {
    openDraft: { does: { command: 'open draft' }, only: { field: 'order', equals: 'draft' }, to: [{ stage: 'review' }] },
    review: { does: { role: 'review' }, prompt: 'Review it.', to: [
      { stage: 'markReady', when: 'It passes.', if: { field: 'order', equals: 'draft' } },
      { stage: 'openRequest', when: 'It is ready.', if: { field: 'order', equals: 'review' } },
      { stage: 'end', when: 'It does not pass.' },
    ] },
    markReady: { does: { command: 'mark ready' }, to: [{ stage: 'end' }] },
    openRequest: { does: { command: 'open request' }, to: [{ stage: 'end' }] },
  },
};

const run = (def: Workflow, now = 1_000): Run => newRun({ id: 'r1', workflow: { id: 'w1', version: 1, name: def.name }, def, machine: 'm1', lead: 'lead', project: 'p1', input: { kind: 'session', text: 'Ship it.', session: 'lead' } }, now);
const step = (r: Run, event: RunEvent, now = 2_000) => workflowStep(r, event, now);

describe('a definition with options and conditions', () => {
  it('reads options, only and if into its canonical text, and reads it back the same', () => {
    const def = parse(reviewFlow);
    expect(def.options?.[0]).toMatchObject({ id: 'order', default: 'draft' });
    expect(def.stages.openDraft!.only).toEqual({ field: 'order', equals: 'draft' });
    expect(def.stages.review!.to[1]!.if).toEqual({ field: 'order', equals: 'review' });
    expect(workflowText(parse(workflowText(def)))).toBe(workflowText(def));
  });

  it('refuses options that leave a stage stranded, naming the place and the answers', () => {
    const stranded = { ...reviewFlow, stages: { ...reviewFlow.stages, review: { ...reviewFlow.stages.review, to: reviewFlow.stages.review.to.slice(0, 2).map((t, i) => (i === 1 ? { ...t, if: { field: 'order', equals: 'draft' } } : t)) } } };
    expect(problem(stranded)).toBe('stages.review.to: with "Order" Review first, none of its ways is open.');
  });

  it('refuses a condition naming a field there is not, or a stage\'s own answer', () => {
    expect(problem({ ...reviewFlow, stages: { ...reviewFlow.stages, openDraft: { ...reviewFlow.stages.openDraft, only: { field: 'colour', equals: 'red' } } } })).toContain('stages.openDraft.only.field: there is no field "colour" here');
    expect(problem({ name: 'x', stages: { a: { does: { role: 'build' }, prompt: 'p', to: [{ stage: 'end', when: 'w', if: { field: 'a.outcome', equals: 'done' } }, { stage: 'end', when: 'v', on: 'fail' }] } } })).toContain('is what this stage comes to');
    expect(problem({ name: 'x', stages: { g: { does: { gate: true }, prompt: 'Go?', form: [{ id: 'n', label: 'N', kind: 'toggle' }], only: { field: 'g.n', on: true }, to: [{ stage: 'end', when: 'Yes' }] } } })).toContain('"g.n" is this stage\'s own answer');
  });

  it('refuses a form on anything but a gate, and a condition on a failure', () => {
    expect(problem({ name: 'x', stages: { a: { does: { role: 'build' }, prompt: 'p', form: [{ id: 'n', label: 'N', kind: 'toggle' }], to: [{ stage: 'end' }] } } })).toContain('stages.a.form: only a gate asks with a form');
    expect(problem({ name: 'x', options: [ORDER], stages: { a: { does: { command: 'c' }, to: [{ stage: 'end', when: 'p', on: 'pass' }, { stage: 'end', when: 'f', on: 'fail', if: { field: 'order', equals: 'draft' } }] } } })).toContain('a failure goes where it goes');
  });

  it('refuses a gate that picks its own way when the answers can open two', () => {
    const gate = { name: 'x', stages: { g: { does: { gate: true }, prompt: 'Which?', form: [{ id: 'big', label: 'Big', kind: 'toggle' }, { id: 'fast', label: 'Fast', kind: 'toggle' }], to: [{ stage: 'end', when: 'Big', if: { field: 'g.big', on: true } }, { stage: 'b', when: 'Fast', if: { field: 'g.fast', on: true } }] }, b: { does: { command: 'c' }, to: [{ stage: 'end' }] } } };
    expect(problem(gate)).toContain('picks its own way');
  });
});

describe('a run following its options', () => {
  const def = parse(reviewFlow);

  it('takes the draft path: opens a draft, offers review only its open ways, then marks it ready', () => {
    let r = step(run(def), { type: 'started', options: { order: 'draft' } }).run;
    expect(r).toMatchObject({ at: 'openDraft', options: { order: 'draft' } });
    r = step(r, { type: 'exit', stage: 'openDraft', code: 0, output: '' }).run;
    expect(r.at).toBe('review');
    expect(openWays(r, 'review').map((t) => t.stage)).toEqual(['markReady', 'end']);
    expect(stageOpening(r, 'review')).toContain('"markReady"');
    expect(stageOpening(r, 'review')).not.toContain('"openRequest"');
    expect(stageOpening(r, 'review')).toContain('- Order: Open a draft first');
    // A report naming a way that is closed for these answers is not followed.
    const closed = step(r, { type: 'report', stage: 'review', report: { outcome: 'done', to: 'openRequest', summary: 's', evidence: [] } });
    expect(closed.run).toMatchObject({ at: 'review', stages: { review: { tries: 2 } } });
    expect(closed.act).toMatchObject({ type: 'start-session', text: expect.stringContaining('named no choice open to it') });
    r = step(r, { type: 'report', stage: 'review', report: { outcome: 'done', to: 'markReady', summary: 'Good.', evidence: [] } }).run;
    r = step(r, { type: 'exit', stage: 'markReady', code: 0, output: '' }).run;
    expect(r.state).toBe('ended');
    expect(r.history.map((h) => `${h.stage}:${h.outcome}`)).toEqual(['openDraft:passed', 'review:done', 'markReady:passed']);
  });

  it('takes the review-first path: the draft is left out with the reason, and review opens the request', () => {
    let r = step(run(def), { type: 'started', options: { order: 'review' } }).run;
    expect(r.at).toBe('review');
    expect(r.history[0]).toMatchObject({ stage: 'openDraft', outcome: 'left out', to: 'review', summary: 'Left out · Order is Review first. This stage requires Open a draft first.' });
    expect(r.visits).toBe(1);
    r = step(r, { type: 'report', stage: 'review', report: { outcome: 'done', to: 'openRequest', summary: 'Ready.', evidence: [] } }).run;
    expect(r.at).toBe('openRequest');
  });

  it('fills a default when no answer is given, and never changes the options after the start', () => {
    const r = step(run(def), { type: 'started' }).run;
    expect(r.options).toEqual({ order: 'draft' });
    expect(step(r, { type: 'options', answers: { order: 'review' } }).act).toEqual({ type: 'tell', words: 'The run is not waiting for its options.' });
  });

  it('refuses an answer that is no option, naming the fields', () => {
    expect(step(run(def), { type: 'started', options: { colour: 'red' } as never }).act).toMatchObject({ type: 'tell', words: expect.stringContaining('there is no field "colour"') });
  });
});

describe('a start that waits for its options', () => {
  const def = parse({ ...reviewFlow, options: [{ ...ORDER, default: undefined, required: true }, { id: 'ticket', label: 'Ticket', kind: 'text' }] });

  it('waits on the person when a required option has no answer, then starts with what they gave', () => {
    const waiting = step(run(def), { type: 'started', options: { ticket: 'APP-1' } });
    expect(waiting.act).toMatchObject({ type: 'raise-options', given: { ticket: 'APP-1' } });
    expect(waiting.run).toMatchObject({ state: 'waiting', at: null, startWait: { given: { ticket: 'APP-1' }, at: 0 } });
    expect(waitsOn(waiting.run)).toBe('options');
    expect(step(waiting.run, { type: 'options', answers: {} }).act).toMatchObject({ type: 'tell', words: 'The options: "Order" (order) is required.' });
    const going = step(waiting.run, { type: 'options', answers: { order: 'review' } }).run;
    expect(going).toMatchObject({ state: 'running', at: 'review', startWait: null, options: { order: 'review', ticket: 'APP-1' } });
  });

  it('asks first when told to, even with every answer given', () => {
    const asked = step(run(parse(reviewFlow)), { type: 'started', options: { order: 'review' }, askFirst: true });
    expect(asked.act.type).toBe('raise-options');
  });

  it('is read back as it was stored', () => {
    const waiting = step(run(def), { type: 'started', options: { ticket: 'APP-1' } }).run;
    expect(asRun(JSON.parse(JSON.stringify(runJson(waiting))))).toMatchObject({ startWait: { given: { ticket: 'APP-1' } }, options: {} });
  });
});

describe('a gate that asks', () => {
  const def = parse({
    name: 'Ship it',
    start: 'ask',
    stages: {
      ask: { does: { gate: true }, prompt: 'How big is it?', form: [{ id: 'size', label: 'Size', kind: 'choice', values: ['small', 'large'], required: true }, { id: 'notes', label: 'Notes', kind: 'text' }], to: [
        { stage: 'quick', when: 'Small', if: { field: 'ask.size', equals: 'small' } },
        { stage: 'full', when: 'Large', if: { field: 'ask.size', equals: 'large' } },
      ] },
      quick: { does: { command: 'quick' }, to: [{ stage: 'polish' }] },
      full: { does: { command: 'full' }, to: [{ stage: 'polish' }] },
      polish: { does: { role: 'build' }, prompt: 'Polish it.', only: { field: 'ask.notes', answered: true }, to: [{ stage: 'end' }] },
    },
  });

  it('raises its card with its form, refuses a required field left empty, and picks its way from the answers', () => {
    const at = step(run(def), { type: 'started' });
    expect(at.act).toMatchObject({ type: 'raise-gate', stage: 'ask', form: [{ id: 'size' }, { id: 'notes' }] });
    expect(step(at.run, { type: 'answer', stage: 'ask', answers: { notes: 'x' } }).act).toEqual({ type: 'tell', words: '"How big is it?": "Size" (size) is required.'.replace('How big is it?', 'ask') });
    const went = step(at.run, { type: 'answer', stage: 'ask', answers: { size: 'large', notes: 'Use the new icon.' } }).run;
    expect(went).toMatchObject({ at: 'full', answers: { ask: { size: 'large', notes: 'Use the new icon.' } } });
    // The gate's answer is given to a later stage's opening as data, and lets its `only` hold.
    const polish = step(went, { type: 'exit', stage: 'full', code: 0, output: '' });
    expect(polish.run.at).toBe('polish');
    expect(polish.act).toMatchObject({ type: 'start-session', text: expect.stringContaining('- At "ask": Notes: Use the new icon.') });
  });

  it('leaves out a later stage whose `only` names an answer left empty', () => {
    const at = step(run(def), { type: 'started' }).run;
    const quick = step(at, { type: 'answer', stage: 'ask', answers: { size: 'small' } }).run;
    const ended = step(quick, { type: 'exit', stage: 'quick', code: 0, output: '' }).run;
    expect(ended.state).toBe('ended');
    expect(ended.history.at(-1)).toMatchObject({ stage: 'polish', outcome: 'left out', summary: 'Left out · ask: Notes is not answered. This stage requires an answer to ask: Notes.' });
  });

  it('is declined by its red ×: paused at the gate; resumed, its card is raised again', () => {
    const at = step(run(def), { type: 'started' }).run;
    const paused = step(at, { type: 'declined', stage: 'ask', reason: 'Put away.' }).run;
    expect(paused).toMatchObject({ state: 'paused', at: 'ask', reason: 'Put away.' });
    const back = step(paused, { type: 'resume' });
    expect(back.run).toMatchObject({ state: 'waiting', at: 'ask', reason: null });
    expect(back.act).toMatchObject({ type: 'raise-gate', stage: 'ask' });
  });
});

describe('what a design or verify stage came to, for later conditions', () => {
  const def = parse({
    name: 'Draw it',
    start: 'design',
    stages: {
      design: { does: { role: 'design' }, prompt: 'Draw it.', to: [{ stage: 'quick' }] },
      quick: { does: { command: 'ship' }, only: { field: 'design.sentBack', equals: 0 }, to: [{ stage: 'end' }] },
    },
  });

  it('keeps approved with how many times it was sent back', () => {
    let r = step(run(def), { type: 'started' }).run;
    r = step(r, { type: 'session', stage: 'design', session: 's1' }).run;
    for (let pass = 0; pass < 2; pass++) {
      r = step(r, { type: 'asking', stage: 'design', line: 'Look', kind: 'design' }).run;
      r = step(r, { type: 'replied', stage: 'design' }).run;
    }
    r = step(r, { type: 'report', stage: 'design', report: { outcome: 'done', to: 'quick', summary: 'Approved.', evidence: [] } }).run;
    expect(r.answers.design).toEqual({ outcome: 'approved', sentBack: 1, failures: 0 });
    expect(r.state).toBe('ended');
    expect(r.history.at(-1)).toMatchObject({ stage: 'quick', outcome: 'left out' });
  });

  it('keeps a verify stage accepted with its failures', () => {
    const verify = parse({ name: 'Try it', start: 'qa', stages: { qa: { does: { role: 'review' }, prompt: 'Try it.', to: [{ stage: 'end', on: 'pass' }] } } });
    let r = step(run(verify), { type: 'started' }).run;
    r = step(r, { type: 'asking', stage: 'qa', line: '2 failed', kind: 'verify', failures: 2 }).run;
    r = step(r, { type: 'report', stage: 'qa', report: { outcome: 'done', to: 'end', summary: 'Accepted.', evidence: [] }, as: 'accepted' }).run;
    expect(r.answers.qa).toEqual({ outcome: 'accepted', sentBack: 0, failures: 2 });
  });
});
