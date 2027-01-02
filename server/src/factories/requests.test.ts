// Requests from a run to another factory (factories/requests.ts): which computer takes one, its refusals, and the
// outcome coming back once, to a run here or a sender on another computer. Every store is in memory.
import { describe, expect, it } from 'vitest';
import { NO_FIELDS, type Fields } from '@kestrel/agent-contract/sidebar';
import { bookWithNewFactory } from '@kestrel/agent-contract/factories';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { parseWorkflow } from '@kestrel/agent-contract/workflows';
import { attemptOf, newRun, workflowStep, type Run, type RunEvent } from '@kestrel/agent-contract/workflows';
import { arrivalId, type ArrivalRecord } from '@kestrel/agent-contract/sessions';
import { CHAIN_DEPTH_MAX } from '@kestrel/agent-contract/workflows';
import { ChainActions } from '../workflows/chain.ts';
import { unknownFieldRefusal, type FactoryRequestArgs } from '@kestrel/agent-contract/connect';
import { Refused } from '@kestrel/agent-contract/core';
import { ARCHIVED_SESSION_REFUSAL, carriedOf, carriedText, factoryRequestReply, RESEND_WINDOW_MS, KEY_REFUSAL, keptOffRefusal, NEST_TAKES_NO_REQUESTS, OPEN_REQUESTS_PER_SESSION, OWN_FACTORY_REFUSAL, ownProjectFactoryRefusal, purposeRefusal, REQUESTS_PER_RUN, REQUESTS_PER_SESSION, noComputerRefusal, SESSION_REQUEST_WAIT_MS, sessionOriginRun, sessionSentKey, type CarriedOutcome } from '@kestrel/agent-contract/factories';
import { FactoryRequests, isCurrentRequest, sentOf, type FactoryRequestsDeps, type RequestingSession } from './requests.ts';
import type { Project } from '@kestrel/agent-contract/core';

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
function computer(me: string, opts: { keysHere?: string[]; targets?: string[][]; takesWork?: boolean; others?: { id: string; name: string }[]; projects?: Project[]; keptOff?: string[]; sessions?: Record<string, RequestingSession>; settings?: Map<string, string>; askAnswers?: ({ ok: true } | { ok: false; reason: string; late?: true })[]; keptOffKeys?: string[]; timers?: FakeTimers } = {}) {
  const arrivals = new Map<string, ArrivalRecord>();
  const runs = new Map<string, Run>();
  const arrivalListeners = new Set<() => void>();
  const runListeners = new Set<() => void>();
  const asked: { machine: string; args: FactoryRequestArgs }[] = [];
  const delivered: { session: string; text: string; wake: boolean }[] = [];
  const failures = { deliver: 0, report: 0, readPending: 0, askThrows: false };
  const reports: { arrival: string; to: { sessionId: string; machine: { id: string }; as: string }; text: string }[] = [];
  const expects: { session: string; arrival: string; on: boolean }[] = [];
  const events: { run: string; event: RunEvent }[] = [];
  const joined: { lead: string; ids: readonly string[] }[] = [];
  let now = 1_000;
  const settings = opts.settings ?? new Map<string, string>();
  const sessions: Record<string, RequestingSession> = opts.sessions ?? {};
  const deps: FactoryRequestsDeps = {
    registry: null,
    ...(opts.timers ? { timers: opts.timers } : {}),
    on: () => true,
    book: async () => BOOK,
    machine: () => me,
    here: () => ({ id: me, name: me }),
    takesWork: async () => opts.takesWork ?? true,
    scopesHere: async () => (opts.keysHere ?? [APP, CONFIG]).map(key => ({ projectId: key, keys: [key] })),
    workflowTargets: async () => opts.targets ?? [],
    computerWords: (on) => on.join(', '),
    keptOff: () => opts.keptOff ?? [],
    others: () => opts.others ?? [],
    offers: async () => ({}),
    projects: async () => opts.projects ?? [],
    sendTo: async (machine, args) => {
      asked.push({ machine, args });
      // The process stops while the request is out: the other computer took it, and no answer is ever seen here.
      if (failures.askThrows) throw new Error('stopped');
      return opts.askAnswers?.shift() ?? { ok: true };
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
    record: async (factory, source, key, text, repository, data, title) => {
      const a: ArrivalRecord = { id: arrivalId(factory, key), factory, key, source, ...(title ? { title } : {}), text, data, repository, at: now, updatedAt: now, machine: me, decision: 'pending', by: null, reason: null, routes: [], runs: [] };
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
    deliverKept: async (session, text, wake) => {
      if (failures.deliver > 0) {
        failures.deliver -= 1;
        throw new Error('the conversation could not be written');
      }
      if (!sessions[session]) return false;
      delivered.push({ session, text, wake: wake && !sessions[session]!.archived });
      return true;
    },
    keyKeptOff: async (key) => (opts.keptOffKeys ?? []).includes(key),
    expect: async (session, arrival, _name, _machine, on) => void expects.push({ session, arrival, on }),
    report: async (arrival, to, text) => {
      if (failures.report > 0) {
        failures.report -= 1;
        throw new Error('the outbox could not be written');
      }
      reports.push({ arrival, to, text });
    },
    sessionTitle: async () => 'Build',
    session: async (id) => sessions[id] ?? null,
    settings: {
      get: async (key) => {
        if (key === 'factory-requests|pending' && failures.readPending > 0) {
          failures.readPending -= 1;
          throw new Error('the store could not be read');
        }
        return settings.get(key) ?? null;
      },
      put: async (key, value) => void settings.set(key, value),
    },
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
  const advance = (ms: number) => void (now += ms);
  return { requests, arrivals, runs, asked, delivered, reports, expects, events, joined, run, decide, pass, sessions, settings, failures, advance };
}

/** A clock the test moves by hand: the runner's retries wait on it. */
interface FakeTimers { now(): number; set(fire: () => void, ms: number): unknown; clear(handle: unknown): void; fireAll(): void; pending(): number[] }
function fakeTimers(): FakeTimers {
  let at = 0;
  const waiting = new Map<number, { fire: () => void; ms: number }>();
  let next = 1;
  return {
    now: () => at,
    set: (fire, ms) => (waiting.set(next, { fire, ms }), next++),
    clear: (h) => void waiting.delete(h as number),
    fireAll: () => {
      const all = [...waiting.values()];
      waiting.clear();
      for (const w of all) {
        at += w.ms;
        w.fire();
      }
    },
    pending: () => [...waiting.values()].map((w) => w.ms),
  };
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

  it('refuses a pinned workflow when the only computer with the project is outside its list', async () => {
    const c = computer('mac', { targets: [['Worker']] });
    const result = await refusal(c.requests.send({ run: c.run(), stage: 'dns', session: 'lead-1', words: 'Inspect.', factory: 'Infrastructure', waits: true }));
    expect(result).toContain('Worker');
    expect(c.arrivals.size).toBe(0);
    expect(c.asked).toEqual([]);
  });

  it('goes to the computer that runs the most of the factory\'s workflows, not to one that runs a single one', async () => {
    const shared = { id: CONFIG, name: 'config', alsoOn: [{ id: 'node-1', projectId: 'p9' }] } as unknown as Project;
    const others = [{ id: 'node-1', name: 'Worker' }];
    const ask = (c: ReturnType<typeof computer>) => c.requests.send({ run: c.run(), stage: 'dns', session: 'lead-1', words: 'Inspect.', factory: 'Infrastructure', waits: true });
    // Two run on the worker and one only here: this computer's foreman could start just that one.
    const split = computer('mac', { others, projects: [shared], targets: [['Worker'], ['mac'], ['node-1']] });
    expect((await ask(split)).machine.id).toBe('node-1');
    expect(split.arrivals.size).toBe(0);
    // As many on both: here.
    const even = computer('mac', { others, projects: [shared], targets: [['Worker'], ['mac'], []] });
    expect((await ask(even)).machine.id).toBe('mac');
    // The better computer has no project of the factory: here, as the only one that can take it.
    const only = computer('mac', { others, targets: [['Worker'], ['mac'], ['Worker']] });
    expect((await ask(only)).machine.id).toBe('mac');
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

  it('moves a request stage only by the request of its current try: after Retry stage, the earlier request\'s outcome is told and moves nothing', async () => {
    const c = computer('mac');
    let t = 10;
    const step = async (id: string, event: RunEvent) => {
      const next = workflowStep(c.runs.get(id)!, event, (t += 1)).run;
      c.runs.set(id, next);
      return next;
    };
    const chain = new ChainActions({
      startChained: async () => { throw new Error('no workflow stage here'); },
      runOf: async (id) => c.runs.get(id) ?? null,
      sendRequest: async (run, stage, words) => c.requests.send({ run, stage, session: run.lead!, words, factory: 'Infrastructure', waits: true }),
    });
    const base = c.run();
    await chain.pass([base], step);
    const a = c.runs.get(base.id)!.wait!.on!.arrival!;
    // The user tries the stage again while A's run there is still going: the real control, then the stage sends B.
    await step(base.id, { type: 'retry' });
    await chain.pass([c.runs.get(base.id)!], step);
    const b = c.runs.get(base.id)!.wait?.on?.arrival;
    expect(b).toBeTruthy();
    expect(b).not.toBe(a);
    const routed = (id: string) => newRun({ id, workflow: { id: 'w9', version: 1, name: 'DNS entry' }, def, machine: 'mac', lead: 'foreman', project: 'p-cfg', input: { kind: 'you', text: '', session: null } }, 0);
    c.runs.set('ra', { ...routed('ra'), state: 'ended', endedAs: 'failed', at: null });
    c.runs.set('rb', { ...routed('rb'), state: 'running', at: 'build' });
    c.decide(a, { decision: 'routed', runs: ['ra'] });
    c.decide(b!, { decision: 'routed', runs: ['rb'] });
    await c.pass();
    await c.pass();
    expect(c.events.filter((e) => e.event.type === 'action')).toEqual([]);
    expect(c.runs.get(base.id)).toMatchObject({ state: 'waiting', at: 'dns' });
    expect(c.delivered).toEqual([{ session: 'lead-1', text: expect.stringContaining('an earlier request this run sent'), wake: false }]);
    c.runs.set('rb', { ...routed('rb'), state: 'ended', at: null });
    await c.pass();
    await c.pass();
    expect(c.events.filter((e) => e.event.type === 'action')).toHaveLength(1);
    expect(c.runs.get(base.id)).toMatchObject({ state: 'ended' });
  });

  it('takes an outcome of a run from before (its request kept under stage and try) arriving after Retry stage, before the new send, as an earlier try\'s', async () => {
    const c = computer('mac');
    const base = c.run();
    const a = await c.requests.send({ run: base, stage: 'dns', session: 'lead-1', words: 'A DNS entry.', factory: 'Infrastructure', waits: true });
    const sent = c.runs.get(base.id) ?? base;
    // As an older release left it: waiting on A, kept under `dns:1`.
    c.runs.set(base.id, { ...sent, state: 'waiting', wait: { line: 'Waiting.', tone: 'working', on: { arrival: a.arrival } }, data: { ...sent.data, requests: { 'dns:1': a.arrival } } } as Run);
    // The real control: the wait is cleared, and the retried stage's own send has not been made yet.
    c.runs.set(base.id, workflowStep(c.runs.get(base.id)!, { type: 'retry' }, 50).run);
    expect(c.runs.get(base.id)).toMatchObject({ state: 'running', at: 'dns', wait: null });
    const ra = newRun({ id: 'ra', workflow: { id: 'w9', version: 1, name: 'DNS entry' }, def, machine: 'mac', lead: 'foreman', project: 'p-cfg', input: { kind: 'you', text: '', session: null } }, 0);
    c.runs.set('ra', { ...ra, state: 'ended', at: null });
    c.decide(a.arrival, { decision: 'routed', runs: ['ra'] });
    await c.pass();
    await c.pass();
    expect(c.events.filter((e) => e.event.type === 'action')).toEqual([]);
    expect(c.runs.get(base.id)).toMatchObject({ state: 'running', at: 'dns' });
    expect(c.delivered).toEqual([{ session: 'lead-1', text: expect.stringContaining('an earlier request this run sent'), wake: false }]);
  });

  it('drops an action stamped with an earlier try of the stage, as the run applies it', () => {
    const c = computer('mac');
    const atDns = c.run();
    const before = attemptOf(atDns, 'dns');
    const retried = workflowStep(atDns, { type: 'retry' }, 5).run;
    expect(attemptOf(retried, 'dns')).not.toBe(before);
    expect(workflowStep(retried, { type: 'action', stage: 'dns', result: { outcome: 'done', summary: 'Old.' }, attempt: before }, 6).run).toBe(retried);
    // A run from before kept its request under `stage:tries`: the arrival it waits on decides.
    const legacy = { ...atDns, state: 'waiting', wait: { line: 'Waiting.', tone: 'working', on: { arrival: 'a-old' } }, data: { requests: { 'dns:1': 'a-old' } } } as Run;
    expect(isCurrentRequest(legacy, 'dns', 'a-old')).toBe(true);
    expect(isCurrentRequest({ ...legacy, wait: { ...legacy.wait!, on: { arrival: 'a-new' } } }, 'dns', 'a-old')).toBe(false);
  });

  it.each(['ended', 'moved on'] as const)('tells a calling run that has %s of a later outcome after Retry stage there, without moving any stage', async (after) => {
    const c = computer('mac');
    let run = { ...c.run(), state: 'waiting', wait: { line: 'Waiting.', tone: 'working', on: {} } } as Run;
    c.runs.set(run.id, run);
    const sent = await c.requests.send({ run, stage: 'dns', session: 'lead-1', words: 'A DNS entry.', factory: 'Infrastructure', waits: true });
    const routed = newRun({ id: 'r9', workflow: { id: 'w9', version: 1, name: 'DNS entry' }, def, machine: 'mac', lead: 'foreman', project: 'p-cfg', input: { kind: 'you', text: '', session: null } }, 0);
    c.runs.set('r9', { ...routed, state: 'ended', endedAs: 'failed', at: null });
    c.decide(sent.arrival, { decision: 'routed', runs: ['r9'] });
    await c.pass();
    expect(c.events.filter((e) => e.event.type === 'action').map((e) => (e.event as Extract<RunEvent, { type: 'action' }>).result.outcome)).toEqual(['failed']);
    // The calling run took that failure and went on (or ended) before the other factory's run was tried again.
    run = c.runs.get(run.id)!;
    c.runs.set(run.id, after === 'ended' ? { ...run, state: 'ended', at: null } : { ...run, state: 'running', at: 'build' });
    c.runs.set('r9', { ...routed, state: 'running', at: 'build', reopened: 1 });
    await c.pass();
    c.runs.set('r9', { ...routed, state: 'ended', at: null, reopened: 1 });
    await c.pass();
    await c.pass();
    expect(c.events.filter((e) => e.event.type === 'action')).toHaveLength(1);
    expect(c.delivered).toEqual([{ session: 'lead-1', text: expect.stringContaining('A later outcome of a request this run sent'), wake: false }]);
    expect(c.delivered[0]!.text).toContain('finished your request');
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

describe('a request from an ordinary session (no stage of a run)', () => {
  const me = (over: Partial<RequestingSession> = {}): RequestingSession => ({ id: 's-plain', title: 'Plan the move', projectName: 'app', keys: [APP], archived: false, depth: 0, keptOff: false, ...over });

  it.each(['Worker', 'node-1'])('routes to the named worker %s even when this computer also has the repository', async target => {
    const worker = { id: 'node-1', name: 'Worker' };
    const project = { id: CONFIG, alsoOn: [{ ...worker, projectId: 'config' }] } as Project;
    const c = computer('mac', { targets: [[target], [target]], projects: [project], others: [worker], sessions: { 's-plain': me() } });
    const sent = await c.requests.sendFromSession({ session: 's-plain', words: 'Inspect.', project: CONFIG, factory: 'Infrastructure', waits: true });
    expect(sent.machine.id).toBe(worker.id);
    expect(c.asked).toHaveLength(1);
    expect(c.arrivals.size).toBe(0);
    expect(c.expects).toEqual([{ session: 's-plain', arrival: sent.arrival, on: true }]);
  });


  it('frees a stale waiting slot while preserving late delivery and the lifetime count', async () => {
    const settings = new Map<string, string>();
    const c = computer('mac', { sessions: { 's-plain': me() }, settings });
    const send = () => c.requests.sendFromSession({ session: 's-plain', words: 'Check capacity.', factory: 'Infrastructure', waits: true });
    const first = await send();
    await send();
    expect(await refusal(send())).toMatch(/already waits/);
    const sent = await c.requests.sentBySession('s-plain');
    settings.set(sessionSentKey('s-plain'), JSON.stringify(sent.map((entry) => entry.arrival === first.arrival ? { ...entry, at: entry.at - SESSION_REQUEST_WAIT_MS } : entry)));
    await send();
    expect(await c.requests.sentBySession('s-plain')).toHaveLength(3);
    await c.requests.received({ arrival: first.arrival, factoryName: 'Infrastructure', run: sessionOriginRun('s-plain'), stage: null, outcome: { result: 'done', summary: 'Capacity checked.', runs: [] } }, true);
    expect(c.delivered).toEqual([{ session: 's-plain', text: 'The factory "Infrastructure" finished your request. Capacity checked.', wake: true }]);
  });

  it('keeps a session descended from an active workflow on the run’s request budget', async () => {
    const c = computer('mac', { sessions: { 's-plain': me({ inActiveWorkflow: true }) } });
    expect(await refusal(c.requests.sendFromSession({ session: 's-plain', words: 'Check capacity.', factory: 'Infrastructure', waits: true }))).toMatch(/current stage/);
    expect(c.arrivals.size).toBe(0);
  });

  it('is taken as an arrival naming the session, not a run, and comes back once as a message that starts its next turn', async () => {
    const c = computer('mac', { sessions: { 's-plain': me() } });
    const sent = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow the runner pool by one.', factory: 'Infrastructure', waits: true });
    const a = c.arrivals.get(sent.arrival)!;
    expect(a.data).toMatchObject({ fromRun: sessionOriginRun('s-plain'), fromStage: '', fromSession: 's-plain', waits: true, depth: 1 });
    expect(a.text).toContain('Asked by the session "Plan the move" (s-plain) in the project app.');
    expect(a.source.label).toBe('the session "Plan the move"');
    c.decide(sent.arrival, { decision: 'asked', reason: 'No foreman can run.' });
    await c.pass();
    await c.pass();
    // Waiting on the user is said once, quietly (no turn).
    expect(c.delivered).toHaveLength(1);
    expect(c.delivered[0]).toMatchObject({ session: 's-plain', wake: false });
    c.decide(sent.arrival, { decision: 'declined', reason: 'Not this week.' });
    await c.pass();
    await c.pass();
    expect(c.delivered.slice(1)).toEqual([{ session: 's-plain', text: 'The factory "Infrastructure" declined your request. Not this week.', wake: true }]);
    expect((await c.requests.sentBySession('s-plain'))[0]).toMatchObject({ arrival: sent.arrival, told: true });
  });

  it('reports a routed run that was stopped (cancelled) as failed, with its reason', async () => {
    const c = computer('mac', { sessions: { 's-plain': me() } });
    const sent = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow the runner pool.', factory: 'Infrastructure', waits: true });
    const routed = newRun({ id: 'r9', workflow: { id: 'w9', version: 1, name: 'Runner capacity' }, def, machine: 'mac', lead: 'foreman', project: 'p-cfg', input: { kind: 'you', text: '', session: null } }, 0);
    c.runs.set('r9', { ...routed, state: 'stopped', reason: 'The user stopped it.' });
    c.decide(sent.arrival, { decision: 'routed', runs: ['r9'] });
    await c.pass();
    await c.pass();
    const finals = c.delivered.filter((d) => d.wake);
    expect(finals).toHaveLength(1);
    expect(finals[0]!.text).toContain('could not do your request');
    expect(finals[0]!.text).toContain('The user stopped it.');
    // Nothing joins a workstream: there is no sending run.
    expect(c.joined).toHaveLength(0);
  });

  it('tells the session again when the routed run, failed and told, is reopened by Retry stage and ends again', async () => {
    const c = computer('mac', { sessions: { 's-plain': me() } });
    const sent = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow the runner pool.', factory: 'Infrastructure', waits: true });
    const routed = newRun({ id: 'r9', workflow: { id: 'w9', version: 1, name: 'Runner capacity' }, def, machine: 'mac', lead: 'foreman', project: 'p-cfg', input: { kind: 'you', text: '', session: null } }, 0);
    c.runs.set('r9', { ...routed, state: 'ended', endedAs: 'failed', at: null });
    c.decide(sent.arrival, { decision: 'routed', runs: ['r9'] });
    await c.pass();
    await c.pass();
    expect(c.delivered.filter((d) => d.wake).map((d) => d.text)).toEqual([expect.stringContaining('could not do your request')]);
    // Reopened: under way again, nothing new is said.
    c.runs.set('r9', { ...routed, state: 'running', at: 'build', reopened: 1 });
    await c.pass();
    expect(c.delivered.filter((d) => d.wake)).toHaveLength(1);
    // Ended well this time: told once more, once.
    c.runs.set('r9', { ...routed, state: 'ended', at: null, reopened: 1 });
    await c.pass();
    await c.pass();
    const finals = c.delivered.filter((d) => d.wake).map((d) => d.text);
    expect(finals).toHaveLength(2);
    expect(finals[1]).toContain('finished your request');
    expect(c.arrivals.get(sent.arrival)!.data.told).toBe(1);
    expect((await c.requests.sentBySession('s-plain'))[0]).toMatchObject({ told: true, gen: 1 });
  });

  it('takes a later generation from another computer after one was told, once, and never an older one', async () => {
    const c = computer('mac', { sessions: { 's-plain': me() } });
    const sent = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow the runner pool.', factory: 'Infrastructure', waits: true });
    const first: CarriedOutcome = { arrival: sent.arrival, factoryName: 'Infrastructure', run: sessionOriginRun('s-plain'), stage: null, outcome: { result: 'failed', summary: 'Puppet is missing.', runs: ['r9'] } };
    const second = carriedOf(carriedText({ ...first, outcome: { result: 'done', summary: 'Concurrency is 2.', runs: ['r9'] }, gen: 1 }))!;
    expect(second.gen).toBe(1);
    await c.requests.received(first, true);
    await c.requests.received(second, true);
    await c.requests.received(second, true);
    await c.requests.received(first, true);
    expect(c.delivered.map((d) => d.text)).toEqual([expect.stringContaining('Puppet is missing.'), expect.stringContaining('Concurrency is 2.')]);
  });

  it('delivers a report sent again only once, and ignores one about an arrival the session never sent', async () => {
    const c = computer('mac', { sessions: { 's-plain': me() } });
    const sent = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow the runner pool.', factory: 'Infrastructure', waits: true });
    const carried: CarriedOutcome = { arrival: sent.arrival, factoryName: 'Infrastructure', run: sessionOriginRun('s-plain'), stage: null, outcome: { result: 'done', summary: 'Added one runner.', runs: ['r9'] } };
    await Promise.all([c.requests.received(carried, true), c.requests.received(carried, true)]);
    await c.requests.received(carried, true);
    await c.requests.received({ ...carried, arrival: 'forged' }, true);
    await c.requests.received({ ...carried, run: sessionOriginRun('s-other') }, true);
    expect(c.delivered).toEqual([{ session: 's-plain', text: 'The factory "Infrastructure" finished your request. Added one runner.', wake: true }]);
  });

  it('keeps what it sent across a restart, so the outcome still comes back once', async () => {
    const settings = new Map<string, string>();
    const before = computer('mac', { sessions: { 's-plain': me() }, settings });
    const sent = await before.requests.sendFromSession({ session: 's-plain', words: 'Grow the runner pool.', factory: 'Infrastructure', waits: true });
    await before.requests.close();
    const after = computer('mac', { sessions: { 's-plain': me() }, settings });
    const carried: CarriedOutcome = { arrival: sent.arrival, factoryName: 'Infrastructure', run: sessionOriginRun('s-plain'), stage: null, outcome: { result: 'done', summary: 'Done.', runs: [] } };
    await after.requests.received(carried, true);
    await after.requests.received(carried, true);
    expect(after.delivered).toHaveLength(1);
  });

  it('crosses to another computer and comes back as a held report, accepted on the sender', async () => {
    const away = { id: 'p9', name: 'config', away: true, alsoOn: [], elsewhere: { repos: [CONFIG], machines: [{ id: 'node-1', projectId: 'p9' }] } } as unknown as Project;
    const laptop = computer('mac', { keysHere: [APP], others: [{ id: 'node-1', name: 'Worker' }], projects: [away], sessions: { 's-plain': me() } });
    const sent = await laptop.requests.sendFromSession({ session: 's-plain', words: 'Grow the runner pool.', factory: 'Infrastructure', waits: true });
    expect(sent.machine.id).toBe('node-1');
    expect(laptop.expects).toEqual([{ session: 's-plain', arrival: sent.arrival, on: true }]);
    const worker = computer('node-1');
    const { arrival } = await worker.requests.take(laptop.asked[0]!.args, 'mac');
    expect(arrival).toBe(sent.arrival);
    worker.decide(arrival, { decision: 'failed', reason: 'Nothing could be started.' });
    await worker.pass();
    await worker.pass();
    expect(worker.reports).toHaveLength(1);
    expect(worker.reports[0]).toMatchObject({ to: { sessionId: 's-plain', machine: { id: 'mac' }, as: 'factory' } });
    await laptop.requests.received(carriedOf(worker.reports[0]!.text)!, true);
    expect(laptop.delivered).toEqual([{ session: 's-plain', text: 'The factory "Infrastructure" could not do your request. Nothing could be started.', wake: true }]);
  });

  it('takes its record back when the other computer refuses, so the refusal costs nothing', async () => {
    const away = { id: 'p9', name: 'config', away: true, alsoOn: [], elsewhere: { repos: [CONFIG], machines: [{ id: 'node-1', projectId: 'p9' }] } } as unknown as Project;
    const c = computer('mac', { keysHere: [APP], others: [{ id: 'node-1', name: 'Worker' }], projects: [away], sessions: { 's-plain': me() }, askAnswers: [{ ok: false, reason: 'Factories is off there.' }] });
    expect(await refusal(c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true }))).toBe('Worker could not take the request: Factories is off there.');
    expect(await c.requests.sentBySession('s-plain')).toEqual([]);
    expect(c.expects).toEqual([{ session: 's-plain', arrival: expect.any(String), on: true }, { session: 's-plain', arrival: expect.any(String), on: false }]);
  });

  it('keeps its record and expectation when the other computer does not answer in time, and resends under the same key', async () => {
    const away = { id: 'p9', name: 'config', away: true, alsoOn: [], elsewhere: { repos: [CONFIG], machines: [{ id: 'node-1', projectId: 'p9' }] } } as unknown as Project;
    const late = { ok: false as const, reason: 'It did not answer in time.', late: true as const };
    const c = computer('mac', { keysHere: [APP], others: [{ id: 'node-1', name: 'Worker' }], projects: [away], sessions: { 's-plain': me() }, askAnswers: [late, late, { ok: true }] });
    const first = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true });
    expect(first.uncertain).toContain('did not answer');
    // Asked twice, under one key; nothing taken back.
    expect(c.asked).toHaveLength(2);
    expect(c.asked[0]!.args.key).toBe(c.asked[1]!.args.key);
    expect(c.expects).toEqual([{ session: 's-plain', arrival: first.arrival, on: true }]);
    expect(await c.requests.sentBySession('s-plain')).toMatchObject([{ arrival: first.arrival, uncertain: true }]);
    // The same words again: resent under the same key, the same arrival, no second request counted.
    const again = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true });
    expect(again.arrival).toBe(first.arrival);
    expect(again.uncertain).toBeUndefined();
    expect(c.asked[2]!.args.key).toBe(c.asked[0]!.args.key);
    expect(await c.requests.sentBySession('s-plain')).toHaveLength(1);
    // Its report, whenever it comes, is still accepted.
    await c.requests.received({ arrival: first.arrival, factoryName: 'Infrastructure', run: sessionOriginRun('s-plain'), stage: null, outcome: { result: 'done', summary: 'Done.', runs: [] } }, true);
    expect(c.delivered).toEqual([{ session: 's-plain', text: 'The factory "Infrastructure" finished your request. Done.', wake: true }]);
  });

  it('puts nothing of a session kept off Kestrel Connect into its request, and refuses a destination kept off by its project', async () => {
    const c = computer('mac', { sessions: { 's-plain': me({ keptOff: true }) }, keptOffKeys: [CONFIG] });
    const sent = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true });
    const a = c.arrivals.get(sent.arrival)!;
    expect(a.text).not.toContain('Plan the move');
    expect(a.text).not.toContain('app');
    expect(a.text).toContain('a session of a project kept off Kestrel Connect');
    expect(a.source.label).toBe('a session of a project kept off Kestrel Connect');
    expect(await refusal(c.requests.sendFromSession({ session: 's-plain', words: 'Again.', factory: 'Infrastructure', project: CONFIG, waits: false }))).toBe(keptOffRefusal(CONFIG));
    // Taken from another computer, the destination is checked here too.
    const base: FactoryRequestArgs = { key: 'request:k3', factory: 'f-infra', text: 'A DNS entry.', label: 'x', project: CONFIG, fromFactoryName: 'a session', fromRun: sessionOriginRun('s-x'), fromWorkflow: '', fromSession: 's-x', waits: false, depth: 1 };
    expect(await refusal(c.requests.take(base, 'node-1'))).toBe(keptOffRefusal(CONFIG));
  });

  it('keeps an outcome whose delivery failed and delivers it on the next pass, once', async () => {
    const c = computer('mac', { sessions: { 's-plain': me() } });
    const sent = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true });
    c.failures.deliver = 1_000;
    c.decide(sent.arrival, { decision: 'declined', reason: 'No.' });
    await c.pass();
    expect(c.delivered).toEqual([]);
    // Kept in the record, and the taking side is not marked told: both try again.
    const kept = (await c.requests.sentBySession('s-plain'))[0]!;
    expect(kept.outcome).toContain('declined');
    expect(kept.told).toBeUndefined();
    expect(c.arrivals.get(sent.arrival)!.data.told).toBeUndefined();
    c.failures.deliver = 0;
    await c.pass();
    await c.pass();
    expect(c.delivered.filter((d) => d.wake)).toHaveLength(1);
  });

  it('delivers a kept outcome after a restart, from the record alone', async () => {
    const settings = new Map<string, string>();
    const before = computer('mac', { sessions: { 's-plain': me() }, settings });
    const sent = await before.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true });
    before.failures.deliver = 5;
    await before.requests.received({ arrival: sent.arrival, factoryName: 'Infrastructure', run: sessionOriginRun('s-plain'), stage: null, outcome: { result: 'done', summary: 'Done.', runs: [] } }, true).catch(() => undefined);
    await before.requests.close();
    expect(before.delivered).toEqual([]);
    // A new start: the kept outcome is delivered by the first pass, with nothing told again by anyone.
    const after = computer('mac', { sessions: { 's-plain': me() }, settings });
    await after.pass();
    expect(after.delivered).toEqual([{ session: 's-plain', text: 'The factory "Infrastructure" finished your request. Done.', wake: true }]);
    await after.pass();
    expect(after.delivered).toHaveLength(1);
  });

  it('keeps the outcome before a report from another computer is consumed (accept), and accepting twice keeps it once', async () => {
    const c = computer('mac', { sessions: { 's-plain': me() } });
    const sent = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true });
    const carried: CarriedOutcome = { arrival: sent.arrival, factoryName: 'Infrastructure', run: sessionOriginRun('s-plain'), stage: null, outcome: { result: 'failed', summary: 'Stopped.', runs: [] } };
    await c.requests.accept(carried, true);
    await c.requests.accept(carried, true);
    expect((await c.requests.sentBySession('s-plain')).filter((s) => s.outcome)).toHaveLength(1);
    expect(c.delivered).toEqual([]);
    await c.pass();
    expect(c.delivered).toHaveLength(1);
  });

  it('on the taking computer, marks a request told only after the report is held for its sender', async () => {
    const worker = computer('node-1');
    const args: FactoryRequestArgs = { key: 'request:k9', factory: 'f-infra', text: 'Grow.', label: 'x', fromFactoryName: 'a session', fromRun: sessionOriginRun('s-plain'), fromWorkflow: '', fromSession: 's-plain', waits: true, depth: 1 };
    const { arrival } = await worker.requests.take(args, 'mac');
    worker.failures.report = 1_000;
    worker.decide(arrival, { decision: 'declined', reason: 'No.' });
    await worker.pass();
    expect(worker.reports).toHaveLength(0);
    expect(worker.arrivals.get(arrival)!.data.told).toBeUndefined();
    worker.failures.report = 0;
    await worker.pass();
    expect(worker.reports).toHaveLength(1);
    expect(worker.arrivals.get(arrival)!.data.told).toBe(true);
  });

  it('records the outcome without waking a session that was archived meanwhile', async () => {
    const c = computer('mac', { sessions: { 's-plain': me() } });
    const sent = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true });
    c.sessions['s-plain'] = me({ archived: true });
    c.decide(sent.arrival, { decision: 'declined', reason: 'No.' });
    await c.pass();
    await c.pass();
    expect(c.delivered).toEqual([{ session: 's-plain', text: 'The factory "Infrastructure" declined your request. No.', wake: false }]);
  });

  it('tells a request that is not waited for nothing', async () => {
    const c = computer('mac', { sessions: { 's-plain': me() } });
    const sent = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: false });
    c.decide(sent.arrival, { decision: 'declined', reason: 'No.' });
    await c.pass();
    await c.pass();
    expect(c.delivered).toEqual([]);
  });

  it('refuses The Nest, its own project\'s factory, a purpose session, an archived one, a key shape, and too deep a chain', async () => {
    const c = computer('mac', { sessions: { 's-plain': me(), 's-fore': me({ id: 's-fore', purpose: 'foreman' }), 's-arch': me({ id: 's-arch', archived: true }), 's-deep': me({ id: 's-deep', depth: CHAIN_DEPTH_MAX }) } });
    const ask = (session: string, factory = 'Infrastructure', words = 'Grow.') => c.requests.sendFromSession({ session, words, factory, waits: true });
    expect(await refusal(ask('s-plain', 'nest'))).toBe(NEST_TAKES_NO_REQUESTS);
    // Products is the only factory covering the session's project, so it is its default: not "another" factory.
    expect(await refusal(ask('s-plain', 'Products'))).toBe(ownProjectFactoryRefusal('Products'));
    expect(await refusal(ask('s-fore'))).toBe(purposeRefusal('foreman'));
    expect(await refusal(ask('s-arch'))).toBe(ARCHIVED_SESSION_REFUSAL);
    expect(await refusal(ask('s-plain', 'Infrastructure', `use glpat-${'AbCdEfGhIjKlMnOpQrSt'}`))).toBe(KEY_REFUSAL);
    expect(await refusal(ask('s-deep'))).toMatch(/deep/);
    expect(await refusal(ask('s-missing'))).toMatch(/not on this computer/);
    expect(await c.requests.sentBySession('s-plain')).toEqual([]);
  });

  it('bounds a session: a few open at once and a few over its life', async () => {
    const c = computer('mac', { sessions: { 's-plain': me() } });
    const ask = (waits: boolean) => c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits });
    const open: string[] = [];
    for (let i = 0; i < OPEN_REQUESTS_PER_SESSION; i += 1) open.push((await ask(true)).arrival);
    expect(await refusal(ask(true))).toMatch(/Wait for one to come back/);
    // One comes back; another may be asked.
    c.decide(open[0]!, { decision: 'declined', reason: 'No.' });
    await c.pass();
    await c.pass();
    expect(c.delivered.filter((d) => d.wake)).toHaveLength(1);
    expect(await c.requests.sentBySession('s-plain')).toMatchObject([{ told: true }, {}]);
    await ask(true);
    while ((await c.requests.sentBySession('s-plain')).length < REQUESTS_PER_SESSION) await ask(false);
    expect(await refusal(ask(false))).toMatch(new RegExp(`already sent ${REQUESTS_PER_SESSION}`));
  });

  it('several sends at once never pass the bound (one change at a time)', async () => {
    const c = computer('mac', { sessions: { 's-plain': me() } });
    const results = await Promise.allSettled(Array.from({ length: REQUESTS_PER_SESSION + 3 }, () => c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: false })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(REQUESTS_PER_SESSION);
    expect(await c.requests.sentBySession('s-plain')).toHaveLength(REQUESTS_PER_SESSION);
  });

  describe('round two of the review', () => {
    const away = (machines: string[]) => ({ id: 'p9', name: 'config', away: true, alsoOn: [], elsewhere: { repos: [CONFIG], machines: machines.map((id) => ({ id, projectId: 'p9' })) } }) as unknown as Project;
    const late = { ok: false as const, reason: 'No answer.', late: true as const };

    it('resends an uncertain request only to the computer it went to first, and keeps it open when that one is gone', async () => {
      const others = [{ id: 'node-1', name: 'Worker 1' }, { id: 'node-2', name: 'Worker 2' }];
      const c = computer('mac', { keysHere: [APP], others, projects: [away(['node-1', 'node-2'])], sessions: { 's-plain': me() }, askAnswers: [late, late, { ok: true }] });
      const first = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true });
      expect(first.uncertain).toBeTruthy();
      expect(c.asked.map((a) => a.machine)).toEqual(['node-1', 'node-1']);
      // Worker 2 would be chosen now; the resend still goes to Worker 1, under the same key.
      others.reverse();
      await c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true });
      expect(c.asked.map((a) => a.machine)).toEqual(['node-1', 'node-1', 'node-1']);
      expect(new Set(c.asked.map((a) => a.args.key)).size).toBe(1);
      // The expectation names Worker 1 throughout, so its report is accepted.
      expect(c.expects.every((e) => e.arrival === first.arrival && e.on)).toBe(true);
    });

    it('does not send at all when the first computer is no longer one of the account\'s, and keeps the request open', async () => {
      const others = [{ id: 'node-1', name: 'Worker 1' }];
      const c = computer('mac', { keysHere: [APP], others, projects: [away(['node-1'])], sessions: { 's-plain': me() }, askAnswers: [late, late] });
      const first = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true });
      others.length = 0;
      others.push({ id: 'node-2', name: 'Worker 2' });
      const again = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true });
      expect(again.uncertain).toBeTruthy();
      expect(again.arrival).toBe(first.arrival);
      expect(c.asked).toHaveLength(2);
      expect(await c.requests.sentBySession('s-plain')).toMatchObject([{ arrival: first.arrival, machine: 'node-1', uncertain: true }]);
    });

    it('keeps the record and expectation when an unknown first try is followed by a refusal (the first may have been taken)', async () => {
      const c = computer('mac', { keysHere: [APP], others: [{ id: 'node-1', name: 'Worker 1' }], projects: [away(['node-1'])], sessions: { 's-plain': me() }, askAnswers: [late, { ok: false, reason: 'Busy.' }] });
      const sent = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true });
      expect(sent.uncertain).toBeTruthy();
      expect(c.expects).toEqual([{ session: 's-plain', arrival: sent.arrival, on: true }]);
      expect(await c.requests.sentBySession('s-plain')).toMatchObject([{ arrival: sent.arrival, uncertain: true }]);
    });

    it('repairs a missing recovery entry when the same outcome is accepted again, and an entry with nothing owed is dropped', async () => {
      const c = computer('mac', { sessions: { 's-plain': me() } });
      const sent = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true });
      const carried: CarriedOutcome = { arrival: sent.arrival, factoryName: 'Infrastructure', run: sessionOriginRun('s-plain'), stage: null, outcome: { result: 'done', summary: 'Done.', runs: [] } };
      await c.requests.accept(carried, true);
      // As if the stop came between the two writes in the old order: the outcome kept, the recovery entry lost.
      c.settings.set('factory-requests|pending', '[]');
      await c.requests.accept(carried, true);
      expect(JSON.parse(c.settings.get('factory-requests|pending')!)).toEqual(['s-plain']);
      await c.pass();
      expect(c.delivered).toHaveLength(1);
      // An entry with nothing owed (a stop after the entry and before the outcome) goes away quietly.
      c.settings.set('factory-requests|pending', JSON.stringify(['s-plain', 's-other']));
      await c.pass();
      expect(JSON.parse(c.settings.get('factory-requests|pending')!)).toEqual([]);
      expect(c.delivered).toHaveLength(1);
    });

    it('tries a failed delivery again on its own, with backoff, with no pass asked for and nothing else changing', async () => {
      const timers = fakeTimers();
      const c = computer('mac', { sessions: { 's-plain': me() }, timers });
      const sent = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true });
      c.failures.deliver = 1_000;
      await c.requests.accept({ arrival: sent.arrival, factoryName: 'Infrastructure', run: sessionOriginRun('s-plain'), stage: null, outcome: { result: 'done', summary: 'Done.', runs: [] } }, true);
      c.requests.kick();
      await (c.requests as unknown as { runner: { settled(): Promise<void> } }).runner.settled();
      expect(c.delivered).toEqual([]);
      expect(timers.pending()).toEqual([60_000]);
      // Still failing: the next wait doubles.
      timers.fireAll();
      await (c.requests as unknown as { runner: { settled(): Promise<void> } }).runner.settled();
      expect(timers.pending()).toEqual([120_000]);
      c.failures.deliver = 0;
      timers.fireAll();
      await (c.requests as unknown as { runner: { settled(): Promise<void> } }).runner.settled();
      expect(c.delivered).toHaveLength(1);
      expect(timers.pending()).toEqual([]);
    });

    it('never writes over a recovery list it could not read, and tries again when the read comes back', async () => {
      const c = computer('mac', { sessions: { 's-plain': me(), 's-two': me({ id: 's-two' }) } });
      const one = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true });
      const two = await c.requests.sendFromSession({ session: 's-two', words: 'Grow.', factory: 'Infrastructure', waits: true });
      c.failures.deliver = 1_000;
      await c.requests.accept({ arrival: one.arrival, factoryName: 'Infrastructure', run: sessionOriginRun('s-plain'), stage: null, outcome: { result: 'done', summary: 'One.', runs: [] } }, true);
      expect(JSON.parse(c.settings.get('factory-requests|pending')!)).toEqual(['s-plain']);
      // A read that fails refuses the add (the report is asked for again) and writes nothing over the list.
      c.failures.readPending = 1;
      await expect(c.requests.accept({ arrival: two.arrival, factoryName: 'Infrastructure', run: sessionOriginRun('s-two'), stage: null, outcome: { result: 'done', summary: 'Two.', runs: [] } }, true)).rejects.toThrow();
      expect(JSON.parse(c.settings.get('factory-requests|pending')!)).toEqual(['s-plain']);
      await c.requests.accept({ arrival: two.arrival, factoryName: 'Infrastructure', run: sessionOriginRun('s-two'), stage: null, outcome: { result: 'done', summary: 'Two.', runs: [] } }, true);
      expect(JSON.parse(c.settings.get('factory-requests|pending')!)).toEqual(['s-plain', 's-two']);
      // A stored list that cannot be read is not taken as empty either.
      c.settings.set('factory-requests|pending', '{"not":"a list"}');
      await expect(c.requests.accept({ arrival: two.arrival, factoryName: 'Infrastructure', run: sessionOriginRun('s-two'), stage: null, outcome: { result: 'done', summary: 'Two.', runs: [] } }, true)).rejects.toThrow();
      expect(c.settings.get('factory-requests|pending')).toBe('{"not":"a list"}');
    });

    it('a recovery pass whose read fails is owed and tried again on its own', async () => {
      const timers = fakeTimers();
      const c = computer('mac', { sessions: { 's-plain': me() }, timers });
      const sent = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true });
      c.failures.deliver = 1_000;
      await c.requests.accept({ arrival: sent.arrival, factoryName: 'Infrastructure', run: sessionOriginRun('s-plain'), stage: null, outcome: { result: 'done', summary: 'Done.', runs: [] } }, true);
      c.failures.deliver = 0;
      c.failures.readPending = 1;
      c.requests.kick();
      await (c.requests as unknown as { runner: { settled(): Promise<void> } }).runner.settled();
      expect(c.delivered).toEqual([]);
      expect(timers.pending().length).toBe(1);
      timers.fireAll();
      await (c.requests as unknown as { runner: { settled(): Promise<void> } }).runner.settled();
      expect(c.delivered).toHaveLength(1);
    });

    it('a stop while a request is out leaves it in flight, so the same words after a restart resend it, not a second one', async () => {
      const settings = new Map<string, string>();
      const others = [{ id: 'node-1', name: 'Worker 1' }, { id: 'node-2', name: 'Worker 2' }];
      const before = computer('mac', { keysHere: [APP], others, projects: [away(['node-1', 'node-2'])], sessions: { 's-plain': me() }, settings });
      before.failures.askThrows = true;
      await expect(before.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true })).rejects.toThrow('stopped');
      const key = before.asked[0]!.args.key;
      await before.requests.close();
      // After the restart Worker 2 would be chosen; the record from before sends it to Worker 1, under its key.
      others.reverse();
      const after = computer('mac', { keysHere: [APP], others, projects: [away(['node-1', 'node-2'])], sessions: { 's-plain': me() }, settings });
      const again = await after.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true });
      expect(after.asked).toEqual([{ machine: 'node-1', args: expect.objectContaining({ key }) }]);
      expect(again.uncertain).toBeUndefined();
      expect(await after.requests.sentBySession('s-plain')).toHaveLength(1);
      expect((await after.requests.sentBySession('s-plain'))[0]!.uncertain).toBeUndefined();
    });

    it('a request that never left this computer is taken back, and costs nothing', async () => {
      const c = computer('mac', { keysHere: [APP], others: [{ id: 'node-1', name: 'Worker 1' }], projects: [away(['node-1'])], sessions: { 's-plain': me() }, askAnswers: [{ ok: false, reason: 'Kestrel Connect is not connected.' }] });
      expect(await refusal(c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true }))).toContain('Kestrel Connect is not connected.');
      expect(await c.requests.sentBySession('s-plain')).toEqual([]);
      expect(c.expects.at(-1)).toMatchObject({ on: false });
    });

    it('takes a request with one write, the arrival: nothing after it that could fail and leave it routable but refused', async () => {
      const worker = computer('node-1');
      const args: FactoryRequestArgs = { key: 'request:once', factory: 'f-infra', text: 'Grow.', label: 'x', fromFactoryName: 'a session', fromRun: sessionOriginRun('s-plain'), fromWorkflow: '', fromSession: 's-plain', waits: false, depth: 1 };
      const before = new Map(worker.settings);
      const { arrival } = await worker.requests.take(args, 'mac');
      expect(worker.arrivals.has(arrival)).toBe(true);
      // No receipt or anything else is written beside the arrival.
      expect(worker.settings).toEqual(before);
    });

    it('resends an uncertain request only within its window; after it, refuses rather than risk doing it twice', async () => {
      const c = computer('mac', { keysHere: [APP], others: [{ id: 'node-1', name: 'Worker 1' }], projects: [away(['node-1'])], sessions: { 's-plain': me() }, askAnswers: [late, late] });
      await c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true });
      c.advance(RESEND_WINDOW_MS);
      expect(await refusal(c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', waits: true }))).toContain('more than a day ago');
      expect(c.asked).toHaveLength(2);
    });

    it('keeps the first send\'s wait mode and project in every reply, whatever the resend asked', async () => {
      const c = computer('mac', { keysHere: [APP], others: [{ id: 'node-1', name: 'Worker 1' }], projects: [away(['node-1'])], sessions: { 's-plain': me() }, askAnswers: [late, late, { ok: true }] });
      const first = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', project: CONFIG, waits: false });
      expect(first.uncertain).toContain('without wait');
      expect(first.uncertain).toContain(`project ${CONFIG}`);
      expect(first.uncertain).not.toContain('its outcome still comes back');
      // Resent asking to wait: it is still the request sent without wait, and the reply says carry on.
      const again = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', factory: 'Infrastructure', project: CONFIG, waits: true });
      expect(again.waits).toBe(false);
      expect(c.asked[2]!.args.waits).toBe(false);
      const reply = factoryRequestReply({ ...again, run: null }, true);
      expect(reply).toContain('Carry on');
      expect(reply).not.toContain('End your turn');
      // And the other way round: a waited request resent without wait still says to end the turn.
      expect(factoryRequestReply({ factoryName: 'Infrastructure', machine: { name: 'Worker 1' }, run: null, waits: true }, false)).toContain('End your turn');
    });
  });
});
describe('a request\'s title', () => {
  /** The run's sessions as this computer knows them: in a project kept off Kestrel Connect when `keptOff`. */
  const stageSessions = (keptOff = false): Record<string, RequestingSession> => Object.fromEntries(['s-build', 'lead-1'].map((id) => [id, { id, title: 'Build stage title', projectName: 'app', keys: [APP], archived: false, depth: 0, keptOff }]));
  const me = (over: Partial<RequestingSession> = {}): RequestingSession => ({ id: 's-plain', title: 'Plan the move', projectName: 'app', keys: [APP], archived: false, depth: 0, keptOff: false, ...over });
  const away = { id: 'p9', name: 'config', away: true, alsoOn: [], elsewhere: { repos: [CONFIG], machines: [{ id: 'node-1', projectId: 'p9' }] } } as unknown as Project;
  const key = ['glpat-', 'AbCdEfGhIjKlMnOpQrSt'].join('');

  it('goes with a request a session of a stage gives, here and to another computer, as one clean line', async () => {
    const c = computer('mac', { sessions: stageSessions() });
    const sent = await c.requests.send({ run: c.run(), stage: null, session: 's-build', words: 'Long preamble: a DNS entry.', title: '  DNS for\nshop\u0007 ', factory: 'Infrastructure', waits: false });
    expect(c.arrivals.get(sent.arrival)!.title).toBe('DNS for shop');
    const far = computer('mac', { keysHere: [APP], others: [{ id: 'node-1', name: 'Worker' }], projects: [away], sessions: stageSessions() });
    await far.requests.send({ run: far.run(), stage: null, session: 's-build', words: 'A DNS entry.', title: 'DNS for shop', factory: 'Infrastructure', waits: false });
    expect(far.asked[0]!.args.title).toBe('DNS for shop');
  });

  it('is made from the workflow and the stage for a request stage that gives none', async () => {
    const c = computer('mac', { sessions: stageSessions() });
    const sent = await c.requests.send({ run: c.run(), stage: 'dns', session: 'lead-1', words: 'A DNS entry.', factory: 'Infrastructure', waits: true });
    expect(c.arrivals.get(sent.arrival)!.title).toBe('Ship a service: dns');
  });

  it.each([
    ['a stage session\'s own request', null, 's-build', 'DNS for shop'],
    ['a request stage', 'dns', 'lead-1', undefined],
  ] as const)('is never sent, nor the session\'s title, from a run whose session is kept off Kestrel Connect: %s', async (_what, stage, session, title) => {
    const far = computer('mac', { keysHere: [APP], others: [{ id: 'node-1', name: 'Worker' }], projects: [away], sessions: stageSessions(true) });
    await far.requests.send({ run: far.run({}, stage ? 'dns' : 'build'), stage, session, words: 'A DNS entry.', ...(title ? { title } : {}), factory: 'Infrastructure', waits: false });
    const args = far.asked[0]!.args;
    expect(args.title).toBeUndefined();
    expect(args.label).not.toContain('"Build"');
    // A session this computer does not know is treated alike.
    const unknown = computer('mac', { keysHere: [APP], others: [{ id: 'node-1', name: 'Worker' }], projects: [away] });
    await unknown.requests.send({ run: unknown.run({}, stage ? 'dns' : 'build'), stage, session, words: 'A DNS entry.', title: 'DNS for shop', factory: 'Infrastructure', waits: false });
    expect(unknown.asked[0]!.args.title).toBeUndefined();
  });

  it.each([
    ['a stage session\'s own request', null, 's-build', 'DNS for shop'],
    ['a request stage', 'dns', 'lead-1', undefined],
  ] as const)('is never sent, nor the session\'s title, from a run in a project kept off Kestrel Connect whose session is not: %s', async (_what, stage, session, title) => {
    // The run's project (p-app) is kept off; its sessions read as shared, and the project asked for (none here) is shared.
    const far = computer('mac', { keysHere: [APP], others: [{ id: 'node-1', name: 'Worker' }], projects: [away], sessions: stageSessions(), keptOff: ['p-app'] });
    await far.requests.send({ run: far.run({}, stage ? 'dns' : 'build'), stage, session, words: 'A DNS entry.', ...(title ? { title } : {}), factory: 'Infrastructure', waits: false });
    expect(far.asked[0]!.args.title).toBeUndefined();
    expect(far.asked[0]!.args.label).not.toContain('Build stage title');
  });

  it.each(['a run', 'a session'] as const)('goes from %s to a computer on a release without titles: refused for the title alone, sent once more under the same key without it', async (from) => {
    // What that release answers: its check of the arguments, as `checkRequest` words it, carried back through the funnel.
    const old = { ok: false as const, reason: `Worker could not do it: ${unknownFieldRefusal('factory.request', 'title')}` };
    const c = computer('mac', { keysHere: [APP], others: [{ id: 'node-1', name: 'Worker' }], projects: [away], sessions: { ...stageSessions(), 's-plain': me() }, askAnswers: [old, { ok: true }] });
    const sent = from === 'a run'
      ? await c.requests.send({ run: c.run({}, 'build'), stage: null, session: 's-build', words: 'A DNS entry.', title: 'DNS for shop', factory: 'Infrastructure', project: CONFIG, waits: true })
      : await c.requests.sendFromSession({ session: 's-plain', words: 'A DNS entry.', title: 'DNS for shop', factory: 'Infrastructure', project: CONFIG, waits: true });
    expect(c.asked).toHaveLength(2);
    expect(c.asked[0]!.args.title).toBe('DNS for shop');
    expect(c.asked[1]!.args).toEqual((({ title: _t, ...rest }) => rest)(c.asked[0]!.args));
    expect(sent.arrival).toBe(arrivalId('f-infra', c.asked[1]!.args.key));
    // Any other refusal is not retried, and a request without a title is never sent twice.
    const other = computer('mac', { keysHere: [APP], others: [{ id: 'node-1', name: 'Worker' }], projects: [away], sessions: stageSessions(), askAnswers: [{ ok: false, reason: 'Factories is off there.' }] });
    expect(await refusal(other.requests.send({ run: other.run({}, 'build'), stage: null, session: 's-build', words: 'A DNS entry.', title: 'DNS for shop', factory: 'Infrastructure', project: CONFIG, waits: false }))).toContain('Factories is off there.');
    expect(other.asked).toHaveLength(1);
  });

  it('is refused with a key shape in it, from a run, a session or another computer', async () => {
    const c = computer('mac', { sessions: { 's-plain': me() } });
    expect(await refusal(c.requests.send({ run: c.run(), stage: null, session: 's-build', words: 'A DNS entry.', title: `use ${key}`, factory: 'Infrastructure', waits: false }))).toBe(KEY_REFUSAL);
    expect(await refusal(c.requests.sendFromSession({ session: 's-plain', words: 'Grow.', title: `use ${key}`, factory: 'Infrastructure', waits: false }))).toBe(KEY_REFUSAL);
    const base: FactoryRequestArgs = { key: 'request:k9', factory: 'f-infra', text: 'A DNS entry.', title: `use ${key}`, label: 'x', fromFactoryName: 'a session', fromRun: sessionOriginRun('s-x'), fromWorkflow: '', fromSession: 's-x', waits: false, depth: 1 };
    expect(await refusal(c.requests.take(base, 'node-1'))).toBe(KEY_REFUSAL);
    expect(c.arrivals.size).toBe(0);
  });

  it('is cleaned again when another computer\'s request is taken here', async () => {
    const c = computer('mac');
    const base: FactoryRequestArgs = { key: 'request:k8', factory: 'f-infra', text: 'A DNS entry.', title: 'DNS\r\nfor shop', label: 'x', fromFactoryName: 'a session', fromRun: sessionOriginRun('s-x'), fromWorkflow: '', fromSession: 's-x', waits: false, depth: 1 };
    const { arrival } = await c.requests.take(base, 'node-1');
    expect(c.arrivals.get(arrival)!.title).toBe('DNS for shop');
  });

  it('goes with an ordinary session\'s request, and never with one whose project is kept off Kestrel Connect', async () => {
    const c = computer('mac', { sessions: { 's-plain': me() } });
    const sent = await c.requests.sendFromSession({ session: 's-plain', words: 'Grow the disk.', title: 'Disk: 40 GiB', factory: 'Infrastructure', waits: false });
    expect(c.arrivals.get(sent.arrival)!.title).toBe('Disk: 40 GiB');
    const kept = computer('mac', { sessions: { 's-plain': me({ keptOff: true }) }, keysHere: [APP], others: [{ id: 'node-1', name: 'Worker' }], projects: [away] });
    await kept.requests.sendFromSession({ session: 's-plain', words: 'Grow the disk.', title: 'Plan the move: disk', factory: 'Infrastructure', waits: false });
    expect(kept.asked[0]!.args).not.toHaveProperty('title');
    expect(JSON.stringify(kept.asked[0]!.args)).not.toContain('Plan the move');
  });
});
