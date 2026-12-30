// What a workflow's ask card shows beside its answers (design/workflow-inputs): its buttons, where the run goes next for
// the answers given, and the line naming the first required field left empty.
import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { parseWorkflow, type Workflow } from '@kestrel/agent-contract/workflows';
import { newRun, workflowStep, type Run } from '@kestrel/agent-contract/workflows';
import { asGatePayload, cardAsksNow, CONTINUE, firstMissing, gatePayloadOf, optionsPayloadOf, gateButtons, missingWords, nextStageOf, stageNameOf } from './workflow-gates.ts';
import type { Field } from '@kestrel/agent-contract/workflows';

const parse = (raw: unknown): Workflow => {
  const read = parseWorkflow(raw, { roles: [...BUILT_IN_ROLES], agents: [] });
  if (!read.ok) throw new Error(read.problem);
  return read.workflow;
};
const run = (def: Workflow): Run => newRun({ id: 'r1', workflow: { id: 'w1', version: 1, name: def.name }, def, machine: 'm1', lead: 'lead', project: 'p1', input: { kind: 'session', text: 'Ship it.', session: 'lead' } }, 1_000);

const ORDER = { id: 'order', label: 'Order', kind: 'choice', required: true, values: [{ id: 'draft', label: 'Draft first' }, { id: 'review', label: 'Review first' }] };
const flow = parse({
  name: 'Review flow',
  options: [ORDER],
  start: 'openDraft',
  stages: {
    openDraft: { name: 'Open draft', does: { command: 'open draft' }, only: { field: 'order', equals: 'draft' }, to: [{ stage: 'review' }] },
    review: { name: 'Review', does: { role: 'review' }, prompt: 'Review it.', to: [{ stage: 'end', when: 'Done.' }] },
  },
});

describe('the ask card beside its answers', () => {
  it('offers Start run on an options card, Continue on a gate that picks its way, else a button per way', () => {
    expect(gateButtons({ options: true, choices: [] })).toEqual([{ id: CONTINUE, label: 'Start run', primary: true }]);
    expect(gateButtons({ auto: true, choices: [] })).toEqual([{ id: CONTINUE, label: 'Continue', primary: true }]);
    expect(gateButtons({ choices: [{ stage: 'review', when: 'Ship it.' }, { stage: 'end', when: '' }] }).map((b) => b.id)).toEqual(['to:review', 'to:end']);
  });

  it('names the first stage a start enters for the answers, passing the stages they leave out', () => {
    const r = run(flow);
    expect(nextStageOf(r, { options: true, stage: '' }, { order: 'draft' })).toBe('openDraft');
    expect(nextStageOf(r, { options: true, stage: '' }, { order: 'review' })).toBe('review');
    expect(stageNameOf(flow, 'review')).toBe('Review');
    expect(stageNameOf(flow, 'end')).toBe('Finish');
  });

  it('says which required field is left empty, in words', () => {
    const form = [ORDER as Field, { id: 'focus', label: 'Review focus', kind: 'text', required: true } as Field];
    expect(firstMissing(form, {})?.id).toBe('order');
    expect(firstMissing(form, { order: 'draft' })?.id).toBe('focus');
    expect(firstMissing(form, { order: 'draft', focus: 'Security' })).toBeNull();
    expect(missingWords(form[0]!)).toBe('Choose an order to continue');
    expect(missingWords(form[1]!)).toBe('Fill in review focus to continue');
  });

  it('asks for a required field called constructor that nobody answered', () => {
    const form = [{ id: 'constructor', label: 'Builder', kind: 'text', required: true } as Field];
    expect(firstMissing(form, {})?.id).toBe('constructor');
    expect(firstMissing(form, { constructor: 'Acme' })).toBeNull();
  });
});

describe('which card asks what a run waits on now', () => {
  // A gate that loops back to itself, with a way to finish that an answer on its own form opens.
  const loop = parse({
    name: 'Check until done',
    start: 'check',
    stages: {
      check: { name: 'Check', does: { gate: true }, prompt: 'Look again?', form: [{ id: 'more', label: 'More to do', kind: 'choice', required: true, values: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] }],
        to: [{ stage: 'check', when: 'Look again' }, { stage: 'end', when: 'Give up' }, { stage: 'wrap', when: 'Finish', if: { field: 'check.more', equals: 'no' } }] },
      wrap: { name: 'Wrap up', does: { command: 'true' }, to: [{ stage: 'end' }] },
    },
    limits: { stages: 10, minutes: 60 },
  });
  const first = workflowStep(run(loop), { type: 'started' }, 2_000).run;
  const second = workflowStep(first, { type: 'answer', stage: 'check', to: 'check', answers: { more: 'no' } }, 3_000).run;
  const cardOf = (r: Run) => asGatePayload(gatePayloadOf(r, 'check'))!;
  const legacy = (r: Run) => asGatePayload((({ visit: _visit, ...rest }) => rest)(gatePayloadOf(r, 'check') as { visit?: number }))!;

  it('is the options card while it waits for its options, else the card of the gate it is at; never another run\'s or an earlier step\'s', () => {
    const waiting = workflowStep(run(flow), { type: 'started' }, 2_000).run;
    expect(waiting.startWait).not.toBeNull();
    const options = asGatePayload(optionsPayloadOf(waiting))!;
    expect(cardAsksNow(options, waiting)).toBe(true);
    expect(cardAsksNow(cardOf(first), waiting)).toBe(false);
    expect(cardAsksNow(cardOf(first), first)).toBe(true);
    expect(cardAsksNow({ ...options, runId: first.id }, first)).toBe(false);
    expect(cardAsksNow({ ...cardOf(first), stage: 'earlier' }, first)).toBe(false);
    expect(cardAsksNow({ ...cardOf(first), runId: 'r2' }, first)).toBe(false);
    expect(cardAsksNow(null, first)).toBe(false);
  });

  it('on a way round to the same gate, the card of the earlier visit is not its card: its choices are that visit\'s', () => {
    expect(first).toMatchObject({ state: 'waiting', at: 'check' });
    expect(second).toMatchObject({ state: 'waiting', at: 'check' });
    expect(second.visits).toBeGreaterThan(first.visits);
    // The second visit offers Finish too, which the answer of the first opened.
    expect(cardOf(first).choices.map((c) => c.stage)).toEqual(['check', 'end']);
    expect(cardOf(second).choices.map((c) => c.stage)).toEqual(['check', 'end', 'wrap']);
    expect(cardAsksNow(cardOf(first), second)).toBe(false);
    expect(cardAsksNow(cardOf(second), second)).toBe(true);
    // A card raised before visits were kept counts only when it offers what the gate offers now.
    expect(legacy(first).visit).toBeUndefined();
    expect(cardAsksNow(legacy(first), second)).toBe(false);
    expect(cardAsksNow(legacy(second), second)).toBe(true);
    expect(cardAsksNow(legacy(first), first)).toBe(true);
  });
});
