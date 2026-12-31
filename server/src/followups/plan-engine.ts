// Starts the work of a followup's plan (docs/designs/kestrel.md, "The plan of a followup's run"). One background pass on
// the computer that runs the list looks at every confirmed plan and starts the boxes that may start now, by the one rule
// the window draws by (@kestrel/factories `boxesToStart`): everything above it and everything it waits for is done, it is
// confirmed, its date has come. It runs soon after anything changes (an item checked anywhere, a session's turn ended,
// a request came back), at the start of the next day a box waits for, and shortly again while a box waits for room.
//
// - Never twice: a try is written on the plan with its session's id, in the same change that finds the box may start,
//   before anything is started. Kestrel stopped in between takes up that very try, under the same id.
// - No room (the limit on live sessions, a plain folder in use, two open requests): the box waits and no try is written.
// - Each session starts on one computer of the set the user chose (plan-computers.ts). None of it takes the box now: the
//   box waits, and the plan says why.
// - Refused: the try keeps the reason, the box is stopped and so is what waits for it, until the user tries again.
import { randomUUID } from 'node:crypto';
import { nextRunner } from '@kestrel/agent-contract';
import { Refused, statusOf, type Agent, type FollowupPlan, type PlanBox, type PlanWork, type Project, type SessionView } from '@kestrel/agent-contract/core';
import type { Machine } from '@kestrel/agent-contract/computers';
import { remoteStartRun, startMayHaveHappened } from '@kestrel/agent-contract/delegation';
import { sessionRequestProblem } from '@kestrel/agent-contract/factories';
import { AGENT_TITLE_MAX, checkAgentTitle } from '@kestrel/agent-host/shared/agent-title';
import { blockersOf, boxesOf, boxesToStart, boxPrompt, boxRequest, computersFor, itemsToStart, layoutOf, nextDayAt, needsDecision, startedByWork, troubleshoots, workNote, type EarlierWork, type FailedTry, type FollowupRow, type LaidBox, type LaidItem, type PlanFacts, type PlanLayout, choiceMark } from '@kestrel/factories';
import { Runner } from '../background/runner.ts';
import type { PickedRun } from '../delegation.ts';
import type { SessionRuntime } from '../runtime.ts';
import type { Workspace } from '../workspace.ts';
import { NOT_ON_ACCOUNT, PlanComputers, type Placed } from './plan-computers.ts';
import { FOLLOWUP_STAYS_HERE, staysHere } from './plan-places.ts';
import type { FollowupRuns } from './runs.ts';
import type { FollowupsService } from './service.ts';

const SETTLE_MS = 200;
/** How soon a box that waits for room is looked at again when nothing else changes (a limit raised says nothing here). */
const ROOM_AGAIN_MS = 60_000;
/** The same for a computer that takes nothing now: nothing says here when it wakes. */
const COMPUTER_AGAIN_MS = 15_000;
const ASKS_FIRST = 'One of its items asks for a decision. Choose an option first.';

export const planBoxNotStarted = (name: string, why: string): string => `“${name}” did not start: ${why}`;

/** `elsewhere`: the computer it was sent to does not take it after all, so another is looked for. */
type Started = 'started' | 'waiting' | 'unsure' | 'refused' | 'elsewhere';
/** Where a box can start now, or that it waits; `why` when none of its computers takes it. */
type Room = { placed: Exclude<Placed, { wait: string }> } | { why: string | null };
/** Nobody can say yet whether it was taken: asked again under the same id, never taken for a refusal. */
class Unsure extends Error {}
/** Nothing was sent, and the plan or the list says to wait: the try is taken back and the box looked at again. */
class NotNow extends Error {}
interface Try {
  row: FollowupRow;
  box: LaidBox;
  items: LaidItem[];
  work: PlanWork;
}

const withWork = (plan: FollowupPlan, box: string, id: string, change: (work: PlanWork) => PlanWork | null): FollowupPlan => {
  const held = plan.work[box] ?? [];
  const next = held.flatMap((w) => (w.id === id ? (change(w) ?? []) : [w]));
  return next.length === held.length && next.every((w, i) => w === held[i]) ? plan : { ...plan, work: { ...plan.work, [box]: next } };
};

export class PlanEngine {
  private readonly runner: Runner<void>;
  private readonly offs: (() => void)[];
  private readonly computers: PlanComputers;
  /** Tries this process is starting, so a pass never takes one up as left behind. */
  private readonly inHand = new Set<string>();
  /** When a try nobody answered was last asked of, so that every change to the list does not ask again. */
  private readonly unsure = new Map<string, number>();

  constructor(private readonly workspace: Workspace, private readonly runtime: SessionRuntime, private readonly lists: FollowupsService, private readonly runs: FollowupRuns) {
    this.runner = new Runner<void>({ name: 'followup plans', failure: 'could not start the work of a followup’s plan', pass: () => this.pass(), registry: workspace.background });
    this.computers = new PlanComputers(runtime);
    const soon = () => this.runner.later(SETTLE_MS);
    this.offs = [lists.onChange(soon), workspace.onChange(soon), ...(runtime.factoryRequests ? [runtime.factoryRequests.onSent(soon)] : [])];
    soon();
  }

  run(): Promise<void> {
    return this.runner.run();
  }

  async close(): Promise<void> {
    for (const off of this.offs) off();
    await this.runner.close();
  }

  private async pass(): Promise<void> {
    const rows = (await this.lists.view()).rows.filter((r) => r.plan?.state === 'ready' && r.runSessionId && !r.followupArchived);
    if (!rows.length) return;
    let again: number | null = null;
    for (const row of rows) {
      // The run's session is every box's parent. Not in sight here: another computer runs the list, or the user put it away.
      if (!(await this.workspace.state()).sessions.some((s) => s.id === row.runSessionId)) continue;
      if (!(await this.runs.isHere(row.id, row.runSessionId!))) continue;
      try {
        const next = await this.followup(row.id);
        if (next !== null) again = Math.min(again ?? next, next);
      } catch (error) {
        console.error('[kestrel] could not start the work of a followup’s plan', row.id, error instanceof Error ? error.message : error);
        again = Math.min(again ?? ROOM_AGAIN_MS, ROOM_AGAIN_MS);
      }
    }
    if (again !== null) this.runner.later(again, undefined, { retry: true });
  }

  /** One followup's plan: what was left half started taken up, what may start started. Answers when to look again, or null. */
  private async followup(id: string): Promise<number | null> {
    await this.requests(await this.now(id));
    const left = await this.now(id);
    let waits = false;
    for (const box of boxesOf(left.layout)) {
      const work = box.work.find((w) => w.state === 'starting' && !w.over);
      if (!work || this.inHand.has(work.id)) continue;
      const soon = Date.now() - (this.unsure.get(work.id) ?? 0) < ROOM_AGAIN_MS;
      if (soon || (await this.begin({ row: left.row, box, work, items: box.items.filter((i) => work.items.includes(i.key)) }, true)) === 'unsure') waits = true;
    }
    const looked = new Set<string>();
    /** Where a box was sent in this pass, so that it is never sent to one computer twice. */
    const sent = new Set<string>();
    const holds: Record<string, string> = {};
    for (;;) {
      const now = await this.now(id);
      const { row, layout, facts } = now;
      const box = boxesToStart(layout, facts.now).find((b) => !looked.has(b.id));
      if (!box) {
        await this.held(row, holds);
        if (Object.keys(holds).length) return COMPUTER_AGAIN_MS;
        // One the user is starting by hand is free again after a while when nothing came of it: nothing else says so.
        if (waits || boxesOf(layout).some((b) => b.items.some((i) => i.own?.session === null))) return ROOM_AGAIN_MS;
        const dated = boxesOf(layout).some((b) => itemsToStart(b).length > 0 && blockersOf(layout, b, facts.now).some((x) => x.kind === 'date'));
        return dated ? Math.max(1000, nextDayAt(facts.now) - facts.now) : null;
      }
      looked.add(box.id);
      const room = await this.room(now, box);
      const to = 'placed' in room ? JSON.stringify([box.id, room.placed.id ?? null]) : '';
      if (!('placed' in room) || sent.has(to)) {
        if ('why' in room && room.why !== null) holds[box.id] = room.why;
        waits = true;
        continue;
      }
      sent.add(to);
      const reserved = await this.reserve(row, box, room.placed);
      const came = reserved && (await this.begin(reserved, false));
      if (came === 'elsewhere') looked.delete(box.id);
      if (came === 'waiting' || came === 'unsure') waits = true;
    }
  }

  private async now(id: string): Promise<{ row: FollowupRow; layout: PlanLayout; facts: PlanFacts }> {
    const row = await this.runs.plans.row(id);
    const facts = await this.runs.plans.facts(row);
    return { row, facts, layout: layoutOf(row.plan!, row, facts) };
  }

  /** Whether a box that nothing in the plan holds can start, and on which computer. */
  private async room({ row, layout, facts }: { row: FollowupRow; layout: PlanLayout; facts: PlanFacts }, box: LaidBox): Promise<Room> {
    if (box.by === 'factory') return (await this.requestRoom(row)) ? { why: null } : { placed: { machine: null } };
    // The limit is the run's, wherever its sessions are, so no computer is asked while it is reached.
    if (await this.runtime.delegation.planRoom(row.runSessionId!, null)) return { why: null };
    const project = await this.project(box);
    const placed = await this.computers.place({ plan: row.plan!, layout, facts, box, project, stays: await staysHere(this.runtime, this.workspace, row), roomHere: async () => this.runtime.delegation.planRoom(row.runSessionId!, project, await this.folder(row, box, null)) });
    return 'wait' in placed ? { why: placed.wait } : { placed };
  }

  private async requestRoom(row: FollowupRow): Promise<string | null> {
    const sent = await this.runtime.factoryRequests.sentBySession(row.runSessionId!);
    // Too many over the run's whole life is no waiting: it never clears, so it is tried and refused with that reason.
    return sessionRequestProblem(sent, false, Date.now()) === null ? sessionRequestProblem(sent, true, Date.now()) : null;
  }

  /** Whether a start that was refused was so for lack of room, which clears: it waits like any other. */
  private async full({ row, box }: Try, machine: Machine | null): Promise<boolean> {
    if (box.by === 'factory') return (await this.requestRoom(row)) !== null;
    return (await this.runtime.delegation.planRoom(row.runSessionId!, machine ? null : await this.project(box), await this.folder(row, box, machine))) !== null;
  }

  /** Writes down why boxes wait for a computer, and takes away what is said of boxes that no longer do. */
  private async held(row: FollowupRow, holds: Readonly<Record<string, string>>): Promise<void> {
    const same = JSON.stringify(Object.entries(row.plan?.holds ?? {}).sort()) === JSON.stringify(Object.entries(holds).sort());
    if (!same) await this.lists.plan(row.id, (plan) => plan && { ...plan, holds });
  }

  /** The computer a try runs on; null for this one. Throws when it left the account, or while this computer is not connected to it. */
  private machineOf(work: PlanWork): Machine | null {
    if (work.machine === undefined) return null;
    const port = this.runtime.elsewhere;
    const me = port?.here()?.id;
    if (!me) throw new Unsure(NOT_ON_ACCOUNT);
    if (work.machine === me) return null;
    const machine = port!.computers().find((m) => m.id === work.machine);
    if (!machine) throw new Refused('Its computer is not on the account any more. Choose another in the box’s settings.');
    return machine;
  }

  private async project(box: PlanBox): Promise<Project | null> {
    return box.project ? ((await this.workspace.view()).projects.find((p) => p.id === box.project) ?? null) : null;
  }

  /** The directory of the session the followup came from, for work in the followup's own project on this computer. */
  private async folder(row: FollowupRow, box: PlanBox, machine: Machine | null): Promise<string | undefined> {
    return !machine && box.project && box.project === row.projectId ? this.runs.folderOf(row.runSessionId!) : undefined;
  }

  /** Writes the try down, in the change that finds the box may start as the plan and the list are then; null when it may not any more. */
  private async reserve(row: FollowupRow, asked: LaidBox, placed: Exclude<Placed, { wait: string }>): Promise<Try | null> {
    const facts = await this.runs.plans.facts(row);
    let reserved: Try | null = null;
    await this.lists.plan(row.id, (plan, list) => {
      reserved = null;
      if (plan?.state !== 'ready') return plan;
      const box = boxesToStart(layoutOf(plan, list, facts), facts.now).find((b) => b.id === asked.id);
      if (!box) return plan;
      // The user may have changed the computers since one was picked: never one they took out.
      const set = computersFor(plan, box);
      if (box.by === 'session' && (set ? !set.includes(placed.id ?? '') : placed.machine)) return plan;
      const items = itemsToStart(box);
      const held = plan.work[box.id] ?? [];
      // Another computer that did not answer may have started it after all: asked again under the same id, it is one session there.
      const last = held.at(-1);
      const same = last?.over && last.state === 'refused' && placed.machine && last.machine === placed.id && last.kind === 'session' ? last.id : null;
      const work: PlanWork = { id: same ?? randomUUID(), kind: box.by === 'factory' ? 'request' : 'session', items: items.map((i) => i.key), at: Date.now(), state: 'starting', ...(box.by === 'session' && placed.id ? { machine: placed.id } : {}) };
      // The words sent are the list's as it is in this very step: an item's number says nothing on an older copy.
      const { description: _description, ...rest } = row;
      reserved = { row: { ...rest, ...list }, box, items, work };
      return { ...plan, work: { ...plan.work, [box.id]: [...held.filter((w) => w.id !== work.id), work] } };
    });
    return reserved;
  }

  /** Starts a try written down before. `left`: Kestrel stopped while it was being started, so it may have been. */
  private async begin(t: Try, left: boolean): Promise<Started> {
    this.inHand.add(t.work.id);
    try {
      const arrival = t.work.kind === 'request' ? await this.request(t) : void (await this.session(t, left));
      await this.write(t, ({ why: _why, ...w }) => ({ ...w, state: w.state === 'starting' ? 'started' : w.state, ...(arrival ? { arrival } : {}) }));
      this.unsure.delete(t.work.id);
      return 'started';
    } catch (error) {
      if (error instanceof Unsure) {
        this.unsure.set(t.work.id, Date.now());
        await this.write(t, (w) => ({ ...w, why: error.message }));
        return 'unsure';
      }
      if (error instanceof NotNow) {
        await this.write(t, () => null);
        return 'waiting';
      }
      const gone = error instanceof Refused ? await this.turnedAway(t, left) : null;
      if (gone && 'unsure' in gone) {
        this.unsure.set(t.work.id, Date.now());
        await this.write(t, (w) => ({ ...w, why: gone.unsure }));
        return 'unsure';
      }
      this.unsure.delete(t.work.id);
      if (gone) {
        await this.write(t, () => null);
        return 'elsewhere';
      }
      const why = error instanceof Refused ? error.message : 'Something went wrong while it was being started.';
      if (!(error instanceof Refused)) console.error('[kestrel] could not start a box of a followup’s plan', error instanceof Error ? error.message : error);
      // Taken by something else since it was looked at: it waits like any other, and nothing is left on the plan.
      if (error instanceof Refused && (await this.full(t, t.work.machine && t.work.machine !== this.runtime.elsewhere?.here()?.id ? { id: t.work.machine, name: '' } : null))) {
        await this.write(t, () => null);
        return 'waiting';
      }
      await this.write(t, (w) => ({ ...w, state: 'refused', why }));
      this.runtime.notice(t.row.runSessionId!, planBoxNotStarted(t.box.name, why), 'warning');
      return 'refused';
    } finally {
      this.inHand.delete(t.work.id);
    }
  }

  private async write(t: Try, change: (work: PlanWork) => PlanWork | null): Promise<void> {
    await this.lists.plan(t.row.id, (plan) => plan && withWork(plan, t.box.id, t.work.id, change));
  }

  /**
   * What a refused start on another computer means when that computer takes no work now: `elsewhere`, it said so itself, so
   * the box may go to another; `unsure`, it cannot be reached, so it may have started the session and is asked again.
   */
  private async turnedAway({ work }: Try, left: boolean): Promise<{ elsewhere: true } | { unsure: string } | null> {
    const machine = this.runtime.elsewhere?.computers().find((m) => m.id === work.machine);
    if (!machine) return null;
    const asked = await this.computers.ask(machine, true);
    if ('choices' in asked) return null;
    return asked.reached ? (left ? null : { elsewhere: true }) : { unsure: `${machine.name} has not answered yet.` };
  }

  private async link(t: Try, exists = false): Promise<void> {
    const { plan } = await this.runs.plans.row(t.row.id);
    const tries = Object.values(plan?.work ?? {}).flatMap((work) => work.map((w) => w.id));
    await this.lists.patch({ id: t.row.id }, { planLaunch: { keys: t.work.items, session: t.work.id, tries, exists } });
  }

  /** The last look before a session is started: the plan still has this try, nobody else has its items, and the list may go there. */
  private async stillWanted(t: Try, machine: Machine | null, left: boolean): Promise<void> {
    const { row, layout } = await this.now(t.row.id);
    const work = row.plan?.work[t.box.id]?.find((w) => w.id === t.work.id);
    if (!work || work.over) throw new Refused('The plan changed while this was being started.');
    // One left half started may be at work there already, so its try is kept and asked of again.
    const wait = (why: string) => (left ? new Unsure(why) : new NotNow(why));
    if (boxesOf(layout).some((b) => b.items.some((i) => i.own && t.work.items.includes(i.key)))) throw wait('One of its items is done by a session of its own.');
    // Another computer changed the answer before it heard of this start: never the work of an option the user took back.
    const changed = t.items.some((item) => choiceMark(t.row.items.find((i) => i.key === item.key)!, true) !== choiceMark(row.items.find((i) => i.key === item.key) ?? t.row.items.find((i) => i.key === item.key)!, true));
    if (changed && !left) throw new NotNow('The choice of one of its items changed.');
    // Reserved by an older Kestrel, which knows no questions, or its answer was taken back: here nothing was started yet.
    if (this.asks(row, t.work)) throw machine ? wait(ASKS_FIRST) : new NotNow(ASKS_FIRST);
    // Both the words about to be sent, which are the list's as it was reserved, and the list as it is now.
    if (machine && ((await staysHere(this.runtime, this.workspace, t.row)) || (await staysHere(this.runtime, this.workspace, row)))) throw wait(FOLLOWUP_STAYS_HERE);
  }

  /** Whether a try has a question the user has not answered. */
  private asks(row: FollowupRow, work: PlanWork): boolean {
    return row.items.some((i) => i.key !== undefined && work.items.includes(i.key) && needsDecision(i, true));
  }

  private async session(t: Try, left: boolean): Promise<void> {
    const { row, box, work } = t;
    if (left) {
      const state = await this.workspace.state();
      if ([...state.sessions, ...state.archived.sessions].some((s) => s.id === work.id)) return this.link(t, true);
      await this.stillWanted(t, this.machineOf(work), left);
      // Asked of another computer and not known to be answered: asked again under the same id, which it starts once.
      if ((await this.workspace.elsewhere()).children.some((c) => c.childId === work.id)) await this.workspace.dropChildElsewhere(work.id);
    }
    const project = await this.project(box);
    if (box.project && !project) throw new Refused('Its project is no longer available. Choose another in the box’s settings.');
    const machine = this.machineOf(work);
    if (project && machine && this.runtime.elsewhere?.keptOff().includes(project.id)) throw new Refused('Its project is kept off Kestrel Connect.');
    const { agent, picked } = await this.runsOn(box, project, machine?.id ?? null);
    const folder = await this.folder(row, box, machine);
    const start = this.runtime.delegation.startPlanned(row.runSessionId!, {
      id: work.id, title: this.title(troubleshoots(box.work, work.id) ? `Troubleshoot: ${box.name}` : box.name), brief: boxPrompt(row, box, t.items, { ...(await this.told(t)), elsewhere: machine !== null }), project, machine, agent, picked,
      ...(folder ? { folder } : {}),
      // Its work goes into a pull request to the base, so it holds nothing else the project's checkout is on.
      ...(row.plan?.policy ? { fromBase: true as const } : {}),
      linked: () => this.link(t),
      validate: () => this.stillWanted(t, machine, left),
    });
    await start.catch((error: unknown) => {
      if (machine && error instanceof Refused && error.message === startMayHaveHappened(machine.name)) throw new Unsure(`${machine.name} has not answered yet.`);
      throw error;
    });
  }

  /** A session's title has rules a box's name does not: shorter, no address, more than a ticket key. */
  private title(name: string): string {
    const checked = checkAgentTitle(name.length <= AGENT_TITLE_MAX ? name : `${name.slice(0, AGENT_TITLE_MAX - 1).trimEnd()}…`);
    return ('title' in checked && checked.title) || 'A step of the followup';
  }

  /** Who does Build work in a project on a computer, for work of the run that is no box of its plan. */
  builder(project: Project, machine: string | null): Promise<{ agent: Agent; picked: PickedRun }> {
    return this.runsOn({}, project, machine);
  }

  /**
   * The agent and model of a box: the ones chosen for it, else the user's Build choice, the same on whichever computer it
   * runs; with no Build choice that can run there, what a New session starts with on that computer.
   */
  private async runsOn(box: Pick<PlanBox, 'agent' | 'model'>, project: Project | null, machine: string | null): Promise<{ agent: Agent; picked: PickedRun }> {
    const [ui, who, offers] = await Promise.all([this.workspace.getUiState(), this.runtime.whoDoesWhat.current(), this.workspace.accountOffers.view()]);
    const start = remoteStartRun(box.agent ? { agent: box.agent } : {}, who.presets, ui, 'this computer');
    const there = machine === null ? undefined : offers[machine]?.offers;
    const ready = there?.agents ?? [];
    if (!box.agent && !box.model) {
      const build = nextRunner(await this.runtime.delegation.buildRunners(project), [], machine === null ? this.runtime.availableAgents() : ready);
      const known = build && who.presets.some((p) => p.id === build.id);
      if (build) return { agent: build.agent, picked: { model: build.model, effort: build.effort, fast: build.fast, ...(known ? { presetId: build.id } : {}) } };
    }
    if (machine !== null) {
      const agent = box.agent ?? (there && ready.length ? (ready.includes(there.start.agent) ? there.start.agent : ready[0]!) : start.agent);
      // Its model is that computer's own default for the agent unless the user chose one.
      return { agent, picked: { model: box.model ?? '' } };
    }
    const able = this.runtime.availableAgents();
    const agent = able.includes(start.agent) || box.agent ? start.agent : able[0];
    if (!agent) throw new Refused('Connect a local agent to start this.');
    if (box.model) return { agent, picked: { model: box.model } };
    return { agent, picked: agent === start.agent ? { model: start.model ?? '', ...(start.effort ? { effort: start.effort } : {}), ...(start.fast ? { fast: true } : {}) } : { model: '' } };
  }

  /** What the session is told of the work it builds on, and of an earlier try at its own. */
  private async told({ row, box, items, work }: Try): Promise<{ earlier: EarlierWork[]; before: string | null; failed: FailedTry | null }> {
    const { layout, facts } = await this.now(row.id);
    const view = await this.workspace.view();
    const sessionOf = (id: string) => [...view.sessions, ...view.archived.sessions].find((s) => s.id === id);
    const branch = (id: string) => sessionOf(id)?.branch ?? undefined;
    const track = layout.tracks.find((t) => t.boxes.some((b) => b.id === box.id));
    const above = track?.boxes.slice(0, track.boxes.findIndex((b) => b.id === box.id)) ?? [];
    const needs = new Set(items.flatMap((i) => i.needs.map((n) => n.key)));
    const earlier = boxesOf(layout).filter((b) => b.id !== box.id && (above.includes(b) || b.items.some((i) => needs.has(i.key))) && b.items.some((i) => i.checked)).map((b): EarlierWork => {
      const by = [...b.work].reverse().find((w) => w.kind === 'session' && !w.over);
      const at = by && branch(by.id);
      const on = by?.machine && by.machine !== work.machine ? [this.runtime.elsewhere?.here(), ...(this.runtime.elsewhere?.computers() ?? [])].find((m) => m?.id === by.machine)?.name : undefined;
      return { name: b.name, ...(by ? { session: by.id } : {}), ...(at ? { branch: at } : {}), ...(on ? { computer: on } : {}) };
    });
    const before = [...box.work].reverse().find((w) => w.over && w.kind === 'session' && w.state === 'started' && w.id !== work.id)?.id ?? null;
    const failed = troubleshoots(box.work, work.id);
    return { earlier, before, failed: failed && (await this.failure(failed, box, facts, sessionOf(failed.id))) };
  }

  /** What there is of a failed try for whoever looks into it: why, and where it ran. */
  private async failure(work: PlanWork, box: LaidBox, facts: PlanFacts, session: SessionView | undefined): Promise<FailedTry> {
    const { runs } = await this.runtime.workflows.view();
    const workflowRuns = startedByWork(work, box.factory, { runs, workstreams: [] }).flatMap((s) => (s.kind === 'workflow' ? [{ workflow: s.workflow, name: s.name, run: s.run }] : []));
    const at = session?.branch;
    // One that started and failed later has its reason with the session, not on the plan.
    const said = session && statusOf(session) === 'failed' ? session.note : null;
    return {
      why: said ?? work.why ?? (work.kind === 'session' ? workNote(work, facts) : null), ...(workflowRuns.length ? { workflowRuns } : {}),
      ...(work.kind === 'session' ? { session: work.id, ...(at ? { branch: at } : {}) } : { ...(box.factory ? { factory: box.factory } : {}), ...(work.arrival ? { request: work.arrival } : {}) }),
    };
  }

  /** Asks the factory; answers where the request is found there. */
  private async request(t: Try): Promise<string> {
    const { row, box, work } = t;
    const requests = this.runtime.factoryRequests;
    const sent = (await requests.sentBySession(row.runSessionId!)).find((s) => s.ref === work.id);
    // Kestrel stopped after it was sent: it is on its way already, and its outcome comes back.
    if (sent && !sent.uncertain) return sent.arrival;
    if (this.asks((await this.now(row.id)).row, work)) throw sent ? new Unsure(ASKS_FIRST) : new NotNow(ASKS_FIRST);
    const factories = (await this.runtime.factories.homes()).factories;
    const factory = factories.find((f) => f.id === box.factory);
    if (!factory) throw new Refused('Its factory is not on this account any more. Choose another in the box’s settings.');
    const project = await this.project(box);
    const keys = project ? (project.away ? (project.elsewhere?.repos ?? []) : await this.workspace.repos.ofProject(project)) : [];
    const about = keys.find((k) => factory.projects.includes(k)) ?? null;
    if (project && !about) throw new Refused(`${project.name} is not a project of the factory “${factory.name}”. Choose another in the box’s settings.`);
    const taken = await requests.sendFromSession({ session: row.runSessionId!, words: boxRequest(row, box, t.items), title: this.title(box.name), factory: factory.id, project: about, waits: true, ref: work.id });
    if (taken.uncertain) throw new Unsure(`${factory.name} has not answered yet.`);
    return taken.arrival;
  }

  /** What came back of the requests a plan sent, put on their boxes: done checks off what was asked. */
  private async requests({ row, layout }: { row: FollowupRow; layout: PlanLayout }): Promise<void> {
    const open = boxesOf(layout).flatMap((box) => box.work.filter((w) => w.kind === 'request' && !w.over && (w.state === 'started' || w.state === 'failed')).map((work) => ({ row, box, work, items: box.items })));
    if (!open.length) return;
    const sent = await this.runtime.factoryRequests.sentBySession(row.runSessionId!);
    for (const t of open) {
      const mine = sent.find((s) => s.ref === t.work.id);
      if (!mine) continue;
      if (mine.result === 'done') {
        await this.lists.patch({ id: row.id }, { planDone: { keys: t.work.items, title: mine.factoryName } });
        await this.write(t, ({ asked: _asked, why: _why, ...w }) => ({ ...w, state: 'done' }));
      } else if (mine.result) {
        if (t.work.state !== 'failed' || t.work.why !== mine.outcome) await this.write(t, ({ asked: _asked, ...w }) => ({ ...w, state: 'failed', ...(mine.outcome ? { why: mine.outcome } : {}) }));
      } else if (t.work.asked !== mine.asked) {
        await this.write(t, ({ asked: _asked, ...w }) => ({ ...w, ...(mine.asked ? { asked: mine.asked } : {}) }));
      }
    }
  }
}
