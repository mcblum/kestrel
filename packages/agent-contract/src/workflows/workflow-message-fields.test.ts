import { describe, expect, it } from 'vitest';
import { FIELD_LINE_MAX, FIELD_TEXT_MAX } from './workflow-fields.ts';
import { withRoomForMessages } from './workflow-message-fields.ts';
import { parseWorkflow, WORKFLOW_FORMAT_WORDS, WORKFLOW_TEXT_MAX } from './workflow.ts';

const field = (id: string, more: Record<string, unknown> = {}) => ({ id, label: id, kind: 'text', ...more });
const summary = (option: Record<string, unknown>, does: Record<string, unknown> = { action: 'notify', channel: 'Team' }) => ({
  name: 'Tell the team', start: 'post', options: [option],
  stages: { post: { does, prompt: 'Upgrades\n{{changes}}', to: [{ stage: 'end' }] } },
});
const optionOf = (raw: unknown) => {
  const read = parseWorkflow(raw, { roles: [], agents: [], lenient: true, proposed: true });
  if (!read.ok) throw new Error(read.problem);
  return read.workflow.options![0]!;
};

describe('room for a message in a proposed workflow', () => {
  it('makes an unsized field that fills a message several lines, given as an object or as text', () => {
    const raw = summary(field('changes'));
    expect(optionOf(raw)).toMatchObject({ multiline: true, max: FIELD_TEXT_MAX });
    expect(optionOf(JSON.stringify(raw))).toMatchObject({ multiline: true, max: FIELD_TEXT_MAX });
    expect(raw.options[0]).not.toHaveProperty('multiline');
  });

  it('keeps what the author said, and a field no message uses', () => {
    expect(optionOf(summary(field('changes', { max: 80 })))).toMatchObject({ max: 80 });
    expect(optionOf(summary(field('changes', { multiline: false }))).max).toBe(FIELD_LINE_MAX);
    expect(optionOf({ ...summary(field('name')), stages: { post: { does: { action: 'notify', channel: 'Team' }, prompt: 'Done.', to: [{ stage: 'end' }] } } }).max).toBe(FIELD_LINE_MAX);
  });

  it('keeps one line for a field that is also a title', () => {
    expect(optionOf(summary(field('changes'), { action: 'create-ticket', source: 'gitlab', in: 'team/app', title: '{{changes}}' })).max).toBe(FIELD_LINE_MAX);
  });

  it('reads what a stage hands over and a gate\'s form, also from a step after the stage', () => {
    const out = withRoomForMessages({ stages: {
      work: { outputs: [field('notes'), field('version')], after: [{ action: 'notify', channel: 'Team', text: '{{this.notes}}' }] },
      ask: { form: [field('why')] },
      post: { does: { action: 'request-comment' }, prompt: '{{ask.why}}' },
    } });
    expect(out).toMatchObject({ stages: { work: { outputs: [{ multiline: true }, {}] }, ask: { form: [{ multiline: true }] } } });
    expect((out as { stages: { work: { outputs: object[] } } }).stages.work.outputs[1]).not.toHaveProperty('multiline');
  });

  it('leaves a definition that is not a proposal as it is', () => {
    const read = parseWorkflow(summary(field('changes')), { roles: [], agents: [], lenient: true });
    expect(read.ok && read.workflow.options![0]!.max).toBe(FIELD_LINE_MAX);
  });

  it('refuses a proposal over the size limit though it is valid JSON', () => {
    const text = JSON.stringify(summary(field('changes'))) + ' '.repeat(WORKFLOW_TEXT_MAX);
    expect(parseWorkflow(text, { roles: [], agents: [], lenient: true, proposed: true })).toMatchObject({ ok: false, problem: `the definition: at most ${WORKFLOW_TEXT_MAX} characters.` });
  });

  it('gives back what is no definition, for the parser to refuse', () => {
    for (const raw of [null, 3, { stages: [] }]) expect(withRoomForMessages(raw)).toBe(raw);
  });

  it('tells an author both limits', () => {
    expect(WORKFLOW_FORMAT_WORDS).toContain(`at most ${FIELD_LINE_MAX} characters unless it says "multiline": true`);
  });
});
