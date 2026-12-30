// The strand check against the engine itself: workflows made at random, each one the parser takes walked with
// `workflowStep` through everything its stages can answer. From wherever a run gets to, the end must be in reach. The
// check models what the engine does (which way it picks, what a stage has answered by then), so this is what notices when
// the two part ways. Seeded, so a failure is the same failure again.
import { expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '../core/roles.ts';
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
const TESTS: Record<string, Raw[]> = {
  hand: [{ field: 'hand.ok', on: true }, { field: 'hand.level', equals: 'x' }, { field: 'hand.level', answered: false }],
  agent: [{ field: 'agent.level', equals: 'x' }, { field: 'agent.level', answered: true }, { field: 'agent.outcome', equals: 'failed' }, { field: 'agent.sentBack', answered: false }],
  gate: [{ field: 'gate.who', equals: 'x' }, { field: 'gate.who', answered: true }],
  store: [{ field: 'store.state', equals: 'x' }, { field: 'store.state', answered: true }],
  plain: [],
};

function made(random: () => number): Raw {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  const ids = Object.keys(KINDS);
  const test = (id: string, own: boolean): Raw => {
    const tests = ids.filter((other) => other !== id).flatMap((other) => TESTS[other]!);
    const one = own && random() < 0.6 ? pick(TESTS[id]!.filter((t) => !/outcome|sentBack/.test(String(t.field)))) : pick(tests);
    return random() < 0.25 ? { not: one } : one;
  };
  const stages = Object.fromEntries(ids.map((id) => {
    const to: Raw[] = [];
    const places = [...ids.filter((other) => other !== id), 'end'].sort(() => random() - 0.5);
    const ways = 1 + Math.floor(random() * 3);
    for (let i = 0; i < ways; i++) to.push({ stage: places.pop(), when: `w${i}`, ...(i < ways - 1 || random() < 0.1 ? { if: test(id, id === 'hand' || id === 'agent') } : {}) });
    if (id !== 'gate' && random() < 0.5) {
      if (random() < 0.4) to.push({ stage: places.pop(), when: 'f0', on: 'fail', if: test(id, false) });
      to.push({ stage: places.pop() ?? 'end', when: 'f', on: 'fail' });
    }
    return [id, { ...KINDS[id], retries: 0, ...(random() < 0.2 ? { only: test(id, false) } : {}), to }];
  }));
  return { name: 'Made', start: pick(ids), limits: { stages: 100, minutes: 600 }, stages };
}

/** Everything that can come of the stage a run is at, as events: how it passes with each answer, and how it fails. */
function eventsAt(run: Run): { pass: boolean; event: RunEvent }[] {
  const stage = run.at!;
  const levels = [{ level: 'x' }, { level: 'y' }];
  const done = (event: RunEvent) => ({ pass: true, event });
  switch (stage) {
    case 'hand':
      return [...[true, false].flatMap((ok) => [{}, ...levels].map((l) => done({ type: 'exit', stage, code: 0, output: '', values: { ok, ...l } }))), { pass: false, event: { type: 'exit', stage, code: 1, output: '' } }];
    case 'agent':
      return [
        ...levels.flatMap((values) => [null, ...run.def.stages.agent!.to.map((t) => t.stage)].map((to) => ({ pass: false, event: { type: 'report', stage, report: { outcome: 'done', to, summary: '', evidence: [], values } } as RunEvent }))),
        { pass: false, event: { type: 'report', stage, report: { outcome: 'failed', to: null, summary: '', evidence: [] } } },
      ];
    case 'gate':
      return ['x', 'y'].flatMap((who) => run.def.stages.gate!.to.map((t) => ({ pass: false, event: { type: 'answer', stage, to: t.stage, answers: { who } } as RunEvent })));
    case 'store':
      return [...([{}, { state: 'x' }, { state: 'z' }] as Record<string, string>[]).map((answers) => done({ type: 'action', stage, result: { outcome: 'done', answers } })), { pass: false, event: { type: 'action', stage, result: { outcome: 'failed', reason: 'no', final: true } } }];
    default:
      return [done({ type: 'exit', stage, code: 0, output: '' }), { pass: false, event: { type: 'exit', stage, code: 1, output: '' } }];
  }
}

/** Where a run of this workflow can get to and never reach the end from, or null. */
function trap(def: Workflow): string | null {
  const keyOf = (run: Run): string => JSON.stringify([run.at, Object.entries(run.answers).sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, given]) => [id, Object.entries(given).sort(([a], [b]) => (a < b ? -1 : 1))])]);
  const first = workflowStep(newRun({ id: 'r', workflow: { id: 'w', version: 1, name: def.name }, def, machine: 'm', lead: 'l', project: 'p', input: { kind: 'session', text: '', session: 'l' } }, 0), { type: 'started' }, 1).run;
  // The counters that end a run after so many stages, and the time it took, are no part of where it is.
  const fresh = (run: Run): Run => ({ ...run, visits: 1, activeMs: 0, updatedAt: 1, history: [], stages: {} });
  const from = new Map<string, string[]>();
  const seen = new Map<string, Run>();
  const queue: Run[] = [];
  const go = (run: Run, before: string | null, pass: boolean): string | null => {
    if (run.state === 'stopped') return pass ? `passed and stopped: ${run.reason}` : null;
    const key = run.state === 'ended' ? 'end' : keyOf(run);
    if (before !== null) from.set(key, [...(from.get(key) ?? []), before]);
    if (key !== 'end' && !seen.has(key)) (seen.set(key, fresh(run)), queue.push(fresh(run)));
    return null;
  };
  const lost = go(first, null, true);
  if (lost) return lost;
  for (const run of queue) for (const { pass, event } of eventsAt(run)) {
    const next = workflowStep(run, event, 2);
    if (next.act.type === 'tell') continue;
    const problem = go(next.run, keyOf(run), pass);
    if (problem) return `${keyOf(run)} ${problem}`;
  }
  const ends = new Set(['end']);
  for (const at of ends) for (const before of from.get(at) ?? []) ends.add(before);
  return [...seen.keys()].find((key) => !ends.has(key)) ?? null;
}

it('takes no workflow a run can be trapped in, and reads back each one it takes', () => {
  const random = seeded(20_261_230);
  const taken = { yes: 0, no: 0 };
  for (let i = 0; i < 400; i++) {
    const raw = made(random);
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
    if (failsByCondition || /"field":"(?:hand|agent)\.(?:ok|level)"/.test(conditions)) expect(trap(parsed.workflow), workflowText(parsed.workflow)).toBeNull();
  }
  // Both happen often enough for this to say something.
  expect(taken.yes).toBeGreaterThan(40);
  expect(taken.no).toBeGreaterThan(40);
}, 30_000);
