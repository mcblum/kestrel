import { FactoryStore } from '../../factories/store.ts';
// What the inputs' tests share: the service's expectations as one atomic record per id, and one computer with its own
// store, runner, arrivals and intake on that service, its one factory (My factory) holding the inputs a test gives it.
import { Background } from '../../background/registry.ts';
import { memoryPersistence } from '../../persistence/memory.ts';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import type { ClaimAnswer } from '../../shared/job-step.ts';
import { WorkflowsBook } from '../book.ts';
import { WorkflowRunner } from '../runner.ts';
import { WorkflowsService } from '../service.ts';
import { FakeHost } from '../test-host.ts';
import { Runs } from '../runs.ts';
import { Arrivals } from '../arrivals.ts';
import { MY_FACTORY_ID } from '@kestrel/agent-contract/factories';
import type { FactoryInput, InputPin } from '@kestrel/agent-contract/factories';
import { Intake, type ArrivalClaims, type IntakeFactory } from './intake.ts';

/** An input of My factory, as a test writes it. */
export const inputOf = (id: string, spec: FactoryInput['spec'], pin: InputPin | null = null, name = id): FactoryInput => ({ id, factory: MY_FACTORY_ID, name, on: true, pin, spec, at: 0 });

const known = async () => ({ roles: [...BUILT_IN_ROLES], agents: [] });

/** The service's expectations, as one atomic record per id: the first PUT holds it, a report settles it. */
export class FakeExpectations {
  records = new Map<string, { holder: string; state: 'held' | 'ok' | 'failed'; until: number }>();
  /** Arrivals announced, by workflow and key, with when they must be claimed by. */
  announced = new Map<string, number>();
  t = 0;
  /** False: the account is at the service's limit, so a new claim or announcement is refused. */
  room = true;
  /** True: the service does not answer. */
  down = false;
  /** How often it was asked for a claim or told of an arrival. */
  asked = 0;
  for(device: string): ArrivalClaims {
    return {
      claimArrival: async (workflow, key, _name, limit): Promise<ClaimAnswer> => {
        this.asked++;
        if (this.down) return 'unreachable';
        const id = `${workflow}|${key}`;
        const r = this.records.get(id);
        if (r?.state === 'ok') return 'done';
        const expired = r && r.state === 'held' && this.t > r.until;
        if (r && r.state === 'held' && !expired) return 'held';
        if (r && r.holder === device && (expired || r.state === 'failed')) return 'held';
        if (!this.room && !r && !this.announced.has(id)) return 'no-room';
        this.records.set(id, { holder: device, state: 'held', until: this.t + limit * 1000 });
        return 'yours';
      },
      announceArrival: async (workflow, key, _name, claimBy) => {
        this.asked++;
        if (this.down) return 'unreachable';
        const id = `${workflow}|${key}`;
        if (this.announced.has(id) || this.records.has(id)) return false;
        if (!this.room) return 'no-room';
        this.announced.set(id, claimBy);
        return true;
      },
      reportArrival: async (workflow, key, _name, outcome) => {
        const r = this.records.get(`${workflow}|${key}`);
        if (r) r.state = outcome;
      },
    };
  }
}

/** One computer: its own store, runner and intake, on a shared service. */
export function computer(id: string, names: string[], expectations: FakeExpectations | null, clock: { t: number }, keptOff: () => Promise<string[]> = async () => [], takesWork: () => boolean = () => true) {
  const db = memoryPersistence();
  const host = new FakeHost();
  host.machine = () => id;
  host.now = () => clock.t;
  const background = new Background();
  const service = new WorkflowsService(new WorkflowsBook(db, () => clock.t), new Runs(db), known);
  service.machine = () => id;
  let n = 0;
  const runner = new WorkflowRunner(service, host, background, () => `${id}-w${++n}`);
  runner.computerNames = () => names;
  const arrivals = new Arrivals(db);
  const store = new FactoryStore(db, () => clock.t);
  const factory: IntakeFactory & { inputs: FactoryInput[] } = { id: MY_FACTORY_ID, name: 'My factory', projects: ['example.com/app'], inputs: [] };
  const intake = new Intake({
    factory: async (fid) => (fid === factory.id ? { factory, inputs: factory.inputs } : null),
    workflows: service,
    arrivals,
    store,
    runner,
    machine: () => ({ id, account: expectations !== null, names }),
    claims: () => expectations?.for(id) ?? null,
    keptOff,
    takesWork,
    now: () => clock.t,
  });
  return { host, service, runner, intake, background, arrivals, store, factory };
}

