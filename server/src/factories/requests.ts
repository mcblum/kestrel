// A run asking another factory for something (shared/factory-requests.ts; Factories design, section 15, "A request to
// another factory"). One mechanism for both ways in (a request stage, carried out by workflows/chain.ts, and the
// `factory_request` tool from a stage's session):
//
// - Sending (the computer the sending run runs on): checked (Factories on, a factory of the account that is neither The
//   Nest nor the run's own, the chain's depth across factories, the run's request bound, a kept-off project never named,
//   no key shape), counted on the run (`data.sent`), and taken by one computer: this one when it takes factory work and
//   has a project of that factory, else the first other computer of the account that publishes both (its offers record
//   and the account's projects), asked with the desk-only `factory.request`. A request that crosses leaves an
//   expectation here, so only that computer's reports about that arrival are accepted.
// - Taking (that computer): recorded as an arrival of the target factory, of source `factory`, under the key the sender
//   chose (so one id on both sides), and given to its foreman as anything unpinned is (factories/foreman.ts). Nothing in
//   the request chooses inside that factory.
// - The outcome (the taking computer, which alone writes the arrival): when the foreman routes it, declines it, the user
//   answers, or the runs it went to end, the sender is told once (`requestStand`): its run's waiting stage passes or
//   fails, or the session that asked gets one message that starts its next turn. Here directly, across as a held
//   `session.report` (as `factory`, notes before as `factory-note`), sent again until delivered. A request that is not
//   waited for is told nothing.
//
// No polling: a pass runs when an arrival or a run changes, through the one background runner.
import { randomUUID } from 'node:crypto';
import { Refused } from '../refused.ts';
import { Runner } from '../background/runner.ts';
import type { Background } from '../background/registry.ts';
import { arrivalId, arrivalIsMine, type ArrivalRecord } from '../shared/arrivals.ts';
import { factoriesOf, factoryOf, type AccountFactory } from '../shared/account-factories.ts';
import { NEST_ID, NEST_NAME } from '../shared/factory-ids.ts';
import { FACTORIES_OFF } from '../shared/factories-switch.ts';
import { holdsKey } from '../shared/project-material-record.ts';
import { factoryWorkOf } from '../shared/factory-computers.ts';
import { cloneOn, projectOn } from '../shared/start-computer.ts';
import { CHAIN_DEPTH_MAX } from '../shared/workflow-chain.ts';
import { withExpect, withoutExpect } from '../shared/delegate-elsewhere.ts';
import type { FactoryRequestArgs } from '../shared/connect-ops.ts';
import type { Machine } from '../shared/machines.ts';
import type { MachineOffersView } from '../shared/machine-offers.ts';
import type { Project } from '../model.ts';
import { endedFailed, type Run, type RunEvent } from '../shared/workflow-run.ts';
import {
  carriedText, KEY_REFUSAL, keptOffRefusal, NEST_TAKES_NO_REQUESTS, noComputerRefusal, notAFactoryRefusal, originData, originOf, OWN_FACTORY_REFUSAL, projectNotThereRefusal, requestAskedLine,
  requestLabel, requestOutcomeText, requestStand, requestText, requestTooDeep, requestWaitLine, REQUEST_TEXT_MAX, REQUESTS_PER_RUN, toldOf, tooManyRequests, withTold, type CarriedOutcome, type RequestOrigin, type RunEnd,
} from '../shared/factory-requests.ts';

/** What a run keeps of the requests it sent (`data.sent`): each arrival, and the stage that sent it (null: its session asked). */
export interface SentRequest {
  arrival: string;
  factory: string;
  factoryName: string;
  stage: string | null;
  session: string;
  waits: boolean;
  machine: string;
}

export const sentOf = (run: Pick<Run, 'data'>): SentRequest[] => (Array.isArray(run.data.sent) ? (run.data.sent as SentRequest[]).filter((s) => s && typeof s.arrival === 'string') : []);

/** What a request asks: from which run and stage (or session), to which factory, about which project, and whether it waits. */
export interface RequestAsk {
  run: Run;
  stage: string | null;
  session: string;
  words: string;
  factory: string;
  project?: string | null;
  waits: boolean;
}

/** One computer of the account as the request reads it. */
interface Taker {
  machine: Machine;
}

export interface FactoryRequestsDeps {
  registry: Background | null;
  on(): boolean;
  book(): Promise<Parameters<typeof factoriesOf>[0]>;
  /** This computer's id on the account (or `local`), and its name. */
  machine(): string;
  here(): Machine | null;
  /** This computer's own "Takes factory work". */
  takesWork(): Promise<boolean>;
  /** Repository keys of the projects on this computer. */
  keysHere(): Promise<string[]>;
  /** Repository keys and project ids kept off Kestrel Connect. */
  keptOff(): readonly string[];
  /** The account's other computers this one can ask, what they published, and the account's projects. */
  others(): Machine[];
  offers(): Promise<MachineOffersView>;
  projects(): Promise<Project[]>;
  ask(machine: string, args: FactoryRequestArgs): Promise<{ ok: true } | { ok: false; reason: string }>;
  arrivals: { list(): Promise<ArrivalRecord[]>; get(id: string): Promise<ArrivalRecord | null>; change: (id: string, fn: (held: ArrivalRecord | null) => { write: ArrivalRecord | null; answer: unknown }) => Promise<unknown>; onChange(l: () => void): () => void };
  runs: { list(): Promise<Run[]>; get(id: string): Promise<Run | null>; onChange(l: () => void): () => void };
  /** Records the arrival for the target factory's foreman (Foreman.fromFactory). */
  record(factory: string, source: ArrivalRecord['source'], key: string, text: string, repository: string | null, data: ArrivalRecord['data']): Promise<ArrivalRecord>;
  /** An event for a run of this computer (WorkflowRunner.send). */
  send(runId: string, event: RunEvent): Promise<Run | null>;
  /** A message for a session here: `wake` starts its next turn, else it is recorded in its conversation. */
  deliver(sessionId: string, text: string, wake: boolean): Promise<void>;
  /** Holds an expectation of reports about an arrival from the computer that took it, or takes it away. */
  expect(sessionId: string, arrival: string, factoryName: string, machine: Machine, on: boolean): Promise<void>;
  /** Holds a report for a session on another computer until delivered (ElsewhereReports.send). */
  report(arrival: string, to: { sessionId: string; machine: Machine; as: 'factory' | 'factory-note' }, text: string): Promise<void>;
  sessionTitle(id: string): Promise<string | null>;
  /** The sessions of the runs a request caused join the asking run's lead's workstream (Workspace.joinRequestWorkstream). */
  join(leadId: string, sessionIds: readonly string[], name: string): Promise<boolean>;
  now(): number;
}

const live = (run: Pick<Run, 'state'>): boolean => run.state === 'running' || run.state === 'waiting' || run.state === 'paused';

export class FactoryRequests {
  private readonly runner: Runner;
  private readonly offs: (() => void)[] = [];

  constructor(private readonly deps: FactoryRequestsDeps) {
    this.runner = new Runner({ name: 'factory requests', failure: 'could not tell a run how its request to another factory went', pass: () => this.pass(), registry: deps.registry });
    this.offs.push(deps.arrivals.onChange(() => this.kick()));
    this.offs.push(deps.runs.onChange(() => this.kick()));
  }

  kick(): void {
    void this.runner.run();
  }

  async close(): Promise<void> {
    this.offs.forEach((off) => off());
    await this.runner.close();
  }

  // ---- sending ----------------------------------------------------------------------------------------------------------

  /** The other factory a request names, by id or name; refused with the reason. */
  async target(named: string, own: string | null): Promise<AccountFactory> {
    const t = named.trim();
    if (t === NEST_ID || t.toLowerCase() === NEST_NAME.toLowerCase()) throw new Refused(NEST_TAKES_NO_REQUESTS);
    const all = factoriesOf(await this.deps.book());
    const f = factoryOf(await this.deps.book(), t) ?? all.find((x) => x.name.toLowerCase() === t.toLowerCase()) ?? null;
    if (f && f.id === own) throw new Refused(OWN_FACTORY_REFUSAL);
    if (!f) throw new Refused(notAFactoryRefusal(t, all.filter((x) => x.id !== own).map((x) => x.name)));
    return f;
  }

  /** Sends a request; the arrival it becomes (the same id on every computer) and who took it. Refused with the reason. */
  async send(ask: RequestAsk): Promise<{ arrival: string; factoryName: string; machine: Machine }> {
    if (!this.deps.on()) throw new Refused(FACTORIES_OFF);
    const own = ask.run.inFactory?.id ?? null;
    const f = await this.target(ask.factory, own);
    const depth = (ask.run.input.chain?.depth ?? 0) + 1;
    if (depth > CHAIN_DEPTH_MAX) throw new Refused(requestTooDeep());
    if (sentOf(ask.run).length >= REQUESTS_PER_RUN) throw new Refused(tooManyRequests());
    const words = ask.words.trim();
    if (!words) throw new Refused('Say what you ask the factory for.');
    if (words.length > REQUEST_TEXT_MAX) throw new Refused(`Keep the request to ${REQUEST_TEXT_MAX} characters; the factory reads the rest from its own projects.`);
    if (holdsKey(words)) throw new Refused(KEY_REFUSAL);
    const project = ask.project?.trim() || null;
    if (project && !f.projects.includes(project)) throw new Refused(projectNotThereRefusal(project, f.name));
    if (project && this.deps.keptOff().includes(project)) throw new Refused(keptOffRefusal(project));
    const taker = await this.taker(f);
    const key = `request:${randomUUID()}`;
    const arrival = arrivalId(f.id, key);
    const stageName = ask.stage ? (ask.run.def.stages[ask.stage]?.name ?? ask.stage) : null;
    const origin: RequestOrigin = { run: ask.run.id, workflowName: ask.run.def.name, stage: ask.stage, session: ask.session, machine: this.deps.machine(), waits: ask.waits, depth };
    const args: FactoryRequestArgs = {
      key, factory: f.id, text: requestText(words, { workflowName: ask.run.def.name, run: ask.run.id, factoryName: ask.run.inFactory?.name ?? 'another factory' }),
      ...(project ? { project } : {}), label: requestLabel(origin, stageName, await this.deps.sessionTitle(ask.session)),
      fromFactoryName: ask.run.inFactory?.name ?? 'another factory', fromRun: ask.run.id, fromWorkflow: ask.run.def.name, ...(ask.stage ? { fromStage: ask.stage } : {}), fromSession: ask.session, waits: ask.waits, depth,
    };
    if (taker === 'here') await this.take(args, this.deps.machine());
    else {
      if (ask.waits) await this.deps.expect(ask.session, arrival, f.name, taker.machine, true);
      const answer = await this.deps.ask(taker.machine.id, args);
      if (!answer.ok) {
        if (ask.waits) await this.deps.expect(ask.session, arrival, f.name, taker.machine, false);
        throw new Refused(`${taker.machine.name} could not take the request: ${answer.reason}`);
      }
    }
    const machine = taker === 'here' ? (this.deps.here() ?? { id: this.deps.machine(), name: 'this computer' }) : taker.machine;
    const sent: SentRequest = { arrival, factory: f.id, factoryName: f.name, stage: ask.stage, session: ask.session, waits: ask.waits, machine: machine.id };
    await this.deps.send(ask.run.id, { type: 'note', data: { sent: [...sentOf(ask.run), sent] } });
    return { arrival, factoryName: f.name, machine };
  }

  /**
   * Which computer takes a request to `f`: this one when it takes factory work and has one of its projects; else the
   * first other computer of the account that has (or would clone) one and does not say it takes no factory work.
   */
  private async taker(f: AccountFactory): Promise<'here' | Taker> {
    const keys = await this.deps.keysHere();
    if ((await this.deps.takesWork()) && f.projects.some((k) => keys.includes(k))) return 'here';
    const [offers, projects] = await Promise.all([this.deps.offers(), this.deps.projects()]);
    const ofFactory = projects.filter((p) => f.projects.some((k) => (p.elsewhere?.repos ?? []).includes(k) || this.localKeys(p, keys, f)));
    for (const m of this.deps.others()) {
      const held = offers[m.id]?.offers ?? null;
      if (factoryWorkOf(held) === false) continue;
      if (ofFactory.some((p) => projectOn(p, m.id) !== undefined || cloneOn(p, held) !== undefined)) return { machine: m };
    }
    throw new Refused(noComputerRefusal(f.name));
  }

  /** A project of this computer counts as the factory's when it is one of its (it carries its keys here). */
  private localKeys(p: Project, keys: readonly string[], f: AccountFactory): boolean {
    return !p.away && f.projects.some((k) => keys.includes(k));
  }

  // ---- taking -----------------------------------------------------------------------------------------------------------

  /** Taken here (from this computer's run, or `factory.request` from another): the arrival, for the target's foreman. */
  async take(a: FactoryRequestArgs, from: string): Promise<{ arrival: string }> {
    if (!this.deps.on()) throw new Refused(FACTORIES_OFF);
    if (a.factory === NEST_ID) throw new Refused(NEST_TAKES_NO_REQUESTS);
    if (holdsKey(a.text) || holdsKey(a.label)) throw new Refused(KEY_REFUSAL);
    if (a.project && this.deps.keptOff().includes(a.project)) throw new Refused(keptOffRefusal(a.project));
    if (a.depth > CHAIN_DEPTH_MAX) throw new Refused(requestTooDeep());
    const origin: RequestOrigin = { run: a.fromRun, workflowName: a.fromWorkflow, stage: a.fromStage ?? null, session: a.fromSession, machine: from, waits: a.waits, depth: a.depth };
    const source: ArrivalRecord['source'] = { kind: 'factory', name: a.fromFactoryName.slice(0, 80), input: null, label: a.label };
    const recorded = await this.deps.record(a.factory, source, a.key, a.text, a.project ?? null, originData(origin));
    return { arrival: recorded.id };
  }

  // ---- the outcome, on the computer that took it --------------------------------------------------------------------------

  private async pass(): Promise<void> {
    const me = this.deps.machine();
    const arrivals = (await this.deps.arrivals.list()).filter((a) => a.source.kind === 'factory' && arrivalIsMine(a, me));
    if (arrivals.length === 0) return;
    const runs = await this.deps.runs.list();
    const book = await this.deps.book();
    for (const a of arrivals) {
      const origin = originOf(a);
      if (origin) await this.joinWork(a, origin, runs).catch((error: unknown) => console.error('[kestrel] could not join a request\'s runs to its workstream', a.id, error));
      if (!origin || !origin.waits) continue;
      const told = toldOf(a);
      if (told.told) continue;
      const stand = requestStand(a, runs.map(runEnd));
      const name = factoryOf(book, a.factory)?.name ?? 'another factory';
      const base = { arrival: a.id, factoryName: name, run: origin.run, stage: origin.stage };
      if (stand && 'outcome' in stand) {
        await this.mark(a.id, 'told');
        await this.tell(origin, { ...base, outcome: stand.outcome }, true).catch((error: unknown) => console.error('[kestrel] could not tell a run how its request went', a.id, error));
      } else if (stand && 'asked' in stand && !told.toldAsked) {
        await this.mark(a.id, 'toldAsked');
        await this.tell(origin, { ...base, asked: stand.asked }, false).catch(() => undefined);
      } else if (!stand && a.runs.length > 0 && a.data.toldRouted !== true) {
        await this.mark(a.id, 'toldRouted');
        await this.tell(origin, { ...base, routed: a.runs[0] }, false).catch(() => undefined);
      }
    }
  }

  /** One piece of work: when the sender's run is on this computer, the routed runs' sessions join its lead's workstream. */
  private async joinWork(a: ArrivalRecord, origin: RequestOrigin, runs: readonly Run[]): Promise<void> {
    if (a.runs.length === 0 || (origin.machine !== this.deps.machine() && origin.machine !== 'local')) return;
    const sender = runs.find((r) => r.id === origin.run);
    if (!sender) return;
    const caused = runs.filter((r) => a.runs.includes(r.id)).flatMap((r) => Object.values(r.stages).map((s) => s.session).filter((s): s is string => !!s));
    if (caused.length === 0) return;
    await this.deps.join(sender.lead ?? origin.session, caused, sender.def.name);
  }

  private async mark(id: string, which: 'told' | 'toldAsked' | 'toldRouted'): Promise<void> {
    const me = this.deps.machine();
    await this.deps.arrivals.change(id, (held) => {
      if (!held || !arrivalIsMine(held, me)) return { write: null, answer: null };
      const data = which === 'toldRouted' ? { ...held.data, toldRouted: true } : withTold(held.data, which);
      return { write: { ...held, data, updatedAt: Math.max(this.deps.now(), held.updatedAt + 1) }, answer: null };
    });
  }

  /** To the sender: here directly, or held for its computer until delivered. */
  private async tell(origin: RequestOrigin, c: CarriedOutcome, final: boolean): Promise<void> {
    if (origin.machine === this.deps.machine() || origin.machine === 'local') return this.received(c, final);
    const machine = this.deps.others().find((m) => m.id === origin.machine) ?? { id: origin.machine, name: 'another computer' };
    await this.deps.report(c.arrival, { sessionId: origin.session, machine, as: final ? 'factory' : 'factory-note' }, carriedText(c));
  }

  // ---- the outcome, on the sender's computer ------------------------------------------------------------------------------

  /** What came back about a request a run here sent: its waiting stage passes or fails, or its session is told. */
  async received(c: CarriedOutcome, final: boolean): Promise<void> {
    const run = await this.deps.runs.get(c.run);
    const sent = run ? sentOf(run).find((s) => s.arrival === c.arrival) : undefined;
    if (!run || !sent || !live(run)) return;
    if (sent.stage) {
      if (run.at !== sent.stage) return;
      if (!final) {
        const line = c.asked ? requestAskedLine(c.factoryName, c.asked) : requestWaitLine(c.factoryName, c.routed ?? null);
        await this.deps.send(run.id, { type: 'wait-on', stage: sent.stage, line, on: { arrival: c.arrival, ...(c.routed ? { run: c.routed } : {}) } });
        return;
      }
      const o = c.outcome!;
      const summary = requestOutcomeText(c.factoryName, o);
      await this.deps.send(run.id, { type: 'action', stage: sent.stage, result: o.result === 'done' ? { outcome: 'done', summary } : { outcome: 'failed', reason: summary } });
      return;
    }
    // Asked mid-work by the stage's session: one message, which starts its next turn and so takes the stage up again.
    if (!final) {
      if (c.asked) await this.deps.deliver(sent.session, requestAskedLine(c.factoryName, c.asked), false);
      if (c.routed && run.wait?.session === sent.session) await this.deps.send(run.id, { type: 'wait-on', stage: run.at!, line: requestWaitLine(c.factoryName, c.routed), on: { arrival: c.arrival, run: c.routed } });
      return;
    }
    await this.deps.deliver(sent.session, requestOutcomeText(c.factoryName, c.outcome!), true);
  }

  /** What a session that is a stage waits on when its turn ends: an open request it sent with wait, or null. */
  async awaitingOf(run: Run, sessionId: string): Promise<{ line: string; on: { arrival: string; run?: string } } | null> {
    const open = sentOf(run).filter((s) => s.session === sessionId && s.stage === null && s.waits);
    for (const s of open.reverse()) {
      const a = await this.deps.arrivals.get(s.arrival);
      // Told already (the message is in its conversation, starting its next turn): nothing to wait for.
      if (a && toldOf(a).told) continue;
      return { line: requestWaitLine(s.factoryName, a?.runs[0] ?? null), on: { arrival: s.arrival, ...(a?.runs[0] ? { run: a.runs[0] } : {}) } };
    }
    return null;
  }
}

/** A run as the outcome rule reads it: its state, reason, and last stage summary. */
export function runEnd(r: Run): RunEnd {
  const summary = [...r.history].reverse().find((h) => h.outcome !== 'answered' && h.summary.trim())?.summary ?? '';
  return { id: r.id, name: r.def.name, state: r.state, reason: r.reason, ...(endedFailed(r) ? { endedAs: 'failed' as const } : {}), summary: summary.slice(0, 400) };
}
