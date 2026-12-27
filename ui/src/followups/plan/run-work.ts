// Where a run's finished work is, in words: its groups under "Merge requests" on the run's page, and what became of each
// item. Everything is read from `needsOf` (@kestrel/factories followup-run-work.ts); nothing of it is worked out again. Pure.
import { requestLabel, type CombineAside, type FollowupPlan, type HostTerms } from '@kestrel/agent-contract/core';
import { boxesOf, inScope, type ItemWork, type LaidBox, type LaidItem, type PlanLayout, type RequestStage, type RunNeed, type RunNeeds, type RunWork, type SessionRequest } from '@kestrel/factories';

const count = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;

/** One line of the section: a combination or a request, or what is finished and in neither. */
export interface WorkGroup {
  id: string;
  work: RunWork;
  /** What can be brought together now: the work itself, or beside work that is blocked, everything finished of its scope. */
  loose: RunWork | null;
  /** The need it stands for, shown here and nowhere else. */
  need: Extract<RunNeed, { kind: 'combine' | 'request' }> | null;
  /** Its number among several of one project and track; null when it is the only one. */
  part: number | null;
}

const scopeOf = (w: Pick<RunWork, 'project' | 'track'>): string => JSON.stringify([w.project, w.track]);
const holderOf = (w: RunWork): string | null => w.combine ?? (w.request ? w.sessions[0] ?? null : null);

const needOf = (work: RunWork, needs: readonly RunNeed[]): WorkGroup['need'] => {
  const holder = holderOf(work);
  if (holder === null) return null;
  return needs.find((n): n is NonNullable<WorkGroup['need']> => (n.kind === 'combine' ? n.combine === holder
    : n.kind === 'request' && n.session === holder && n.request.workflow === (work.request?.workflow ?? null) && n.request.number === (work.request?.number ?? null))) ?? null;
};

/** The groups in the order they came about. Work that is blocked and the finished work of its scope are one: what can still go in is chosen there. */
export function workGroups({ work, needs }: Pick<RunNeeds, 'work' | 'needs'>): WorkGroup[] {
  const isBlocked = (w: RunWork): boolean => w.stage === 'blocked' || w.stage === 'stopped';
  const looseOf = (w: RunWork): RunWork | null => work.find((l) => l.stage === 'loose' && scopeOf(l) === scopeOf(w)) ?? null;
  const lastBlocked = (l: RunWork): RunWork | undefined => work.findLast((w) => isBlocked(w) && scopeOf(w) === scopeOf(l));
  const shown = work.filter((w) => w.stage !== 'loose' || !lastBlocked(w));
  return shown.map((w): WorkGroup => {
    const same = shown.filter((o) => scopeOf(o) === scopeOf(w));
    return {
      id: holderOf(w) ? `${holderOf(w)}/${w.request?.workflow ?? w.request?.number ?? ''}` : `loose/${scopeOf(w)}`, work: w, need: needOf(w, needs), part: same.length > 1 ? same.indexOf(w) + 1 : null,
      loose: w.stage === 'loose' ? w : isBlocked(w) && lastBlocked(w) === w ? looseOf(w) : null,
    };
  });
}

/** Whether a need is shown with the finished work, not above it. */
export const isWorkNeed = (need: RunNeed, groups: readonly WorkGroup[]): boolean => groups.some((g) => g.need === need);

export const requestName = (request: Pick<SessionRequest, 'number'>, terms: HostTerms): string => (request.number === null ? terms.longTitle : requestLabel(terms, request.number));

/** A request with where it stands, as a link to it says it. */
export function requestState(request: SessionRequest, terms: HostTerms): string {
  const name = requestName(request, terms);
  const says: Record<RequestStage, string> = {
    start: `${terms.short} workflow ready`, input: `${terms.short} workflow needs you`, failed: `${terms.short} workflow stopped`, working: `${terms.short} workflow running`,
    open: `${name} · open`, draft: `${name} · draft`, merged: `${name} · merged`, closed: `${name} · closed`,
  };
  return says[request.stage];
}

/** The head of a group. */
export function groupHead({ work, loose }: WorkGroup, terms: HostTerms): string {
  const name = work.request ? requestName(work.request, terms) : terms.longTitle;
  switch (work.stage) {
    case 'loose': return `${count(work.sessions.length, 'session')} ready to combine`;
    case 'starting': case 'combining': return `Combining ${count(work.sessions.length, 'session')}`;
    case 'stopped': return 'Combining stopped';
    case 'blocked': return work.blocked?.length ? `${count(work.blocked.length, 'session')} ${work.blocked.length === 1 ? 'is' : 'are'} in the way` : loose ? 'Could not be combined' : 'Combining is blocked';
    case 'start': return `Ready to start the ${terms.short} workflow`;
    case 'input': return `The ${terms.short} workflow needs you`;
    case 'failed': return `The ${terms.short} workflow stopped`;
    case 'working': return `${terms.short} workflow running`;
    case 'open': return `${name} is open`;
    case 'draft': return `${name} is a draft`;
    case 'merged': return `${name} merged`;
    case 'closed': return `${name} was closed`;
  }
}

/** Steps of a scope with confirmed work that is not done: what a combination of everything waits for. */
export function unfinishedOf(layout: PlanLayout, work: Pick<RunWork, 'project' | 'track'>): { box: LaidBox; items: LaidItem[] }[] {
  return boxesOf(layout).filter((b) => inScope(b, work)).flatMap((box) => {
    const items = box.items.filter((i) => !i.checked && i.pick === 'go');
    return items.length ? [{ box, items }] : [];
  });
}

/** The line under a group's head. `waits`: what its scope still has open; `isLed`: it is brought together without being asked for. */
export function groupFacts({ work }: WorkGroup, waits: readonly { box: Pick<LaidBox, 'name'> }[], isLed: boolean, terms: HostTerms): string {
  const included = `${count(work.sessions.length, 'session')} included`;
  switch (work.stage) {
    case 'loose': {
      if (work.complete || !waits.length) return isLed ? `All of its work is done. It is combined next.` : `All of its work is done, and it is in no ${terms.long} yet.`;
      const on = waits.length === 1 ? `Waiting for “${waits[0]!.box.name}”.` : `Waiting for ${waits.length} steps to finish.`;
      return isLed ? `${on} The changes are combined when all of it is done.` : on;
    }
    case 'starting': case 'combining': return `The branches are merged and checked. No ${terms.long} is open yet.`;
    case 'stopped': return 'Its session ended its turn without a finished branch.';
    case 'blocked': return work.why ?? 'Nothing was combined. Settle this, or combine the rest without it.';
    case 'start': return `${included} · Nothing is opened until you start it.`;
    case 'input': case 'failed': return [included, work.request?.line].filter(Boolean).join(' · ');
    case 'working': return work.opened ? `${included} · Kestrel started it, as you allowed.` : included;
    case 'open': case 'draft': case 'merged': case 'closed': return work.opened ? `${included} · Kestrel opened it, as you allowed.` : included;
  }
}

/** A combination settled that there was nothing of an item to bring in. */
const settledWhy = (plan: FollowupPlan, item: string, session: string | null): string | null =>
  Object.values(plan.combines ?? {}).flatMap((c) => c.left).findLast((l: CombineAside) => l.settled && l.session === session && l.items.includes(item))?.why ?? null;

/** Whether a combination found that a step's session changed no files. `why`: the server's words for it (followups/combiner.ts). */
export const isWithoutChanges = (plan: FollowupPlan, box: Pick<LaidBox, 'items' | 'work'>): boolean =>
  box.items.length > 0 && box.items.every((i) => box.work.some((w) => settledWhy(plan, i.key, w.id) === 'it changed no files'));

export type ItemRequest = { request: SessionRequest; session: string } | { note: string } | null;

/** Where an item's work went: its request, that it needs none, or where it is on the way. Null while it is not done. */
export function requestOfItem(plan: FollowupPlan, box: Pick<LaidBox, 'by' | 'project'>, item: LaidItem, at: ItemWork | undefined, needs: Pick<RunNeeds, 'work'>, terms: HostTerms): ItemRequest {
  if (at?.request && (at.combine ?? at.session)) return { request: at.request, session: (at.combine ?? at.session)! };
  if (!item.checked) return null;
  if (box.by !== 'session' || !box.project) return { note: `No ${terms.short} needed` };
  const why = settledWhy(plan, item.key, at?.session ?? null);
  if (why) return { note: why === 'merged already' ? 'Merged already' : `No ${terms.short} needed` };
  if (at?.combine) return { note: 'Combining' };
  const isBlocked = needs.work.some((w) => w.stage === 'blocked' && w.items.includes(item.key));
  return { note: isBlocked ? 'Combining is blocked' : `No ${terms.short} yet` };
}

/** What the finished work comes to, for the panel at the top; null while there is none, or it needs the user and is said there. */
export function workLine(groups: readonly WorkGroup[], projectName: (id: string) => string, terms: (group: WorkGroup) => HostTerms): string | null {
  const quiet = groups.filter((g) => !g.need);
  const last = quiet.at(-1);
  if (!last) return null;
  if (quiet.length === 1) return `${projectName(last.work.project)}: ${groupHead(last, terms(last))}.`;
  const at = (...of: RunWork['stage'][]) => quiet.filter((g) => of.includes(g.work.stage)).length;
  const { plural } = terms(last);
  const parts = [[at('loose'), 'ready to combine'], [at('starting', 'combining'), 'combining'], [at('start', 'input', 'failed', 'working', 'draft', 'open'), 'open'], [at('merged'), 'merged']] as const;
  return `${plural[0]!.toUpperCase()}${plural.slice(1)}: ${parts.filter(([n]) => n).map(([n, says]) => `${n} ${says}`).join(', ')}.`;
}

/** What the run did so far, in order: what was given out, what came back, and what became of the finished work. `group`: the line is about that one. */
export function activityOf(layout: PlanLayout, needs: Pick<RunNeeds, 'items'>, groups: readonly WorkGroup[], plan: Pick<FollowupPlan, 'orchestrators'>, says: { project: (id: string) => string; terms: (group: WorkGroup) => HostTerms; track: (id: string) => string }): { id: string; text: string; session: string | null }[] {
  const items = boxesOf(layout).flatMap((b) => b.items);
  const given = items.filter((i) => i.checked || i.pick === 'go');
  const tracks = layout.tracks.filter((t) => t.boxes.some((b) => b.items.some((i) => given.includes(i)))).length;
  const back = given.filter((i) => i.checked);
  const sessions = new Set(back.flatMap((i) => needs.items[i.key]?.session ?? [])).size;
  return [
    { id: 'given', text: `Assigned ${count(given.length, 'item')} across ${count(tracks, 'track')}.`, session: null },
    ...(back.length ? [{ id: 'back', text: `Collected ${count(back.length, 'result')}${sessions ? ` from ${count(sessions, 'session')}` : ''}.`, session: null }] : []),
    ...Object.entries(plan.orchestrators ?? {}).flatMap(([track, o]) => (o.state === 'refused' ? [{ id: o.id, text: `${says.track(track)} has no orchestrator of its own${o.why ? `: ${o.why}` : ''}. The run’s orchestrator has it.`, session: null }] : [])),
    ...groups.map((g) => ({ id: g.id, text: `${says.project(g.work.project)} · ${groupHead(g, says.terms(g))}`, session: holderOf(g.work) })),
  ];
}
