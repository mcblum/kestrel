// Fields, the one vocabulary of a workflow's options and its gates' forms (shared/workflow-fields.ts): every kind read,
// every refusal naming its place, answers checked and defaults filled.
import { describe, expect, it } from 'vitest';
import { answersLines, answerWords, checkAnswers, FIELD_LABEL_MAX, FIELD_LINE_MAX, FIELD_VALUES_MAX, FORM_FIELDS_MAX, isAnswersShape, keptAnswers, looseAnswers, parseForm, unanswered, type Field } from './workflow-fields.ts';

const FORM = [
  { id: 'open', label: 'Open as', kind: 'choice', values: [{ id: 'draft', label: 'Draft first' }, { id: 'ready', label: 'Ready for review' }], default: 'draft' },
  { id: 'checks', label: 'Checks', kind: 'choices', values: ['lint', 'tests', 'types'] },
  { id: 'skip', label: 'Skip review', kind: 'toggle' },
  { id: 'note', label: 'Note', kind: 'text', multiline: true, max: 500 },
  { id: 'tries', label: 'Tries', kind: 'number', min: 1, max: 5, whole: true, required: true },
];

const fields = (): Field[] => {
  const read = parseForm(FORM, 'options');
  if (!read.ok) throw new Error(read.problem);
  return read.fields;
};

describe('a form', () => {
  it('reads every kind in its canonical shape', () => {
    const f = fields();
    expect(f.map((x) => x.kind)).toEqual(['choice', 'choices', 'toggle', 'text', 'number']);
    expect(f[1]!.values).toEqual([{ id: 'lint', label: 'lint' }, { id: 'tests', label: 'tests' }, { id: 'types', label: 'types' }]);
    expect(f[3]).toMatchObject({ multiline: true, max: 500 });
    expect(f[4]).toMatchObject({ min: 1, max: 5, whole: true, required: true });
  });

  it('keeps a value\'s one line of help, and refuses one past its bound', () => {
    const read = parseForm([{ id: 'order', label: 'Order', kind: 'choice', values: [{ id: 'draft', label: 'Draft first', help: 'Open a draft now.' }, { id: 'review', label: 'Review first' }] }], 'options');
    expect(read.ok && read.fields[0]!.values).toEqual([{ id: 'draft', label: 'Draft first', help: 'Open a draft now.' }, { id: 'review', label: 'Review first' }]);
    const long = parseForm([{ id: 'order', label: 'Order', kind: 'choice', values: [{ id: 'a', label: 'A', help: 'x'.repeat(301) }, { id: 'b', label: 'B' }] }], 'options');
    expect(long.ok ? '' : long.problem).toMatch(/values\[0\]\.help/);
  });

  it('takes any one line of text as a value\'s id, and keeps it through an answer', () => {
    const long = 'x'.repeat(FIELD_LABEL_MAX);
    const read = parseForm([
      { id: 'nfs', label: 'NFS version', kind: 'choice', values: [{ id: '4.0', label: 'NFS 4.0' }, { id: '4.1', label: 'NFS 4.1' }], default: '4.1' },
      { id: 'mounts', label: 'Mounts', kind: 'choices', values: ['/srv/data', 'Größe: 10 GB', long] },
    ], 'options');
    if (!read.ok) throw new Error(read.problem);
    const given = { nfs: '4.0', mounts: ['/srv/data', long] };
    expect(checkAnswers(read.fields, given)).toEqual({ ok: true, answers: given });
    expect(checkAnswers(read.fields, {})).toEqual({ ok: true, answers: { nfs: '4.1' } });
    expect(isAnswersShape(given)).toBe(true);
    expect(looseAnswers(given)).toEqual(given);
    expect(keptAnswers(read.fields, given)).toEqual(given);
    expect(answerWords(read.fields[0]!, '4.0')).toBe('NFS 4.0');
  });

  it('gives a one-line text field the line bound', () => {
    const read = parseForm([{ id: 'title', label: 'Title', kind: 'text' }], 'options');
    expect(read.ok && read.fields[0]!.max).toBe(FIELD_LINE_MAX);
  });

  it.each([
    [[], 'options: a form has at least one field'],
    [Array.from({ length: FORM_FIELDS_MAX + 1 }, (_, i) => ({ id: `f${i}`, label: 'x', kind: 'toggle' })), `at most ${FORM_FIELDS_MAX} fields`],
    [[{ id: '1x', label: 'x', kind: 'toggle' }], 'options[0].id'],
    [[{ id: 'x', label: 'x', kind: 'slider' }], 'options[0].kind: one of choice, choices, toggle, text, number'],
    [[{ id: 'x', label: 'x', kind: 'choice', values: ['a'] }], 'options[0].values: list at least two'],
    [[{ id: 'x', label: 'x', kind: 'choice', values: Array.from({ length: FIELD_VALUES_MAX + 1 }, (_, i) => `v${i}`) }], `at most ${FIELD_VALUES_MAX} values`],
    [[{ id: 'x', label: 'x', kind: 'choice', values: ['a', 'a'] }], 'options[0].values[1].id: "a" is listed twice'],
    [[{ id: 'x', label: 'x', kind: 'choice', values: ['a', ' '] }], 'options[0].values[1].id: it is missing'],
    [[{ id: 'x', label: 'x', kind: 'choice', values: ['a', 'b\nc'] }], 'options[0].values[1].id: one line of text'],
    [[{ id: 'x', label: 'x', kind: 'choice', values: ['a', 'x'.repeat(FIELD_LABEL_MAX + 1)] }], `options[0].values[1].id: at most ${FIELD_LABEL_MAX} characters`],
    [[{ id: 'x', label: 'x', kind: 'choice', values: [{ id: 4.0, label: '4.0' }, { id: 4.1, label: '4.1' }] }], 'options[0].values[0].id: write it as text, in quotes'],
    [[{ id: 'x', label: 'x', kind: 'number', min: 1 }], 'options[0]: a number field says its bounds'],
    [[{ id: 'x', label: 'x', kind: 'number', min: 5, max: 1 }], 'options[0].min: it is above "max"'],
    [[{ id: 'x', label: 'x', kind: 'toggle', default: 'yes' }], 'options[0].default: answer true or false'],
    [[{ id: 'x', label: 'x', kind: 'toggle' }, { id: 'x', label: 'y', kind: 'toggle' }], 'options[1].id: "x" is the id of another field'],
    [[{ id: 'x', label: 'x', kind: 'toggle', values: ['a', 'b'] }], 'only a choice or choices field has values'],
  ])('refuses a bad form with its place: %#', (raw, words) => {
    const read = parseForm(raw, 'options');
    expect(read.ok).toBe(false);
    expect(!read.ok && read.problem).toContain(words);
  });

  it('refuses a key-shaped label', () => {
    const read = parseForm([{ id: 'x', label: 'sk-' + 'live_abcdefghijklmnopqrstuvwxyz0123', kind: 'toggle' }], 'options');
    expect(!read.ok && read.problem).toContain('secret');
  });
});

describe('answers', () => {
  it('fills the defaults and keeps what was given', () => {
    const read = checkAnswers(fields(), { tries: 2, checks: ['types', 'lint'], note: '  why  ' });
    expect(read).toEqual({ ok: true, answers: { open: 'draft', checks: ['lint', 'types'], skip: false, note: 'why', tries: 2 } });
  });

  it('refuses an unknown id, naming the fields there are', () => {
    const read = checkAnswers(fields(), { colour: 'red', tries: 1 }, 'The options');
    expect(!read.ok && read.problem).toMatch(/^The options: there is no field "colour"\. The fields are: "open" \(Open as\)/);
  });

  it.each([
    [{ open: 'later', tries: 1 }, '"Open as" (open): one of "draft", "ready".'],
    [{ skip: 'yes', tries: 1 }, '"Skip review" (skip): answer true or false.'],
    [{ tries: 1.5 }, '"Tries" (tries): a whole number.'],
    [{ tries: 9 }, '"Tries" (tries): a number from 1 to 5.'],
    [{ checks: ['lint', 'lint'], tries: 1 }, 'a value is listed twice'],
    [{}, '"Tries" (tries) is required.'],
  ])('refuses a wrong answer naming the field: %#', (raw, words) => {
    const read = checkAnswers(fields(), raw);
    expect(!read.ok && read.problem).toContain(words);
  });

  it('takes some answers now and says which required ones are left', () => {
    const read = checkAnswers(fields(), { skip: true }, 'The options', true);
    expect(read.ok).toBe(true);
    expect(unanswered(fields(), read.ok ? read.answers : {}).map((f) => f.id)).toEqual(['tries']);
  });

  it('refuses a key-shaped text answer', () => {
    const read = checkAnswers(fields(), { tries: 1, note: 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789' });
    expect(!read.ok && read.problem).toContain('secret');
  });

  it('reads stored answers back, dropping what the form does not take', () => {
    expect(keptAnswers(fields(), { open: 'ready', tries: 'two', gone: 1 })).toEqual({ open: 'ready' });
  });

  it('words answers by their labels', () => {
    const f = fields();
    expect(answerWords(f[0]!, 'ready')).toBe('Ready for review');
    expect(answerWords(f[2]!, true)).toBe('on');
    expect(answerWords(f[4]!, undefined)).toBe('not answered');
    expect(answersLines(f, { open: 'draft', skip: false, tries: 3 }, 1_000)).toEqual(['Open as: Draft first', 'Skip review: off', 'Tries: 3']);
    expect(answersLines(f, { open: 'draft', skip: false }, 20)).toEqual(['Open as: Draft first', '… (more answers left out)']);
  });
});
