// The schedule, ticket and pull request inputs (workflows/inputs/): a schedule kept as one job of the jobs book and run by
// the jobs' scheduler, never twice for one occurrence; a ticket assigned or labelled, from Jira or Linear only, attached
// to the run's lead and never moved; a review request taken by a workflow, which Code reviews then leaves alone.
import { describe, expect, it } from 'vitest';
import { manualTimers } from '../../background/runner.ts';
import { memoryPersistence } from '../../persistence/memory.ts';
import { workflowsOf } from '@kestrel/factories';
import { jobsOf } from '@kestrel/factories';
import type { FactoryInput } from '@kestrel/agent-contract/factories';
import { INPUTS_OFF } from '@kestrel/agent-contract/workflows';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import type { ReviewRequest } from '@kestrel/agent-contract/reviews';
import type { Ticket } from '@kestrel/agent-contract/tickets';
import { WorkflowsBook } from '../book.ts';
import { WorkflowsService } from '../service.ts';
import { Runs } from '../runs.ts';
import { factoryTakes, factoryTakesWords, pullRequestInputSource, reviewRequestArrival } from './pull-requests.ts';
import type { AccountComputers } from '@kestrel/agent-contract/computers';
import { factoryJobId, factoryJobsWanted, workflowJobsStep, scheduleArrival, type ScheduleWorld } from './schedule.ts';
import { claimWindowMs, LATE_RETRY_MS } from './intake.ts';
import { InputSources, type InputRef } from './sources.ts';
import { ticketArrival, ticketInputSource } from './tickets.ts';
import { computer, FakeExpectations, inputOf } from './test-support.ts';

const known = async () => ({ roles: [...BUILT_IN_ROLES], agents: [] });
const stages = { start: 'look', stages: { look: { does: { role: 'build' }, prompt: 'Look.', to: [{ stage: 'end' }] } } };
const schedule = { kind: 'schedule', schedule: { rule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0', zone: 'Europe/London', from: '2026-12-11T09:00' }, text: 'Look at the overnight errors.' } as FactoryInput['spec'];
const APP = 'example.com/app';

async function workflows(...defs: object[]) {
  const service = new WorkflowsService(new WorkflowsBook(memoryPersistence(), () => 1), new Runs(memoryPersistence()), known);
  for (const def of defs) await service.save(null, def);
  return workflowsOf(await service.book.book());
}
const factory = (inputs: FactoryInput[], projects = [APP]) => ({ id: 'my-factory', name: 'Shop', projects, inputs });
const refOf = (input: FactoryInput, projects = [APP]): InputRef => ({ factory: { id: 'my-factory', name: 'Shop', projects }, input });

const ON = { ...INPUTS_OFF, schedule: true };
const studio: AccountComputers = { state: 'read', here: 'dev-a', computers: [{ id: 'dev-a', name: 'Studio' }] };
const world = (over: Partial<ScheduleWorld>): ScheduleWorld => ({ factories: [], workflows: [], switches: ON, account: studio, jobs: new Map(), ...over });
const over = () => true;

describe('a schedule input', () => {
  it('is one job of the jobs book, paused while schedules are switched off, removed with its input', async () => {
    const [f] = await workflows({ name: 'Nightly', project: APP, on: ['Studio'], ...stages });
    const nightly = inputOf('nightly', schedule, { workflow: f!.id, project: null }, 'Nightly');
    const off = factoryJobsWanted(world({ factories: [factory([nightly])], workflows: [f!], switches: INPUTS_OFF }));
    const id = factoryJobId('my-factory', 'nightly');
    expect(off.get(id)).toMatchObject({ def: { name: 'Shop: Nightly', project: APP, factoryInput: { factory: 'my-factory', input: 'nightly' } }, on: ['dev-a'], paused: true });
    const on = factoryJobsWanted(world({ factories: [factory([nightly])], workflows: [f!] }));
    let book = workflowJobsStep({}, on, over, 'dev-a', 1);
    expect(jobsOf(book).map((j) => [j.id, j.paused])).toEqual([[id, false]]);
    expect(workflowJobsStep(book, on, over, 'dev-a', 2)).toBe(book);
    book = workflowJobsStep(book, new Map(), over, 'dev-a', 3);
    expect(jobsOf(book)).toEqual([]);
  });

  it('with no pin is kept in the factory\'s first project on this computer; none with no project', () => {
    const unpinned = factoryJobsWanted(world({ factories: [factory([inputOf('daily', schedule)])] }));
    expect([...unpinned.values()][0]).toMatchObject({ def: { project: APP }, on: ['dev-a'] });
    expect(factoryJobsWanted(world({ factories: [factory([inputOf('daily', schedule)], [])] })).size).toBe(0);
  });

  it('removes a job a workflow\'s own input kept before inputs moved to the factory', () => {
    const old = workflowJobsStep({}, new Map([['wi-old', { ...[...factoryJobsWanted(world({ factories: [factory([inputOf('daily', schedule)])] })).values()][0]!, def: { name: 'Old', project: APP, prompt: 'x', timeoutMinutes: 5, needs: [], check: null, workflow: { id: 'w1', input: 0 } } } as never]]), over, 'dev-a', 1);
    expect(jobsOf(old)).toHaveLength(1);
    expect(jobsOf(workflowJobsStep(old, new Map(), () => false, 'dev-a', 2))).toEqual([]);
  });

  it('arrives once per occurrence, at its factory and input', () => {
    const [job] = jobsOf(workflowJobsStep({}, factoryJobsWanted(world({ factories: [factory([inputOf('daily', schedule)])] })), over, 'dev-a', 1));
    const a = scheduleArrival(job!, { id: 'occ-1', at: Date.UTC(2026, 11, 11, 9) });
    expect(a).toMatchObject({ factory: 'my-factory', input: 'daily', text: 'Look at the overnight errors.', key: 'schedule|daily|occ-1', from: { kind: 'schedule' } });
    expect(scheduleArrival(job!, { id: 'occ-1', at: 0 })!.key).toBe(a!.key);
    expect(scheduleArrival({ ...job!, def: { ...job!.def, factoryInput: undefined } }, { id: 'occ-1', at: 0 })).toBeNull();
  });
});

const ticket = (over: Partial<Ticket> = {}): Ticket => ({ key: 'jira:example.atlassian.net/APP-12', source: 'jira', tracker: 'Jira', ref: 'APP-12', title: 'Checkout fails', status: { name: 'To Do', category: 'todo' }, project: 'App', url: 'https://example.atlassian.net/browse/APP-12', openedAt: 0, updatedAt: 0, ...over } as Ticket);

describe('a ticket input', () => {
  const store = (tickets: Ticket[], on = true) => {
    const attached: unknown[] = [];
    return { attached, store: { view: () => ({ tickets, settings: { on, sources: {} } }), onChange: () => () => undefined, attach: (l: unknown) => void attached.push(l) } as never };
  };

  it('arrives as its tracker names it, unique by the ticket', () => {
    expect(ticketArrival(refOf(inputOf('bugs', { kind: 'ticket', source: null, assigned: true, label: null } as FactoryInput['spec'])), ticket())).toMatchObject({ key: 'ticket|jira:example.atlassian.net/APP-12', text: 'Jira APP-12: Checkout fails\nhttps://example.atlassian.net/browse/APP-12', from: { kind: 'ticket', label: 'Jira APP-12' } });
  });

  it('takes the tickets assigned to the user from Jira or Linear, and nothing while tickets are off', async () => {
    const ref = refOf(inputOf('bugs', { kind: 'ticket', source: null, assigned: true, label: null } as FactoryInput['spec']));
    const { store: s } = store([ticket(), ticket({ key: 'gitlab:example.com/app#3', source: 'gitlab', tracker: 'GitLab', ref: 'app#3' })]);
    const source = ticketInputSource({ store: s, sources: async () => [], run: async () => null, now: () => 0 });
    expect((await source.look([ref])).map((a) => a.key)).toEqual(['ticket|jira:example.atlassian.net/APP-12']);
    const { store: off } = store([ticket()], false);
    expect(await ticketInputSource({ store: off, sources: async () => [], run: async () => null, now: () => 0 }).look([ref])).toEqual([]);
  });

  it('attaches the run\'s lead to the ticket and moves nothing', async () => {
    const { store: s, attached } = store([ticket()]);
    const source = ticketInputSource({ store: s, sources: async () => [], run: async () => ({ lead: 'lead1' }) as never, now: () => 5 });
    await source.settled!(ticketArrival(refOf(inputOf('bugs', { kind: 'ticket', source: null, assigned: true, label: null } as FactoryInput['spec'])), ticket()), { taken: 'started', arrival: 'a1', run: 'w1' } as never);
    expect(attached).toEqual([{ ticketKey: 'jira:example.atlassian.net/APP-12', attachedTo: 'session', id: 'lead1', role: 'lead', at: 5 }]);
  });
});

const request = (over: Partial<ReviewRequest> = {}): ReviewRequest => ({ key: 'github:example.com/acme/app#7', host: 'github', hostName: 'example.com', repository: 'acme/app', number: 7, title: 'Fix checkout', author: 'dana', url: 'https://example.com/acme/app/pull/7', updatedAt: 0, projectId: 'p1', ...over } as ReviewRequest);

describe('a pull request input', () => {
  const reviews = (pin: FactoryInput['pin'] = null, projects = ['example.com/acme/app']) => refOf(inputOf('reviews', { kind: 'pull-request', on: 'review-request' } as FactoryInput['spec'], pin, 'Reviews'), projects);

  it('takes a review request for a repository of its factory, and Code reviews leaves it to the factory', async () => {
    const refs = [reviews()];
    expect(factoryTakes(refs, INPUTS_OFF, request())).toBeNull();
    expect(factoryTakes(refs, { ...INPUTS_OFF, 'pull-request': true }, request())?.input.id).toBe('reviews');
    expect(factoryTakes(refs, { ...INPUTS_OFF, 'pull-request': true }, request({ repository: 'acme/other' }))).toBeNull();
    expect(factoryTakes([reviews(null, ['example.com/acme/other'])], { ...INPUTS_OFF, 'pull-request': true }, request())).toBeNull();
    expect(factoryTakes([{ ...reviews(), input: { ...reviews().input, on: false } }], { ...INPUTS_OFF, 'pull-request': true }, request())).toBeNull();
    expect(factoryTakesWords('Shop')).toBe('The factory "Shop" takes this request, so Code reviews does not start a review of it.');
    const source = pullRequestInputSource({ view: () => ({ requests: [request()] }) as never, onChange: () => () => undefined });
    expect((await source.look(refs)).map((a) => a.key)).toEqual(['pr|review|github:example.com/acme/app#7']);
    expect(reviewRequestArrival(refs[0]!, request())).toMatchObject({ factory: 'my-factory', input: 'reviews', from: { kind: 'pull-request', label: 'acme/app !7', repository: 'example.com/acme/app' } });
  });
});

describe('no room at the service past an arrival\'s time', () => {
  const triage = { name: 'Triage', project: 'example.com/app', on: ['Studio'], start: 'look', stages: { look: { does: { role: 'build' }, prompt: 'Look into it.', readOnly: true, to: [{ stage: 'end' }] } } };
  const never = () => () => undefined;
  const linked: string[] = [];
  it.each([
    ['ticket', { kind: 'ticket', source: null, assigned: true, label: null }, () => ticketInputSource({ store: { view: () => ({ tickets: [ticket()], settings: { on: true, sources: {} } }), onChange: never, attach: (l: { ticketKey: string }) => void linked.push(l.ticketKey) } as never, sources: async () => [], run: async () => ({ lead: 'lead1' }) as never, now: () => 0 })],
    ['pull-request', { kind: 'pull-request', on: 'review-request', label: null }, () => pullRequestInputSource({ view: () => ({ requests: [request({ repository: 'app' })] }) as never, onChange: never })],
  ] as const)('a %s goes on waiting and is taken once when room returns, with nothing else changing', async (kind, spec, make) => {
    const clock = { t: 1_000_000 };
    const expectations = new FakeExpectations();
    const a = computer('dev-a', ['Studio'], expectations, clock);
    const { id } = await a.service.save(null, triage);
    await a.service.setSwitch(kind, true);
    a.factory.inputs = [inputOf('main', spec as FactoryInput['spec'], { workflow: id, project: null })];
    expectations.room = false;
    const timers = manualTimers();
    const sources = new InputSources({ reader: { inputs: async () => [{ factory: a.factory, input: a.factory.inputs[0]! }], switches: () => a.service.switches(), onChange: never }, intake: a.intake, sources: [make()], registry: a.background, now: () => clock.t, timers });
    const pass = async (ms: number) => {
      for (const end = clock.t + ms; clock.t < end;) {
        clock.t += 60_000;
        expectations.t = clock.t;
        timers.advance(60_000);
        await a.background.quiesce({ debounces: 'leave' });
      }
    };
    await a.background.quiesce({ debounces: 'leave' });
    await pass(claimWindowMs(1) + 3_600_000);
    expect(await a.arrivals.list()).toEqual([]);
    expect(await a.intake.watched()).toMatchObject([{ noRoom: true, late: true }]);
    expectations.room = true;
    await pass(2 * LATE_RETRY_MS);
    expect(await a.arrivals.list()).toHaveLength(1);
    expect(await a.service.runs.list()).toHaveLength(1);
    expect((await a.intake.watched()).filter((w) => w.noRoom)).toEqual([]);
    if (kind === 'ticket') expect(linked).toEqual([ticket().key]);
    await sources.close();
  });
});
