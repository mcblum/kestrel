// What the orchestrator of a followup's run is woken for (docs/designs/kestrel.md, "The orchestrator of a run"): worked
// out from the plan, the list and the sessions as they are now, never from what changed, so a stop of Kestrel loses none.
// Each has an id that stands for as long as it is true: whoever tells of them remembers the ids told (server
// followups/orchestrator.ts), and one that stops being true and comes back is told again. Progress is none of them. Pure.
import type { Followup, FollowupPlan, PlanWork } from '@kestrel/agent-contract/core';
import { CHECK_INS_MAX, type Watched } from './followup-run-checks.ts';
import { combineStand, cutText, isCombineIdle } from './followup-run-combine.ts';
import { boxesOf, heldBy, layoutOf, trackName, workNote, workStand, type LaidBox, type LaidItem, type LaidTrack, type PlanFacts, type PlanLayout } from './followup-plan.ts';

export type RunEventKind = 'step-done' | 'step-open' | 'step-stopped' | 'work-complete' | 'combine-started' | 'combine-offered' | 'combine-stopped' | 'combine-blocked' | 'run-complete';

export interface RunEvent {
  id: string;
  kind: RunEventKind;
  /** The track it is about, by id; null for the whole run. */
  track: string | null;
  /** What is told of it. The words in it are the list's and the workers' own: data. */
  facts: Record<string, unknown>;
}

/** The session or request that did an item last. */
export const doneBy = (box: Pick<LaidBox, 'work'>, key: string): PlanWork | undefined => heldBy(box.work, key);

/** Whether nothing works on a box any more: a session that checked its last item may still be committing. */
export const isQuiet = (box: Pick<LaidBox, 'work'>, facts: PlanFacts): boolean =>
  box.work.every((w) => w.over || !['working', 'needs'].includes(workStand(w, facts)));

const confirmed = (box: LaidBox): LaidItem[] => box.items.filter((i) => i.pick === 'go' || (i.checked && i.pick !== 'off') || heldBy(box.work, i.key) !== undefined);

/** Whether all the confirmed work of some boxes is done and nothing works on it any more. */
export function isComplete(boxes: readonly LaidBox[], facts: PlanFacts): boolean {
  const mine = boxes.filter((b) => confirmed(b).length > 0);
  return mine.length > 0 && mine.every((b) => confirmed(b).every((i) => i.checked) && isQuiet(b, facts));
}

const itemFacts = (items: readonly LaidItem[]): object[] => items.map((i) => ({ key: i.key, text: cutText(i.text) }));

function sessionFacts(work: PlanWork | undefined, facts: PlanFacts): object {
  const has = work?.kind === 'session' ? facts.sessionOf(work.id)?.has : null;
  return { ...(work?.kind === 'session' ? { session: work.id } : {}), ...(has?.branch ? { branch: has.branch } : {}), ...(has?.reply ? { said: has.reply.text } : {}) };
}

function stepEvents(plan: FollowupPlan, track: LaidTrack, box: LaidBox, facts: PlanFacts): RunEvent[] {
  const at = { track: track.id };
  const where = { track: trackName(track), step: box.name };
  const last = [...box.work].reverse().find((w) => !w.over);
  if (box.items.every((i) => i.checked)) {
    if (!confirmed(box).length || !isQuiet(box, facts)) return [];
    return [{ ...at, id: `done:${box.id}`, kind: 'step-done', facts: { ...where, items: itemFacts(box.items), ...sessionFacts(last, facts) } }];
  }
  if (!box.open) return [];
  const stand = workStand(box.open, facts);
  if (stand !== 'idle' && stand !== 'stopped') return [];
  const left = box.items.filter((i) => !i.checked && box.open!.items.includes(i.key));
  return [{
    ...at, id: `${stand === 'idle' ? 'open' : 'stopped'}:${box.open.id}`, kind: stand === 'idle' ? 'step-open' : 'step-stopped',
    facts: { ...where, open: itemFacts(left), ...(stand === 'idle' ? limitOf(plan, box.open.id) : {}), ...(workNote(box.open, facts) ? { why: workNote(box.open, facts) } : {}), ...sessionFacts(box.open, facts) },
  }];
}

/** The parts of a run whose work goes into one pull request: a repository's, across the run or within each track. */
export interface WorkScope {
  project: string;
  track: string | null;
  boxes: LaidBox[];
}

export function scopesOf(layout: PlanLayout, combine: 'repository' | 'track'): WorkScope[] {
  const out = new Map<string, WorkScope>();
  for (const track of layout.tracks) for (const box of track.boxes) {
    if (box.by !== 'session' || !box.project) continue;
    const at = combine === 'track' ? track.id : null;
    const id = JSON.stringify([box.project, at]);
    out.set(id, { project: box.project, track: at, boxes: [...(out.get(id)?.boxes ?? []), box] });
  }
  return [...out.values()];
}

/** The id of what is told once a scope's confirmed work is all done. */
export const completeEvent = (project: string, track: string | null): string => `complete:${project}:${track ?? ''}`;

/** The sessions of a run with work open, for the orchestrator to check in on when their turn ends short of it. */
export function watchedOf(plan: FollowupPlan, list: Followup, facts: PlanFacts): Watched[] {
  const steps = boxesOf(layoutOf(plan, list, facts)).flatMap((box): Watched[] => {
    const { open } = box;
    if (open?.kind !== 'session' || open.state !== 'started') return [];
    return [{ id: open.id, track: box.track, event: `open:${open.id}`, left: box.items.filter((i) => !i.checked && open.items.includes(i.key)).length, idle: workStand(open, facts) === 'idle' }];
  });
  const combines = Object.values(plan.combines ?? {}).filter((c) => c.state === 'combining' && ['combining', 'stopped'].includes(combineStand(c, facts).stand))
    .map((c): Watched => ({ id: c.id, track: c.track, event: `combine-stopped:${c.id}`, left: 1, idle: isCombineIdle(c, facts) }));
  return [...steps, ...combines];
}

/** Said with an ended turn once the orchestrator may not send the session on any more by itself. */
const limitOf = (plan: FollowupPlan, id: string): object => {
  const check = plan.checks?.[id];
  return check?.state === 'over' && check.n >= CHECK_INS_MAX ? { askedOn: check.n, limit: true } : {};
};

/** What became of bringing work together. */
function combineEvents(plan: FollowupPlan, facts: PlanFacts): RunEvent[] {
  return Object.values(plan.combines ?? {}).sort((a, b) => a.at - b.at).flatMap((c): RunEvent[] => {
    const about = { project: c.project, session: c.id };
    // True for good, so it is told once.
    const begun: RunEvent[] = c.by === 'kestrel' && c.parts.length ? [{ id: `combine-started:${c.id}`, kind: 'combine-started', track: c.track, facts: about }] : [];
    if (c.state === 'offered') return [...begun, { id: `combine-offered:${c.id}`, kind: 'combine-offered', track: c.track, facts: { ...about, by: c.opened ? 'Kestrel opened it, as the user allowed' : 'a card waits for the user', left: c.left } }];
    const { stand } = combineStand(c, facts);
    if (stand === 'blocked') return [...begun, { id: `combine-blocked:${c.id}`, kind: 'combine-blocked', track: c.track, facts: { ...about, ...(c.why ? { why: c.why } : {}), ...(c.blocked ? { blocked: c.blocked } : {}) } }];
    return stand === 'stopped' ? [...begun, { id: `combine-stopped:${c.id}`, kind: 'combine-stopped', track: c.track, facts: { ...about, ...limitOf(plan, c.id), ...(facts.sessionOf(c.id)?.has?.reply ? { said: facts.sessionOf(c.id)!.has!.reply!.text } : {}) } }] : begun;
  });
}

/** Everything the orchestrator should know of now, in the order the plan is read. */
export function runEvents(plan: FollowupPlan, list: Followup, facts: PlanFacts): RunEvent[] {
  if (plan.state !== 'ready') return [];
  const layout = layoutOf(plan, list, facts);
  const steps = layout.tracks.flatMap((track) => track.boxes.flatMap((box) => stepEvents(plan, track, box, facts)));
  const scopes = scopesOf(layout, plan.policy?.combine ?? 'repository').filter((s) => isComplete(s.boxes, facts)).map(({ project, track, boxes }): RunEvent => ({
    id: completeEvent(project, track), kind: 'work-complete', track,
    facts: { project, ...(track ? { track: trackName(layout.tracks.find((t) => t.id === track)!) } : {}), steps: boxes.filter((b) => b.items.every((i) => i.checked)).map((b) => b.name) },
  }));
  const all = boxesOf(layout);
  const run: RunEvent[] = isComplete(all, facts) ? [{ id: 'run', kind: 'run-complete', track: null, facts: { steps: all.filter((b) => b.items.every((i) => i.checked)).length } }] : [];
  return [...steps, ...scopes, ...combineEvents(plan, facts), ...run];
}
