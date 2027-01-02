// A run asking another factory for something (shared/factory-requests.ts; Factories design, section 15, "A request to
// another factory"). One mechanism for every way in (a request stage, carried out by workflows/chain.ts, the
// `factory_request` tool from a stage's session, and the same tool from an ordinary session, `sendFromSession`, whose
// record is one durable setting per session and whose outcome is delivered once to that session, `receivedBySession`):
//
// - Sending (the computer the sending run runs on): checked (Factories on, a factory of the account that is neither The
//   Nest nor the run's own, the chain's depth across factories, the run's request bound, a kept-off project never named,
//   no key shape), counted on the run (`data.sent`), and taken by one computer: of those that take factory work and have
//   a project of that factory (the others by their offers record and the account's projects), the one that can run the
//   most of its workflows, this one first when as many run here. Another computer is asked with the desk-only `factory.request`. A request that crosses leaves an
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
import { Refused } from '@kestrel/agent-contract/core';
import { Runner, type Timers } from '../background/runner.ts';
import type { Background } from '../background/registry.ts';
import { arrivalId, arrivalIsMine, type ArrivalRecord } from '@kestrel/agent-contract/sessions';
import { defaultFactoryOf, defaultsOf, factoriesOf, factoryOf, type AccountFactory } from '@kestrel/agent-contract/factories';
import { NEST_ID, NEST_NAME } from '@kestrel/agent-contract/factories';
import { FACTORIES_OFF } from '@kestrel/factories';
import { holdsKey } from '@kestrel/agent-contract/projects';
import { cleanRequestTitle } from '@kestrel/agent-contract/sessions';
import { workflowRunsOn } from '@kestrel/agent-contract/workflows';
import { factoryWorkOf } from '@kestrel/factories';
import { cloneOn, projectOn } from '@kestrel/agent-contract/delegation';
import { CHAIN_DEPTH_MAX } from '@kestrel/agent-contract/workflows';
import { withExpect, withoutExpect } from '@kestrel/agent-contract/delegation';
import { unknownFieldRefusal, type FactoryRequestArgs } from '@kestrel/agent-contract/connect';
import type { Machine } from '@kestrel/agent-contract/computers';
import type { MachineOffersView } from '@kestrel/agent-contract/computers';
import type { Project } from '@kestrel/agent-contract/core';
import { attemptOf, endedFailed, type Run, type RunEvent } from '@kestrel/agent-contract/workflows';
import {
  carriedText, KEY_REFUSAL, keptOffRefusal, NEST_TAKES_NO_REQUESTS, noComputerRefusal, notAFactoryRefusal, originData, originOf, OWN_FACTORY_REFUSAL, projectNotThereRefusal, requestAskedLine,
  requestEarlierOutcomeText, requestLabel, requestLaterOutcomeText, requestOutcomeText, requestGen, requestStand, requestText, requestTooDeep, requestWaitLine, REQUEST_TEXT_MAX, REQUESTS_PER_RUN, toldOf, tooManyRequests, withTold, type CarriedOutcome, type RequestOrigin, type RunEnd,
  ARCHIVED_SESSION_REFUSAL, keptOffSessionText, RESEND_WINDOW_MS, resendExpiredRefusal, requestUncertainAnswer, SESSION_PENDING_KEY, ownProjectFactoryRefusal, purposeRefusal, sessionOfOrigin, sessionOriginRun, sessionRequestLabel, sessionRequestProblem, sessionRequestText, sessionSentKey, sessionSentOf, type SessionSent,
} from '@kestrel/agent-contract/factories';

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

/** How a run from before keyed its requests: `stage:tries`, which Retry stage reuses (its tries start again at 1). */
const isLegacyRequestKey = (key: string, stage: string): boolean => key.startsWith(`${stage}:`) && /^\d+$/.test(key.slice(stage.length + 1));

/**
 * Whether `arrival` is the request the stage's current try sent: the one its run keeps under that try (workflows/chain.ts
 * keys them by `attemptOf`, which Retry stage and a new visit change). One a run from before kept under `stage:tries`
 * is current only while the stage waits on that very arrival: Retry stage clears the wait, so between a retry and its
 * new send it is an earlier try's. With nothing kept at all, the wait decides, and with no wait, any it sent.
 */
export const isCurrentRequest = (run: Run, stage: string, arrival: string): boolean => {
  const requests = (run.data.requests ?? {}) as Record<string, unknown>;
  const waitsOn = run.wait?.on?.arrival;
  const under = Object.keys(requests).find((key) => requests[key] === arrival);
  if (under !== undefined) return isLegacyRequestKey(under, stage) ? waitsOn === arrival : under === attemptOf(run, stage);
  // A try begun since that already sent its own makes any other an earlier try's.
  if (typeof requests[attemptOf(run, stage)] === 'string') return false;
  return waitsOn === undefined || waitsOn === arrival;
};

export const sentOf = (run: Pick<Run, 'data'>): SentRequest[] => (Array.isArray(run.data.sent) ? (run.data.sent as SentRequest[]).filter((s) => s && typeof s.arrival === 'string') : []);

/** What a request asks: from which run and stage (or session), to which factory, about which project, and whether it waits. */
export interface RequestAsk {
  run: Run;
  stage: string | null;
  session: string;
  words: string;
  /** Its one-line title, as the agent gave it (`factory_request`); a request stage's is made from its workflow and name. */
  title?: string | null;
  factory: string;
  project?: string | null;
  waits: boolean;
}

/** What a request from an ordinary session asks (no run, no stage). */
export interface SessionAsk {
  session: string;
  words: string;
  title?: string | null;
  factory: string;
  project?: string | null;
  waits: boolean;
  /** What Kestrel itself sends it for (`SessionSent.ref`): one request for each, whatever happened in between. */
  ref?: string;
}

/** An ordinary session as a request reads it. */
export interface RequestingSession {
  id: string;
  title: string;
  projectName: string | null;
  /** Its project's repository keys (none for a session with no project). */
  keys: string[];
  purpose?: string;
  archived: boolean;
  inActiveWorkflow?: boolean;
  /** How deep the work it is part of already is: the chain depth of the nearest run whose stage started it, else 0. */
  depth: number;
  /** Its project is kept off Kestrel Connect: nothing of it (title, project) goes into a request. */
  keptOff: boolean;
}

/** How sending from a session came out: taken, or not known (the taking computer did not answer in time). */
export interface SessionSendResult {
  arrival: string;
  factoryName: string;
  machine: Machine;
  /** Set when it is not known whether it was taken: the words the session is told instead. */
  uncertain?: string;
  /** Whether it waits: a resend keeps the first send's, whatever the call asked. */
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
  /** The local project behind each repository key, for matching its copies on workers. */
  scopesHere(): Promise<{ projectId: string; keys: string[] }[]>;
  /** Computer lists from the target factory's workflow definitions, never the request text. */
  workflowTargets(factory: string, project: string | null): Promise<string[][]>;
  /** The computers those name, in words for a refusal. */
  computerWords(on: readonly string[]): string;
  /** Repository keys and project ids kept off Kestrel Connect. */
  keptOff(): readonly string[];
  /** The account's other computers this one can ask, what they published, and the account's projects. */
  others(): Machine[];
  offers(): Promise<MachineOffersView>;
  projects(): Promise<Project[]>;
  /** `late`: whether it took the request is not known (no answer in time, or the link dropped): never a refusal. */
  sendTo(machine: string, args: FactoryRequestArgs): Promise<{ ok: true } | { ok: false; reason: string; late?: true }>;
  /** Whether a repository key names a project of this account that is kept off Kestrel Connect. */
  keyKeptOff(key: string): Promise<boolean>;
  arrivals: { list(): Promise<ArrivalRecord[]>; get(id: string): Promise<ArrivalRecord | null>; change: (id: string, fn: (held: ArrivalRecord | null) => { write: ArrivalRecord | null; answer: unknown }) => Promise<unknown>; onChange(l: () => void): () => void };
  runs: { list(): Promise<Run[]>; get(id: string): Promise<Run | null>; onChange(l: () => void): () => void };
  /** Records the arrival for the target factory's foreman (Foreman.fromFactory). */
  record(factory: string, source: ArrivalRecord['source'], key: string, text: string, repository: string | null, data: ArrivalRecord['data'], title?: string | null): Promise<ArrivalRecord>;
  /** An event for a run of this computer (WorkflowRunner.send). */
  send(runId: string, event: RunEvent): Promise<Run | null>;
  /** A message for a session here: `wake` starts its next turn, else it is recorded in its conversation. */
  deliver(sessionId: string, text: string, wake: boolean): Promise<void>;
  /**
   * A message for a session here, kept in its conversation before this returns (an archived session's too, without a
   * turn): `wake` starts its next turn when it is not archived. Answers false when there is no such session.
   */
  deliverKept(sessionId: string, text: string, wake: boolean): Promise<boolean>;
  /** Holds an expectation of reports about an arrival from the computer that took it, or takes it away. */
  expect(sessionId: string, arrival: string, factoryName: string, machine: Machine, on: boolean): Promise<void>;
  /** Holds a report for a session on another computer until delivered (ElsewhereReports.send). */
  report(arrival: string, to: { sessionId: string; machine: Machine; as: 'factory' | 'factory-note' }, text: string): Promise<void>;
  sessionTitle(id: string): Promise<string | null>;
  /** An ordinary session here, or null when there is none. */
  session(id: string): Promise<RequestingSession | null>;
  /** The durable store a session's record is kept in (the persistence facade's settings). */
  settings: { get(key: string): Promise<string | null>; put(key: string, value: string): Promise<void> };
  /** The sessions of the runs a request caused join the asking run's lead's workstream (Workspace.joinRequestWorkstream). */
  join(leadId: string, sessionIds: readonly string[], name: string): Promise<boolean>;
  now(): number;
  /** The runner's clock (tests give their own). */
  timers?: Timers;
}

/** Retries of a delivery that failed: one minute, doubling, at most a quarter of an hour. */
const RETRY_FIRST_MS = 60_000;
const RETRY_MAX_MS = 15 * 60_000;

const live = (run: Pick<Run, 'state'>): boolean => run.state === 'running' || run.state === 'waiting' || run.state === 'paused';

export class FactoryRequests {
  private readonly runner: Runner;
  private readonly offs: (() => void)[] = [];

  constructor(private readonly deps: FactoryRequestsDeps) {
    this.runner = new Runner({ name: 'factory requests', failure: 'could not tell a run how its request to another factory went', pass: () => this.pass(), registry: deps.registry, ...(deps.timers ? { timers: deps.timers } : {}) });
    this.offs.push(deps.arrivals.onChange(() => this.kick()));
    this.offs.push(deps.runs.onChange(() => this.kick()));
    // An outcome kept but not delivered before a restart is delivered now.
    this.kick();
  }

  kick(): void {
    void this.runner.run();
  }

  /** Told whenever what a session here sent changed: taken, waiting on the user, over. */
  onSent(listener: () => void): () => void {
    this.sentListeners.add(listener);
    return () => this.sentListeners.delete(listener);
  }
  private readonly sentListeners = new Set<() => void>();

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
    const words = this.checkedWords(ask.words);
    const stageName = ask.stage ? (ask.run.def.stages[ask.stage]?.name ?? ask.stage) : null;
    // A request stage names itself: its run's workflow and its own name, unless a title was given. Checked either way, so a
    // key shape is refused alike; but a run in a project kept off Kestrel Connect, or whose session is in one (or is not
    // known here), sends no title and no session title, as sendFromSession does: an agent's title may name the session or
    // its project, and the project it asks for may be shared when its own is not.
    const given = this.checkedTitle(ask.title) ?? (stageName ? this.checkedTitle(`${ask.run.def.name}: ${stageName}`) : null);
    const from = await this.deps.session(ask.session);
    const keptOff = !from || from.keptOff || (ask.run.project !== null && this.deps.keptOff().includes(ask.run.project));
    const title = keptOff ? null : given;
    const project = await this.checkedProject(ask.project, f);
    const taker = await this.taker(f, project);
    const key = `request:${randomUUID()}`;
    const arrival = arrivalId(f.id, key);
    const origin: RequestOrigin = { run: ask.run.id, workflowName: ask.run.def.name, stage: ask.stage, session: ask.session, machine: this.deps.machine(), waits: ask.waits, depth };
    const args: FactoryRequestArgs = {
      key, factory: f.id, text: requestText(words, { workflowName: ask.run.def.name, run: ask.run.id, factoryName: ask.run.inFactory?.name ?? 'another factory' }), ...(title ? { title } : {}),
      ...(project ? { project } : {}), label: requestLabel(origin, stageName, keptOff ? null : await this.deps.sessionTitle(ask.session)),
      fromFactoryName: ask.run.inFactory?.name ?? 'another factory', fromRun: ask.run.id, fromWorkflow: ask.run.def.name, ...(ask.stage ? { fromStage: ask.stage } : {}), fromSession: ask.session, waits: ask.waits, depth,
    };
    if (taker === 'here') await this.take(args, this.deps.machine());
    else {
      if (ask.waits) await this.deps.expect(ask.session, arrival, f.name, taker.machine, true);
      const answer = await this.sendTo(taker.machine.id, args);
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
   * Sends a request from an ordinary session (one that is no stage of a run): the same checks, the same taking and the
   * same outcome, with the session's own bound and record instead of a run's. Refused with the reason.
   */
  async sendFromSession(ask: SessionAsk): Promise<SessionSendResult> {
    if (!this.deps.on()) throw new Refused(FACTORIES_OFF);
    const who = await this.deps.session(ask.session);
    if (!who) throw new Refused('That session is not on this computer.');
    if (who.purpose) throw new Refused(purposeRefusal(who.purpose));
    if (who.archived) throw new Refused(ARCHIVED_SESSION_REFUSAL);
    if (who.inActiveWorkflow) throw new Refused("This session belongs to an active workflow. Ask from its current stage so the request counts against the run’s limit.");
    const f = await this.target(ask.factory, null);
    const book = await this.deps.book();
    const own = defaultFactoryOf(who.keys, factoriesOf(book), defaultsOf(book));
    if (own === f.id) throw new Refused(ownProjectFactoryRefusal(f.name));
    const depth = who.depth + 1;
    if (depth > CHAIN_DEPTH_MAX) throw new Refused(requestTooDeep());
    const words = this.checkedWords(ask.words);
    // A session kept off Kestrel Connect sends no title: one an agent wrote may name the session or its project, and the
    // taking factory reads the request's own first line instead. Checked either way, so a key shape is refused alike.
    const given = this.checkedTitle(ask.title);
    const title = who.keptOff ? null : given;
    const project = await this.checkedProject(ask.project, f);
    return this.withSessionRecord(ask.session, async (sent, save) => {
      // The same words to the same factory, sent before with no answer in time: resent under the same key, so the taking
      // computer records it once whether or not it took it the first time.
      const again = sent.find((s) => s.uncertain && !s.told && s.factory === f.id && s.words === words && (s.project ?? null) === project && s.key && (s.ref ?? null) === (ask.ref ?? null));
      // Resent only within the window the taking computer keeps receipts for; after it, never (it may have been done).
      if (again && this.deps.now() - again.at >= RESEND_WINDOW_MS) throw new Refused(resendExpiredRefusal(f.name));
      if (!again) {
        const problem = sessionRequestProblem(sent, ask.waits, this.deps.now());
        if (problem) throw new Refused(problem);
      }
      // A resend goes only to the computer the first try went to: another one could record and route the same key before
      // it ever saw the first copy. When that computer is not among the account's now, nothing is sent and it stays open.
      let taker: 'here' | Taker;
      if (again) {
        if (again.machine === this.deps.machine()) taker = 'here';
        else {
          const pinned = this.deps.others().find((m) => m.id === again.machine);
          if (!pinned) return { arrival: again.arrival, factoryName: f.name, machine: { id: again.machine, name: 'the computer it was sent to' }, waits: again.waits, uncertain: requestUncertainAnswer(f.name, 'The computer it was sent to', { waits: again.waits, project: again.project ?? null }) };
          taker = { machine: pinned };
        }
      } else taker = await this.taker(f, project);
      const key = again?.key ?? `request:${randomUUID()}`;
      const arrival = arrivalId(f.id, key);
      const waits = again ? again.waits : ask.waits;
      // Nothing of a session whose project is kept off Kestrel Connect goes into the request: neither its title nor its
      // project. Its id stays, so the outcome can find it; an id says nothing of it.
      const args: FactoryRequestArgs = {
        key, factory: f.id,
        text: who.keptOff ? keptOffSessionText(words) : sessionRequestText(words, { title: who.title, session: who.id, projectName: who.projectName }), ...(title ? { title } : {}),
        ...(project ? { project } : {}), label: sessionRequestLabel(who.keptOff ? null : who.title),
        fromFactoryName: 'a session', fromRun: sessionOriginRun(ask.session), fromWorkflow: '', fromSession: ask.session, waits, depth,
      };
      // Kept before it is taken: an outcome can come back before this call returns, and a record that names it is how
      // that outcome is accepted. Taken away again only when it was surely not taken: a refusal the other computer gave,
      // with no earlier try whose outcome is unknown.
      const record: SessionSent = { arrival, factory: f.id, factoryName: f.name, waits, machine: taker === 'here' ? this.deps.machine() : taker.machine.id, at: again?.at ?? this.deps.now(), key, words, ...(project ? { project } : {}), ...(ask.ref ? { ref: ask.ref } : {}) };
      const others = sent.filter((s) => s.arrival !== arrival);
      // In flight is uncertain until an answer says otherwise: a stop before that answer leaves a record a resend
      // finds (same key, same computer), never one it passes over to start a second request.
      await save([...others, { ...record, uncertain: true }]);
      const machine = taker === 'here' ? (this.deps.here() ?? { id: this.deps.machine(), name: 'this computer' }) : taker.machine;
      if (taker === 'here') {
        try {
          await this.take(args, this.deps.machine());
        } catch (error) {
          await save(again ? sent : others);
          throw error;
        }
        await save([...others, record]);
        return { arrival, factoryName: f.name, machine, waits };
      }
      if (waits) await this.deps.expect(ask.session, arrival, f.name, taker.machine, true);
      // Unknown (no answer, or the link dropped after it may have been sent) is never a refusal: asked once more under
      // the same key, which that computer records at most once. Once any try's outcome is unknown, a later refusal does
      // not take the record or the expectation away: the first try may have been taken.
      let unknown = !!again;
      let answer = await this.sendTo(taker.machine.id, args);
      if (!answer.ok && answer.late) {
        unknown = true;
        answer = await this.sendTo(taker.machine.id, args);
      }
      if (answer.ok) {
        await save([...others, record]);
        return { arrival, factoryName: f.name, machine, waits };
      }
      if (answer.late || unknown) {
        await save([...others, { ...record, uncertain: true }]);
        return { arrival, factoryName: f.name, machine, waits, uncertain: requestUncertainAnswer(f.name, taker.machine.name, { waits, project }) };
      }
      if (waits) await this.deps.expect(ask.session, arrival, f.name, taker.machine, false);
      await save(others);
      throw new Refused(`${taker.machine.name} could not take the request: ${answer.reason}`);
    });
  }

  /**
   * Asks the taking computer. A computer on a release from before request titles refuses the unknown `title` outright,
   * which means it took nothing: the same request goes once more under the same key without its title, and is listed there
   * by its first line.
   */
  private async sendTo(machine: string, args: FactoryRequestArgs): Promise<{ ok: true } | { ok: false; reason: string; late?: true }> {
    const answer = await this.deps.sendTo(machine, args);
    if (answer.ok || answer.late || args.title === undefined || !answer.reason.includes(unknownFieldRefusal('factory.request', 'title'))) return answer;
    const { title: _title, ...untitled } = args;
    return this.deps.sendTo(machine, untitled);
  }

  private checkedWords(given: string): string {
    const words = given.trim();
    if (!words) throw new Refused('Say what you ask the factory for.');
    if (words.length > REQUEST_TEXT_MAX) throw new Refused(`Keep the request to ${REQUEST_TEXT_MAX} characters; the factory reads the rest from its own projects.`);
    if (holdsKey(words)) throw new Refused(KEY_REFUSAL);
    return words;
  }

  /** A request's title as one clean line, or null; refused with a key shape in it, as its words are. */
  private checkedTitle(given: string | null | undefined): string | null {
    const title = cleanRequestTitle(given);
    if (title && holdsKey(title)) throw new Refused(KEY_REFUSAL);
    return title;
  }

  private async checkedProject(given: string | null | undefined, f: AccountFactory): Promise<string | null> {
    const project = given?.trim() || null;
    if (project && !f.projects.includes(project)) throw new Refused(projectNotThereRefusal(project, f.name));
    // Kept off is held by project id; a request names a repository key, so both are looked at.
    if (project && (this.deps.keptOff().includes(project) || (await this.deps.keyKeptOff(project)))) throw new Refused(keptOffRefusal(project));
    return project;
  }

  /** A session's record, read and written one change at a time (an outcome and a send never cross). */
  private readonly sessionLocks = new Map<string, Promise<unknown>>();
  private withSessionRecord<T>(sessionId: string, fn: (sent: SessionSent[], save: (next: SessionSent[]) => Promise<void>) => Promise<T>): Promise<T> {
    const key = sessionSentKey(sessionId);
    const before = this.sessionLocks.get(sessionId) ?? Promise.resolve();
    const work = before.catch(() => undefined).then(async () => {
      const raw = await this.deps.settings.get(key);
      let sent: SessionSent[] = [];
      try {
        sent = raw ? sessionSentOf(JSON.parse(raw)) : [];
      } catch {
        sent = [];
      }
      return fn(sent, async (next) => {
        await this.deps.settings.put(key, JSON.stringify(next));
        for (const listener of this.sentListeners) listener();
      });
    });
    const held = work.catch(() => undefined);
    this.sessionLocks.set(sessionId, held);
    void held.then(() => {
      if (this.sessionLocks.get(sessionId) === held) this.sessionLocks.delete(sessionId);
    });
    return work;
  }

  /** What a session has sent, as kept (for tests and the session's own view). */
  async sentBySession(sessionId: string): Promise<SessionSent[]> {
    return this.withSessionRecord(sessionId, async (sent) => sent);
  }

  /**
   * The computer that takes a request: of those with a project of the factory, the one that can run the most of its
   * workflows, since its foreman can start only what runs there. One workflow pinned to another computer must not draw
   * every request to it. With as many on several, this computer first, then the account's order. The workflow's own
   * computer list is checked again at start.
   */
  private async taker(f: AccountFactory, project: string | null): Promise<'here' | Taker> {
    const [scopes, targets] = await Promise.all([this.deps.scopesHere(), this.deps.workflowTargets(f.id, project)]);
    const keys = project ? [project] : f.projects;
    const local = new Set(scopes.filter(s => s.keys.some(k => keys.includes(k))).map(s => s.projectId));
    const runnable = (id: string, name?: string): number => targets.filter(on => workflowRunsOn(on, id, name ? [name] : [])).length;
    let best: { taker: 'here' | Taker; runs: number } | null = null;
    const offer = (taker: 'here' | Taker, runs: number): void => {
      if ((runs > 0 || !targets.length) && (!best || runs > best.runs)) best = { taker, runs };
    };
    if (local.size && await this.deps.takesWork()) offer('here', runnable(this.deps.machine(), this.deps.here()?.name));
    const [offers, projects] = await Promise.all([this.deps.offers(), this.deps.projects()]);
    const ofFactory = projects.filter(p => p.away ? p.elsewhere?.repos.some(k => keys.includes(k)) : local.has(p.id));
    for (const m of this.deps.others()) {
      const held = offers[m.id]?.offers ?? null;
      if (factoryWorkOf(held) === false) continue;
      if (ofFactory.some((p) => projectOn(p, m.id) !== undefined || cloneOn(p, held) !== undefined)) offer({ machine: m }, runnable(m.id, m.name));
    }
    const chosen = best as { taker: 'here' | Taker; runs: number } | null;
    if (chosen) return chosen.taker;
    const named = targets.length && targets.every(on => on.length) ? this.deps.computerWords([...new Set(targets.flat())]) : '';
    throw new Refused(noComputerRefusal(f.name) + (named ? ` Eligible computers: ${named}.` : ''));
  }

  // ---- taking -----------------------------------------------------------------------------------------------------------

  /** Taken here (from this computer's run, or `factory.request` from another): the arrival, for the target's foreman. */
  async take(a: FactoryRequestArgs, from: string): Promise<{ arrival: string }> {
    if (!this.deps.on()) throw new Refused(FACTORIES_OFF);
    if (a.factory === NEST_ID) throw new Refused(NEST_TAKES_NO_REQUESTS);
    if (holdsKey(a.text) || holdsKey(a.label)) throw new Refused(KEY_REFUSAL);
    // Agent-supplied: cleaned and checked again here, whatever the asking computer did.
    const title = this.checkedTitle(a.title);
    if (a.project && (this.deps.keptOff().includes(a.project) || (await this.deps.keyKeptOff(a.project)))) throw new Refused(keptOffRefusal(a.project));
    if (a.depth > CHAIN_DEPTH_MAX) throw new Refused(requestTooDeep());
    const origin: RequestOrigin = { run: a.fromRun, workflowName: a.fromWorkflow, stage: a.fromStage ?? null, session: a.fromSession, machine: from, waits: a.waits, depth: a.depth };
    const source: ArrivalRecord['source'] = { kind: 'factory', name: a.fromFactoryName.slice(0, 80), input: null, label: a.label };
    // Inserted only when its key is new, in one transaction, and kept past any resend's window (the arrival is the
    // receipt of its key): a resend is answered with the arrival already there, and nothing is written after it.
    const recorded = await this.deps.record(a.factory, source, a.key, a.text, a.project ?? null, originData(origin), title);
    return { arrival: recorded.id };
  }

  // ---- the outcome, on the computer that took it --------------------------------------------------------------------------

  /** Consecutive passes that left something owed (a kept outcome undelivered, a telling that failed): the backoff. */
  private failedPasses = 0;

  private async pass(): Promise<void> {
    let owed = false;
    try {
      owed = await this.passOnce();
    } catch (error) {
      owed = true;
      throw error;
    } finally {
      // Something still owed is tried again on its own, with backoff, whatever else changes or does not.
      if (owed) {
        this.runner.later(Math.min(RETRY_FIRST_MS * 2 ** this.failedPasses, RETRY_MAX_MS), undefined, { retry: true });
        this.failedPasses = Math.min(this.failedPasses + 1, 10);
      } else this.failedPasses = 0;
    }
  }

  /** One pass; true when something is still owed afterwards. */
  private async passOnce(): Promise<boolean> {
    let owed = !(await this.deliverAllPending().catch((error: unknown) => (console.error('[kestrel] could not deliver a kept request outcome', error), false)));
    const me = this.deps.machine();
    const arrivals = (await this.deps.arrivals.list()).filter((a) => a.source.kind === 'factory' && arrivalIsMine(a, me));
    if (arrivals.length === 0) return owed;
    const runs = await this.deps.runs.list();
    const book = await this.deps.book();
    for (const a of arrivals) {
      const origin = originOf(a);
      if (origin) await this.joinWork(a, origin, runs).catch((error: unknown) => console.error('[kestrel] could not join a request\'s runs to its workstream', a.id, error));
      if (!origin || !origin.waits) continue;
      const told = toldOf(a);
      const ends = runs.map(runEnd);
      const gen = requestGen(a, ends);
      // Told of this generation already; a run reopened by Retry stage since is a new generation, told again when it ends.
      if (told.told && told.toldGen >= gen) continue;
      const stand = requestStand(a, ends);
      const name = factoryOf(book, a.factory)?.name ?? 'another factory';
      const base = { arrival: a.id, factoryName: name, run: origin.run, stage: origin.stage };
      // Told first, then marked: a telling that fails is tried again on the next pass, and one told twice (a crash between
      // the two) is taken once on the other side (the sender's record, a report's id).
      const tellThenMark = async (c: CarriedOutcome, final: boolean, which: 'told' | 'toldAsked' | 'toldRouted') => {
        try {
          await this.tell(origin, c, final);
        } catch (error) {
          console.error('[kestrel] could not tell a sender how its request went; it is tried again', a.id, error);
          owed = true;
          return;
        }
        await this.mark(a.id, which, gen);
      };
      if (stand && 'outcome' in stand) await tellThenMark({ ...base, outcome: stand.outcome, ...(gen >= 1 ? { gen } : {}) }, true, 'told');
      else if (stand && 'asked' in stand && !told.toldAsked) await tellThenMark({ ...base, asked: stand.asked }, false, 'toldAsked');
      else if (!stand && a.runs.length > 0 && a.data.toldRouted !== true) await tellThenMark({ ...base, routed: a.runs[0] }, false, 'toldRouted');
    }
    return owed;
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

  private async mark(id: string, which: 'told' | 'toldAsked' | 'toldRouted', gen = 0): Promise<void> {
    const me = this.deps.machine();
    await this.deps.arrivals.change(id, (held) => {
      if (!held || !arrivalIsMine(held, me)) return { write: null, answer: null };
      const data = which === 'toldRouted' ? { ...held.data, toldRouted: true } : withTold(held.data, which, gen);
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
    const asker = sessionOfOrigin(c.run);
    if (asker) return this.receivedBySession(asker, c, final);
    const run = await this.deps.runs.get(c.run);
    const sent = run ? sentOf(run).find((s) => s.arrival === c.arrival) : undefined;
    if (!run || !sent) return;
    // A later outcome (Retry stage there) for a run that has ended or left the stage that asked: its session is told, for
    // its information, and no stage is moved by it. A run still waiting at that stage takes it as any outcome.
    const moved = !live(run) || !!run.closing || (sent.stage !== null && run.at !== sent.stage);
    if (final && (c.gen ?? 0) >= 1 && moved) {
      await this.deps.deliver(sent.session, requestLaterOutcomeText(c.factoryName, c.outcome!), false);
      return;
    }
    if (!live(run)) return;
    if (sent.stage) {
      // Its work is over (skipped, stopped): only its last steps are still being carried out.
      if (run.at !== sent.stage || run.closing) return;
      // Only the request of the stage's current try moves it: an earlier try's (the stage asked again since) is told for
      // information, and its notes are dropped. The action names that try, so a try begun meanwhile drops it too.
      if (!isCurrentRequest(run, sent.stage, c.arrival)) {
        if (final) await this.deps.deliver(sent.session, ((c.gen ?? 0) >= 1 ? requestLaterOutcomeText : requestEarlierOutcomeText)(c.factoryName, c.outcome!), false);
        return;
      }
      const attempt = attemptOf(run, sent.stage);
      if (!final) {
        const line = c.asked ? requestAskedLine(c.factoryName, c.asked) : requestWaitLine(c.factoryName, c.routed ?? null);
        await this.deps.send(run.id, { type: 'wait-on', stage: sent.stage, line, on: { arrival: c.arrival, ...(c.routed ? { run: c.routed } : {}) } });
        return;
      }
      const o = c.outcome!;
      const summary = requestOutcomeText(c.factoryName, o);
      await this.deps.send(run.id, { type: 'action', stage: sent.stage, result: o.result === 'done' ? { outcome: 'done', summary } : { outcome: 'failed', reason: summary }, attempt });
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

  /**
   * Kept before a report about a session's request counts as delivered (Delegation.reportFromElsewhere's `prepare`): the
   * final outcome written into the session's own record, keyed by its arrival, so whatever happens after (a crash, a
   * failed delivery) it is delivered from there. A note, or an arrival the record does not name, keeps nothing.
   * Idempotent. Runs of this computer keep nothing here: their outcome is an event of the run.
   */
  async accept(c: CarriedOutcome, final: boolean): Promise<void> {
    const asker = sessionOfOrigin(c.run);
    if (!asker || !final || !c.outcome) return;
    await this.withSessionRecord(asker, async (sent, save) => {
      const mine = sent.find((s) => s.arrival === c.arrival);
      if (!mine || !mine.waits) return;
      // A later generation (its run reopened by Retry stage and ended again) is a new outcome, even after one was told.
      const gen = c.gen ?? 0;
      const kept = mine.gen ?? 0;
      if (gen < kept || (gen === kept && mine.told)) return;
      // The recovery entry first, then the outcome: a stop between the two leaves an entry with nothing to deliver
      // (dropped by the next pass), never an outcome no pass looks for. Accepted again, the entry is made again, so a
      // report retried after a stop between the two repairs it.
      await this.pending(asker, true);
      if (mine.outcome && gen === kept) return;
      await save(sent.map((s) => (s.arrival === c.arrival ? { ...s, uncertain: undefined, told: undefined, asked: undefined, result: c.outcome!.result, outcome: requestOutcomeText(c.factoryName, c.outcome!), ...(gen >= 1 ? { gen } : {}) } : s)));
    });
  }

  /**
   * What came back about a request an ordinary session here sent: accepted only when its record names that arrival. A
   * final outcome is kept first (`accept`) and then delivered from the record; a note that it waits on the user is said
   * once, without a turn.
   */
  private async receivedBySession(sessionId: string, c: CarriedOutcome, final: boolean): Promise<void> {
    if (final) {
      await this.accept(c, true);
      await this.deliverPending(sessionId);
      return;
    }
    await this.withSessionRecord(sessionId, async (sent, save) => {
      const mine = sent.find((s) => s.arrival === c.arrival);
      if (!mine || mine.told || !mine.waits) return;
      if (mine.asked !== c.asked) await save(sent.map((s) => (s === mine ? { ...s, asked: c.asked } : s)));
      if (!c.asked) return;
      await this.deps.deliverKept(sessionId, requestAskedLine(c.factoryName, c.asked!), false);
    });
  }

  /**
   * Every kept outcome of a session not yet delivered, delivered: into its conversation before it is marked told (a
   * crash between the two delivers it once more, never not at all). An archived session gets it in its conversation with
   * no turn, there when it is restored; a session that no longer exists drops it.
   */
  private async deliverPending(sessionId: string): Promise<void> {
    await this.withSessionRecord(sessionId, async (sent, save) => {
      let next = sent;
      for (const s of sent) {
        if (!s.outcome || s.told) continue;
        // One Kestrel sent for a plan is Kestrel's to act on: the session is told, with no turn started for it.
        await this.deps.deliverKept(sessionId, s.outcome, !s.ref);
        next = next.map((x) => (x.arrival === s.arrival ? { ...x, told: true } : x));
        await save(next);
      }
      if (!next.some((x) => x.outcome && !x.told)) await this.pending(sessionId, false);
    });
  }

  /** Every session in the recovery list, delivered; false when any is still owed (tried again with backoff). */
  private async deliverAllPending(): Promise<boolean> {
    let all = true;
    for (const id of await this.pendingSessions()) {
      await this.deliverPending(id).catch((error: unknown) => {
        all = false;
        console.error('[kestrel] could not deliver a kept request outcome; it is tried again', id, error);
      });
    }
    return all;
  }

  /**
   * The recovery list. Never cut short, and never guessed: a read that fails, or a stored list that cannot be read,
   * throws (the pass is owed and tried again, an add is refused and the report asked for again), so nothing is ever
   * written over entries it could not see. Only nothing stored is an empty list.
   */
  private async pendingSessions(): Promise<string[]> {
    const raw = await this.deps.settings.get(SESSION_PENDING_KEY);
    if (raw === null) return [];
    const v = JSON.parse(raw) as unknown;
    if (!Array.isArray(v)) throw new Error('The list of factory request outcomes owed could not be read.');
    return v.filter((x): x is string => typeof x === 'string');
  }

  private pendingChain: Promise<unknown> = Promise.resolve();
  private pending(sessionId: string, on: boolean): Promise<void> {
    const work = this.pendingChain.catch(() => undefined).then(async () => {
      const held = await this.pendingSessions();
      const next = on ? [...new Set([...held, sessionId])] : held.filter((x) => x !== sessionId);
      if (next.length !== held.length || next.some((x, i) => x !== held[i])) await this.deps.settings.put(SESSION_PENDING_KEY, JSON.stringify(next));
    });
    this.pendingChain = work;
    return work;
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
  return { id: r.id, name: r.def.name, state: r.state, reason: r.reason, ...(endedFailed(r) ? { endedAs: 'failed' as const } : {}), summary: summary.slice(0, 400), ...(r.reopened ? { reopened: r.reopened } : {}) };
}
