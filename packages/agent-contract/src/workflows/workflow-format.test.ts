// The stored format against the parser of the last release before it (testdata/released-parser.mjs), by running it: it
// refuses every definition format 2 stores, in its lenient reading of what another computer sent too, where the same
// definition with a plain `start` would be read and run without its outputs and env. A definition that uses nothing new
// is written byte for byte as that release wrote it.
import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '../core/roles.ts';
import { parseWorkflow, STORED, workflowText, type ParsedWorkflow, type Workflow, type WorkflowKnown } from './workflow.ts';

interface Released { parseWorkflow(raw: unknown, known: WorkflowKnown): ParsedWorkflow; workflowText(f: Workflow): string; STORED: WorkflowKnown }
const released = (await import(new URL('./testdata/released-parser.mjs', import.meta.url).href)) as Released;
const known: WorkflowKnown = { roles: BUILT_IN_ROLES, agents: [{ id: 'a1', name: 'Writer' }] };
const textOf = (raw: unknown): string => {
  const read = parseWorkflow(raw, known);
  if (!read.ok) throw new Error(read.problem);
  return workflowText(read.workflow);
};
const end = [{ stage: 'end' }];
const flag = [{ id: 'announce', label: 'Worth announcing', kind: 'toggle' }];
const ship = { does: { command: './ship.sh' }, to: end };

const NEW: [string, Record<string, unknown>][] = [
  ['outputs of an agent', { name: 'Release', stages: { read: { does: { agent: 'Writer' }, prompt: 'Read.', outputs: flag, to: [{ stage: 'ship' }] }, ship } }],
  ['outputs of a command', { name: 'Release', stages: { ship: { ...ship, outputs: flag } } }],
  ['steps after a stage', { name: 'Release', stages: { ship: { ...ship, after: [{ action: 'notify', channel: 'Kestrel', text: '{{this.error}}', on: 'fail' }] } } }],
  ['a step after a stage that uses no other new key and says nothing but what it does', { name: 'Release', stages: { ship: { ...ship, after: [{ action: 'store', collection: 'times', id: '{{this.key}}', write: { ended: '{{this.endedAt}}' } }] } } }],
  ['env', { name: 'Release', stages: { ship: { ...ship, env: { RUN: '{{run.id}}' } } } }],
];

describe('the parser released before format 2', () => {
  it.each(NEW)('refuses a stored definition with %s, and would have run it without them', (_name, raw) => {
    const text = textOf(raw);
    for (const w of [released.STORED, known]) expect(released.parseWorkflow(text, w)).toMatchObject({ ok: false, problem: 'start: write it as text.' });
    // Why the marker is needed: with the start as text, the same definition is read, and what is new in it is dropped.
    const plain = { ...JSON.parse(text), start: JSON.parse(text).start.stage };
    const read = released.parseWorkflow(plain, released.STORED);
    expect(read.ok).toBe(true);
    if (read.ok) expect(released.workflowText(read.workflow)).not.toMatch(/outputs|"env"|after/);
  });

  it('refuses a condition on a failure way, marker or not', () => {
    const text = textOf({ name: 'Ship', options: [{ id: 'live', label: 'Live', kind: 'toggle' }], stages: {
      ship: { does: { command: 'x' }, to: [{ stage: 'end', on: 'pass', when: 'ok' }, { stage: 'back', on: 'fail', when: 'live', if: { field: 'live', on: true } }, { stage: 'end', on: 'fail', when: 'not' }] },
      back: { does: { command: 'y' }, to: end },
    } });
    expect(JSON.parse(text).start).toEqual({ stage: 'ship', format: 2 });
    expect(released.parseWorkflow(text, released.STORED).ok).toBe(false);
    const plain = released.parseWorkflow({ ...JSON.parse(text), start: 'ship' }, released.STORED);
    expect(plain.ok ? '' : plain.problem).toContain('a failure goes where it goes');
  });
});

describe('a definition in format 2 or 3', () => {
  const env = { env: { RUN: '{{run.id}}' } };
  const ways = [{ stage: 'end', on: 'pass', when: 'ok' }, { stage: 'back', on: 'fail', when: 'live', if: { field: 'live', on: true } }, { stage: 'end', on: 'fail', when: 'not' }];
  const all = (after: Record<string, unknown>[]) => ({ name: 'All', options: [{ id: 'live', label: 'Live', kind: 'toggle' }], stages: {
    ship: { ...ship, ...env, outputs: flag, ...(after.length ? { after } : {}), to: ways }, back: { does: { command: 'y' }, to: end },
  } });
  const step = { action: 'store', collection: 'times', id: '{{this.key}}', stepId: 'times', read: ['last'], on: 'always' };
  it.each<[string, 2 | 3, Record<string, unknown>]>([
    ...NEW.map(([name, raw]): [string, 2 | 3, Record<string, unknown>] => [name, JSON.stringify(raw).includes('"after"') ? 3 : 2, raw]),
    ['outputs, env and a condition on a failure way together', 2, all([])],
    ['those with steps', 3, all([step, { action: 'notify', channel: 'Kestrel', text: '{{this.last}}', if: { field: 'this.announce', on: true }, required: true }])],
  ])('with %s is stored in format %i and reads back the same', (_name, format, raw) => {
    const text = textOf(raw);
    expect(JSON.parse(text).start).toMatchObject({ format });
    for (const w of [STORED, known]) {
      const back = parseWorkflow(text, w);
      expect(back.ok ? workflowText(back.workflow) : back.problem).toBe(text);
    }
  });
});

describe('a definition that uses nothing new', () => {
  const OLD: Record<string, unknown>[] = [
    { name: 'Plain', stages: { a: { does: { command: 'a' }, to: end } } },
    // Every key a definition could hold before format 2.
    { name: 'Everything', project: 'all', on: ['m1'], quiet: true, archiveOnSuccess: true, keepFailedRunDays: 3, start: 'triage', limits: { stages: 30, minutes: 90 },
      options: [{ id: 'live', label: 'Live', kind: 'toggle', default: true }, { id: 'v', label: 'Version', kind: 'choice', values: ['4.0', '4.1'], required: true }],
      stages: {
        triage: { name: 'Triage', does: { role: 'build' }, prompt: 'Look.', retries: 2, timeoutMinutes: 5, preset: 'p1', readOnly: true, card: { compose: true }, to: [{ stage: 'ask', when: 'Decide' }, { stage: 'end', when: 'Gave up', on: 'fail', as: 'failed' }] },
        ask: { does: { gate: true }, prompt: 'Go?', card: { from: 'triage', expiresMinutes: 30 }, form: [{ id: 'why', label: 'Why', kind: 'text', max: 100 }], to: [{ stage: 'ship', when: 'Yes', decision: { role: 'approve', note: 'none' } }, { stage: 'end', when: 'No', decision: { role: 'decline', note: 'optional' } }] },
        ship: { does: { command: 'ship' }, requires: 'ask', secrets: { TOKEN: 'Deploy key' }, artifacts: ['deploy.sh'], endSuccessfullyOn: [10], to: [{ stage: 'polish', when: 'ok', on: 'pass' }, { stage: 'tell', when: 'no', on: 'fail' }] },
        polish: { does: { role: 'build' }, prompt: 'Tidy.', same: 'triage', partOf: 'triage', only: { all: [{ field: 'live', on: true }, { not: { field: 'v', equals: '4.0' } }] }, to: [{ stage: 'tell' }] },
        tell: { does: { action: 'notify', channel: 'Kestrel' }, prompt: '{{ship.summary}} {{ask.why}}', to: [{ stage: 'end', when: 'x', as: 'done' }] },
      } },
  ];
  it.each(OLD.map((raw) => [raw.name, raw] as const))('%s is stored byte for byte as before', (_name, raw) => {
    const text = textOf(raw);
    const before = released.parseWorkflow(raw, known);
    if (!before.ok) throw new Error(before.problem);
    expect(text).toBe(released.workflowText(before.workflow));
    const back = parseWorkflow(text, STORED);
    expect(back.ok && workflowText(back.workflow)).toBe(text);
  });
});
