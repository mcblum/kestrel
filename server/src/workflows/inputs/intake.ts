import type { FactoryStore } from '../../factories/store.ts';
import { collectedFields, collectedId, collectionRevision } from './collect.ts';
// One computer takes what arrived at a factory (Factories design, sections 7 and 16): an arrival is claimed through the
// scheduled jobs' expectation on Kestrel Connect (connect/link/job-expectations.ts `claimArrival`, the same atomic PUT a
// job's run is claimed by, by factory and key), so one computer takes it, the next takes over when it does not answer
// (each waits `JOB_STAGGER_MS` a place in the pinned workflow's `on`), and the service tells the user when none did.
// With no account, or an arrival pinned to a project kept off Kestrel Connect, it just takes it here.
//
// Taking it is recording it (shared/arrivals.ts) and, when its input pins it (shared/factory-inputs.ts `pinnedRoute`),
// starting the run there; otherwise it waits for the foreman, as `pending`. Nothing is taken twice for one key of one
// factory: the arrivals held (this computer's and the account's) are looked at first, a take under way is not begun
// again, and the service's verdict ("done") covers the rest. Nothing in what arrived chooses where it runs: the input's
// pin, the workflow's `on` and each computer's own "takes factory work" do.
import { Refused } from '@kestrel/agent-contract/core';
import { JOB_STAGGER_MS, type ClaimAnswer } from '../../shared/job-step.ts';
import { factoryInputOff, pinnedRoute, type FactoryInput } from '@kestrel/agent-contract/factories';
import type { Answers } from '@kestrel/agent-contract/workflows';
import { arrivalId, arrivalIsMine, type ArrivalRecord, type ArrivalRoute } from '@kestrel/agent-contract/sessions';
import { boundedArrival, type Arrival, type InputSwitches } from '@kestrel/agent-contract/workflows';
import type { Run } from '@kestrel/agent-contract/workflows';
import { workflowPlace, workflowRunsOn, type Workflow } from '@kestrel/agent-contract/workflows';
import type { Arrivals } from '../arrivals.ts';

/** How long the computer that claimed an arrival has to take it and say so, before the next may. */
export const START_LIMIT_SECONDS = 10 * 60;

/** The claim, as Kestrel Connect holds it (job-expectations.ts), by factory and key; with no link, `unreachable`. */
export interface ArrivalClaims {
  claimArrival(factory: string, key: string, name: string, limitSeconds: number, quiet?: boolean): Promise<ClaimAnswer>;
  reportArrival(factory: string, key: string, name: string, outcome: 'ok' | 'failed', summary: string, quiet?: boolean): Promise<void>;
  /** Announced on first sight, so the service tells when nobody claimed it by `claimBy` (job-expectations.ts). */
  announceArrival?(factory: string, key: string, name: string, claimBy: number): Promise<boolean>;
}

/**
 * How long the computers have to take what arrived, from when a computer first saw it: each its place's wait and its
 * take's limit, and half an hour more for the sources' own pace. After it, the service's verdict says nobody took it
 * (workflows/inputs/missed.ts).
 */
export const claimWindowMs = (computers: number): number => Math.max(1, computers) * (JOB_STAGGER_MS + START_LIMIT_SECONDS * 1000) + 30 * 60_000;

/** An arrival this computer saw for a factory it may not have taken: what the "nobody took it" pass looks at. */
export interface WatchedArrival {
  factory: string;
  factoryName: string;
  key: string;
  label: string;
  at: number;
  /** The computers that may take it, in order (the pinned workflow's `on`; none: any that takes factory work). */
  on: readonly string[];
}
const WATCHED_MAX = 200;
const WATCHED_FOR_MS = 7 * 86_400_000;

/** A factory as the intake reads it. */
export interface IntakeFactory {
  id: string;
  name: string;
  projects: readonly string[];
}

export interface IntakeDeps {
  /** The factory with its inputs, or null when there is none (or it is The Nest). */
  factory(id: string): Promise<{ factory: IntakeFactory; inputs: readonly FactoryInput[] } | null>;
  workflows: {
    workflow(id: string): Promise<{ id: string; def: Workflow }>;
    switches(): Promise<InputSwitches>;
    view(): Promise<{ workflows: readonly { factory: string; builtIn?: boolean; def: Pick<Workflow, 'on'> }[] }>;
  };
  store?: Pick<FactoryStore, 'get' | 'put'>;
  storeLocation?(factory: string): Promise<'local' | 'waiting' | 'account'>;
  arrivals: Pick<Arrivals, 'list' | 'get' | 'change'>;
  runner: { startFromInput(arrival: Arrival, route: { workflow: string; project: string; options?: Answers }, arrivalId: string, source: { name: string; at: number }): Promise<Run> };
  /** This computer: its id on the account (or `local`), whether it has an account, and every name `on` may call it by. */
  machine(): { id: string; account: boolean; names: readonly string[] };
  /** The computers a workflow's `on` names, in words. */
  computerWords?(on: readonly string[]): string;
  /** The service's claims, or null when Kestrel Connect cannot be reached now. */
  claims(): ArrivalClaims | null;
  /** Project ids and repository keys kept off Kestrel Connect. */
  keptOff(): Promise<readonly string[]>;
  /** This computer's own "Takes factory work" (Settings → Factories → Computers; factory-work.ts). */
  takesWork(): boolean | Promise<boolean>;
  /** The runs started for an arrival record (their `input.arrival`), for one whose start was cut short; absent: none known. */
  runsOf?(arrival: string): Promise<readonly string[]>;
  /** This computer's turn among a pinned workflow's computers when load-based routing orders them; null or absent: the workflow's own order. */
  turn?(on: readonly string[]): Promise<number | null>;
  now(): number;
}

export type TakeAnswer =
  /** Recorded here; `run` when its input pinned it and the run started, null while it waits for the foreman. */
  | { taken: 'started'; arrival: string; run: string | null }
  | { taken: 'collected'; record: string }
  /**
   * Taken already (here or elsewhere), or the service says another computer did. `recorded`: this computer wrote its
   * arrival record, so it alone may let go of what the arrival came from (a hook's frame).
   */
  | { taken: 'done'; why: string; recorded: boolean }
  /** Not this computer's to take (not in `on`, or it does not take factory work). */
  | { taken: 'elsewhere'; why: string }
  /** Not yet: look again at `until` (its place in `on`, or another computer holds it). */
  | { taken: 'wait'; until: number; why: string }
  | { taken: 'refused'; why: string };

export class Intake {
  /** Takes under way here, by factory and key. */
  private readonly starting = new Set<string>();
  /** When this computer first saw each arrival: its place in `on` counts from then. */
  private readonly seen = new Map<string, number>();
  private readonly watching = new Map<string, WatchedArrival>();

  constructor(private readonly deps: IntakeDeps) {}

  /**
   * Take an arrival: record it here (and start its pinned run) when this computer is the one to, else say why not.
   * `claimed`: the caller already holds the claim (a schedule's run, claimed by the jobs scheduler).
   */
  async take(given: Arrival, opts: { claimed?: boolean } = {}): Promise<TakeAnswer> {
    const arrival = boundedArrival(given);
    const id = `${arrival.factory}|${arrival.key}`;
    const found = await this.deps.factory(arrival.factory);
    if (!found) return { taken: 'refused', why: 'There is no such factory.' };
    const { factory, inputs } = found;
    const input = inputs.find((i) => i.id === arrival.input);
    if (!input) return { taken: 'refused', why: `${factory.name} has no such input any more.` };
    const off = factoryInputOff(input, await this.deps.workflows.switches());
    if (off) return { taken: 'refused', why: off };
    if (input.collect) return this.collect(id, arrival, factory, input, input.collect, opts.claimed === true);
    const record = arrivalId(factory.id, arrival.key);
    const me = this.deps.machine();
    const already = await this.deps.arrivals.get(record);
    // Recorded here as pinned with no run: its start was cut short (a restart between the record and the run, or
    // between the run and its link). It is finished below, never answered as taken, so its source keeps it until then.
    const unfinished = already && arrivalIsMine(already, me.id) && already.decision === 'pinned' && already.runs.length === 0 ? already : null;
    if (already && !unfinished) return this.forget(id, { taken: 'done', why: 'It was taken already.', recorded: arrivalIsMine(already, me.id) });
    if (this.starting.has(id)) return { taken: 'wait', until: this.deps.now() + JOB_STAGGER_MS, why: 'It is being taken here.' };
    // Where its input sends it, when it pins it; the workflow's computers then take it in their order.
    let route: { workflow: string; project: string; options?: Answers } | null = null;
    let routeWorkflow: { id: string; def: Workflow } | null = null;
    if (input.pin) {
      try {
        routeWorkflow = await this.deps.workflows.workflow(input.pin.workflow);
        route = pinnedRoute(input, arrival.from.repository, routeWorkflow.def, factory.projects);
      } catch (error) {
        return { taken: 'refused', why: `"${input.name}" sends to a workflow that is gone: ${messageOf(error)}` };
      }
    }
    if (unfinished) return route && routeWorkflow ? this.finish(id, unfinished, arrival, route, routeWorkflow.def.name) : this.forget(id, { taken: 'done', why: 'It was taken already.', recorded: true });
    const on = route && routeWorkflow ? routeWorkflow.def.on : [];
    const keptOffHere = route !== null && (await this.deps.keptOff()).includes(route.project);
    if (me.account && !keptOffHere && opts.claimed !== true) await this.watch(id, factory, on, arrival);
    if (!(await this.deps.takesWork())) return { taken: 'elsewhere', why: 'This computer does not take factory work.' };
    // Leave an unclaimed input for a computer whose foreman has a possible route.
    // A factory without workflows can still ask the user or decline, as before.
    if (!route && me.account && !opts.claimed) {
      const own = (await this.deps.workflows.view()).workflows.filter(w => !w.builtIn && w.factory === factory.id);
      if (own.length && !own.some(w => workflowRunsOn(w.def.on, me.id, me.names))) {
        return { taken: 'elsewhere', why: `No workflow of ${factory.name} runs on this computer.` };
      }
    }
    const place = workflowPlace(on, me.id, me.names);
    if (place < 0) return { taken: 'elsewhere', why: `"${routeWorkflow!.def.name}" runs on ${this.deps.computerWords?.(on) ?? on.join(', ')}.` };
    const local = opts.claimed === true || !me.account || keptOffHere;
    const name = `${factory.name}: ${arrival.from.label}`;
    const claims = local ? null : this.deps.claims();
    if (!local) {
      const now = this.deps.now();
      const first = this.seen.get(id) ?? now;
      this.seen.set(id, first);
      const turn = on.length > 1 ? (await this.deps.turn?.(on)) ?? place : place;
      const due = first + turn * JOB_STAGGER_MS;
      if (now < due) return { taken: 'wait', until: due, why: `It is for the computers before this one in "${routeWorkflow?.def.name ?? factory.name}" first.` };
      const answer: ClaimAnswer = claims ? await claims.claimArrival(factory.id, arrival.key, name, START_LIMIT_SECONDS) : 'unreachable';
      if (answer === 'done') return this.forget(id, { taken: 'done', why: 'Another computer of the account took it.', recorded: false });
      if (answer === 'held') return { taken: 'wait', until: now + JOB_STAGGER_MS, why: 'Another computer of the account is taking it.' };
      // Without the lock, only what exactly one named computer takes may go on, as a job's run does. An empty list is
      // every computer of the account that takes factory work, and which those are cannot be known while the service
      // cannot be reached (a list read earlier may be out of date: a computer may have joined since), so it waits.
      if (answer === 'unreachable' && on.length !== 1) return { taken: 'wait', until: now + JOB_STAGGER_MS, why: 'Kestrel Connect could not be reached, and more than one computer may take it.' };
    }
    this.starting.add(id);
    try {
      const now = this.deps.now();
      const base: ArrivalRecord = {
        id: record, factory: factory.id, key: arrival.key,
        source: { kind: arrival.from.kind, name: input.name, input: input.id, label: arrival.from.label },
        text: arrival.text, data: arrival.data, repository: arrival.from.repository, at: now, updatedAt: now, machine: me.id,
        decision: route ? 'pinned' : 'pending', by: route ? 'input' : null, reason: null, routes: [], runs: [],
      };
      const stored = await this.deps.arrivals.change(record, (held) => (held ? { write: null, answer: held } : { write: base, answer: null }));
      if (stored) {
        await claims?.reportArrival(factory.id, arrival.key, name, 'ok', '');
        return this.forget(id, { taken: 'done', why: 'It was taken already.', recorded: arrivalIsMine(stored, me.id) });
      }
      let run: string | null = null;
      if (route && routeWorkflow) run = await this.startPinned(base, arrival, route, routeWorkflow.def.name);
      await claims?.reportArrival(factory.id, arrival.key, name, 'ok', '');
      return this.forget(id, { taken: 'started', arrival: record, run });
    } catch (error) {
      const why = messageOf(error);
      await claims?.reportArrival(factory.id, arrival.key, name, 'failed', why);
      return this.forget(id, { taken: 'refused', why });
    } finally {
      this.starting.delete(id);
    }
  }

  private async collect(id: string, arrival: Arrival, factory: IntakeFactory, input: FactoryInput, collection: string, claimed: boolean): Promise<TakeAnswer> {
    if (this.starting.has(id)) return { taken: 'wait', until: this.deps.now() + JOB_STAGGER_MS, why: 'It is being taken here.' };
    const store = this.deps.store;
    if (!store) return { taken: 'refused', why: 'The factory store is unavailable.' };
    if (!(await this.deps.takesWork())) return { taken: 'elsewhere', why: 'This computer does not take factory work.' };
    if (this.starting.has(id)) return { taken: 'wait', until: this.deps.now() + JOB_STAGGER_MS, why: 'It is being taken here.' };
    this.starting.add(id);
    const name = `${factory.name}: ${arrival.from.label}`;
    const revision = collectionRevision(arrival);
    const claimKey = `${arrival.key}|collect|${revision}`;
    let claims: ArrivalClaims | null = null;
    let ownsClaim = false;
    try {
      const me = this.deps.machine();
      const location = await this.deps.storeLocation?.(factory.id);
      if (location === 'account' && arrival.from.repository && (await this.deps.keptOff()).includes(arrival.from.repository)) {
        return { taken: 'refused', why: 'This arrival is about a project kept off Kestrel Connect and its collection is shared with the account.' };
      }
      if (location === 'waiting') return { taken: 'wait', until: this.deps.now() + JOB_STAGGER_MS, why: 'This computer has not read the factory store yet.' };
      const record = collectedId(arrival.key);
      const previous = await store.get(factory.id, collection, record);
      if (previous?.fields.arrivalRevision === revision) {
        return { taken: 'done', why: 'It was collected already.', recorded: previous.fields.arrivalMachine === me.id };
      }
      const updated = arrival.data.ticketUpdatedAt;
      const collectedUpdate = previous?.fields.ticketUpdatedAt;
      if (arrival.from.kind === 'ticket' && typeof updated === 'number' && typeof collectedUpdate === 'number' && updated < collectedUpdate) {
        return { taken: 'done', why: 'A newer version of this ticket was already collected.', recorded: false };
      }
      const fields = collectedFields(arrival, this.deps.now(), me.id, revision);
      if (!claimed && me.account && location !== 'local') {
        claims = this.deps.claims();
        const result = claims ? await claims.claimArrival(factory.id, claimKey, name, START_LIMIT_SECONDS, true) : 'unreachable';
        if (result === 'done') return { taken: 'done', why: 'Another computer took this arrival.', recorded: false };
        if (result !== 'yours') return { taken: 'wait', until: this.deps.now() + JOB_STAGGER_MS, why: 'The collection claim is not available yet.' };
        ownsClaim = true;
      }
      await store.put(factory.id, collection, record, fields, `Input ${input.name}`, undefined, { seen: false });
      if (ownsClaim) await claims?.reportArrival(factory.id, claimKey, name, 'ok', '', true);
      return { taken: 'collected', record };
    } catch (error) {
      const why = messageOf(error);
      if (ownsClaim) await claims?.reportArrival(factory.id, claimKey, name, 'failed', why, true);
      return { taken: 'refused', why };
    } finally {
      this.starting.delete(id);
    }
  }

  /** The pinned run started and the arrival marked so; a run that cannot start marks it failed with the reason. */
  /**
   * An arrival recorded here as pinned whose run was never linked: the run it did start is linked (found by the
   * arrival's id), else it is started now. One at a time per arrival.
   */
  private async finish(id: string, held: ArrivalRecord, arrival: Arrival, route: { workflow: string; project: string; options?: Answers }, workflowName: string): Promise<TakeAnswer> {
    this.starting.add(id);
    try {
      const started = (await this.deps.runsOf?.(held.id)) ?? [];
      if (started.length === 0) return this.forget(id, { taken: 'started', arrival: held.id, run: await this.startPinned(held, arrival, route, workflowName) });
      const routes: ArrivalRoute[] = [{ workflow: route.workflow, workflowName, project: route.project }];
      await this.deps.arrivals.change(held.id, (now) => ({ write: { ...(now ?? held), decision: 'pinned', by: 'input', routes, runs: [...started], updatedAt: this.deps.now() }, answer: undefined }));
      return this.forget(id, { taken: 'started', arrival: held.id, run: started[0]! });
    } catch (error) {
      return this.forget(id, { taken: 'refused', why: messageOf(error) });
    } finally {
      this.starting.delete(id);
    }
  }

  private async startPinned(base: ArrivalRecord, arrival: Arrival, route: { workflow: string; project: string; options?: Answers }, workflowName: string): Promise<string | null> {
    const routes: ArrivalRoute[] = [{ workflow: route.workflow, workflowName, project: route.project }];
    try {
      const run = await this.deps.runner.startFromInput(arrival, route, base.id, { name: base.source.name, at: base.at });
      await this.deps.arrivals.change(base.id, (held) => ({ write: { ...(held ?? base), decision: 'pinned', by: 'input', routes, runs: [run.id], updatedAt: this.deps.now() }, answer: undefined }));
      return run.id;
    } catch (error) {
      await this.deps.arrivals.change(base.id, (held) => ({ write: { ...(held ?? base), decision: 'failed', by: 'input', routes, reason: messageOf(error).slice(0, 1000), updatedAt: this.deps.now() }, answer: undefined }));
      return null;
    }
  }

  /**
   * An arrival no computer of the account could take (a schedule whose computers are gone): kept in the factory's history
   * as one that could not start, with why. Its caller tells the user.
   */
  async couldNotStart(given: Arrival, why: string): Promise<void> {
    const arrival = boundedArrival(given);
    const found = await this.deps.factory(arrival.factory);
    const input = found?.inputs.find((i) => i.id === arrival.input);
    if (!found || !input) return;
    const now = this.deps.now();
    const record = arrivalId(found.factory.id, arrival.key);
    await this.deps.arrivals.change(record, (held) => ({
      write: held ? null : {
        id: record, factory: found.factory.id, key: arrival.key,
        source: { kind: arrival.from.kind, name: input.name, input: input.id, label: arrival.from.label },
        text: arrival.text, data: arrival.data, repository: arrival.from.repository, at: now, updatedAt: now, machine: this.deps.machine().id,
        decision: 'failed', by: 'input', reason: why.slice(0, 1000), routes: [], runs: [],
      },
      answer: undefined,
    }));
  }

  /** What this computer saw arrive and announced, newest last; those older than a frame is kept are let go. */
  watched(): WatchedArrival[] {
    const since = this.deps.now() - WATCHED_FOR_MS;
    for (const [id, w] of this.watching) if (w.at < since) this.watching.delete(id);
    return [...this.watching.values()];
  }

  /** Announced once, on first sight, so the service tells when no computer took it in time. */
  private async watch(id: string, factory: IntakeFactory, on: readonly string[], arrival: Arrival): Promise<void> {
    if (this.watching.has(id)) return;
    const at = this.deps.now();
    this.watching.set(id, { factory: factory.id, factoryName: factory.name, key: arrival.key, label: arrival.from.label, at, on });
    if (this.watching.size > WATCHED_MAX) this.watching.delete(this.watching.keys().next().value!);
    await this.deps.claims()?.announceArrival?.(factory.id, arrival.key, `${factory.name}: ${arrival.from.label}`, at + claimWindowMs(on.length));
  }

  private forget(id: string, answer: TakeAnswer): TakeAnswer {
    this.seen.delete(id);
    return answer;
  }
}

const messageOf = (error: unknown): string => (error instanceof Refused || error instanceof Error ? error.message : String(error));
