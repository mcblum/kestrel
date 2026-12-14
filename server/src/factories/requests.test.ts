// Requests from a run to another factory (factories/requests.ts): which computer takes one, its refusals, and the
// outcome coming back once, to a run here or a sender on another computer. Every store is in memory.
import { describe, expect, it } from 'vitest';
import { NO_FIELDS, type Fields } from '../shared/arrangement.ts';
import { bookWithNewFactory } from '../shared/account-factories.ts';
import { BUILT_IN_ROLES } from '../shared/roles.ts';
import { parseWorkflow } from '../shared/workflow.ts';
import { newRun, workflowStep, type Run, type RunEvent } from '../shared/workflow-run.ts';
import { arrivalId, type ArrivalRecord } from '../shared/arrivals.ts';
import { CHAIN_DEPTH_MAX } from '../shared/workflow-chain.ts';
import type { FactoryRequestArgs } from '../shared/connect-ops.ts';
import { Refused } from '../refused.ts';
import { carriedOf, KEY_REFUSAL, keptOffRefusal, NEST_TAKES_NO_REQUESTS, OWN_FACTORY_REFUSAL, REQUESTS_PER_RUN, noComputerRefusal, type CarriedOutcome } from '../shared/factory-requests.ts';
import { FactoryRequests, sentOf, type FactoryRequestsDeps } from './requests.ts';
import type { Project } from '../model.ts';

const CONFIG = 'example.com/ops/config';
const APP = 'example.com/team/app';
const head = { at: 1, by: 'mac' };
const BOOK: Fields = bookWithNewFactory(bookWithNewFactory(NO_FIELDS, 'f-products', head, { name: 'Products', projects: [APP] }, 1), 'f-infra', head, { name: 'Infrastructure', projects: [CONFIG] }, 2);

const def = (() => {
  const parsed = parseWorkflow({
    name: 'Ship a service',
    start: 'build',
    stages: {
      build: { does: { role: 'Build' }, prompt: 'Build it.', to: [{ stage: 'dns' }] },
      dns: { does: { factory: 'f-infra' }, prompt: 'A DNS entry.', to: [{ stage: 'end', when: 'Done', on: 'pass' }, { stage: 'build', when: 'Could not', on: 'fail' }] },
    },
  }, { roles: BUILT_IN_ROLES, agents: [], lenient: true });
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.workflow;
})();

/** One computer's stores and what it was asked to do, with a FactoryRequests on top. */
function computer(me: string, opts: { keysHere?: string[]; takesWork?: boolean; others?: { id: string; name: string }[]; projects?: Project[]; keptOff?: string[] } = {}) {
  const arrivals = new Map<string, ArrivalRecord>();
  const runs = new Map<string, Run>();
  const arrivalListeners = new Set<() => void>();
  const runListeners = new Set<() => void>();
  const asked: { machine: string; args: FactoryRequestArgs }[] = [];
  const delivered: { session: string; text: string; wake: boolean }[] = [];
  const reports: { arrival: string; to: { sessionId: string; machine: { id: string }; as: string }; text: string }[] = [];
  const expects: { session: string; arrival: string; on: boolean }[] = [];
  const events: { run: string; event: RunEvent }[] = [];
  const joined: { lead: string; ids: readonly string[] }[] = [];
  let now = 1_000;
  const deps: FactoryRequestsDeps = {
    registry: null,
    on: () => true,
    book: async () => BOOK,
    machine: () => me,
    here: () => ({ id: me, name: me }),
    takesWork: async () => opts.takesWork ?? true,
    keysHere: async () => opts.keysHere ?? [APP, CONFIG],
    keptOff: () => opts.keptOff ?? [],
    others: () => opts.others ?? [],
    offers: async () => ({}),
    projects: async () => opts.projects ?? [],
    ask: async (machine, args) => {
      asked.push({ machine, args });
      return { ok: true };
    },
    arrivals: {
      list: async () => [...arrivals.values()],
      get: async (id) => arrivals.get(id) ?? null,
      change: async (id, fn) => {
        const r = fn(arrivals.get(id) ?? null);
        if (r.write) arrivals.set(id, r.write);
        return r.answer;
      },
      onChange: (l) => (arrivalListeners.add(l), () => arrivalListeners.delete(l)),
    },
    runs: { list: async () => [...runs.values()], get: async (id) => runs.get(id) ?? null, onChange: (l) => (runListeners.add(l), () => runListeners.delete(l)) },
    record: async (factory, source, key, text, repository, data) => {
      const a: ArrivalRecord = { id: arrivalId(factory, key), factory, key, source, text, data, repository, at: now, updatedAt: now, machine: me, decision: 'pending', by: null, reason: null, routes: [], runs: [] };
      arrivals.set(a.id, a);
      return a;
    },
    send: async (runId, event) => {
      events.push({ run: runId, event });
      const run = runs.get(runId);
      if (!run) return null;
      const next = workflowStep(run, event, (now += 1)).run;
      runs.set(runId, next);
      return next;
    },
    deliver: async (session, text, wake) => void delivered.push({ session, text, wake }),
    expect: async (session, arrival, _name, _machine, on) => void expects.push({ session, arrival, on }),
    report: async (arrival, to, text) => void reports.push({ arrival, to, text }),
    sessionTitle: async () => 'Build',
    join: async (lead, ids) => (joined.push({ lead, ids }), true),
    now: () => (now += 1),
  };
  const requests = new FactoryRequests(deps);
  /** A run of this computer at its request stage (or, with `at: 'build'`, at its session stage). */
  const run = (over: Partial<Run> = {}, at: 'dns' | 'build' = 'dns'): Run => {
    let r = newRun({ id: over.id ?? 'run-1', workflow: { id: 'w1', version: 1, name: 'Ship a service' }, def, machine: me, lead: 'lead-1', project: 'p-app', input: { kind: 'session', text: 'Ship it.', session: 'lead-1' }, inFactory: { id: 'f-products', name: 'Products' } }, 0);
    r = workflowStep(r, { type: 'started' }, 0).run;
    r = workflowStep(r, { type: 'session', stage: 'build', session: 's-build' }, 0).run;
    if (at === 'dns') r = workflowStep(r, { type: 'report', stage: 'build', report: { outcome: 'done', to: 'dns', summary: 'Built.', evidence: [] } }, 0).run;
    r = { ...r, ...over };
    runs.set(r.id, r);
    return r;
  };
  const decide = (id: string, patch: Partial<ArrivalRecord>) => arrivals.set(id, { ...arrivals.get(id)!, ...patch });
  const pass = async () => {
    requests.kick();
    await (requests as unknown as { runner: { settled(): Promise<void> } }).runner.settled();
  };
  return { requests, arrivals, runs, asked, delivered, reports, expects, events, joined, run, decide, pass };
}

const refusal = async (p: Promise<unknown>): Promise<string> => p.then(() => 'no refusal', (e: unknown) => (e instanceof Refused ? e.message : `not refused: ${String(e)}`));

describe('sending a request', () => {
  it('refuses The Nest, the run\'s own factory, text with a key shape and a kept-off project, each with its reason', async () => {
    const c = computer('mac', { keptOff: [CONFIG] });
    const run = c.run();
    const ask = (factory: string, words = 'A DNS entry.', project?: string) => c.requests.send({ run, stage: 'dns', session: 'lead-1', words, factory, project: project ?? null, waits: true });
    expect(await refusal(ask('nest'))).toBe(NEST_TAKES_NO_REQUESTS);
    expect(await refusal(ask('Products'))).toBe(OWN_FACTORY_REFUSAL);
    // Token-shaped text built in pieces.
    expect(await refusal(ask('Infrastructure', `use glpat-${'AbCdEfGhIjKlMnOpQrSt'}`))).toBe(KEY_REFUSAL);
    expect(await refusal(ask('Infrastructure', 'A DNS entry.', CONFIG))).toBe(keptOffRefusal(CONFIG));
  });

  it('counts the chain depth across factories, so a loop of requests stops at the bound', async () => {
    const c = computer('mac');
    const deep = c.run({ input: { kind: 'factory' as never, text: 'x', session: null, chain: { run: 'r0', stage: 'dns', workflowName: 'w0', depth: CHAIN_DEPTH_MAX } } as Run['input'] });
    expect(await refusal(c.requests.send({ run: deep, stage: 'dns', session: 'lead-1', words: 'Again.', factory: 'Infrastructure', waits: true }))).toMatch(/deep/);
  });

  it('allows at most a few requests per run', async () => {
    const c = computer('mac');
    let run = c.run();
    for (let i = 0; i < REQUESTS_PER_RUN; i += 1) {
      await c.requests.send({ run, stage: null, session: 's-build', words: `Ask ${i}.`, factory: 'Infrastructure', waits: false });
      run = c.runs.get(run.id)!;
    }
    expect(sentOf(run)).toHaveLength(REQUESTS_PER_RUN);
    expect(await refusal(c.requests.send({ run, stage: null, session: 's-build', words: 'One more.', factory: 'Infrastructure', waits: false }))).toMatch(new RegExp(String(REQUESTS_PER_RUN)));
  });

  it('is taken here, as an arrival of the other factory naming the run, when this computer has one of its projects', async () => {
    const c = computer('mac');
    const sent = await c.requests.send({ run: c.run(), stage: 'dns', session: 'lead-1', words: 'A DNS entry.', factory: 'Infrastructure', waits: true });
    const a = c.arrivals.get(sent.arrival)!;
    expect(a).toMatchObject({ factory: 'f-infra', decision: 'pending', source: { kind: 'factory', name: 'Products' } });
    expect(a.text).toContain('A DNS entry.');
    expect(a.data).toMatchObject({ fromRun: 'run-1', fromStage: 'dns', fromSession: 'lead-1', waits: true, depth: 1 });
    expect(c.asked).toHaveLength(0);
  });

  it('asks another computer that has a project of the factory, expecting its reports first; with none, refuses', async () => {
    const away = { id: 'p9', name: 'config', away: true, alsoOn: [], elsewhere: { repos: [CONFIG], machines: [{ id: 'node-1', projectId: 'p9' }] } } as unknown as Project;
    const c = computer('mac', { keysHere: [APP], others: [{ id: 'node-1', name: 'Worker' }], projects: [away] });
    const sent = await c.requests.send({ run: c.run(), stage: 'dns', session: 'lead-1', words: 'A DNS entry.', factory: 'Infrastructure', waits: true });
    expect(sent.machine.id).toBe('node-1');
    expect(c.asked).toEqual([{ machine: 'node-1', args: expect.objectContaining({ factory: 'f-infra', fromRun: 'run-1', waits: true, depth: 1 }) }]);
    expect(c.expects).toEqual([{ session: 'lead-1', arrival: sent.arrival, on: true }]);
    const none = computer('mac', { keysHere: [APP] });
    expect(await refusal(none.requests.send({ run: none.run(), stage: 'dns', session: 'lead-1', words: 'A DNS entry.', factory: 'Infrastructure', waits: true }))).toBe(noComputerRefusal('Infrastructure'));
  });
});

describe('the outcome', () => {
  it('passes a waiting request stage once, when the routed run ends, and joins its sessions to the lead\'s workstream', async () => {
    const c = computer('mac');
    let run = c.run();
    run = { ...run, state: 'waiting', wait: { line: 'Waiting.', tone: 'working', on: {} } } as Run;
    c.runs.set(run.id, run);
    const sent = await c.requests.send({ run, stage: 'dns', session: 'lead-1', words: 'A DNS entry.', factory: 'Infrastructure', waits: true });
    const routed = newRun({ id: 'r9', workflow: { id: 'w9', version: 1, name: 'DNS entry' }, def, machine: 'mac', lead: 'foreman', project: 'p-cfg', input: { kind: 'you', text: '', session: null } }, 0);
    c.runs.set('r9', { ...routed, stages: { build: { session: 's-dns', runs: 1, tries: 1, report: null } } });
    c.decide(sent.arrival, { decision: 'routed', runs: ['r9'] });
    await c.pass();
    expect(c.events.filter((e) => e.event.type === 'action')).toHaveLength(0);
    expect(c.joined).toEqual([{ lead: 'lead-1', ids: ['s-dns'] }]);
    c.runs.set('r9', { ...c.runs.get('r9')!, state: 'ended' });
    await c.pass();
    await c.pass();
    const finals = c.events.filter((e) => e.event.type === 'action');
    expect(finals).toHaveLength(1);
    expect(finals[0]!.event).toMatchObject({ stage: 'dns', result: { outcome: 'done' } });
  });

  it('fails the stage with the reason when the foreman declines, and says once that it waits on the user when nobody can route it', async () => {
    const c = computer('mac');
    const run = { ...c.run(), state: 'waiting', wait: { line: 'Waiting.', tone: 'working', on: {} } } as Run;
    c.runs.set(run.id, run);
    const sent = await c.requests.send({ run, stage: 'dns', session: 'lead-1', words: 'A DNS entry.', factory: 'Infrastructure', waits: true });
    c.decide(sent.arrival, { decision: 'asked', reason: 'No foreman can run.' });
    await c.pass();
    await c.pass();
    expect(c.events.filter((e) => e.event.type === 'wait-on')).toHaveLength(1);
    c.decide(sent.arrival, { decision: 'declined', reason: 'Not ours.' });
    await c.pass();
    const final = c.events.find((e) => e.event.type === 'action')!.event as Extract<RunEvent, { type: 'action' }>;
    expect(final.result).toMatchObject({ outcome: 'failed' });
    expect(JSON.stringify(final.result)).toContain('Not ours.');
  });

  it('wakes the session that asked with the tool, once, with the outcome as a message', async () => {
    const c = computer('mac');
    const run = c.run({}, 'build');
    await c.requests.send({ run, stage: null, session: 's-build', words: 'A DNS entry.', factory: 'Infrastructure', waits: true });
    const sent = sentOf(c.runs.get(run.id)!)[0]!;
    expect(await c.requests.awaitingOf(c.runs.get(run.id)!, 's-build')).toMatchObject({ on: { arrival: sent.arrival } });
    c.decide(sent.arrival, { decision: 'declined', reason: 'Not ours.' });
    await c.pass();
    await c.pass();
    expect(c.delivered).toEqual([{ session: 's-build', text: 'The factory "Infrastructure" declined your request. Not ours.', wake: true }]);
    expect(await c.requests.awaitingOf(c.runs.get(run.id)!, 's-build')).toBeNull();
  });

  it('goes to a sender on another computer as a held report, once, and is carried out there', async () => {
    // The worker takes the request a laptop's run sent.
    const worker = computer('node-1');
    const args: FactoryRequestArgs = { key: 'request:k1', factory: 'f-infra', text: 'A DNS entry.', label: 'the stage "DNS"', fromFactoryName: 'Products', fromRun: 'run-1', fromWorkflow: 'Ship a service', fromStage: 'dns', fromSession: 'lead-1', waits: true, depth: 1 };
    const { arrival } = await worker.requests.take(args, 'mac');
    worker.decide(arrival, { decision: 'declined', reason: 'Not ours.' });
    await worker.pass();
    await worker.pass();
    expect(worker.reports).toHaveLength(1);
    expect(worker.reports[0]).toMatchObject({ arrival, to: { sessionId: 'lead-1', machine: { id: 'mac' }, as: 'factory' } });
    // The laptop receives it (Delegation.reportFromElsewhere hands it here): its waiting stage fails, with the reason.
    const laptop = computer('mac');
    const run = { ...laptop.run(), state: 'waiting', wait: { line: 'Waiting.', tone: 'working', on: {} }, data: { sent: [{ arrival, factory: 'f-infra', factoryName: 'Infrastructure', stage: 'dns', session: 'lead-1', waits: true, machine: 'node-1' }] } } as Run;
    laptop.runs.set(run.id, run);
    await laptop.requests.received(carriedOf(worker.reports[0]!.text) as CarriedOutcome, true);
    expect(laptop.events.find((e) => e.event.type === 'action')?.event).toMatchObject({ stage: 'dns', result: { outcome: 'failed' } });
  });

  it('refuses a request taken from another computer for The Nest or with a key shape', async () => {
    const worker = computer('node-1');
    const base: FactoryRequestArgs = { key: 'request:k2', factory: 'f-infra', text: 'A DNS entry.', label: 'x', fromFactoryName: 'Products', fromRun: 'run-1', fromWorkflow: 'Ship', fromSession: 'lead-1', waits: false, depth: 1 };
    expect(await refusal(worker.requests.take({ ...base, factory: 'nest' }, 'mac'))).toBe(NEST_TAKES_NO_REQUESTS);
    expect(await refusal(worker.requests.take({ ...base, text: `glpat-${'AbCdEfGhIjKlMnOpQrSt'}` }, 'mac'))).toBe(KEY_REFUSAL);
    expect(await refusal(worker.requests.take({ ...base, depth: CHAIN_DEPTH_MAX + 1 }, 'mac'))).toMatch(/deep/);
  });
});
