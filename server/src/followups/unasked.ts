// Brings a run's finished work together when its orchestrator did not (docs/designs/kestrel.md, "Finished work,
// combined"): that must not depend on an agent remembering. One background pass on the computer that runs the list asks,
// for the work @kestrel/factories `unaskedWork` finds, whether whoever orchestrates it had its chance
// (orchestrator.ts `chanceLeft`), and then combines it through the same `combine` with the same policy.
//
// - Only work that was never in a combination, looked at again in the write itself: never twice, and never a loop.
// - What cannot be started is written down as blocked, with why, so that the run says it needs the user.
import { randomUUID } from 'node:crypto';
import { Refused, type PlanCombine } from '@kestrel/agent-contract/core';
import { isSameWork, unaskedWork, type FollowupRow, type UnaskedWork } from '@kestrel/factories';
import { Runner } from '../background/runner.ts';
import type { Workspace } from '../workspace.ts';
import { WorkChanged } from './combiner.ts';
import type { FollowupRuns } from './runs.ts';
import type { FollowupsService } from './service.ts';

const SETTLE_MS = 400;
const AGAIN_MS = 60_000;
/** While someone else settles what goes into a combination of the same project; one that is refused changes nothing that would say so. */
const SETTLING_AGAIN_MS = 2_000;

export class UnaskedCombiner {
  private readonly runner: Runner<void>;
  private readonly offs: (() => void)[];

  constructor(private readonly workspace: Workspace, private readonly lists: FollowupsService, private readonly runs: FollowupRuns) {
    this.runner = new Runner<void>({ name: 'followup work nobody combined', failure: 'could not look for finished work of a followup', pass: () => this.pass(), registry: workspace.background });
    const soon = () => this.runner.later(SETTLE_MS);
    this.offs = [lists.onChange(soon), workspace.onChange(soon)];
    soon();
  }

  async close(): Promise<void> {
    for (const off of this.offs) off();
    await this.runner.close();
  }

  private async pass(): Promise<void> {
    const rows = (await this.lists.view()).rows.filter((r) => r.plan?.policy?.granted !== undefined && r.runSessionId && !r.followupArchived);
    for (const row of rows) {
      if (!(await this.runs.isHere(row.id, row.runSessionId!))) continue;
      try {
        for (const work of unaskedWork(row.plan!, row, await this.runs.plans.facts(row))) await this.look(row.id, work);
      } catch (error) {
        console.error('[kestrel] could not bring the finished work of a followup together', row.id, error instanceof Error ? error.message : error);
        this.runner.later(AGAIN_MS, undefined, { retry: true });
      }
    }
  }

  private async look(id: string, work: UnaskedWork): Promise<void> {
    // An earlier one of this pass may have taken a while.
    const row = await this.runs.plans.row(id);
    const left = await this.runs.orchestrator.chanceLeft(row, work.event, work.scope.track);
    if (left === null) return;
    if (left > 0) return this.runner.later(left, undefined, { retry: true });
    if (this.runs.combiner.isSettling(id, work.scope.project)) return this.runner.later(SETTLING_AGAIN_MS, undefined, { retry: true });
    try {
      await this.runs.combiner.combineUnasked(id, work, () => this.isOver(id, work));
    } catch (error) {
      if (error instanceof WorkChanged) return this.runner.later(SETTLE_MS);
      if (!(error instanceof Refused)) console.error('[kestrel] could not bring the finished work of a followup together', id, error instanceof Error ? error.message : error);
      await this.blocked(row, work, error instanceof Refused ? error.message : 'Something went wrong while it was being brought together.');
    }
  }

  /** Whether its orchestrator's chance is over as things are now: it may have been asked something since, or asks the user. */
  private async isOver(id: string, { event, scope }: UnaskedWork): Promise<boolean> {
    return (await this.runs.orchestrator.chanceLeft(await this.runs.plans.row(id), event, scope.track)) === 0;
  }

  /** Says what was in the way, unless what became of the work is on the plan already, or it is not the same work any more. */
  private async blocked(row: FollowupRow, work: UnaskedWork, why: string): Promise<void> {
    const { scope, sessions } = work;
    if (!(await this.isOver(row.id, work))) return this.runner.later(SETTLE_MS);
    let isSaid = true;
    const facts = await this.runs.plans.facts(row);
    const made: PlanCombine = { id: randomUUID(), project: scope.project, track: scope.track, by: 'kestrel', at: Date.now(), state: 'blocked', why, parts: [], left: [], blocked: sessions.map((s) => ({ ...s, why })) };
    await this.lists.plan(row.id, (plan, list) => {
      const now = plan ? unaskedWork(plan, list, facts) : [];
      const isStill = now.some((w) => isSameWork(w, work));
      isSaid = isStill || !now.some((w) => w.scope.project === scope.project && w.scope.track === scope.track);
      return isStill ? { ...plan!, combines: { ...plan!.combines, [made.id]: made } } : plan;
    });
    if (!isSaid) this.runner.later(SETTLE_MS);
  }
}
