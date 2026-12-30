// The plan of a followup's run on the computer that runs the list (docs/designs/kestrel.md, "The plan of a followup's
// run"): an agent reviews the list and proposes it (`followup_plan`), the user changes and confirms it, and only then does
// Kestrel start the work (plan-engine.ts). The session that reviews is the run's own: every session of the plan is its
// child, so the delegation limits, reports and permissions are those of any delegated work.
//
// What a review came to is read from its session, never from a timer: when its turn is over and no plan was accepted, the
// review failed and says why. Every write goes through `FollowupsService.plan`, on the plan as the book has it then.
import { randomUUID } from 'node:crypto';
import { EMPTY_PLAN, Refused, RUN_AUTHORITIES, statusOf, type Followup, type FollowupPlan, type RunInstructions, type SessionView } from '@kestrel/agent-contract/core';
import type { ToolResult } from '@kestrel/agent-contract';
import { asPlanAsk, changeRun, DEFAULT_POLICY, isRunning, itemsToPlan, planFromProposal, planSessionOf, keptSettings, policyFromReview, proposedPolicy, settingsOf, reviewContext, runInstructions, dayOf, type FollowupRow, type PlanAsk, type PlanFacts, type PlanSession, type PlanSessionOf, type RunChange, type RunState } from '@kestrel/factories';
import { usualRunInstructions, usualRunSettings } from './run-instructions.ts';
import { Runner } from '../background/runner.ts';
import type { SessionRuntime } from '../runtime.ts';
import type { Workspace } from '../workspace.ts';
import { outlineFits } from '../shared/account-followups.ts';
import { checkComputers, checkPlaces, checkSettings, checkWords, planComputers, planWorld, settingsHere } from './plan-places.ts';
import type { FollowupRuns } from './runs.ts';
import type { FollowupsService } from './service.ts';

export const NOTHING_TO_RUN = 'There are no unchecked, unassigned items.';
export const PLAN_NOT_ASKED = 'followup_plan is only for a session Kestrel started to review a followup’s list.';
export const PLAN_WITH_USER = 'The user has the plan now and changes it on its page. Do not send another. Kestrel starts the work once they confirm it.';
export const PLAN_CANCELLED = 'The user cancelled this review. Do nothing more for it and end your turn.';
export const PLAN_STARTS_ITS_OWN = 'Kestrel starts the work of this plan itself, once the user confirms it. Do not delegate or spawn it. When the user wants something changed or tried again, they do it on the plan’s page. Once the plan is confirmed, work that is not on it can be delegated.';
export const REVIEW_NO_PLAN = 'The agent finished without proposing a plan. Open its session to see what it said.';
export const REVIEW_DID_NOT_START = 'The review did not start. Try again.';

export const LIST_IS_FULL = 'This list is as long as a followup can be. Finish or remove some items first.';

const SETTLE_MS = 100;

/** Whether these words name a key whole: `n1` is not in `n10`. */
function namesKey(words: string | undefined, key: string): boolean {
  return words !== undefined && words.split(/[^\w-]+/).includes(key);
}

/**
 * Why the orchestrator of a planned run may not delegate these tasks; null when it may. Until the plan is confirmed it
 * starts nothing, and an open item, named by its key or its words, is the plan's to start. Other work is an ordinary
 * child: refused too, it would be started with `spawn`, which has no parent and reports to nobody.
 */
export function planHolds(row: Pick<FollowupRow, 'plan' | 'items'>, tasks: readonly { title?: string; brief?: string }[]): string | null {
  if (row.plan?.state !== 'ready' || !isRunning(row.plan)) return PLAN_STARTS_ITS_OWN;
  const open = row.items.filter((item) => !item.checked);
  const isItem = ({ title, brief }: { title?: string; brief?: string }): boolean =>
    open.some((item) => [title, brief].some((words) => (item.key !== undefined && namesKey(words, item.key)) || words?.trim() === item.text.trim()));
  return tasks.some(isItem) ? PLAN_STARTS_ITS_OWN : null;
}

/** Every session of the account as a plan reads it, archived ones too. */
export async function planSessions(workspace: Pick<Workspace, 'view'>): Promise<PlanSessionOf> {
  const view = await workspace.view();
  const seen = (sessions: readonly SessionView[], archived: boolean): [string, PlanSession][] => sessions.map((s) => [s.id, planSessionOf(s, archived)]);
  const known = new Map([...seen(view.archived.sessions, true), ...seen(view.sessions, false)]);
  return (id) => known.get(id) ?? null;
}

export class FollowupPlans {
  private readonly runner: Runner<void>;
  private readonly offs: (() => void)[];
  /** Followups whose review is being started or asked again right now: their session says nothing of it yet. */
  private readonly asking = new Set<string>();

  constructor(private readonly workspace: Workspace, private readonly runtime: SessionRuntime, private readonly lists: FollowupsService, private readonly runs: FollowupRuns) {
    this.runner = new Runner<void>({ name: 'followup reviews', failure: 'could not look at the review of a followup', pass: () => this.pass(), registry: workspace.background });
    this.offs = [lists.onChange(() => this.kick()), workspace.onChange(() => this.kick())];
    this.kick();
  }

  kick(): void {
    this.runner.later(SETTLE_MS);
  }

  async close(): Promise<void> {
    for (const off of this.offs) off();
    await this.runner.close();
  }

  async row(id: string): Promise<FollowupRow> {
    const row = (await this.lists.view()).rows.find((r) => r.id === id);
    if (!row || row.followupArchived) throw new Refused('Restore this followup before running it.');
    return row;
  }

  async facts(row: Pick<FollowupRow, 'projectId'>): Promise<PlanFacts> {
    return { sessionOf: await planSessions(this.workspace), now: Date.now(), project: row.projectId };
  }

  /** What the reviewing agent is told. Refused when the list has nothing to plan. */
  async brief(row: FollowupRow, instructions: RunInstructions): Promise<string> {
    const { sessionOf } = await this.facts(row);
    if (!itemsToPlan(row, sessionOf).length) throw new Refused(NOTHING_TO_RUN);
    return reviewContext(row, (await planWorld(this.runtime, this.workspace, row)).places, sessionOf, dayOf(Date.now()), instructions);
  }

  /** Runs `work` with the review marked as being asked, so nothing reads its session's earlier end as this review's. */
  async whileAsking<T>(id: string, work: () => Promise<T>): Promise<T> {
    this.asking.add(id);
    try {
      return await work();
    } finally {
      this.asking.delete(id);
      this.kick();
    }
  }

  /** `followup_plan`: the plan the reviewing session hands in. */
  async propose(sessionId: string, raw: Record<string, unknown>): Promise<ToolResult> {
    try {
      const row = (await this.lists.view()).rows.find((r) => r.plan && r.runSessionId === sessionId && !r.followupArchived);
      if (!row) throw new Refused(PLAN_NOT_ASKED);
      const wanted = (current: FollowupPlan | null): void => {
        // One that failed (its session was interrupted, say) and hands its plan in after all is still wanted.
        if (current?.state === 'cancelled') throw new Refused(PLAN_CANCELLED);
        if (!current || current.state === 'ready') throw new Refused(PLAN_WITH_USER);
      };
      wanted(row.plan ?? null);
      const [world, facts, chosen, usual] = await Promise.all([planWorld(this.runtime, this.workspace, row), this.facts(row), this.runs.chosenFor(sessionId), usualRunSettings(this.workspace.settings)]);
      const made = (followup: Followup): FollowupPlan => planFromProposal(raw, followup, world.places, { ...facts, mint: randomUUID });
      // Asked before the write, which waits for nothing: the other computers are asked what they take now.
      const computers = row.plan?.computers ?? (chosen === undefined ? await planComputers(this.runtime, world, made(row)) : [chosen ?? world.me?.id ?? []].flat());
      const plan = await this.lists.plan(row.id, (current, followup) => {
        wanted(current);
        const next = made(followup);
        checkPlaces(next, world);
        // What the user asked of the run is read from the plan as it was started, never from what the agent hands in.
        return { ...next, ...(current?.instructions ? { instructions: current.instructions } : {}), policy: current?.instructions ? proposedPolicy(policyFromReview(raw.policy, current.instructions), current.policy?.configured ? settingsOf(current.policy) : usual) : DEFAULT_POLICY, ...(computers?.length ? { computers } : {}) };
      });
      const boxes = Object.keys(plan!.boxes).length;
      const notes = plan!.policy?.notes?.length ? ` About the run: ${plan!.policy.notes.join(' ')}` : '';
      return { text: `The plan is saved: ${boxes} ${boxes === 1 ? 'step' : 'steps'} in ${Object.keys(plan!.tracks).length} ${Object.keys(plan!.tracks).length === 1 ? 'track' : 'tracks'}. The user looks at it now. Nothing starts until they confirm it.${notes} Say in two or three sentences how you grouped the work, then end your turn.` };
    } catch (error) {
      if (error instanceof Refused) return { isError: true, text: error.message };
      throw error;
    }
  }

  /**
   * One thing asked of a plan by the user. `mayStart`: throws when the device that asks may start nothing here. `guard`:
   * throws when the plan, as the write finds it, may not be changed like this.
   */
  async ask(id: string, raw: unknown, mayStart: () => Promise<unknown> = async () => undefined, guard: (plan: FollowupPlan) => void = () => undefined): Promise<void> {
    const given: PlanAsk = asPlanAsk(raw);
    if (given.do === 'hold') return this.lists.holdByHand(id, given.item, given.attempt);
    if (given.do === 'release') return this.lists.releaseByHand(id, given.item, given.attempt);
    const row = await this.row(id);
    if (!row.plan || !row.runSessionId) throw new Refused('This followup has no plan yet. Run the list first.');
    switch (given.do) {
      case 'cancel': return this.cancel(row);
      case 'review':
        await mayStart();
        return this.reviewAgain(row, given.instructions);
      case 'resume':
        await mayStart();
        return this.runs.revive(row);
      case 'combine':
        await mayStart();
        if (given.items && !given.items.length) throw new Refused('Choose at least one item.');
        await this.runs.revive(row);
        await this.runs.combiner.combine(id, { project: given.project, track: given.track ?? null, ...(given.items ? { items: given.items } : {}) }, 'user');
        return;
      case 'start': case 'retry': case 'troubleshoot':
        await mayStart();
        break;
      case 'restore':
        // Put back as it was, it may start at once, as it would have.
        if (given.pick === 'go') await mayStart();
        break;
      case 'policy':
        // Another device may take authority back at any time, and give it only where it may start work.
        if (RUN_AUTHORITIES.some((a) => given.set[a])) await mayStart();
        break;
      case 'add': case 'add-track':
        if (given.start) await mayStart();
        break;
      default:
    }
    const change = await this.changeOf(row, given, guard);
    const asked = given;
    if (asked.do === 'start' || asked.do === 'retry' || asked.do === 'troubleshoot' || ((asked.do === 'add' || asked.do === 'add-track') && asked.start)) {
      // What cannot be confirmed is refused before anything is touched; its session is there before anything is confirmed.
      change(row.plan, row);
      await this.runs.revive(row);
    }
    await this.lists.run(id, change);
  }

  /** Whether a change could be made now, with nothing written: throws why not. */
  async check(id: string, asked: RunChange): Promise<void> {
    const row = await this.row(id);
    (await this.changeOf(row, asked))(row.plan ?? null, row);
  }

  /** The write of a change, everything it names looked up beforehand. */
  private async changeOf(row: FollowupRow, given: RunChange, guard: (plan: FollowupPlan) => void = () => undefined): Promise<(plan: FollowupPlan | null, list: Followup) => RunState> {
    checkWords(given);
    const adds = given.do === 'add' || given.do === 'add-track';
    const needsWorld = given.do === 'box' || given.do === 'computers' || given.do === 'start' || (adds && (given.start || given.project != null));
    const [world, facts] = await Promise.all([needsWorld ? planWorld(this.runtime, this.workspace, row) : null, this.facts(row)]);
    const asked: RunChange = given.do === 'box' ? { ...given, set: settingsHere(given.set, world!.projects) }
      : adds && given.project != null ? { ...given, project: settingsHere({ project: given.project }, world!.projects).project! } : given;
    return (plan, list) => {
      if (!plan) throw new Refused('This followup has no plan yet. Run the list first.');
      guard(plan);
      if (asked.do === 'box') checkSettings(asked.set, plan.boxes[asked.box], world!);
      if ((asked.do === 'add' || asked.do === 'add-track') && asked.project != null) checkSettings({ project: asked.project }, undefined, world!);
      if (asked.do === 'computers') checkComputers(asked.computers, plan.computers, world!);
      const next = changeRun(plan, list, asked, { ...facts, mint: randomUUID, ...(world ? { canTake: world.canTake } : {}) });
      // Too large for one record, the list would leave the account's other computers.
      if (next.list.items.length > list.items.length && outlineFits(row.id, list) && !outlineFits(row.id, next.list)) throw new Refused(LIST_IS_FULL);
      return next;
    };
  }

  private async cancel(row: FollowupRow): Promise<void> {
    await this.lists.plan(row.id, (plan) => {
      if (plan?.state !== 'reviewing') throw new Refused('The review is over already.');
      return { ...plan, state: 'cancelled', at: Date.now() };
    });
    await this.runtime.stop(row.runSessionId!);
  }

  private async reviewAgain(row: FollowupRow, own: string | null | undefined): Promise<void> {
    if (row.plan!.state === 'reviewing') return;
    if (isRunning(row.plan!)) throw new Refused('Work of this plan has started, so it is not reviewed again. Change the plan instead.');
    await this.whileAsking(row.id, async () => {
      const before = row.plan!.instructions;
      // What was written for this run stays with it; a default is read again, since nothing was confirmed by it yet.
      const instructions = runInstructions(own === undefined ? (before?.from === 'run' ? before.text : null) : own, await usualRunInstructions(this.workspace.settings));
      const brief = await this.brief(row, instructions);
      await this.lists.plan(row.id, (plan) => {
        if (plan && isRunning(plan)) throw new Refused('Work of this plan has started, so it is not reviewed again. Change the plan instead.');
        return { ...EMPTY_PLAN, at: Date.now(), instructions, ...keptSettings(plan), ...(plan?.computers ? { computers: plan.computers } : {}) };
      });
      await this.runs.reviewIn(row, brief).catch(async (error: unknown) => {
        await this.failed(row.id, error instanceof Refused ? error.message : REVIEW_DID_NOT_START);
        throw error;
      });
    });
  }

  private failed(id: string, why: string): Promise<unknown> {
    return this.lists.plan(id, (plan) => (plan?.state === 'reviewing' ? { ...plan, state: 'failed', at: Date.now(), why } : plan));
  }

  /** Reviews whose session's turn is over with no plan accepted: failed, with what the session says of itself. */
  private async pass(): Promise<void> {
    const waiting = (await this.lists.view()).rows.filter((r) => r.plan?.state === 'reviewing' && r.runSessionId && !r.followupArchived);
    if (!waiting.length) return;
    const state = await this.workspace.state();
    for (const row of waiting) {
      if (this.asking.has(row.id) || this.runs.isStarting(row.id)) continue;
      const session = state.sessions.find((s) => s.id === row.runSessionId);
      if (!session) {
        if (state.archived.sessions.some((s) => s.id === row.runSessionId)) await this.failed(row.id, 'The session that reviewed this list was archived.');
        // Another computer runs the list, or it was starting here when Kestrel stopped.
        else if (await this.runs.isHere(row.id, row.runSessionId!)) await this.failed(row.id, REVIEW_DID_NOT_START);
        continue;
      }
      const status = statusOf(session);
      if (status === 'working' || status === 'needs-you' || this.runtime.isRunning(session.id)) continue;
      const why = status === 'failed' ? session.note : status === 'stopped' ? 'The review was stopped.' : status === 'interrupted' ? 'Kestrel restarted during the review.' : REVIEW_NO_PLAN;
      await this.failed(row.id, why);
    }
  }
}
