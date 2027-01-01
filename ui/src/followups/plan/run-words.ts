// What a followup's run says of itself in words, from its plan and what it needs (@kestrel/factories): the page's line and
// panel, the sidebar's row, a session's chip. Only what is known now is said. Pure.
import type { FollowupPlan, SessionView } from '@kestrel/agent-contract/core';
import { activityAt } from '@kestrel/agent-contract/sidebar';
import { boxesOf, boxStand, ownItem, planItems, trackName, type FollowupRow, type LaidBox, type LaidTrack, type PlanLayout, type PlanFacts, type PlanSession, type PlanStand, type RunNeed, type RunNeeds } from '@kestrel/factories';
import { laterItems } from './moves.ts';

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const list = (parts: readonly string[]): string => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);

/** How many of the run's items are checked, without those left for later. */
export function progressOf(layout: PlanLayout): { done: number; total: number } {
  const items = planItems(layout);
  return { done: items.filter((i) => i.checked).length, total: items.length - laterItems(layout).length };
}

/** What so many things do: they need the user. The one wording, wherever a run is summed up. */
export const needVerb = (n: number): string => (n === 1 ? 'needs you' : 'need you');
export const needWords = (n: number): string => `${n} ${needVerb(n)}`;

const standing = (layout: PlanLayout, stands: ReadonlyMap<string, PlanStand>, ...of: PlanStand[]): LaidBox[] => boxesOf(layout).filter((b) => of.includes(stands.get(b.id)!));

/** The line under a run's title, before how many things need the user. `stands`: each step's. */
export function runLine(layout: PlanLayout, stands: ReadonlyMap<string, PlanStand>): string {
  const { done, total } = progressOf(layout);
  const working = standing(layout, stands, 'working').length;
  return [`${done} of ${count(total, 'item')} checked`, count(layout.tracks.length, 'track'), ...(working ? [`${working} working`] : [])].join(' · ');
}

/** What needs the user, then what goes on now and what comes next. With nothing for the user, what goes on leads. */
export function runNow(layout: PlanLayout, stands: ReadonlyMap<string, PlanStand>, needs: number, /** What the finished work comes to (run-work.ts). */ work: string | null = null): { title: string; line: string } {
  const { done, total } = progressOf(layout);
  const at = (...of: PlanStand[]) => standing(layout, stands, ...of);
  const [working, checking, room, computer, waiting, dated] = [at('working'), at('checking'), at('room'), at('computer'), at('waiting'), at('date')];
  const names = list(working.map((b) => `“${b.name}”`));
  const now = total > 0 && done === total ? 'Every item is checked.'
    : working.length > 3 ? `${working.length} steps are working.`
      : working.length ? `${names} ${working.length === 1 ? 'is' : 'are'} working.`
        : checking.length ? `The orchestrator is checking in on ${checking.length === 1 ? `“${checking[0]!.name}”` : `${checking.length} steps`}.`
        : room.length ? `${count(room.length, 'step')} ${room.length === 1 ? 'waits' : 'wait'} for a free session.`
          : computer.length ? `${count(computer.length, 'step')} ${computer.length === 1 ? 'waits' : 'wait'} for a computer.`
            : dated.length ? 'The next step waits for its date.' : 'Nothing is working right now.';
  return {
    title: needs ? `${count(needs, 'thing')} ${needVerb(needs)}.` : now,
    line: [
      needs ? now : 'Nothing needs you right now.',
      ...(waiting.length ? [`${count(waiting.length, 'step')} ${waiting.length === 1 ? 'starts' : 'start'} when the work before ${waiting.length === 1 ? 'it' : 'them'} is done.`] : []),
      ...(work ? [work] : []),
    ].join(' '),
  };
}

/**
 * The session whose words wait for the user and that can be written back to: its turn ended with work open, or it waits
 * on no card. Null for one that is gone or archived, and for whatever has an answer of its own.
 */
export function repliesTo(need: RunNeed, facts: PlanFacts): string | null {
  const isProse = need.kind === 'open' || (need.kind === 'asks' && need.ask.type === 'waiting');
  return isProse && need.session !== null && canReply(need.session, facts) ? need.session : null;
}
export const canReply = (session: string, facts: PlanFacts): boolean => facts.sessionOf(session)?.archived === false;

const ASKS: readonly RunNeed['kind'][] = ['asks', 'factory', 'stopped'];
/** Where each step stands. One whose items are all checked still needs the user while its worker asks something. */
export const stepStands = (layout: PlanLayout, needs: RunNeeds, facts: PlanFacts): ReadonlyMap<string, PlanStand> => new Map(boxesOf(layout).map((box) => {
  const { stand } = boxStand(layout, box, facts);
  return [box.id, stand === 'done' && needs.steps[box.id]?.needs.some((n) => ASKS.includes(n.kind)) ? 'needs' : stand];
}));

/** Of what a step needs, the one its mark is about, which the step leads to: never the user's own items or a request. */
export function needOfMark(box: LaidBox, needs: readonly RunNeed[], stand: PlanStand | undefined): RunNeed | undefined {
  const asked = needs.filter((n) => n.kind !== 'yours' && n.kind !== 'request');
  const session = box.open ? box.open.id : ownItem(box)?.own.session;
  const alike = asked.filter((n) => (n.kind === 'stopped') === (stand === 'stopped'));
  return alike.find((n) => n.session === session) ?? alike[0] ?? asked[0];
}

const numbered = (items: readonly { number: number; text: string }[]): string => (items.length === 1 ? `#${items[0]!.number} ${items[0]!.text}` : items.map((i) => `#${i.number}`).join(', '));

/** Where something that needs the user is: its track, and the items it is about. */
export function needPlace(layout: PlanLayout, need: Pick<RunNeed, 'track' | 'items' | 'session'>, lead: string | undefined, plan?: Pick<FollowupPlan, 'orchestrators' | 'combines'>): { track: string | null; items: string } {
  const track = layout.tracks.find((t) => t.id === need.track);
  if (need.session !== null && plan?.combines?.[need.session]) return { track: 'Combining finished work', items: '' };
  if (track && need.session !== null && plan?.orchestrators?.[track.id]?.id === need.session) return { track: `${trackName(track)} · Orchestrator`, items: '' };
  const known = [...planItems(layout), ...layout.outside].filter((i) => need.items.includes(i.key));
  return { track: track ? trackName(track) : need.session !== null && need.session === lead ? 'Orchestrator' : null, items: numbered(known) };
}

/** A session without the cards put away in this window, which leave at once, before its computer has said so. */
export function withoutPutAway(session: SessionView, putAway: ReadonlySet<string>): SessionView {
  const cards = session.openCards?.suggestions;
  return cards?.some((c) => putAway.has(c.id)) ? { ...session, openCards: { ...session.openCards, suggestions: cards.filter((c) => !putAway.has(c.id)) } } : session;
}

const sessionsIn = (plan: FollowupPlan): string[] => [
  ...Object.values(plan.orchestrators ?? {}).flatMap((o) => (o.state === 'refused' ? [] : [o.id])), ...Object.keys(plan.combines ?? {}),
  ...Object.values(plan.work).flat().flatMap((w) => (w.kind === 'session' ? [w.id] : [])),
  ...Object.values(plan.byHand ?? {}).flat().flatMap((h) => h.session ?? []),
];

/** Every session a run's plan and its items name, its own first. */
export const runSessions = (row: FollowupRow | undefined): string[] => (row?.plan ? [...new Set([
  ...(row.runSessionId ? [row.runSessionId] : []), ...sessionsIn(row.plan), ...row.items.flatMap((i) => i.launchedSessionId ?? []),
])] : []);

/** The run a session leads. */
export const runLedBy = (rows: readonly FollowupRow[] | undefined, session: string | null): FollowupRow | undefined => (session === null ? undefined : rows?.find((r) => r.plan !== undefined && r.runSessionId === session));
/** The run a session leads or works for. */
export const runOfSession = (rows: readonly FollowupRow[] | undefined, session: string): FollowupRow | undefined => runLedBy(rows, session) ?? rows?.find((r) => runSessions(r).includes(session));

/** The step and the items a session has in a run; null when it has none there. */
export function placeOfSession(layout: PlanLayout, session: string): { track: LaidTrack; box: LaidBox; numbers: number[] } | null {
  for (const track of layout.tracks) for (const box of track.boxes) {
    const work = [...box.work].reverse().find((w) => w.id === session);
    const items = box.items.filter((i) => i.own?.session === session || (!i.own && work?.items.includes(i.key)));
    if (work || items.length) return { track, box, numbers: items.map((i) => i.number) };
  }
  return null;
}

/** What a session is to a run beside its steps: it leads it, or a track of it, or brings finished work together. */
export function partOfSession(row: Pick<FollowupRow, 'runSessionId' | 'plan'>, layout: PlanLayout, session: string): { kind: 'lead' } | { kind: 'track'; track: LaidTrack } | { kind: 'combine' } | null {
  if (row.runSessionId === session) return { kind: 'lead' };
  if (row.plan?.combines?.[session]) return { kind: 'combine' };
  const track = layout.tracks.find((t) => row.plan?.orchestrators?.[t.id]?.id === session);
  return track ? { kind: 'track', track } : null;
}

/** What the user wrote back to a session from the run's page (run-replies.ts). */
export interface RunReply {
  text: string;
  stage: 'sending' | 'sent' | 'queued';
  /** Where it was written, which says that it was sent. */
  from: 'panel' | 'item';
  /** When the session last did something, as known when the reply left: a later time is its answer to it. */
  since: number;
}
/** The session has not been heard of since the reply left. */
export const isUnheard = (session: SessionView, reply: RunReply | undefined): boolean => reply !== undefined && activityAt(session) === reply.since;
/** A session with a reply on its way, as the plan reads it. */
export const withReply = (at: PlanSession, session: SessionView, reply: RunReply | undefined): PlanSession => (isUnheard(session, reply) ? { ...at, status: 'working' } : at);
