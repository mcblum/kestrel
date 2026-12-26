// A factory's foreman (Factories design, section 16; as built in section 15, "The foreman"): for each arrival waiting on
// it (`pending`, shared/arrivals.ts) that this computer took, and for anything the user types to the factory, the foreman
// takes one turn and answers with `foreman_route`: start a workflow in a project (several, one per project), ask the
// user, or decline. It is the one place a model reads what came in, and it chooses only from its factory's own list
// (shared/foreman.ts `routeChoice`); nothing in what came in widens it, picks a mode or picks a computer.
//
// - Its session is marked as the factory's foreman (`purpose: 'foreman'`, `foremanOf`), read-only, never Bypass, in a
//   project of the factory chosen only so it has a folder to read. One session per factory is reused across arrivals
//   (unless the factory's `foremanReuses` is off), one arrival per turn in arrival order, compacted before a turn as a
//   reused scheduled job's session is (`compactsBeforeRun`).
// - It runs on the factory's foreman runner, then its fallbacks (the Orchestrate role's presets when it names none),
//   moving to the next when a turn fails because the agent cannot run now (`cannotRunNow`, the pass-on's own test). With
//   none that can run, the arrival needs the user, with the reason.
// - A turn that ends without the tool is asked once more (`FOREMAN_NUDGES`); then the arrival needs the user.
// - A run it starts is led by its session (`WorkflowRunner.startArrival`), so a request spanning projects is grouped as a
//   workstream by the delegation's rule. With the factory's "asks before every start", a start is a card first.
// - Asking raises one card (`foreman-question`, factories/foreman-kind.ts) in its session, which then needs the user
//   until it is answered: the answer routes directly or goes back to the foreman as its next turn; red declines.
// - The user's hand: a workflow started by hand, a request typed to the factory, an answer for the foreman on any arrival
//   that needs the user, and a run moved to another project or workflow (`move`).
// - From any computer of the account (Matt, 2026-12-20): an answer on an arrival another computer took and a move of a
//   run of one go through the funnel (`arrival.answer`, `run.move`; factories/held-ops.ts) to that computer, and a
//   workflow started by hand that runs only on other computers to one of them (`run.start`, `startByHand`); the computer
//   asked does it with `answerHere`, `moveHere` or `startHere`, only for what it holds or runs.
//
// Every pass goes through the one background runner; the arrivals are written only through their store's queue.
import { randomUUID } from 'node:crypto';
import { Refused } from '@kestrel/agent-contract/core';
import type { ArrivalAnswerArgs, ConnectOpArgs, RunStartArgs, RunStartLead } from '@kestrel/agent-contract/connect';
import type { RunLedBy } from '../workflows/runner.ts';
import { computerWords } from '@kestrel/agent-contract/computers';
import { workflowRunsOn } from '@kestrel/agent-contract/workflows';
import { Runner } from '../background/runner.ts';
import type { Background } from '../background/registry.ts';
import { arrivalId, arrivalIsMine, arrivalSummaryOf, firstLineOf, REASON_MAX, type ArrivalBy, type ArrivalRecord, type ArrivalRoute } from '@kestrel/agent-contract/sessions';
import { compactsBeforeRun } from '@kestrel/factories';
import { NEST_ID } from '@kestrel/agent-contract/factories';
import { factoryOf, type AccountFactory } from '@kestrel/agent-contract/factories';
import {
  arrivalForForeman, foremanBlock, foremanNotices, type ForemanNotice, foremanRunners, foremanTurnText, foremanWords, FOREMAN_KIND, FOREMAN_NUDGES, FOREMAN_PURPOSE, NEVER_CHOSE, noForemanReason,
  questionPayload, routeChoice, routeWords, workflowLine, type ForemanChoices, type ForemanQuestionPayload,
} from '@kestrel/factories';
import { cannotRunNow, nextRunner, orchestratorsOf, type ModelPreset } from '@kestrel/agent-contract';
import { boundedArrival, ARRIVAL_TEXT_MAX } from '@kestrel/agent-contract/workflows';
import type { Run } from '@kestrel/agent-contract/workflows';
import type { Session } from '@kestrel/agent-contract/core';
import type { SessionRuntime } from '../runtime.ts';
import type { Workspace } from '../workspace.ts';

/** How `foreman_route` is spelled in the foreman's own words (the same for every agent's instruction). */
export type ToolSpelling = (name: 'foreman_route') => string;

interface Busy {
  arrival: string;
  session: string | null;
  /** `compacting`: the reused session is compacted first; its turn's end gives the arrival its turn. */
  phase: 'compacting' | 'routing';
  nudges: number;
  /** A provider can block the call before it reaches route(). Keep this scoped to one arrival. */
  routeFailure?: 'approval' | 'other';
  /** The runners tried for this arrival, by preset id. */
  tried: string[];
  /** The turn's text kind, kept to send again on another runner. */
  turn: Parameters<typeof foremanTurnText>[1];
}

type Rt = Pick<SessionRuntime, 'held' | 'elsewhere' | 'start' | 'reply' | 'compact' | 'contextUsage' | 'availableAgents' | 'isRunning' | 'suggestions' | 'workflowRunner' | 'workflows' | 'factories' | 'whoDoesWhat' | 'agentScopes'> & { agentBook?: { switch: { on: boolean; onChange(listener: (on: boolean) => void): () => void } } };

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
/** A page's answer body read to what `arrival.answer` carries: strings and an options object only. */
export function arrivalAnswerOf(arrival: string, body: Record<string, unknown>): ArrivalAnswerArgs {
  const options = obj(body.options);
  const decline = body.decline === undefined ? undefined : (str(body.decline) ?? true);
  return { arrival, ...(str(body.project) ? { project: str(body.project) } : {}), ...(str(body.workflow) ? { workflow: str(body.workflow) } : {}), ...(options ? { options } : {}), ...(typeof body.text === 'string' ? { text: body.text } : {}), ...(decline !== undefined ? { decline } : {}) };
}
/** A page's move body read to what `run.move` carries. */
export const runMoveOf = (run: string, body: Record<string, unknown>): ConnectOpArgs['run.move'] => ({ run, ...(str(body.project) ? { project: str(body.project) } : {}), ...(str(body.workflow) ? { workflow: str(body.workflow) } : {}) });

export class Foreman {
  private readonly runner: Runner;
  /** The arrival each factory's foreman is on now, by factory. */
  private readonly busy = new Map<string, Busy>();
  private readonly ended: { session: string; failed: string | null }[] = [];
  private readonly offs: (() => void)[] = [];

  constructor(
    private readonly rt: Rt,
    private readonly ws: Pick<Workspace, 'state' | 'arrivals' | 'setState' | 'projectMaterial' | 'onChange'>,
    registry: Background | null,
    private readonly tool: ToolSpelling,
    private readonly now: () => number = Date.now,
  ) {
    this.runner = new Runner({ name: 'factory foreman', failure: 'the foreman could not take what arrived', pass: () => this.pass(), registry });
    this.offs.push(ws.arrivals.onChange(() => this.kick()));
    this.offs.push(rt.factories.onChange(() => this.kick()));
    if (rt.agentBook) this.offs.push(rt.agentBook.switch.onChange(() => this.kick()));
  }

  /** Factories switched off (shared/factories-switch.ts): no foreman session starts and nothing of it is news. */
  private get off(): boolean {
    return this.rt.agentBook ? !this.rt.agentBook.switch.on : false;
  }

  kick(): void {
    void this.runner.run();
  }

  async close(): Promise<void> {
    this.offs.forEach((off) => off());
    await this.runner.close();
  }

  private machine(): string {
    return this.rt.workflows.machine();
  }

  // ---- the list ---------------------------------------------------------------------------------------------------------

  /** What the factory's foreman chooses from: its projects (with a line each) and its own workflows, never The Nest's. */
  async choices(factoryId: string): Promise<ForemanChoices> {
    const f = await this.factory(factoryId);
    const [scopes, workflows] = await Promise.all([this.rt.agentScopes(), this.rt.workflows.view()]);
    const projects = await Promise.all(f.projects.map(async (key) => {
      const here = scopes.find((s) => s.keys.includes(key));
      const instructions = here ? (await this.ws.projectMaterial.instructions(here.projectId).catch(() => null))?.text ?? '' : '';
      const line = instructions.split('\n').find((l) => l.trim())?.trim() ?? '';
      return { key, name: here?.name ?? key, line: line || `the project ${here?.name ?? key}` };
    }));
    const here: ForemanChoices['workflows'] = [];
    const elsewhere: NonNullable<ForemanChoices['elsewhere']> = [];
    for (const { id, factory, builtIn, def } of workflows.workflows) {
      if (builtIn || factory !== f.id) continue;
      if (this.rt.workflowRunner.canRunHere(def.on)) {
        here.push({ id, name: def.name, line: workflowLine(def), project: def.project, ...(def.options ? { options: def.options } : {}) });
      } else {
        elsewhere.push({ id, name: def.name, on: def.on, runsOn: computerWords(def.on, this.rt.workflows.computers()) });
      }
    }
    return { factory: { id: f.id, name: f.name }, projects, workflows: here, elsewhere };
  }

  /** The standing block a foreman session is given (agents/instruction.ts), or null for any other session. */
  async blockFor(session: Pick<Session, 'purpose' | 'foremanOf'>): Promise<string[] | null> {
    if (session.purpose !== FOREMAN_PURPOSE || !session.foremanOf) return null;
    const f = await this.factory(session.foremanOf).catch(() => null);
    if (!f) return null;
    return foremanBlock({ name: f.name, purpose: f.purpose, context: f.context, instructions: f.foreman.instructions, asksAlways: f.settings.foremanAsks === 'always' }, await this.choices(f.id), this.tool('foreman_route'));
  }

  private async factory(id: string): Promise<AccountFactory> {
    if (id === NEST_ID) throw new Refused('The Nest has no foreman: nothing arrives there.');
    const f = factoryOf(await this.rt.factories.book.book(), id);
    if (!f) throw new Refused('There is no such factory.');
    return f;
  }

  // ---- the pass ---------------------------------------------------------------------------------------------------------

  /** A session's turn ended (delegation's `onChildState`): true when it is a foreman's, which this takes from here. */
  turnEnded(sessionId: string, failed: string | null): boolean {
    if (![...this.busy.values()].some((b) => b.session === sessionId)) return false;
    this.ended.push({ session: sessionId, failed });
    this.kick();
    return true;
  }

  private async pass(): Promise<void> {
    while (this.ended.length > 0) {
      const { session, failed } = this.ended.shift()!;
      const entry = [...this.busy.entries()].find(([, b]) => b.session === session);
      if (entry) await this.onTurn(entry[0], entry[1], failed).catch((error: unknown) => this.needsUser(entry[1].arrival, `The foreman could not go on: ${messageOf(error)}`).then(() => this.busy.delete(entry[0])));
    }
    if (this.off) return;
    const me = this.machine();
    const waiting = (await this.ws.arrivals.list()).filter((a) => a.decision === 'pending' && a.factory !== NEST_ID && arrivalIsMine(a, me)).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
    for (const a of waiting) {
      if (this.busy.has(a.factory)) continue;
      const answer = this.takeAnswer(a.id);
      const entry: Busy = { arrival: a.id, session: null, phase: 'routing', nudges: 0, tried: [], turn: answer ? { kind: 'answer', ...answer } : { kind: 'first' } };
      this.busy.set(a.factory, entry);
      await this.give(a, entry).catch(async (error: unknown) => {
        this.busy.delete(a.factory);
        await this.needsUser(a.id, messageOf(error));
      });
    }
  }

  /** The arrival's turn: on the reused session (compacted first when it is full), else a new session on the next runner. */
  private async give(a: ArrivalRecord, entry: Busy): Promise<void> {
    const f = await this.factory(a.factory);
    const runners = await this.runners(f);
    const available = this.rt.availableAgents();
    const text = foremanTurnText(arrivalForForeman(a), entry.turn, this.tool('foreman_route'));
    const reused = entry.session ?? (f.settings.foremanReuses ? await this.lastSession(f.id) : null);
    const own = reused ? (await this.ws.state()).sessions.find((s) => s.id === reused) : undefined;
    // The same session goes on while its agent is one the runners name and can run; a runner it has not tried is chosen by `nextRunner`.
    const runner = nextRunner(own ? runners.filter((r) => r.agent === own.agent) : runners, entry.tried, available);
    if (own && runner) {
      entry.session = own.id;
      entry.tried = [...entry.tried, runner.id];
      if (entry.turn.kind === 'first' && entry.phase === 'routing' && compactsBeforeRun(await this.rt.contextUsage(own.id).catch(() => null))) {
        entry.phase = 'compacting';
        await this.rt.compact(own.id);
        return;
      }
      await this.rt.reply(own.id, text, { model: runner.model, effort: runner.effort, fast: runner.fast }, { fromAgent: true });
      return;
    }
    const fresh = nextRunner(runners, entry.tried, available);
    if (!fresh) {
      this.busy.delete(a.factory);
      return this.needsUser(a.id, noForemanReason(f.name, runners));
    }
    const project = await this.folderProject(f);
    entry.tried = [...entry.tried, fresh.id];
    const id = randomUUID();
    entry.session = id;
    await this.rt.start({ id, agent: fresh.agent, projectId: project, prompt: text, model: fresh.model, effort: fresh.effort, fast: fresh.fast, permission: 'readonly', title: `Foreman · ${f.name}`.slice(0, 60), foremanOf: f.id });
  }

  /** Who runs the factory's foreman, first choice first. */
  private async runners(f: AccountFactory): Promise<ModelPreset[]> {
    const who = await this.rt.whoDoesWhat.current();
    return foremanRunners(f.foreman, who.presets, orchestratorsOf(who), f);
  }

  /** A project of the factory on this computer, only so the foreman has a folder to read; refused when there is none. */
  private async folderProject(f: AccountFactory): Promise<string> {
    const scopes = await this.rt.agentScopes();
    for (const key of f.projects) {
      const here = scopes.find((s) => s.keys.includes(key));
      if (here) return here.projectId;
    }
    throw new Refused(`None of ${f.name}'s projects is on this computer, so its foreman has nowhere to read. Choose where this goes yourself.`);
  }

  /** The factory's foreman session to go on in: the newest, still here, not archived and not at work. */
  private async lastSession(factory: string): Promise<string | null> {
    const sessions = (await this.ws.state()).sessions.filter((s) => s.purpose === FOREMAN_PURPOSE && s.foremanOf === factory).sort((a, b) => b.createdAt - a.createdAt);
    const last = sessions[0];
    return last && last.state !== 'running' && !this.rt.isRunning(last.id) ? last.id : null;
  }

  /** Never copy raw provider output into an arrival, which may go to another computer. */
  routeFailed(sessionId: string, detail?: string): void {
    const entry = [...this.busy.values()].find(b => b.session === sessionId && b.phase === 'routing');
    if (entry) entry.routeFailure = /requires approval|approval policy/i.test(detail ?? '') ? 'approval' : 'other';
  }

  /** A foreman turn ended: the arrival's turn after a compaction, the next runner after one that cannot run, a reminder, or the user. */
  private async onTurn(factory: string, entry: Busy, failed: string | null): Promise<void> {
    const a = await this.ws.arrivals.get(entry.arrival);
    if (!a || a.decision !== 'pending') {
      this.busy.delete(factory);
      if (a?.decision === 'asked' && entry.session) await this.markWaiting(entry.session, a.reason ?? 'The foreman asks');
      this.kick();
      return;
    }
    if (entry.phase === 'compacting') {
      entry.phase = 'routing';
      // The compaction's own turn ended: the arrival's turn now, on the same session whatever became of the compaction.
      entry.tried = entry.tried.slice(0, -1);
      return this.give(a, entry);
    }
    if (entry.routeFailure === 'approval') {
      this.busy.delete(factory);
      return this.needsUser(a.id, 'The agent’s approval policy blocked the foreman’s routing call. No workflow started. You can route this request manually.');
    }
    if (failed && cannotRunNow(failed)) {
      // The next runner takes the same turn, as the pass-on gives a part to the role's next choice.
      if (entry.session) entry.tried = [...entry.tried];
      const f = await this.factory(factory);
      const next = nextRunner(await this.runners(f), entry.tried, this.rt.availableAgents());
      if (!next) {
        this.busy.delete(factory);
        return this.needsUser(a.id, noForemanReason(f.name, await this.runners(f)));
      }
      entry.session = null;
      delete entry.routeFailure;
      return this.give(a, entry);
    }
    if (entry.nudges < FOREMAN_NUDGES && entry.session) {
      entry.nudges += 1;
      entry.turn = { kind: 'again' };
      await this.rt.reply(entry.session, foremanTurnText(arrivalForForeman(a), entry.turn, this.tool('foreman_route')), {}, { fromAgent: true });
      return;
    }
    this.busy.delete(factory);
    await this.needsUser(a.id, failed ? `The foreman's turn failed: ${failed.slice(0, 300)} Choose where this goes yourself.`
      : entry.routeFailure ? 'The foreman’s routing call failed. Check the failed call in the foreman’s session or route this request manually.' : NEVER_CHOSE);
    this.kick();
  }

  /** The arrival waits on the user, with the reason; with a foreman session here, its card asks them. */
  private async needsUser(id: string, reason: string, proposed: ArrivalRoute[] | null = null, by: ArrivalBy | null = null): Promise<void> {
    const a = await this.decide(id, { decision: 'asked', by, reason });
    if (!a) return;
    const session = await this.lastAnySession(a.factory);
    if (session) await this.raiseQuestion(session, a, reason, proposed);
  }

  /** The newest foreman session of the factory, at work or not: where its card goes. */
  private async lastAnySession(factory: string): Promise<string | null> {
    const sessions = (await this.ws.state()).sessions.filter((s) => s.purpose === FOREMAN_PURPOSE && s.foremanOf === factory).sort((a, b) => b.createdAt - a.createdAt);
    return sessions[0]?.id ?? null;
  }

  private async raiseQuestion(session: string, a: ArrivalRecord, question: string, proposed: ArrivalRoute[] | null): Promise<void> {
    const f = await this.factory(a.factory);
    await this.rt.suggestions.raise(session, session, { kind: FOREMAN_KIND, ...questionPayload(a, f.name, question, await this.choices(f.id), proposed) });
    if (!this.rt.isRunning(session)) await this.markWaiting(session, question);
  }

  /** The foreman's session needs the user while one of its questions is open (the session row's own rule). */
  private async markWaiting(session: string, question: string): Promise<void> {
    if (this.rt.isRunning(session)) return;
    await this.ws.setState(session, 'attention', `Needs you · ${question.slice(0, 120)}`);
  }

  /** After a card is answered: the session waits on the user while another question of its factory is open, else it is done. */
  private async settleSession(factory: string): Promise<void> {
    const session = await this.lastAnySession(factory);
    if (!session || this.rt.isRunning(session)) return;
    const open = (await this.ws.arrivals.list()).filter((a) => a.factory === factory && a.decision === 'asked').sort((x, y) => x.at - y.at)[0];
    if (open) await this.markWaiting(session, open.reason ?? 'The foreman asks');
    else await this.ws.setState(session, 'done', 'Routed');
  }

  /** One arrival's decision written, by the computer that holds it; null when it is not this computer's. */
  private decide(id: string, change: Partial<Pick<ArrivalRecord, 'decision' | 'by' | 'reason' | 'routes' | 'runs'>>): Promise<ArrivalRecord | null> {
    const me = this.machine();
    return this.ws.arrivals.change(id, (held) => {
      if (!held || !arrivalIsMine(held, me)) return { write: null, answer: null };
      const next: ArrivalRecord = { ...held, ...change, reason: change.reason === undefined ? held.reason : change.reason ? change.reason.slice(0, REASON_MAX) : null, updatedAt: Math.max(this.now(), held.updatedAt + 1) };
      return { write: next, answer: next };
    });
  }

  // ---- foreman_route ------------------------------------------------------------------------------------------------------

  /** `foreman_route`, from a session: only a factory's foreman, only for the arrival it is on, only once. */
  async route(sessionId: string, args: { action?: unknown; starts?: unknown; question?: unknown; reason?: unknown }): Promise<string> {
    const session = (await this.ws.state()).sessions.find((s) => s.id === sessionId);
    if (session?.purpose !== FOREMAN_PURPOSE || !session.foremanOf) throw new Refused('foreman_route is only for a factory\'s foreman, which this session is not.');
    const entry = this.busy.get(session.foremanOf);
    const a = entry && entry.session === sessionId ? await this.ws.arrivals.get(entry.arrival) : null;
    if (!a) throw new Refused('Nothing waits on you to route now. End your turn.');
    if (a.decision !== 'pending') throw new Refused('You already decided where this goes: once per arrival. End your turn.');
    const f = await this.factory(a.factory);
    if (args.action === 'decline') {
      const reason = foremanWords(args.reason);
      if (!reason) throw new Refused('Say why it is declined, in a sentence the user reads.');
      await this.decide(a.id, { decision: 'declined', by: 'foreman', reason });
      return 'Declined; the user is told why. End your turn.';
    }
    if (args.action === 'ask') {
      const question = foremanWords(args.question);
      if (!question) throw new Refused('Say what you ask the user, in a sentence.');
      await this.needsUser(a.id, question, null, 'foreman');
      return 'Asked: the user answers on a card. Their answer comes back to you as a turn, or they route it themselves. End your turn.';
    }
    if (args.action !== 'start') throw new Refused('Say the action: "start", "ask" or "decline".');
    const choice = routeChoice(args.starts, await this.choices(f.id));
    if ('refusal' in choice) throw new Refused(choice.refusal);
    if (f.settings.foremanAsks === 'always') {
      const projects = (await this.choices(f.id)).projects;
      await this.needsUser(a.id, `The foreman would start ${choice.routes.map((r) => routeWords(r, projects)).join(' and ')}. Start it?`, choice.routes, 'foreman');
      return 'The user sees every start first: it is on a card for them now. End your turn.';
    }
    const started = await this.startRoutes(a, choice.routes, 'foreman', sessionId);
    return `${started} End your turn.`;
  }

  /** The routes started for an arrival, each its own run; the arrival says the decision, who made it, the routes and the runs. */
  private async startRoutes(a: ArrivalRecord, routes: ArrivalRoute[], by: ArrivalBy, lead: string | null, movedFrom?: { run: string; reason: string }, ledBy?: RunLedBy): Promise<string> {
    const runs: string[] = [];
    const failures: string[] = [];
    const kind = a.source.kind === 'you' || a.source.kind === 'session' || a.source.kind === 'workflow' || a.source.kind === 'factory' ? 'you' as const : a.source.kind;
    // A factory that asks before every start shows the person a foreman's start's options before its first stage.
    const askFirst = by === 'foreman' && (await this.factory(a.factory)).settings.foremanAsks === 'always';
    for (const route of routes) {
      try {
        // A manual answer picks a route only. Show the options before applying a default operation.
        const manual = by === 'you' && a.decision === 'asked' && !route.options;
        const run = await this.rt.workflowRunner.startArrival({ factory: a.factory, kind, text: a.text.slice(0, ARRIVAL_TEXT_MAX), ...(a.title ? { title: a.title } : {}), key: a.key, from: a.source.label, data: a.data, id: a.id, source: { name: a.source.name, at: a.at } }, route, lead, movedFrom?.run, route.options, askFirst || manual, ledBy);
        runs.push(run.id);
      } catch (error) {
        failures.push(`${route.workflowName} in ${route.project}: ${messageOf(error)}`);
      }
    }
    const before = movedFrom ? a.runs : [];
    const routesBefore = movedFrom ? a.routes : [];
    await this.decide(a.id, {
      decision: runs.length > 0 ? 'routed' : 'failed', by,
      routes: [...routesBefore, ...routes].slice(-8), runs: [...before, ...runs].slice(-16),
      reason: [movedFrom?.reason, failures.length ? `Could not start ${failures.join('; ')}` : null].filter(Boolean).join(' ') || null,
    });
    if (runs.length === 0) throw new Refused(`Nothing could be started: ${failures.join('; ')}`);
    return `Started ${runs.length === 1 ? 'run' : 'runs'} ${runs.join(', ')}${failures.length ? `; could not start ${failures.join('; ')}` : ''}.`;
  }

  // ---- the question card, and the user's hand ---------------------------------------------------------------------------

  /** The user chose on the foreman's card: a route, or the started route it proposed. The card's line. */
  async chosen(p: ForemanQuestionPayload, routes: ArrivalRoute[]): Promise<string> {
    const a = await this.waiting(p.arrival);
    const choice = routeChoice(routes.map((r) => ({ project: r.project, workflow: r.workflow, options: r.options })), await this.choices(a.factory));
    if ('refusal' in choice) throw new Refused(choice.refusal);
    // A start the foreman proposed is still the foreman's decision, which the user let go; one the user chose is theirs.
    const byForeman = p.proposed !== null && JSON.stringify(p.proposed) === JSON.stringify(routes);
    await this.startRoutes(a, choice.routes, byForeman ? 'foreman' : 'you', byForeman ? await this.lastAnySession(a.factory) : null);
    await this.settleSession(a.factory);
    return `Started ${choice.routes.map((r) => routeWords(r, p.projects)).join(' and ')}`;
  }

  /** The user typed an answer on the card: it goes back to the foreman as its next turn. */
  async answered(p: ForemanQuestionPayload, text: string): Promise<string> {
    const answer = text.trim();
    if (!answer) throw new Refused('Type your answer for the foreman first, or choose where it goes.');
    const a = await this.waiting(p.arrival);
    // Taken up by the next pass, which gives it to the foreman with the user's answer.
    this.answers.set(a.id, { question: p.question, answer: answer.slice(0, 2_000) });
    await this.decide(a.id, { decision: 'pending', by: null, reason: null });
    this.kick();
    return 'Sent your answer to the foreman';
  }

  /** The user's answers waiting for the foreman's next turn, by arrival. */
  private readonly answers = new Map<string, { question: string; answer: string }>();

  /** The red ×: the arrival is declined by the user. */
  async declined(p: ForemanQuestionPayload): Promise<string> {
    const a = await this.waiting(p.arrival).catch(() => null);
    if (a) await this.decide(a.id, { decision: 'declined', by: 'you', reason: 'Declined by you.' });
    if (a) await this.settleSession(a.factory);
    return 'Declined';
  }

  private async waiting(id: string): Promise<ArrivalRecord> {
    const a = await this.ws.arrivals.get(id);
    if (!a) throw new Refused('That arrival is no longer here.');
    if (!arrivalIsMine(a, this.machine())) throw new Refused('That arrival is not on this computer.');
    if (a.decision !== 'asked') throw new Refused('That arrival was already decided.');
    return a;
  }

  /** Answer for the foreman on any arrival that needs the user (a page's route): a route, a typed answer or a decline. */
  async answerFor(id: string, body: { project?: unknown; workflow?: unknown; options?: unknown; text?: unknown; decline?: unknown }): Promise<ArrivalRecord> {
    const a = await this.waiting(id);
    const card = await this.openCard(a);
    if (body.decline !== undefined) {
      await this.decide(a.id, { decision: 'declined', by: 'you', reason: foremanWords(body.decline) ?? 'Declined by you.' });
      await this.settleSession(a.factory);
    } else if (typeof body.text === 'string') await this.answered(card?.payload ?? { question: a.reason ?? '' } as ForemanQuestionPayload, body.text);
    else {
      const choice = routeChoice([{ project: body.project, workflow: body.workflow, options: body.options }], await this.choices(a.factory));
      if ('refusal' in choice) throw new Refused(choice.refusal);
      await this.startRoutes(a, choice.routes, 'you', null);
      await this.settleSession(a.factory);
    }
    if (card) this.rt.suggestions.replace({ ...card.suggestion, state: 'expired', answeredAt: this.now(), line: 'Answered elsewhere' });
    return (await this.ws.arrivals.get(id))!;
  }

  /** Where an arrival is held: the computer that took it (the funnel's `arrival`); null for none. */
  async holder(id: string): Promise<{ here: true } | { here: false; machine: string } | null> {
    const a = await this.ws.arrivals.get(id);
    if (!a) return null;
    return arrivalIsMine(a, this.machine()) ? { here: true } : { here: false, machine: a.machine };
  }

  /** `arrival.answer` on the computer that took the arrival. */
  async answerHere(args: ArrivalAnswerArgs): Promise<ArrivalRecord> {
    const { arrival, ...body } = args;
    return this.answerFor(arrival, body);
  }

  private async openCard(a: ArrivalRecord): Promise<{ suggestion: Awaited<ReturnType<Rt['suggestions']['cardsIn']>>[number]; payload: ForemanQuestionPayload } | null> {
    const session = await this.lastAnySession(a.factory);
    if (!session) return null;
    const card = (await this.rt.suggestions.cardsIn(session)).find((c) => c.kind === FOREMAN_KIND && c.state === 'open' && c.payload.arrival === a.id);
    return card ? { suggestion: card, payload: card.payload as unknown as ForemanQuestionPayload } : null;
  }

  /** The user's own: a request typed to the factory (`route` absent), which goes to the foreman; or a workflow started by hand in a project. */
  async fromYou(factoryId: string, body: { text?: unknown; project?: unknown; workflow?: unknown; options?: unknown }, asked?: { by: RunLedBy; title: string }): Promise<ArrivalRecord> {
    const f = await this.factory(factoryId);
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    const byHand = body.workflow !== undefined || body.project !== undefined;
    if (!text && !byHand) throw new Refused('Say what you ask the factory for.');
    const choices = await this.choices(f.id);
    const choice = byHand ? routeChoice([{ project: body.project, workflow: body.workflow, options: body.options }], choices) : null;
    if (choice && 'refusal' in choice) throw new Refused(choice.refusal);
    // A session's start (`workflow_start` from another computer) is recorded as fromSession records one made here.
    const source = asked && choice
      ? { kind: 'session' as const, name: asked.title.slice(0, 80), input: null, label: `the session "${asked.title.slice(0, 60)}"` }
      : { kind: 'you' as const, name: 'you', input: null, label: 'you' };
    const a = await this.record(f.id, source, text, null,
      choice ? { decision: 'routed', by: asked ? 'session' : 'you', routes: choice.routes, runs: [] } : undefined);
    if (choice) await this.startRoutes(a, choice.routes, asked ? 'session' : 'you', null, undefined, asked?.by);
    else this.kick();
    return (await this.ws.arrivals.get(a.id))!;
  }

  /**
   * A workflow started by hand, from any computer of the account: here when it runs here, else through the funnel on a
   * computer it runs on (`run.start`), which does it with `startHere` (Matt, 2026-12-20).
   */
  async startByHand(factoryId: string, body: { text?: unknown; project?: unknown; workflow?: unknown; options?: unknown }, lead?: RunStartLead): Promise<ArrivalRecord> {
    const f = await this.factory(factoryId);
    const away = (await this.choices(f.id)).elsewhere?.find((w) => w.id === body.workflow || w.name === body.workflow);
    if (!away) return this.fromYou(f.id, body);
    const at = (this.rt.elsewhere?.computers() ?? []).find((c) => workflowRunsOn(away.on, c.id, [c.name]))?.id;
    if (!at) throw new Refused(`"${away.name}" runs on ${away.runsOn}, and no such computer of the account has been heard from. Change the workflow's computers on its Definition tab, or connect one of them.`);
    const options = obj(body.options);
    // By name, which is unique in the account, as a person names it.
    const args: RunStartArgs = { factory: f.id, workflow: away.name, ...(str(body.project) ? { project: str(body.project) } : {}), ...(typeof body.text === 'string' ? { text: body.text } : {}), ...(options ? { options } : {}), ...(lead ? { lead } : {}) };
    return (await this.rt.held.perform('run.start', args, { at })) as ArrivalRecord;
  }

  /** `run.start` asked of this computer: only for a workflow that runs here. */
  async startHere(args: RunStartArgs, from: string | null = null): Promise<ArrivalRecord> {
    const { factory, lead, ...body } = args;
    const choices = await this.choices(factory);
    if (!choices.workflows.some((w) => w.id === body.workflow || w.name === body.workflow)) throw new Refused('That workflow does not run on this computer.');
    if (lead && body.workflow === undefined) throw new Refused('A session starts a workflow by naming it.');
    // The asking session leads the run from its own computer (`from`, shared/run-lead.ts); one asked here leads it here.
    const by: RunLedBy | undefined = lead ? { session: lead.session, ...(from ? { machine: from } : {}), ...(lead.orchestrator ? { orchestrator: lead.orchestrator } : {}) } : undefined;
    return this.fromYou(factory, body, by ? { by, title: lead?.title || 'Session' } : undefined);
  }

  /**
   * A run a session started with `workflow_start`, recorded as an arrival of that session's making in the workflow's
   * factory, decided by the session. Nothing when the workflow is built in.
   */
  async fromSession(session: { id: string; title: string }, run: Run): Promise<void> {
    const factory = run.inFactory?.id;
    if (!factory || factory === NEST_ID) return;
    const a = await this.record(factory, { kind: 'session', name: session.title.slice(0, 80), input: null, label: `the session "${session.title.slice(0, 60)}"` }, run.input.text, null, { decision: 'routed', by: 'session', routes: [{ workflow: run.workflow.id, workflowName: run.workflow.name, project: (await this.repoOf(run.project)) ?? run.project ?? '' }], runs: [run.id] });
    void a;
  }

  /**
   * A run a workflow stage of another run started (workflows/chain.ts), recorded as an arrival of its own source in the
   * factory, naming that run and stage, decided by the workflow.
   */
  async fromWorkflow(parent: Run, stage: string, run: Run): Promise<void> {
    const factory = run.inFactory?.id;
    if (!factory || factory === NEST_ID) return;
    const stageName = parent.def.stages[stage]?.name ?? stage;
    const source = { kind: 'workflow' as const, name: parent.def.name.slice(0, 80), input: null, label: `the stage "${stageName.slice(0, 60)}" of the run "${parent.def.name.slice(0, 60)}" (${parent.id})` };
    await this.record(factory, source, run.input.text, null, { decision: 'routed', by: 'workflow', routes: [{ workflow: run.workflow.id, workflowName: run.workflow.name, project: (await this.repoOf(run.project)) ?? run.project ?? '' }], runs: [run.id] });
  }

  private async repoOf(projectId: string | null): Promise<string | null> {
    return (await this.rt.agentScopes()).find((s) => s.projectId === projectId)?.keys[0] ?? null;
  }

  /**
   * A request from a run of another factory (shared/factory-requests.ts; factories/requests.ts), taken here: recorded as
   * an arrival of this factory under the key the asking computer chose, waiting for the foreman like anything unpinned.
   * Taken once: a key already recorded is answered with that arrival.
   */
  async fromFactory(factory: string, source: ArrivalRecord['source'], key: string, text: string, repository: string | null, data: ArrivalRecord['data'], title?: string | null): Promise<ArrivalRecord> {
    await this.factory(factory);
    // Its title rides on the source's arrival (the requests' own check cleaned it and refused a key shape).
    const titled = title ? { title } : {};
    // Inserted only when no arrival has that key, in one change: two copies of one request (a resend after a timeout
    // overlapping the first) never write over an arrival already decided or routed, and only the new one is kicked.
    const { arrival, inserted } = await this.record(factory, source, text, repository, undefined, { key, data, ...titled }, true);
    if (inserted) this.kick();
    return arrival;
  }

  private async record(factory: string, source: ArrivalRecord['source'], text: string, repository: string | null, decided?: Pick<ArrivalRecord, 'decision' | 'by' | 'routes' | 'runs'>, given?: { key: string; data: ArrivalRecord['data']; title?: string }): Promise<ArrivalRecord>;
  private async record(factory: string, source: ArrivalRecord['source'], text: string, repository: string | null, decided: Pick<ArrivalRecord, 'decision' | 'by' | 'routes' | 'runs'> | undefined, given: { key: string; data: ArrivalRecord['data']; title?: string }, onlyNew: true): Promise<{ arrival: ArrivalRecord; inserted: boolean }>;
  private async record(factory: string, source: ArrivalRecord['source'], text: string, repository: string | null, decided?: Pick<ArrivalRecord, 'decision' | 'by' | 'routes' | 'runs'>, given?: { key: string; data: ArrivalRecord['data']; title?: string }, onlyNew?: true): Promise<ArrivalRecord | { arrival: ArrivalRecord; inserted: boolean }> {
    const now = this.now();
    const key = given?.key ?? `${source.kind}|${randomUUID()}`;
    const bounded = boundedArrival({ factory, input: '', text, data: given?.data ?? {}, key, from: { kind: 'hook', label: source.label, repository } });
    const a: ArrivalRecord = { id: arrivalId(factory, key), factory, key, source, ...(given?.title ? { title: given.title } : {}), text: bounded.text, data: given ? bounded.data : {}, repository, at: now, updatedAt: now, machine: this.machine(), decision: 'pending', by: null, reason: null, routes: [], runs: [], ...decided };
    if (onlyNew) {
      return this.ws.arrivals.change<{ arrival: ArrivalRecord; inserted: boolean }>(a.id, (held) => (held ? { write: null, answer: { arrival: held, inserted: false } } : { write: a, answer: { arrival: a, inserted: true } }));
    }
    await this.ws.arrivals.change(a.id, () => ({ write: a, answer: undefined }));
    return a;
  }

  /**
   * A run the foreman misplaced, moved: stopped by the engine's stop, and the same arrival started in another project or
   * workflow of the factory. Both runs say so (the stopped one's reason, the new one's `movedFrom`), and so does the arrival.
   */
  async move(runId: string, to: { project?: unknown; workflow?: unknown }): Promise<Run> {
    const run = await this.rt.workflows.runs.get(runId);
    if (!run) throw new Refused('There is no such run.');
    const arrival = run.input.arrival ? await this.ws.arrivals.get(run.input.arrival) : null;
    if (!arrival) throw new Refused('Only a run of something that came into a factory can be moved; start this one again instead.');
    if (!arrivalIsMine(arrival, this.machine())) throw new Refused('That run is not on this computer.');
    if (run.state === 'ended') throw new Refused('That run is over; start the work again instead of moving it.');
    const choices = await this.choices(arrival.factory);
    const choice = routeChoice([{ project: to.project, workflow: to.workflow }], choices);
    if ('refusal' in choice) throw new Refused(choice.refusal);
    const route = choice.routes[0]!;
    const words = routeWords(route, choices.projects);
    if (run.state !== 'stopped') await this.rt.workflowRunner.control(run.id, { type: 'stop', reason: `Moved by you to ${words}.` });
    await this.startRoutes(arrival, [route], 'you', null, { run: run.id, reason: `Moved by you from run ${run.id} to ${words}.` });
    const moved = (await this.ws.arrivals.get(arrival.id))!;
    const next = await this.rt.workflows.runs.get(moved.runs.at(-1)!);
    return next!;
  }

  /** `run.move` on the computer that runs the run (and took its arrival). */
  moveHere(args: ConnectOpArgs['run.move']): Promise<Run> {
    const { run, ...to } = args;
    return this.move(run, to);
  }

  /** What `factory_read` says of the foreman: who runs it and what it last decided. */
  async said(factoryId: string): Promise<{ runner: string; session: string | null; last: string | null }> {
    const f = await this.factory(factoryId);
    const runners = await this.runners(f);
    const decided = (await this.ws.arrivals.list()).filter((a) => a.factory === f.id && a.by === 'foreman' && a.decision !== 'pending').sort((x, y) => y.updatedAt - x.updatedAt)[0];
    const last = decided ? `${decided.decision}: "${firstLineOf(decided)}"${decided.routes.length ? ` → ${decided.routes.map((r) => `${r.workflowName} in ${r.project}`).join(', ')}` : ''}${decided.reason ? ` (${decided.reason})` : ''}` : null;
    return { runner: runners.map((r) => r.name).join(', then ') || 'nobody (no runner, and no Orchestrate preset)', session: await this.lastAnySession(f.id), last };
  }

  /** The foremen's open cards on this computer, by arrival: what a phone answers (shared/phone-workflows.ts). */
  async openCards(): Promise<{ arrival: string; sessionId: string; card: string }[]> {
    const sessions = (await this.ws.state()).sessions.filter((s) => s.purpose === FOREMAN_PURPOSE);
    const cards = await Promise.all(sessions.map(async (s) => (await this.rt.suggestions.cardsIn(s.id)).filter((c) => c.kind === FOREMAN_KIND && c.state === 'open').map((c) => ({ arrival: String(c.payload.arrival ?? ''), sessionId: s.id, card: c.id }))));
    return cards.flat();
  }

  /** The foremen's questions and declines on this computer's own arrivals, for the desk's push sender (`notificationsOf`). */
  async notices(): Promise<ForemanNotice[]> {
    if (this.off) return [];
    const me = this.machine();
    const [arrivals, book, state] = await Promise.all([this.ws.arrivals.list(), this.rt.factories.book.book(), this.ws.state()]);
    const foremen = new Map<string, string>();
    for (const s of [...state.sessions].sort((a, b) => a.createdAt - b.createdAt)) if (s.purpose === FOREMAN_PURPOSE && s.foremanOf) foremen.set(s.foremanOf, s.id);
    const mine = arrivals.filter((a) => arrivalIsMine(a, me) && (a.decision === 'asked' || a.decision === 'declined')).map(arrivalSummaryOf);
    return foremanNotices(mine, (id) => factoryOf(book, id)?.name ?? 'A factory', (f) => foremen.get(f) ?? null);
  }

  /** A user's typed answer waiting for an arrival, taken once (used by the pass's next turn). */
  takeAnswer(id: string): { question: string; answer: string } | null {
    const found = this.answers.get(id) ?? null;
    this.answers.delete(id);
    return found;
  }
}
