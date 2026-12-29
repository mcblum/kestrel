// Wakes the orchestrator of a followup's run (docs/designs/kestrel.md, "The orchestrator of a run"). One background pass
// on the computer that runs the list works out what there is to know (@kestrel/factories `runEvents`) and tells the run's
// own session what it was not told yet, all of it in one message, once its own turn is over.
//
// - Nothing lost, nothing twice: what is to be told is written down with an id before it is sent, and marked told after.
//   Kestrel stopped in between sends the same words under the same id, which the session's record takes once.
// - With an orchestrator for each track, a track's news goes to its own: started with the first of it, under an id
//   written down before, as a child of the run's session beside the workers. One that cannot be started, or was deleted,
//   leaves its track to the run's session.
// - What stops being true is forgotten, so the same thing happening again is told again.
// - A run from before orchestrators, or one that is not confirmed, has no granted policy: nothing wakes it.
import { randomUUID } from 'node:crypto';
import { Refused, type Followup, type FollowupPlan, type PlanCheck, type TrackOrchestrator, type WorkspaceState } from '@kestrel/agent-contract/core';
import { DEFAULT_RUN_INSTRUCTIONS, hasStepsToStart, layoutOf, orchestrates, orchestratorNews, nextCheck, runEvents, trackName, trackOf, type FollowupRow, type RunEvent, watchedOf } from '@kestrel/factories';
import { Runner } from '../background/runner.ts';
import type { Persistence } from '../persistence/types.ts';
import type { SessionRuntime } from '../runtime.ts';
import type { Workspace } from '../workspace.ts';
import type { FollowupRuns } from './runs.ts';
import type { FollowupsService } from './service.ts';

/** Long enough that steps finishing together are told together. */
const SETTLE_MS = 300;
const AGAIN_MS = 60_000;
const TITLE_MAX = 60;
/** How long a turn that was asked for may take to begin before nobody waits for it any more. */
const WAKE_MS = 60_000;
const WAKING_AGAIN_MS = 1_000;
/** How long a session on another computer may take to be seen at work here after it was asked to go on. */
const REACHES_MS = 20_000;

/** What an orchestrator was told, by the events' ids, and what is on its way to it. */
interface Told {
  told: string[];
  sending?: { id: string; events: string[]; text: string };
  /** When it was last told something. */
  at?: number;
}

export class RunOrchestrator {
  private readonly runner: Runner<void>;
  private readonly offs: (() => void)[];
  /** When the orchestrator's turn was first seen to be over with a session it was told of still idle. */
  private readonly endedAt = new Map<string, number>();

  constructor(private readonly db: Pick<Persistence, 'getSetting' | 'putSetting'>, private readonly workspace: Workspace, private readonly runtime: SessionRuntime, private readonly lists: FollowupsService, private readonly runs: FollowupRuns) {
    this.runner = new Runner<void>({ name: 'followup orchestrators', failure: 'could not wake the orchestrator of a followup', pass: () => this.pass(), registry: workspace.background });
    const soon = () => this.runner.later(SETTLE_MS);
    this.offs = [lists.onChange(soon), workspace.onChange(soon)];
    soon();
  }

  run(): Promise<void> {
    return this.runner.run();
  }

  async close(): Promise<void> {
    for (const off of this.offs) off();
    await this.runner.close();
  }

  /** The run a session orchestrates, and the one track it has when each track has its own; null when it orchestrates none. */
  async runOf(session: string): Promise<{ row: FollowupRow; track: string | null } | null> {
    const row = (await this.lists.view()).rows.find((r) => orchestrates(r, session));
    return row ? { row, track: trackOf(row, session) } : null;
  }

  private async pass(): Promise<void> {
    const rows = (await this.lists.view()).rows.filter((r) => r.plan?.state === 'ready' && r.plan.policy?.granted !== undefined && r.runSessionId && !r.followupArchived);
    for (const row of rows) {
      if (!(await this.runs.isHere(row.id, row.runSessionId!))) continue;
      try {
        await this.checkIn(row);
        const now = await this.runs.plans.row(row.id);
        await this.tellAll(now, runEvents(now.plan!, now, await this.runs.plans.facts(now)));
      } catch (error) {
        console.error('[kestrel] could not wake the orchestrator of a followup', row.id, error instanceof Error ? error.message : error);
        this.runner.later(AGAIN_MS, undefined, { retry: true });
      }
    }
  }

  /**
   * Keeps how its check-ins go (@kestrel/factories followup-run-checks.ts): a session whose turn ended with work open is the
   * orchestrator's first, and the user's once the orchestrator was told and its own turn ended with that session no further.
   */
  private async checkIn(row: FollowupRow): Promise<void> {
    const over = new Set<string>();
    for (const w of watchedOf(row.plan!, row, await this.runs.plans.facts(row))) {
      const left = w.idle && row.plan!.checks?.[w.id]?.state === 'asked' ? await this.chanceLeft(row, w.event, w.track, true) : null;
      if (left === null) { this.endedAt.delete(w.id); continue; }
      // What it asked of a session on another computer takes a moment to be seen at work here.
      const since = this.endedAt.get(w.id) ?? Date.now();
      this.endedAt.set(w.id, since);
      const wait = Math.max(left, this.isElsewhere(row.plan!, w.id) ? since + REACHES_MS - Date.now() : 0);
      if (wait > 0) this.runner.later(wait, undefined, { retry: true });
      else over.add(w.id);
    }
    // As the sessions are after its turn was seen to be over: one it sent on is at work by now.
    const facts = await this.runs.plans.facts(row);
    const next = (plan: FollowupPlan | null, list: Followup): FollowupPlan | null => {
      if (plan?.state !== 'ready') return plan;
      const was = plan.checks ?? {};
      const checks = Object.fromEntries(watchedOf(plan, list, facts).map((w) => [w.id, nextCheck(was[w.id], w, over.has(w.id))]));
      const said = (c: Record<string, PlanCheck>): string => JSON.stringify(Object.entries(c).sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, x]) => [id, x.n, x.left, x.state]));
      return said(was) === said(checks) ? plan : { ...plan, checks };
    };
    if (next(row.plan!, row) !== row.plan) await this.lists.plan(row.id, next);
  }

  /** Whether a session of the run is on another computer. */
  private isElsewhere(plan: FollowupPlan, id: string): boolean {
    const machine = plan.combines?.[id]?.machine ?? Object.values(plan.work).flat().find((w) => w.id === id)?.machine;
    return machine !== undefined && machine !== this.runtime.elsewhere?.here()?.id;
  }

  /** Whether a track's news goes to an orchestrator of its own, there or still to be started, rather than to the run's session. */
  private isLed(plan: FollowupPlan, state: WorkspaceState, track: string): boolean {
    const lead = plan.orchestrators?.[track];
    const isDeleted = lead?.state === 'started' && ![...state.sessions, ...state.archived.sessions].some((s) => s.id === lead.id);
    return plan.policy!.orchestrators === 'track' && plan.tracks[track] !== undefined && lead?.state !== 'refused' && !isDeleted;
  }

  /**
   * How long whoever orchestrates some finished work still has to bring it together itself, in milliseconds: 0 once its
   * chance is over (it was told, its turn ended, and it waits on no answer of the user's; or it can take no turn), null
   * while only a change can end it. Prose at the end of a turn holds nothing back.
   * `isCheckIn`: about a session it was to send on. A next step it closed its turn with is no reason to keep that from the user.
   */
  async chanceLeft(row: FollowupRow, event: string, track: string | null, isCheckIn = false): Promise<number | null> {
    const plan = row.plan!;
    const state = await this.workspace.state();
    const isLed = track !== null && this.isLed(plan, state, track);
    const own = isLed ? plan.orchestrators?.[track] : undefined;
    const facts = await this.runs.plans.facts(row);
    // A run whose session was archived or deleted holds back the steps it has left, and says so. Bringing it back for this would start them.
    if (!state.sessions.some((s) => s.id === row.runSessionId) && hasStepsToStart(plan, row, facts)) return null;
    // One not started yet is started by the run's session: with that put away, there is nobody to wait for.
    if (isLed && own?.state !== 'started') return state.sessions.some((s) => s.id === row.runSessionId) ? null : 0;
    const lead = own?.id ?? row.runSessionId!;
    if (!state.sessions.some((s) => s.id === lead)) return 0;
    if (this.runtime.isRunning(lead)) return null;
    const known = facts.sessionOf(lead);
    if (known?.has?.asks.some((a) => !isCheckIn || a.type !== 'next')) return null;
    // Such a session is not woken: it waits for the user to go on with it.
    if (known && ['failed', 'stopped', 'interrupted'].includes(known.status)) return 0;
    const was = await this.told(lead);
    if (was.sending || !was.told.includes(event)) return null;
    const rec = this.runtime.recordOf(lead);
    if (rec?.waking) return WAKING_AGAIN_MS;
    return rec?.wakeOwed ? Math.max(0, (was.at ?? 0) + WAKE_MS - Date.now()) : 0;
  }

  /** Each orchestrator what is its own: a track's to the one it has, everything else to the run's session. */
  private async tellAll(row: FollowupRow, events: readonly RunEvent[]): Promise<void> {
    const plan = row.plan!;
    const state = await this.workspace.state();
    const isOwn = (track: string): boolean => this.isLed(plan, state, track);
    const tracks = [...new Set(events.flatMap((e) => (e.track !== null && isOwn(e.track) ? [e.track] : [])))];
    // One already told keeps its own list of what it knows, also while nothing is true of its track.
    const known = Object.keys(plan.orchestrators ?? {}).filter((t) => isOwn(t) && !tracks.includes(t));
    for (const track of [...tracks, ...known]) await this.tellTrack(row, track, events.filter((e) => e.track === track));
    await this.tell(row, row.runSessionId!, events.filter((e) => e.track === null || !isOwn(e.track)), null);
  }

  /** A track's own orchestrator, started with the first there is to tell it. */
  private async tellTrack(row: FollowupRow, track: string, events: readonly RunEvent[]): Promise<void> {
    const lead = row.plan!.orchestrators?.[track];
    if (lead?.state === 'started') return this.tell(row, lead.id, events, track);
    if (!lead && !events.length) return;
    // Its parent was put away: nothing to wait for room for. It is started once that is back.
    if (!(await this.workspace.state()).sessions.some((s) => s.id === row.runSessionId)) return;
    const name = trackName(layoutOf(row.plan!, row, await this.runs.plans.facts(row)).tracks.find((t) => t.id === track)!);
    const id = lead?.id ?? randomUUID();
    if (!lead) await this.write(row.id, track, { id, at: Date.now(), state: 'starting' });
    // Kept before it is started, so that what it began with is known to have been told whatever stops in between.
    const was = await this.told(id);
    const sending = was.sending ?? { id: randomUUID(), events: events.map((e) => e.id), text: this.news(row, name, events) };
    if (!was.sending) await this.db.putSetting(this.key(id), JSON.stringify({ told: was.told, sending }));
    const isThere = async () => { const s = await this.workspace.state(); return [...s.sessions, ...s.archived.sessions].some((x) => x.id === id); };
    if (!(await isThere())) {
      if (await this.runtime.delegation.planRoom(row.runSessionId!, null)) return this.runner.later(AGAIN_MS, undefined, { retry: true });
      try {
        const { agent, model, effort, fast } = await this.runs.reviewer(row);
        await this.runtime.delegation.startPlanned(row.runSessionId!, {
          id, title: `Orchestrate ${name}`.slice(0, TITLE_MAX), brief: sending.text, project: null, machine: null, agent, picked: { model: model ?? '', ...(effort ? { effort } : {}), ...(fast ? { fast } : {}) },
          linked: async () => undefined,
          validate: async () => {
            const now = (await this.runs.plans.row(row.id)).plan;
            if (now?.policy?.orchestrators !== 'track' || now.orchestrators?.[track]?.id !== id) throw new Refused('The plan changed while this was being started.');
          },
        });
      } catch (error) {
        if (await isThere()) throw error;
        await this.db.putSetting(this.key(id), JSON.stringify({ told: [] }));
        await this.write(row.id, track, { id, at: Date.now(), state: 'refused', why: error instanceof Refused ? error.message : 'Something went wrong while it was being started.' });
        if (!(error instanceof Refused)) throw error;
        return this.runner.later(SETTLE_MS);
      }
    }
    await this.db.putSetting(this.key(id), JSON.stringify({ told: [...new Set([...was.told, ...sending.events])], at: Date.now() }));
    await this.write(row.id, track, { id, at: Date.now(), state: 'started' });
  }

  private async write(id: string, track: string, lead: TrackOrchestrator): Promise<void> {
    await this.lists.plan(id, (plan) => (plan ? { ...plan, orchestrators: { ...plan.orchestrators, [track]: lead } } : plan));
  }

  private news(row: FollowupRow, track: string | null, events: readonly RunEvent[]): string {
    return orchestratorNews(row, row.plan!.policy!, row.plan!.instructions?.text ?? DEFAULT_RUN_INSTRUCTIONS, track, events);
  }

  private key = (session: string): string => `followup.run.told.${session}`;

  private async told(session: string): Promise<Told> {
    return JSON.parse((await this.db.getSetting(this.key(session))) ?? '{"told":[]}') as Told;
  }

  /** Tells one orchestrator what it does not know yet. While it is at work nothing is sent: it is all told when its turn is over. */
  private async tell(row: FollowupRow, session: string, events: readonly RunEvent[], track: string | null): Promise<void> {
    // Archived, or on its way: what happened is still true when it is back.
    if (!(await this.workspace.state()).sessions.some((s) => s.id === session)) return;
    const was = await this.told(session);
    const now = new Set(events.map((e) => e.id));
    const still = was.told.filter((id) => now.has(id));
    if (was.sending) return this.send(session, { told: still, sending: was.sending });
    const fresh = events.filter((e) => !still.includes(e.id));
    if (!fresh.length) {
      if (still.length !== was.told.length) await this.db.putSetting(this.key(session), JSON.stringify({ ...was, told: still }));
      return;
    }
    if (this.runtime.isRunning(session)) return;
    const name = track === null ? null : trackName(layoutOf(row.plan!, row, await this.runs.plans.facts(row)).tracks.find((t) => t.id === track)!);
    const text = this.news(row, name, fresh);
    const next: Told = { told: still, sending: { id: randomUUID(), events: fresh.map((e) => e.id), text } };
    await this.db.putSetting(this.key(session), JSON.stringify(next));
    await this.send(session, next);
  }

  private async send(session: string, { told, sending }: Told): Promise<void> {
    const taken = await this.runtime.keepReport(session, { text: sending!.text, receipt: `followup-run-${sending!.id}`, as: 'wake', archived: 'drop' });
    if (!taken) return;
    await this.db.putSetting(this.key(session), JSON.stringify({ told: [...new Set([...told, ...sending!.events])], at: Date.now() }));
    await this.runtime.delegation.wakeIfIdle(session);
  }
}
