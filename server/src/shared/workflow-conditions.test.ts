// Conditions over a run's answers (shared/workflow-conditions.ts), as pure functions: every test against every answer it
// can meet, the groups, the words, the refusals, and the check of every combination of answers.
import { describe, expect, it } from 'vitest';
import { conditionWords, holds, parseCondition, strandedProblem, COMBINATIONS_MAX, CONDITION_DEPTH_MAX, type CheckedStage, type Condition } from '@kestrel/agent-contract/shared/workflow-conditions';
import { parseForm, type AnswerValue, type Field } from '@kestrel/agent-contract/shared/workflow-fields';

const form = (raw: unknown[]): Field[] => {
  const read = parseForm(raw, 'options');
  if (!read.ok) throw new Error(read.problem);
  return read.fields;
};
const FIELDS = form([
  { id: 'open', label: 'Open as', kind: 'choice', values: [{ id: 'draft', label: 'Draft first' }, { id: 'review', label: 'Review first' }] },
  { id: 'checks', label: 'Checks', kind: 'choices', values: ['lint', 'tests'] },
  { id: 'skip', label: 'Skip review', kind: 'toggle' },
  { id: 'note', label: 'Note', kind: 'text' },
  { id: 'n', label: 'Count', kind: 'number', min: 0, max: 3, whole: true },
]);
const SCOPE = new Map(FIELDS.map((f) => [f.id, f]));
const cond = (raw: unknown): Condition => {
  const read = parseCondition(raw, 'stages.a.only', SCOPE);
  if (!read.ok) throw new Error(read.problem);
  return read.condition;
};

/** Every answer each field can meet, unanswered included. */
const VALUES: Record<string, (AnswerValue | undefined)[]> = {
  open: ['draft', 'review', undefined],
  checks: [[], ['lint'], ['tests'], ['lint', 'tests'], undefined],
  skip: [true, false, undefined],
  note: ['hello', 'other', '', undefined],
  n: [0, 1, 3, undefined],
};

describe('a test, against every answer', () => {
  const cases: [unknown, (v: AnswerValue | undefined) => boolean, string][] = [
    [{ field: 'open', equals: 'draft' }, (v) => v === 'draft', 'open'],
    [{ field: 'checks', includes: 'lint' }, (v) => Array.isArray(v) && v.includes('lint'), 'checks'],
    [{ field: 'skip', on: true }, (v) => v === true, 'skip'],
    [{ field: 'skip', on: false }, (v) => v !== true, 'skip'],
    [{ field: 'note', answered: true }, (v) => typeof v === 'string' && v !== '', 'note'],
    [{ field: 'note', equals: 'hello' }, (v) => v === 'hello', 'note'],
    [{ field: 'n', equals: 1 }, (v) => v === 1, 'n'],
    [{ field: 'checks', answered: false }, (v) => !Array.isArray(v) || v.length === 0, 'checks'],
  ];
  it.each(cases)('%j', (raw, expected, field) => {
    const c = cond(raw);
    for (const v of VALUES[field]!) expect(holds(c, { [field]: v })).toBe(expected(v));
  });

  it('combines with all, any and not over every combination of two fields', () => {
    const a = cond({ field: 'open', equals: 'draft' });
    const b = cond({ field: 'skip', on: true });
    const all = cond({ all: [{ field: 'open', equals: 'draft' }, { field: 'skip', on: true }] });
    const any = cond({ any: [{ field: 'open', equals: 'draft' }, { field: 'skip', on: true }] });
    const not = cond({ not: { field: 'open', equals: 'draft' } });
    for (const open of VALUES.open!) for (const skip of VALUES.skip!) {
      const ans = { open, skip };
      expect(holds(all, ans)).toBe(holds(a, ans) && holds(b, ans));
      expect(holds(any, ans)).toBe(holds(a, ans) || holds(b, ans));
      expect(holds(not, ans)).toBe(!holds(a, ans));
    }
  });
});

describe('a condition read', () => {
  it.each([
    [{ field: 'colour', equals: 'red' }, 'stages.a.only.field: there is no field "colour" here'],
    [{ field: 'open', equals: 'later' }, 'stages.a.only.equals: one of "draft", "review"'],
    [{ field: 'open', on: true }, 'is not a toggle'],
    [{ field: 'skip', equals: true }, 'is a toggle: test it with "on"'],
    [{ field: 'checks', equals: 'lint' }, 'test it with "includes"'],
    [{ field: 'open', includes: 'draft' }, 'only a choices field includes values'],
    [{ field: 'skip', answered: true }, 'a toggle is always on or off'],
    [{ field: 'open', equals: 'draft', on: true }, 'test the field one way'],
    [{ field: 'note', matches: 'h.*' }, 'test the field one way'],
    [{ all: [] }, 'stages.a.only.all: list at least one condition'],
    [{ all: [{ field: 'skip', on: true }], any: [] }, 'stands alone'],
    [{ not: { not: { not: { not: { field: 'skip', on: true } } } } }, `conditions nest at most ${CONDITION_DEPTH_MAX} deep`],
  ])('refuses %j with its place', (raw, words) => {
    const read = parseCondition(raw, 'stages.a.only', SCOPE);
    expect(!read.ok && read.problem).toContain(words);
  });

  it('is worded from the field labels', () => {
    expect(conditionWords(cond({ all: [{ field: 'open', equals: 'draft' }, { not: { field: 'skip', on: true } }] }), SCOPE)).toBe('"Open as" is "Draft first" and not ("Skip review" is on)');
    expect(conditionWords(cond({ any: [{ field: 'checks', includes: 'lint' }, { field: 'note', answered: true }] }), SCOPE)).toBe('either "Checks" includes "lint" or "Note" is answered');
  });
});

describe('every combination of answers', () => {
  const open = (v: 'draft' | 'review'): Condition => ({ field: 'open', equals: v });
  const linear = (extra: Partial<Record<string, Partial<CheckedStage>>>): Record<string, CheckedStage> => ({
    a: { kind: 'session', to: [{ stage: 'b' }], ...extra.a },
    b: { kind: 'session', to: [{ stage: 'end' }], ...extra.b },
  });
  const always = new Set(['open']);

  it('accepts a definition every combination can finish', () => {
    expect(strandedProblem('a', linear({ a: { to: [{ stage: 'b', if: open('draft') }, { stage: 'end', if: open('review') }] } }), SCOPE, always)).toBeNull();
  });

  it('refuses a stage left with no way out, naming the combination', () => {
    const problem = strandedProblem('a', linear({ a: { to: [{ stage: 'b', if: open('draft') }] } }), SCOPE, always);
    expect(problem).toBe('stages.a.to: with "Open as" Review first, none of its ways is open.');
  });

  it('refuses a stage left out with no open way to pass on by', () => {
    const problem = strandedProblem('a', linear({ b: { only: open('draft'), to: [{ stage: 'end', if: open('draft') }] } }), SCOPE, always);
    expect(problem).toContain('stages.b.only: with "Open as" Review first, it is left out and has no open way');
  });

  it('counts an optional field unanswered too', () => {
    const problem = strandedProblem('a', linear({ a: { to: [{ stage: 'b', if: { field: 'open', equals: 'draft' } }, { stage: 'end', if: { field: 'open', equals: 'review' } }] } }), SCOPE, new Set());
    expect(problem).toContain('"Open as" not answered, none of its ways is open');
  });

  it('refuses a loop some combination never leaves', () => {
    const stages: Record<string, CheckedStage> = {
      a: { kind: 'session', to: [{ stage: 'b' }] },
      b: { kind: 'session', to: [{ stage: 'a' }, { stage: 'end', if: { field: 'skip', on: true } }] },
    };
    expect(strandedProblem('a', stages, SCOPE, always)).toContain('"Skip review" off, there is no way from this stage to the end');
  });

  it('needs exactly one way open at a gate that picks its own', () => {
    const stages: Record<string, CheckedStage> = {
      g: { kind: 'gate', picksOwnWay: true, to: [{ stage: 'end', if: { field: 'skip', on: true } }, { stage: 'b', if: { field: 'n', equals: 1 } }] },
      b: { kind: 'session', to: [{ stage: 'end' }] },
    };
    expect(strandedProblem('g', stages, SCOPE, new Set(['n']))).toContain('2 of its ways are open, and a gate that picks its own way needs exactly one');
  });

  it('refuses a space too large to check, with the reason', () => {
    const wide: Field[] = Array.from({ length: 13 }, (_, i) => ({ id: `t${i}`, label: `T${i}`, kind: 'toggle' as const }));
    const scope = new Map(wide.map((f) => [f.id, f]));
    const stages: Record<string, CheckedStage> = { a: { kind: 'session', only: { all: wide.map((f) => ({ field: f.id, on: true })) }, to: [{ stage: 'end' }] } };
    expect(strandedProblem('a', stages, scope, new Set())).toContain('8192 combinations of answers');
    expect(COMBINATIONS_MAX).toBe(4096);
    // At the bound, every combination is checked.
    const stages12: Record<string, CheckedStage> = { a: { kind: 'session', only: { all: wide.slice(0, 12).map((f) => ({ field: f.id, on: true })) }, to: [{ stage: 'end' }] } };
    expect(strandedProblem('a', stages12, scope, new Set())).toBeNull();
  });
});
