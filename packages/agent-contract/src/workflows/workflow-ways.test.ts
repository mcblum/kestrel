// A failure that chooses its way (workflow-ways.ts), what a definition with outputs, env or such ways is refused for, the
// check that no combination of values strands a run (workflow-stranded.ts), and the stored format (workflow-format.ts).
import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '../core/roles.ts';
import { draftOf } from './workflow-format.ts';
import { newRun, workflowStep, type Run, type RunEvent } from './workflow-run.ts';
import { parseWorkflow, STORED, workflowText, type Workflow } from './workflow.ts';

const VERIFY = { id: 'checker', name: 'Checker', kind: 'verify' as const, about: '' };
const known = { roles: [...BUILT_IN_ROLES, VERIFY], agents: [{ id: 'qa', name: 'QA', role: 'checker' }] };
type Raw = Record<string, unknown>;
const define = (raw: Raw): Workflow => {
  const parsed = parseWorkflow(raw, known);
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.workflow;
};
const problem = (raw: Raw): string => {
  const parsed = parseWorkflow(raw, known);
  return parsed.ok ? 'it parsed' : parsed.problem;
};
const runOf = (def: Workflow): Run => newRun({ id: 'r1', workflow: { id: 'w1', version: 1, name: def.name }, def, machine: 'm1', lead: 'lead', project: 'p1', input: { kind: 'session', text: 'Ship it.', session: 'lead' } }, 0);
const after = (def: Workflow, events: RunEvent[]): Run => events.reduce((run, event) => workflowStep(run, event, run.updatedAt + 1_000).run, runOf(def));

const LIVE = [{ id: 'live', label: 'Live', kind: 'toggle' }];
const live = { field: 'live', on: true };
const end = [{ stage: 'end' }];

describe('a failure that chooses its way', () => {
  const ways = [
    { stage: 'end', on: 'pass', when: 'ok' },
    { stage: 'rollback', on: 'fail', when: 'It was live', if: live },
    { stage: 'tell', on: 'fail', when: 'It was not' },
  ];
  const withWays = (does: Raw, prompt = '') => define({ name: 'Ship', options: LIVE, stages: {
    ship: { does, prompt, retries: 0, to: ways },
    rollback: { does: { command: './rollback.sh' }, to: end },
    tell: { does: { action: 'notify', channel: 'Kestrel' }, prompt: 'Not shipped.', to: end },
  } });
  const cases: [string, Workflow, RunEvent][] = [
    ['an agent\'s report', withWays({ role: 'build' }, 'Ship.'), { type: 'report', stage: 'ship', report: { outcome: 'failed', to: null, summary: 'no', evidence: [] } }],
    ['a command\'s exit', withWays({ command: './ship.sh' }), { type: 'exit', stage: 'ship', code: 2, output: '' }],
    ['an action', withWays({ action: 'notify', channel: 'Kestrel' }, 'Shipping.'), { type: 'action', stage: 'ship', result: { outcome: 'failed', reason: 'no' } }],
  ];
  it.each(cases)('%s takes the first open one', (_name, def, event) => {
    for (const [on, to] of [[true, 'rollback'], [false, 'tell']] as const) {
      expect(after(def, [{ type: 'started', options: { live: on } }, event]).at).toBe(to);
    }
  });

  const pass = { stage: 'end', on: 'pass', when: 'ok' };
  const stage = (to: Raw[], over: Raw = {}): Raw => ({ name: 'Ship', options: LIVE, stages: { ship: { does: { command: 'x' }, retries: 0, to, ...over }, a: { does: { command: 'a' }, to: end }, b: { does: { command: 'b' }, to: end } } });
  it('refuses a condition on the last or only one, one behind a way always open, and one on its own values', () => {
    expect(problem(stage([{ ...pass, stage: 'b' }, { stage: 'a', on: 'fail', when: 'x', if: live }]))).toContain('stages.ship.to[1].if: the last failure way takes no condition');
    expect(problem(stage([pass, { stage: 'a', on: 'fail', when: 'x' }, { stage: 'b', on: 'fail', when: 'y' }]))).toContain('stages.ship.to[2]: it is never taken');
    expect(problem(stage([pass, { stage: 'a', on: 'fail', when: 'x', if: { field: 'ship.n', on: true } }, { stage: 'b', on: 'fail', when: 'y' }], { outputs: [{ id: 'n', label: 'N', kind: 'toggle' }] }))).toContain('a stage that failed handed nothing over');
  });

  it('still reads a stored definition with two that carry no condition, and takes the first, as it did', () => {
    const stored = parseWorkflow(stage([pass, { stage: 'a', on: 'fail', when: 'x' }, { stage: 'b', on: 'fail', when: 'y' }]), STORED);
    if (!stored.ok) throw new Error(stored.problem);
    expect(after(stored.workflow, [{ type: 'started' }, { type: 'exit', stage: 'ship', code: 1, output: '' }]).at).toBe('a');
    expect(JSON.parse(workflowText(stored.workflow)).start).toBe('ship');
  });
});

describe('a stage skipped', () => {
  const okOn = { field: 'a.ok', on: true };
  const skipped = (test: Raw, isLive: boolean) => {
    const def = define({ name: 'Ship', options: LIVE, stages: {
      a: { does: { command: 'a' }, outputs: [{ id: 'ok', label: 'OK', kind: 'toggle' }, { id: 'size', label: 'Size', kind: 'number', min: 0, max: 9, required: true }], to: [{ stage: 'ship', when: 'go', if: test }, { stage: 'hold', when: 'else' }] },
      ship: { does: { command: 'ship' }, to: end },
      hold: { does: { command: 'hold' }, to: end },
    } });
    return after(def, [{ type: 'started', options: { live: isLive } }, { type: 'skip', to: 'ship' }]).at;
  };
  it('may go where its values could have sent it, and never where another answer closes the way', () => {
    expect(skipped({ all: [live, okOn] }, true)).toBe('ship');
    expect(skipped({ all: [live, okOn] }, false)).toBe('a');
    expect(skipped({ any: [live, okOn] }, false)).toBe('ship');
    expect(skipped({ not: { any: [{ not: live }, okOn] } }, false)).toBe('a');
  });
  it('never goes where no values it may hand over would', () => {
    expect(skipped({ all: [okOn, { field: 'a.ok', on: false }] }, true)).toBe('a');
    expect(skipped({ all: [okOn, { field: 'a.size', answered: false }] }, true)).toBe('a');
    expect(skipped({ all: [okOn, { field: 'a.size', equals: 4 }] }, true)).toBe('ship');
  });
});

describe('a definition refused', () => {
  const OUTPUTS = [{ id: 'announce', label: 'Worth announcing', kind: 'toggle' }];
  const read = (over: Raw): Raw => ({ read: { does: { role: 'build' }, prompt: 'Read.', outputs: OUTPUTS, to: [{ stage: 'ship' }], ...over } });
  const ship = (over: Raw): Raw => ({ ship: { does: { command: './ship.sh' }, to: end, ...over } });
  const flow = (stages: Raw): Raw => ({ name: 'Release', start: 'read', stages: { ...read({}), ...ship({}), ...stages } });
  const announced = { stage: 'ship', when: 'a', if: { field: 'read.announce', on: true } };
  it.each<[string, Raw, string]>([
    ['outputs on a gate', { ship: { does: { gate: true }, prompt: 'x', outputs: OUTPUTS, to: [{ stage: 'end', when: 'y' }] } }, 'stages.ship.outputs: only a role, agent or command stage hands over values: a gate asks'],
    ['an output named as an outcome is', read({ outputs: [{ id: 'outcome', label: 'x', kind: 'text' }] }), 'stages.read.outputs[0].id: "outcome" is already'],
    ['an output named summary', ship({ outputs: [{ id: 'summary', label: 'x', kind: 'text' }] }), 'stages.ship.outputs[0].id'],
    ['a required output with an empty default', ship({ outputs: [{ id: 'tags', label: 'x', kind: 'choices', values: ['a', 'b'], required: true, default: [] }] }), 'stages.ship.outputs[0].default: "tags" is required, and a blank default is no value'],
    ['a required output with a blank default', read({ outputs: [{ id: 'note', label: 'x', kind: 'text', required: true, default: ' ' }] }), 'stages.read.outputs[0].default: "note" is required'],
    ['outputs on a verify role', read({ does: { role: 'Checker' } }), 'stages.read.outputs: a verify stage finishes with verify_report'],
    ['outputs on an agent that verifies', read({ does: { agent: 'QA' } }), 'stages.read.outputs: a verify stage finishes with verify_report'],
    ['a way behind one that is always open, where Kestrel picks', { ...read({ to: [announced, { stage: 'other', when: 'b' }, { stage: 'end', when: 'c' }] }), other: { does: { command: 'o' }, to: end } }, 'stages.read.to[2]: it is never taken, since the way before it has no condition. A way here tests what this stage hands over'],
    ['a way on its own outcome', read({ to: [{ stage: 'ship', when: 'a', if: { field: 'read.outcome', equals: 'done' } }, { stage: 'end', when: 'b' }] }), 'is what this stage comes to'],
    ['only on its own output', read({ only: { field: 'read.announce', on: true } }), 'this stage\'s own answer'],
    ['env on an agent', read({ env: { A: 'b' } }), 'stages.read.env: only a command stage'],
    ['a variable of the shell', ship({ env: { PATH: 'b' } }), 'stages.ship.env.PATH'],
    ['a variable of Kestrel\'s', ship({ env: { KESTREL_RUN_ID: 'b' } }), 'stages.ship.env.KESTREL_RUN_ID'],
    ['a variable a secret fills', ship({ env: { KEY: 'b' }, secrets: { KEY: 'Store key' } }), 'the stage\'s secrets already fill'],
    ['a value that is no text', ship({ env: { KEY: 4 } }), 'stages.ship.env.KEY: write it as text'],
    ['too many variables', ship({ env: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`V${i}`, 'x'])) }), 'stages.ship.env: at most 16'],
    ['a reference to nothing', ship({ env: { KEY: '{{read.nothing}}' } }), 'there is nothing called "{{read.nothing}}"'],
    ['a reference to itself', ship({ env: { KEY: '{{ship.summary}}' } }), 'what this stage itself comes to'],
    ['a link for a person', ship({ env: { KEY: '{{read.artifactUrl}}' } }), 'a link for a person'],
    ['a value in the command\'s text', ship({ does: { command: './ship.sh {{read.announce}}' } }), 'stages.ship.does.command: "{{read.announce}}" is not filled in here: a value reaches a command through "env"'],
    ...['id', 'workflow'].map((id): [string, Raw, string] => [`an output of a stage named run called ${id}`, { ship: { does: { command: 'x' }, to: [{ stage: 'run' }] }, run: { does: { command: 'r' }, outputs: [{ id: 'ok', label: 'x', kind: 'toggle' }, { id, label: 'x', kind: 'text' }], to: end } }, `stages.run.outputs[1].id: "run.${id}" is already the run's own`]),
  ])('%s', (_name, stages, why) => {
    expect(problem(flow(stages))).toContain(why);
  });

  it('takes any other output of a stage named run, those names on another stage, and the run\'s own in a text', () => {
    const text = (id: string, output: string): Raw => ({ name: 'Names', stages: {
      [id]: { does: { command: 'a' }, outputs: [{ id: output, label: 'x', kind: 'text' }], to: [{ stage: 'b' }] },
      b: { does: { command: 'b' }, env: { VALUE: `{{${id}.${output}}}`, RUN: '{{run.id}} {{run.workflow}}' }, to: end },
    } });
    expect(problem(text('run', 'version'))).toBe('it parsed');
    expect(problem(text('build', 'id'))).toBe('it parsed');
  });

  it('leaves a command\'s own braces alone, and reads back a stored one that names something of the run', () => {
    expect(problem(flow(ship({ does: { command: 'docker ps --format "{{.Names}} {{end}} {{json .}}"' } })))).toBe('it parsed');
    const old = { name: 'Old', stages: { a: { does: { command: 'echo {{run.id}}' }, to: end } } };
    expect(problem(old)).toContain('through "env"');
    expect(parseWorkflow(old, STORED).ok).toBe(true);
  });
});

describe('no combination of values strands a run', () => {
  const level = { id: 'level', label: 'Level', kind: 'choice', values: ['high', 'low'] };
  const way = (stage: string, equals?: string): Raw => ({ stage, when: equals ?? 'else', ...(equals ? { if: { field: 'read.level', equals } } : {}) });
  const flow = (to: Raw[], more: Raw = {}, outputs: Raw[] = [{ ...level, required: true }]): Raw => ({ name: 'Triage', stages: { read: { does: { role: 'build' }, prompt: 'Read.', outputs, to }, ...more } });
  const command = (to: Raw[]): Raw => ({ does: { command: 'x' }, to });
  const a = { a: command(end) };

  it('takes ways that cover every value a pass can hand over, and refuses ones that do not', () => {
    const both = [way('a', 'high'), way('end', 'low')];
    expect(problem(flow(both, a))).toBe('it parsed');
    expect(problem(flow([way('a', 'high')], a))).toContain('stages.read.to: with "read: Level" low, none of its ways is open');
    expect(problem(flow(both, a, [level]))).toContain('"read: Level" not answered, none of its ways is open');
    expect(problem(flow(both, a, [{ ...level, default: 'low' }]))).toBe('it parsed');
  });

  it('refuses a later stage with no way for a value that is missing, since the stage may have been skipped', () => {
    expect(problem(flow([way('a')], { a: command([way('end', 'high'), way('b', 'low')]), b: command(end) }))).toContain('stages.a.to: with "read: Level" not answered, none of its ways is open. What a stage hands over or answers may be missing');
    expect(problem(flow([way('a')], { a: command([way('end', 'high'), way('b')]), b: command(end) }))).toBe('it parsed');
  });

  it('takes a loop that a new value leaves, and refuses one that no value then can', () => {
    const loop = (check: Raw[], more: Raw = {}) => flow([way('fix', 'high'), way('check', 'low'), { stage: 'end', on: 'fail', when: 'no' }], { fix: command([{ stage: 'read' }]), check: command(check), ...more });
    expect(problem(loop(end))).toBe('it parsed');
    // "check" is reached only with low and leaves only with high: it and "spin" go round for good.
    expect(problem(loop([way('end', 'high'), way('spin')], { spin: command([{ stage: 'check' }]) }))).toContain('stages.check: with "read: Level" low, there is no way from this stage to the end');
  });

  it('checks a way that only a failure before anything was handed over takes', () => {
    // Failed, "read" hands nothing over, so "wait" never opens its way to the end.
    const failing = flow([way('end', 'high'), way('end2', 'low'), { stage: 'wait', on: 'fail', when: 'failed' }], {
      end2: command(end),
      wait: command([{ stage: 'end', when: 'x', if: { field: 'read.level', answered: true } }, { stage: 'again', when: 'y' }]), again: command([{ stage: 'wait' }]),
    });
    expect(problem(failing)).toContain('with "read: Level" not answered, there is no way from this stage to the end');
  });

  it('follows the failure way each answer opens', () => {
    const def = (back: string): Raw => ({ name: 'Ship', options: LIVE, stages: {
      ship: { does: { command: 'x' }, to: [{ stage: 'hold', on: 'pass', when: 'ok' }, { stage: 'hold', on: 'fail', when: 'f', if: live }, { stage: 'end', on: 'fail', when: 'g' }] },
      hold: command([{ stage: back }]),
    } });
    expect(problem(def('end'))).toBe('it parsed');
    // Live, a failure and a pass both go to "hold" and back: only the way that is not taken leads out.
    expect(problem(def('ship'))).toContain('with "Live" on, there is no way from this stage to the end');
  });

  const ok = { id: 'ok', label: 'OK', kind: 'toggle' };
  const okOn = { field: 'a.ok', on: true };
  /** "a" hands over ok; "b" goes to "c" when it is on, else ends; "c" goes back to `back`. */
  const loop = (b: Raw, back: string): Raw => ({ name: 'Loop', stages: {
    a: { does: { command: 'a' }, outputs: [ok], to: [{ stage: 'b' }] },
    b: { ...b, to: [{ stage: 'c', when: 'again', if: okOn }, { stage: 'end', when: 'done' }] },
    c: { does: { command: 'c' }, to: [{ stage: back }] },
  } });
  it.each<[string, Raw]>([
    ['command', { does: { command: 'b' } }],
    ['action', { does: { action: 'notify', channel: 'Kestrel' }, prompt: 'Told.' }],
  ])('refuses a loop whose only exit is a way the %s in it never takes', (_name, b) => {
    expect(problem(loop(b, 'b'))).toContain('"a: OK" on, there is no way from this stage to the end');
    expect(problem(loop(b, 'a'))).toBe('it parsed');
  });

  it('takes the same loop where an agent or a person chooses, or an exit code ends the run', () => {
    expect(problem(loop({ does: { role: 'build' }, prompt: 'Choose.' }, 'b'))).toBe('it parsed');
    expect(problem(loop({ does: { gate: true }, prompt: 'Which?' }, 'b'))).toBe('it parsed');
    expect(problem(loop({ does: { command: 'b' }, endSuccessfullyOn: [10] }, 'b'))).toBe('it parsed');
  });

  it('counts what a stage in the loop answers as new each time round, and only as it can be', () => {
    const round = (look: Raw, ways: Raw[]): Raw => ({ name: 'Round', stages: {
      a: { does: { command: 'a' }, outputs: [ok], to: [{ stage: 'look', when: 'x', if: okOn }, { stage: 'end', when: 'y' }] },
      look: { ...look, to: [{ stage: 'b' }] },
      b: { does: { command: 'b' }, to: ways },
    } });
    // The store says "busy" until it does not, so the loop ends.
    const store = { does: { action: 'store', collection: 'c', id: 'one', read: ['state'] } };
    expect(problem(round(store, [{ stage: 'look', when: 'wait', if: { field: 'look.state', equals: 'busy' } }, { stage: 'end', when: 'done' }]))).toBe('it parsed');
    // A session that passed never came to "failed", so that way out is none.
    const judged = (equals: string) => round({ does: { role: 'build' }, prompt: 'Look.' }, [{ stage: 'end', when: 'out', if: { field: 'look.outcome', equals } }, { stage: 'look', when: 'again' }]);
    expect(problem(judged('approved'))).toBe('it parsed');
    expect(problem(judged('failed'))).toContain('there is no way from this stage to the end');
  });

  it('checks a loop back to the stage at the most combinations in good time', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, label: `T${i}`, kind: 'toggle' }));
    const all = many.map((f) => ({ field: `read.${f.id}`, on: true }));
    const started = Date.now();
    expect(problem(flow([{ stage: 'end', when: 'x', if: { all } }, way('a')], { a: command([{ stage: 'read' }]) }, many))).toBe('it parsed');
    // Every value for every value it had before is 16 million steps, many times this.
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it('counts a number between those named, unless only whole ones are taken, and still reads a stored option that forgot it', () => {
    const share = (over: Raw = {}): Raw => ({ id: 'share', label: 'Share', kind: 'number', min: 0, max: 1, required: true, ...over });
    const both = (field: string): Raw[] => [{ stage: 'end', when: '0', if: { field, equals: 0 } }, { stage: 'other', when: '1', if: { field, equals: 1 } }];
    const other = { other: command(end) };
    expect(problem(flow(both('read.share'), other, [share()]))).toContain('"read: Share" 0.5, none of its ways is open');
    expect(problem(flow(both('read.share'), other, [share({ whole: true })]))).toBe('it parsed');
    expect(problem(flow(both('read.share'), other, [share({ whole: true, min: -0.5 })]))).toBe('it parsed');
    const option = { name: 'Old', options: [share()], stages: { a: command(both('share')), ...other } };
    expect(problem(option)).toContain('"Share" 0.5, none of its ways is open');
    expect(parseWorkflow(option, STORED).ok).toBe(true);
  });

  it('takes a session\'s report as always saying how often it was sent back and what failed, and drawings only where there were some', () => {
    const until = (field: string): Raw => ({ name: 'Look', stages: {
      a: { does: { command: 'a' }, outputs: [ok], to: [{ stage: 'look', when: 'x', if: okOn }, { stage: 'end', when: 'y' }] },
      look: { does: { role: 'build' }, prompt: 'Look.', to: [{ stage: 'b' }] },
      b: { does: { command: 'b' }, to: [{ stage: 'end', when: 'out', if: { field: `look.${field}`, answered: false } }, { stage: 'look', when: 'again' }] },
    } });
    for (const field of ['outcome', 'sentBack', 'failures']) expect(problem(until(field))).toContain('there is no way from this stage to the end');
    expect(problem(until('drawings'))).toBe('it parsed');
  });

  it('gives a store step that failed nothing it did not read, and leaves it what it read before', () => {
    const state = { field: 'look.state', answered: true };
    // Failing, "look" goes to "b", which goes round with "c" for good once a state was read.
    const reads = (done: string, more: Raw = {}): Raw => ({ name: 'Read', stages: {
      a: { does: { command: 'a' }, outputs: [ok], to: [{ stage: 'look', when: 'x', if: okOn }, { stage: 'end', when: 'y' }] },
      look: { does: { action: 'store', collection: 'c', id: 'one', read: ['state'] }, to: [{ stage: done, on: 'pass', when: 'read' }, { stage: 'b', on: 'fail', when: 'not read' }] },
      b: { does: { command: 'b' }, to: [{ stage: 'c', when: 'round', if: state }, { stage: 'end', when: 'out' }] },
      c: { does: { command: 'c' }, to: [{ stage: 'b' }] },
      ...more,
    } });
    expect(problem(reads('end'))).toBe('it parsed');
    // Read once and then come round to, it fails with the state of the visit before.
    expect(problem(reads('again', { again: { does: { command: 'd' }, to: [{ stage: 'look' }] } }))).toContain('"look: Stored state" answered otherwise, there is no way from this stage to the end');
  });

  it('checks a store step in a loop in good time, though what it read before counts', () => {
    const read = Array.from({ length: 6 }, (_, i) => `f${i}`);
    const every = read.map((id) => ({ field: `look.${id}`, equals: 'x' }));
    const started = Date.now();
    expect(problem({ name: 'Many', stages: {
      a: { does: { command: 'a' }, outputs: [ok, { ...ok, id: 'n' }], to: [{ stage: 'look', when: 'x', if: { all: [okOn, { field: 'a.n', on: true }] } }, { stage: 'end', when: 'y' }] },
      look: { does: { action: 'store', collection: 'c', id: 'one', read }, to: [{ stage: 'end', when: 'all', if: { all: every } }, { stage: 'look2', when: 'else' }, { stage: 'look2', on: 'fail', when: 'no' }] },
      look2: { does: { command: 'b' }, to: [{ stage: 'look' }] },
    } })).toBe('it parsed');
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it('reads back every definition it takes, a whole number with a fractional bound included', () => {
    const def = { name: 'Bounds', options: [{ id: 'n', label: 'N', kind: 'number', min: -0.5, max: 1, whole: true, required: true }], stages: { a: command([{ stage: 'end', when: '0', if: { field: 'n', equals: 0 } }, { stage: 'other', when: '1', if: { field: 'n', equals: 1 } }]), other: command(end) } };
    const back = parseWorkflow(workflowText(define(def)), STORED);
    expect(back.ok ? 'it parsed' : back.problem).toBe('it parsed');
  });

  it('takes what a gate always answers as there only once it was answered', () => {
    const who = (over: Raw = {}): Raw => ({ id: 'who', label: 'Who', kind: 'text', required: true, ...over });
    const said = { field: 'gate.who', answered: true };
    /** "a" goes round the gate when ok, or always through it; "b" ends once the gate was answered. */
    const flowOf = (field: Raw, first: Raw[], b: Raw[]): Raw => ({ name: 'Gate', stages: {
      a: { does: { command: 'a' }, outputs: [ok], to: first },
      gate: { does: { gate: true }, prompt: 'Who?', form: [field], to: [{ stage: 'b', when: 'go' }] },
      b: { does: { command: 'b' }, to: b },
      c: { does: { command: 'c' }, to: [{ stage: 'b', when: 'x', if: okOn }, { stage: 'b2', when: 'y' }] },
      b2: { does: { command: 'd' }, to: [{ stage: 'b' }] },
    } });
    const round = [{ stage: 'b', when: 'round', if: okOn }, { stage: 'gate', when: 'ask' }];
    const through = [{ stage: 'gate', when: 'ask' }];
    const loops = [{ stage: 'end', when: 'told', if: said }, { stage: 'c', when: 'wait' }];
    for (const field of [who(), who({ required: false, default: 'me' })]) {
      expect(problem(flowOf(field, round, loops))).toContain('"gate: Who" not answered, there is no way from this stage to the end');
      expect(problem(flowOf(field, through, loops))).toBe('it parsed');
      // With no way for a missing answer: refused where the gate can be gone round, as it always was taken where it cannot.
      const only = [{ stage: 'end', when: 'told', if: said }, { stage: 'c', when: 'never', if: { all: [said, okOn] } }];
      expect(problem(flowOf(field, round, only))).toContain('"gate: Who" not answered, none of its ways is open');
      expect(problem(flowOf(field, through, only))).toBe('it parsed');
    }
  });

  it('looks at a gate that was left out as one not answered', () => {
    const def = (last: Raw): Raw => ({ name: 'Left', stages: {
      a: { does: { command: 'a' }, outputs: [ok], to: [{ stage: 'gate' }] },
      gate: { only: okOn, does: { gate: true }, prompt: 'Which?', form: [{ id: 'pick', label: 'Pick', kind: 'choice', required: true, values: ['x', 'y'] }], to: [{ stage: 'b', when: 'go' }] },
      b: { does: { command: 'b' }, to: [{ stage: 'end', when: 'x', if: { field: 'gate.pick', equals: 'x' } }, last] },
      z: { does: { command: 'z' }, to: end },
    } });
    expect(problem(def({ stage: 'z', when: 'y', if: { field: 'gate.pick', equals: 'y' } }))).toContain('"gate: Pick" not answered, none of its ways is open');
    expect(problem(def({ stage: 'z', when: 'y' }))).toBe('it parsed');
  });

  it('looks at a gate that was left out as one not answered where only a failure way has a condition', () => {
    const named = { field: 'g.name', answered: true };
    const def = (b: Raw[], ask: Raw = {}): Raw => ({ name: 'Left', start: 'g', options: [{ id: 'ask', label: 'Ask', kind: 'toggle' }], stages: {
      g: { only: { field: 'ask', on: true }, does: { gate: true }, prompt: 'Name?', form: [{ id: 'name', label: 'Name', kind: 'text', required: true }], to: [{ stage: 'a', when: 'go' }], ...ask },
      a: { does: { command: 'a' }, retries: 0, to: [{ stage: 'end', on: 'pass', when: 'ok' }, { stage: 'c', on: 'fail', when: 'named', if: named }, { stage: 'b', on: 'fail', when: 'else' }] },
      b: command(b),
      c: command(end),
    } });
    const only = [{ stage: 'end', when: 'named', if: named }];
    expect(problem(def(only))).toContain('stages.b.to: with "Ask" off, "g: Name" not answered, none of its ways is open');
    expect(problem(def([...only, { stage: 'c', when: 'else' }]))).toBe('it parsed');
    // Always asked, it is always answered.
    expect(problem(def(only, { only: undefined }))).toBe('it parsed');
  });

  it('counts a blank default of a required answer as no answer', () => {
    const tags = { id: 'tags', label: 'Tags', kind: 'choices', required: true, values: ['x', 'y'], default: [] };
    const said = (field: string): Raw[] => [{ stage: 'end', when: 'some', if: { field, answered: true } }];
    const fails = [{ stage: 'b', on: 'fail', when: 'x', if: live }, { stage: 'c', on: 'fail', when: 'y' }];
    const more = { b: command(end), c: command(end) };
    const asked = (over: Raw): Raw => ({ name: 'Tags', options: [...LIVE, { ...tags, ...over }], stages: { a: command([...said('tags'), ...fails]), ...more } });
    expect(problem(asked({}))).toContain('"Tags" not answered, none of its ways is open');
    expect(problem(asked({ default: undefined }))).toBe('it parsed');
    const gate = (over: Raw): Raw => ({ name: 'Tags', options: LIVE, stages: { g: { does: { gate: true }, prompt: 'Which?', form: [{ ...tags, ...over }], to: [{ stage: 'a', when: 'go' }] }, a: command([...said('g.tags'), ...fails]), ...more } });
    expect(problem(gate({}))).toContain('"g: Tags" not answered, "Live" on, none of its ways is open');
    expect(problem(gate({ default: ['x'] }))).toBe('it parsed');
  });

  it('refuses more combinations than it checks, values handed over counted, and checks the most in good time', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, label: `T${i}`, kind: 'toggle' }));
    const all = many.map((f) => ({ field: `read.${f.id}`, on: true }));
    const wide = (tests: Raw[]) => ({ ...flow([{ stage: 'a', when: 'x', if: { all: tests } }, way('end')], a, many), options: LIVE });
    expect(problem(wide([...all, live]))).toContain('8192 combinations');
    const started = Date.now();
    expect(problem(wide(all))).toBe('it parsed');
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});

describe('the stored format', () => {
  const plain: Raw = { name: 'Plain', stages: { a: { does: { command: 'a' }, to: end } } };
  const withOutputs = (over: Raw): Raw => ({ name: 'x', stages: { a: { does: { command: 'a' }, to: end, ...over } } });
  const flag = { outputs: [{ id: 'n', label: 'N', kind: 'toggle' }] };
  it('is format 2 only where a key of format 2 is used, and reads back the same', () => {
    expect(JSON.parse(workflowText(define(plain))).start).toBe('a');
    for (const over of [{ env: { A: 'b' } }, flag]) {
      const text = workflowText(define(withOutputs(over)));
      expect(JSON.parse(text).start).toEqual({ stage: 'a', format: 2 });
      for (const w of [STORED, known]) {
        const back = parseWorkflow(text, w);
        expect(back.ok && workflowText(back.workflow)).toBe(text);
        expect(back.ok && back.workflow.start).toBe('a');
      }
    }
  });

  it('refuses a format it does not know, saying to update, saved or stored', () => {
    for (const raw of [{ ...plain, format: 3 }, { ...plain, start: { stage: 'a', format: 3 } }]) for (const w of [known, STORED]) {
      const parsed = parseWorkflow(raw, w);
      expect(parsed.ok ? '' : parsed.problem).toContain('written in format 3, and this Kestrel reads up to format 2. Update Kestrel');
    }
    expect(problem({ ...plain, start: { stage: 'a', format: 2, more: 1 } })).toContain('start.more');
    expect(problem({ ...plain, start: { stage: 'b', format: 2 } })).toContain('there is no stage "b"');
    expect(problem({ ...plain, format: 2 })).toBe('it parsed');
  });

  it('gives an editor\'s unfinished draft its start as text', () => {
    expect(draftOf({ start: { stage: 'a', format: 2 } }).start).toBe('a');
    expect(draftOf({ start: 'a' }).start).toBe('a');
  });
});
