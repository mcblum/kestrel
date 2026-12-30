// The strand check against the engine itself: workflows made at random, each one the parser takes walked with
// `workflowStep` through everything its stages can answer. From wherever a run gets to, the end must be in reach. The
// check models what the engine does (which way it picks, what a stage has answered by then), so this is what notices when
// the two part ways. Seeded, so a failure is the same failure again.
import { expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '../core/roles.ts';
import { closingSteps, stepUnderWay, type AfterResult } from './workflow-closing.ts';
import type { Answers } from './workflow-fields.ts';
import { newRun, workflowStep, type Run, type RunEvent } from './workflow-run.ts';
import { parseWorkflow, workflowText, STORED, type Workflow } from './workflow.ts';

type Raw = Record<string, unknown>;

/** A small seeded generator (mulberry32). */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const KINDS: Record<string, Raw> = {
  hand: { does: { command: 'x' }, outputs: [{ id: 'ok', label: 'OK', kind: 'toggle' }, { id: 'level', label: 'Level', kind: 'choice', values: ['x', 'y'] }] },
  agent: { does: { role: 'build' }, prompt: 'Do.', outputs: [{ id: 'level', label: 'Level', kind: 'choice', required: true, values: ['x', 'y'] }] },
  gate: { does: { gate: true }, prompt: 'Which?', form: [{ id: 'who', label: 'Who', kind: 'choice', required: true, values: ['x', 'y'] }] },
  store: { does: { action: 'store', collection: 'c', id: 'one', read: ['state'] } },
  plain: { does: { command: 'y' } },
};
/** A stage's steps at random: one that reads a value other stages may choose by, then one that may be left out by it. */
function steps(random: () => number): Raw[] {
  const on = (): Raw => ({ on: ['pass', 'fail', 'always'][Math.floor(random() * 3)] });
  const required = (step: Raw): Raw => (step.on === 'pass' && random() < 0.4 ? { ...step, required: true } : step);
  const look = required({ action: 'store', collection: 'c', id: 'one', stepId: 'look', read: ['mark'], ...on(), ...(random() < 0.3 ? { if: { field: 'this.result', equals: 'passed' } } : {}) });
  const tell = required({ action: 'notify', channel: 'Kestrel', text: '{{this.result}}', id: 'tell', ...on(), ...(random() < 0.5 ? { if: random() < 0.5 ? { field: 'this.look', equals: 'passed' } : { field: 'this.mark', equals: 'x' } } : {}) });
  return [look, tell].map((step) => ({ ...step, retries: 0 }));
}
const MARKS = (id: string): Raw[] => [{ field: `${id}.mark`, equals: 'x' }, { field: `${id}.mark`, answered: false }];

const TESTS: Record<string, Raw[]> = {
  hand: [{ field: 'hand.ok', on: true }, { field: 'hand.level', equals: 'x' }, { field: 'hand.level', answered: false }],
  agent: [{ field: 'agent.level', equals: 'x' }, { field: 'agent.level', answered: true }, { field: 'agent.outcome', equals: 'failed' }, { field: 'agent.sentBack', answered: false }],
  gate: [{ field: 'gate.who', equals: 'x' }, { field: 'gate.who', answered: true }],
  store: [{ field: 'store.state', equals: 'x' }, { field: 'store.state', answered: true }],
  plain: [],
};

/**
 * `onlyFails`: no condition names what a stage hands over or its steps read, so only a failure way with a condition has
 * the definition checked by state; a gate that can be gone round or left out is what tells the two checks apart.
 */
function made(random: () => number, stepped: boolean, onlyFails: boolean): Raw {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  const ids = Object.keys(KINDS);
  const after = Object.fromEntries((stepped ? [...ids].sort(() => random() - 0.5).slice(0, 2) : []).filter(() => random() < 0.7).map((id) => [id, steps(random)]));
  // Half of those with steps choose by what a step read and by the gate alone, so it is the steps that have them checked by state.
  const byMarks = stepped && !onlyFails && Object.keys(after).length > 0 && random() < 0.5;
  // One workflow's conditions name three stages' answers at most: every answer more multiplies the states a run can be in.
  const asked = [...ids].sort(() => random() - 0.5).slice(0, 3);
  const test = (id: string, own: boolean): Raw => {
    if (byMarks) return pick([...(id === 'gate' ? [] : TESTS.gate!), ...Object.keys(after).filter((other) => other !== id).flatMap(MARKS), { field: 'agent.outcome', equals: 'failed' }].filter((t) => t.field !== `${id}.outcome`));
    if (onlyFails) return pick(id !== 'gate' && random() < 0.8 ? TESTS.gate! : TESTS.agent!.filter((t) => t.field === 'agent.outcome'));
    const testsOf = (from: readonly string[]): Raw[] => from.filter((other) => other !== id).flatMap((other) => [...TESTS[other]!, ...(after[other] ? MARKS(other) : [])]);
    const tests = testsOf(asked).length ? testsOf(asked) : testsOf(ids);
    const one = own && asked.includes(id) && random() < 0.6 ? pick(TESTS[id]!.filter((t) => !/outcome|sentBack/.test(String(t.field)))) : pick(tests);
    return random() < 0.25 ? { not: one } : one;
  };
  const stages = Object.fromEntries(ids.map((id) => {
    const to: Raw[] = [];
    const places = [...ids.filter((other) => other !== id), 'end'].sort(() => random() - 0.5);
    const ways = 1 + Math.floor(random() * 3);
    for (let i = 0; i < ways; i++) to.push({ stage: places.pop(), when: `w${i}`, ...(i < ways - 1 || random() < (onlyFails ? 0.4 : 0.1) ? { if: test(id, id === 'hand' || id === 'agent') } : {}) });
    if (id !== 'gate' && random() < 0.5) {
      if (random() < (onlyFails ? 0.8 : 0.4)) to.push({ stage: places.pop(), when: 'f0', on: 'fail', if: test(id, false) });
      to.push({ stage: places.pop() ?? 'end', when: 'f', on: 'fail' });
    }
    return [id, { ...KINDS[id], retries: 0, ...(after[id] ? { after: after[id] } : {}), ...(random() < 0.2 ? { only: test(id, false) } : {}), to }];
  }));
  return { name: 'Made', start: pick(ids), limits: { stages: 100, minutes: 600 }, stages };
}

/** Whether some condition of a definition reads this field of this stage, by its name or as its steps' `this`. No other answer moves a run. */
type Reads = (stage: string, field: string) => boolean;
function readsOf(def: Workflow): Reads {
  const namedIn = (part: unknown): Set<string> => new Set([...JSON.stringify(part ?? null).matchAll(/"field":"([^"]+)"/g)].map((m) => m[1]!));
  const named = namedIn(def.stages);
  const own = new Map(Object.entries(def.stages).map(([id, s]) => [id, namedIn(s.after)]));
  return (stage, field) => named.has(`${stage}.${field}`) || own.get(stage)!.has(`this.${field}`);
}

/**
 * Everything that can come of the stage a run is at, as events: how it passes with each answer, and how it fails. A field
 * no condition reads is answered in one way only: the rest would be the same run over again, and most of the walk's time.
 */
function eventsAt(run: Run, reads: Reads): { pass: boolean; event: RunEvent }[] {
  const stage = run.at!;
  const each = <T>(field: string, all: readonly T[]): readonly T[] => (reads(stage, field) ? all : all.slice(0, 1));
  const step = stepUnderWay(run);
  if (step) {
    const event = (result: AfterResult): RunEvent => ({ type: 'step', stage, attempt: step.attempt, step: step.id, try: step.try, result });
    const found: readonly Answers[] = step.id === 'look' ? each<Answers>('mark', [{}, { mark: 'x' }, { mark: 'z' }]) : [{}];
    return [...found.map((answers) => ({ pass: run.closing!.result === 'passed', event: event({ outcome: 'done', line: 'ok', answers }) })), { pass: run.closing!.result === 'passed' && !step.step.required, event: event({ outcome: 'failed', reason: 'no' }) }];
  }
  const levels = each('level', [{ level: 'x' }, { level: 'y' }]);
  const done = (event: RunEvent) => ({ pass: true, event });
  switch (stage) {
    case 'hand':
      return [...each('ok', [true, false]).flatMap((ok) => each<Answers>('level', [{}, ...levels]).map((l) => done({ type: 'exit', stage, code: 0, output: '', values: { ok, ...l } }))), { pass: false, event: { type: 'exit', stage, code: 1, output: '' } }];
    case 'agent':
      return [
        ...levels.flatMap((values) => [null, ...run.def.stages.agent!.to.map((t) => t.stage)].map((to) => ({ pass: false, event: { type: 'report', stage, report: { outcome: 'done', to, summary: '', evidence: [], values } } as RunEvent }))),
        { pass: false, event: { type: 'report', stage, report: { outcome: 'failed', to: null, summary: '', evidence: [] } } },
      ];
    case 'gate':
      return each('who', ['x', 'y']).flatMap((who) => run.def.stages.gate!.to.map((t) => ({ pass: false, event: { type: 'answer', stage, to: t.stage, answers: { who } } as RunEvent })));
    case 'store':
      return [...each<Answers>('state', [{}, { state: 'x' }, { state: 'z' }]).map((answers) => done({ type: 'action', stage, result: { outcome: 'done', answers } })), { pass: false, event: { type: 'action', stage, result: { outcome: 'failed', reason: 'no', final: true } } }];
    default:
      return [done({ type: 'exit', stage, code: 0, output: '' }), { pass: false, event: { type: 'exit', stage, code: 1, output: '' } }];
  }
}

/** Where a run of this workflow can get to and never reach the end from, or null. */
function trap(def: Workflow): string | null {
  const reads = readsOf(def);
  const keyOf = (run: Run): string => JSON.stringify([run.at, run.closing ? [run.closing.result, run.closing.to, run.closing.step, closingSteps(run).map((s) => s.state)] : null, Object.entries(run.answers).sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, given]) => [id, Object.entries(given).filter(([field]) => reads(id, field)).sort(([a], [b]) => (a < b ? -1 : 1))])]);
  const first = workflowStep(newRun({ id: 'r', workflow: { id: 'w', version: 1, name: def.name }, def, machine: 'm', lead: 'l', project: 'p', input: { kind: 'session', text: '', session: 'l' } }, 0), { type: 'started' }, 1).run;
  // The counters that end a run after so many stages, and the time it took, are no part of where it is.
  // What the stage it is at is up to stays: without it the run has no visit to close.
  const fresh = (run: Run): Run => ({ ...run, visits: 1, activeMs: 0, updatedAt: 1, history: run.closing ? run.history.slice(-1) : [], stages: run.at ? { [run.at]: run.stages[run.at]! } : {} });
  const from = new Map<string, Set<string>>();
  const seen = new Map<string, Run>();
  const queue: Run[] = [];
  const go = (run: Run, before: string | null, pass: boolean): string | null => {
    if (run.state === 'stopped') return pass ? `passed and stopped: ${run.reason}` : null;
    const key = run.state === 'ended' ? 'end' : keyOf(run);
    if (before !== null) from.set(key, (from.get(key) ?? new Set()).add(before));
    if (key !== 'end' && !seen.has(key)) (seen.set(key, fresh(run)), queue.push(fresh(run)));
    return null;
  };
  const lost = go(first, null, true);
  if (lost) return lost;
  for (const run of queue) {
    const key = keyOf(run);
    for (const { pass, event } of eventsAt(run, reads)) {
      const next = workflowStep(run, event, 2);
      if (next.act.type === 'tell') continue;
      const problem = go(next.run, key, pass);
      if (problem) return `${key} ${problem}`;
    }
  }
  const ends = new Set(['end']);
  for (const at of ends) for (const before of from.get(at) ?? []) ends.add(before);
  // A run that failed with no way for it stops once its steps are over: that is no trap.
  return [...seen].find(([key, run]) => !ends.has(key) && !run.closing?.stop)?.[0] ?? null;
}

it.each([['', false, false, 150], [' with steps after its stages', true, false, 210], [' with steps, where only a failure way has it checked by state,', true, true, 600]] as const)('takes no workflow%s a run can be trapped in, and reads back each one it takes', (_words, stepped, onlyFails, many) => {
  const random = seeded(20_261_230);
  const taken = { yes: 0, no: 0, steps: 0, both: 0 };
  for (let i = 0; i < many; i++) {
    const raw = made(random, stepped, onlyFails);
    const parsed = parseWorkflow(raw, { roles: BUILT_IN_ROLES, agents: [] });
    if (!parsed.ok) {
      taken.no += 1;
      continue;
    }
    taken.yes += 1;
    const back = parseWorkflow(workflowText(parsed.workflow), STORED);
    expect(back.ok ? null : back.problem, workflowText(parsed.workflow)).toBeNull();
    const conditions = JSON.stringify(parsed.workflow.stages);
    // A workflow whose conditions name no output, with no failure way that has one, is judged as before there were any.
    const failsByCondition = Object.values(parsed.workflow.stages).some((s) => s.to.some((t) => t.on === 'fail' && t.if));
    const hasSteps = Object.values(parsed.workflow.stages).some((s) => s.after);
    if (hasSteps) taken.steps += 1;
    if (hasSteps && failsByCondition) taken.both += 1;
    if (failsByCondition || /"field":"(?:(?:hand|agent)\.(?:ok|level)|(?!this\.)\w+\.mark)"/.test(conditions)) expect(trap(parsed.workflow), workflowText(parsed.workflow)).toBeNull();
  }
  // Both happen often enough for this to say something.
  expect(taken.yes).toBeGreaterThan(stepped ? 25 : 40);
  expect(taken.no).toBeGreaterThan(stepped ? 25 : 40);
  expect(taken.steps).toBeGreaterThan(stepped ? 25 : -1);
  // Steps and a failure way with a condition in one definition, which one check judges.
  expect(taken.both).toBeGreaterThan(stepped ? 10 : -1);
}, 60_000);
