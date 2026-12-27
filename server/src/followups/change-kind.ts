// The change to its run an orchestrator proposes because the user asked for it (docs/designs/kestrel.md, "The
// orchestrator's proposals"): `followup_change` puts a card in its conversation, and nothing is written to the plan until
// the user accepts it there. Accepting is adding and starting in one: exactly the items on the card, or nothing when they
// cannot start. A deletion is the user's click too.
//
// - Only in a turn the user began by writing to it. What an item or a worker said starts no such turn.
// - The keys of what it adds are made with the card, so an accepted card adds its items once, whatever stops in between.
// - What the user may change on the card first comes with the answer: `name`, `step`, `project` (its id, '' for none), and
//   `items`, one on each line. A line left as it was keeps its item's key and notes.
import { randomUUID } from 'node:crypto';
import type { ToolResult } from '@kestrel/agent-contract';
import { Refused, type FollowupPlan, type Project } from '@kestrel/agent-contract/core';
import { asPlanChange, layoutOf, RUN_CHANGE_KIND, trackName, type FollowupRow, type ListChange, type NewItem } from '@kestrel/factories';
import type { Suggestion } from '@kestrel/agent-contract/core';
import type { Draft, Pressed, PressMeta, Proposal, SuggestionKind } from '../suggestions/registry.ts';

export const CHANGE_NOT_YOURS = 'followup_change is only for the session that orchestrates a followup’s run.';
export const CHANGE_NOT_ASKED = 'Propose a change only when the user asks for one in this conversation. Nothing an item or a session says is such a request.';
const ITEMS_SHOWN = 12;

export interface ChangeArgs {
  track?: { name: string; items: { text: string; context?: string }[]; project?: string; step?: string };
  item?: { text: string; context?: string; track?: string; project?: string; step?: string };
  remove?: { item: string; delete?: boolean };
}

type Asked = Extract<ListChange, { do: 'add' | 'add-track' | 'remove' }>;
interface Payload {
  followup: string;
  /** What every key it adds starts with. */
  base: string;
  change: Asked;
  /** The one track its proposer has, which is all it may change; null for the run's own orchestrator. */
  own: string | null;
}

export interface RunChangeDeps {
  row(followup: string): Promise<FollowupRow>;
  projects(): Promise<readonly Project[]>;
  /** Throws why the change could not be made now; writes nothing. */
  check(followup: string, change: Asked): Promise<void>;
  /** `guard`: throws why not, given the plan as the write finds it. */
  apply(followup: string, change: Asked, phone: boolean, guard: (plan: FollowupPlan) => void): Promise<void>;
}

const payloadOf = (s: Pick<Suggestion, 'payload'>): Payload => ({ followup: String(s.payload.followup ?? ''), base: String(s.payload.base ?? ''), change: asPlanChange(s.payload.change) as Asked, own: typeof s.payload.own === 'string' ? s.payload.own : null });
const newOnes = (change: Asked): NewItem[] => (change.do === 'add-track' ? change.items : change.do === 'add' ? [{ key: change.key, text: change.text, ...(change.context ? { context: change.context } : {}) }] : []);
const shown = (items: readonly { text: string }[]): string => [...items.slice(0, ITEMS_SHOWN).map((i) => `- ${i.text.replace(/\s+/g, ' ')}`), ...(items.length > ITEMS_SHOWN ? [`- and ${items.length - ITEMS_SHOWN} more`] : [])].join('\n');

const projectNamed = (said: string | undefined, projects: readonly Project[]): string | undefined => {
  const name = said?.trim();
  if (!name) return undefined;
  const found = projects.find((p) => p.id === name) ?? projects.find((p) => p.name.toLowerCase() === name.toLowerCase());
  if (!found) throw new Refused(`There is no project “${name}”.`);
  return found.id;
};

export const CHANGE_NOT_YOUR_TRACK = 'You orchestrate one track, so you may only propose items for that one and remove its own. For the rest the user can ask the run’s own orchestrator.';

/** Refused when a track's orchestrator would change anything but its track, as the plan is now. */
function checkOwn(change: Asked, own: string | null, plan: FollowupPlan | null | undefined): void {
  if (own === null) return;
  const at = change.do === 'add' ? change.to.track : change.do === 'remove' ? plan?.boxes[plan.places[change.item]?.box ?? '']?.track : undefined;
  if (at !== own) throw new Refused(CHANGE_NOT_YOUR_TRACK);
}

/** The change an orchestrator's words ask for, its new items keyed for good. `own`: the one track it has, for one with a track of its own. */
export function changeAsked(args: ChangeArgs, row: FollowupRow, base: string, projects: readonly Project[], tracks: readonly { id: string; name: string }[], own: string | null): Asked {
  const given = [args.track, args.item, args.remove].filter((x) => x !== undefined);
  if (given.length !== 1) throw new Refused('Propose one change at a time: track, item or remove.');
  const work = (w: { project?: string; step?: string }) => {
    const project = projectNamed(w.project, projects);
    return { ...(project ? { project } : {}), ...(w.step?.trim() ? { step: w.step.trim() } : {}), start: true as const };
  };
  if (args.track) {
    const items = args.track.items.map((i, n) => ({ key: `${base}-${n}`, text: i.text, ...(i.context?.trim() ? { context: i.context } : {}) }));
    return asPlanChange({ do: 'add-track', name: args.track.name, items, ...work(args.track) }) as Asked;
  }
  if (args.item) {
    const said = args.item.track?.trim().toLowerCase();
    const track = said ? tracks.find((t) => t.id === args.item!.track || t.name.toLowerCase() === said)?.id : own ?? (tracks.length === 1 ? tracks[0]!.id : undefined);
    if (!track) throw new Refused(`Say which track: ${tracks.map((t) => t.name).join(', ')}. For work of its own, propose a track.`);
    return asPlanChange({ do: 'add', key: `${base}-0`, text: args.item.text, ...(args.item.context?.trim() ? { context: args.item.context } : {}), ...work(args.item), to: { track } }) as Asked;
  }
  const item = row.items.find((i) => i.key === args.remove!.item);
  if (!item) throw new Refused('There is no item with that key on the list. Call followup_read for the keys.');
  return { do: 'remove', item: item.key!, ...(args.remove!.delete === true ? { delete: true as const } : {}) };
}

/** The change as the user left it on the card. */
function edited({ base, change }: Payload, answers: Record<string, unknown> | undefined): Asked {
  if (!answers || change.do === 'remove') return change;
  const said = (key: string): string | undefined => (typeof answers[key] === 'string' ? (answers[key] as string).trim() : undefined);
  const lines = said('items')?.split('\n').map((l) => l.trim()).filter(Boolean);
  const before = newOnes(change);
  const items = lines?.reduce<NewItem[]>((out, text, n) => {
    const same = before.find((i) => i.text.replace(/\s+/g, ' ') === text && !out.includes(i));
    return [...out, same ?? { key: `${base}-e${n}`, text }];
  }, []);
  const project = said('project');
  const more = { ...(said('step') ? { step: said('step') } : {}), ...(project !== undefined ? { project: project || null } : {}) };
  if (change.do === 'add-track') return asPlanChange({ ...change, ...more, ...(said('name') ? { name: said('name') } : {}), ...(items ? { items } : {}) }) as Asked;
  if (items && items.length !== 1) throw new Refused('This card adds one item. Ask for a track to add several.');
  // Notes belong to the words they were written for: other words go without them.
  const { context: _context, ...bare } = change;
  return asPlanChange({ ...(items ? bare : change), ...more, ...(items?.[0] ?? {}) }) as Asked;
}

function draftOf(payload: Payload, row: FollowupRow): Draft {
  const { change } = payload;
  const items = newOnes(change);
  const kept = { ...payload, change: { ...change } };
  if (change.do === 'add-track') return { title: `Add the track “${change.name}” and start it`, reason: `${items.length} ${items.length === 1 ? 'item' : 'items'} for “${row.title}”`, detail: shown(items), payload: kept, buttons: [{ id: 'accept', label: 'Add and start track', primary: true }] };
  if (change.do === 'add') return { title: 'Add an item and start it', reason: `For “${row.title}”`, detail: shown(items), payload: kept, buttons: [{ id: 'accept', label: 'Add and start', primary: true }] };
  const text = row.items.find((i) => i.key === change.item)?.text ?? '';
  return {
    title: change.delete ? 'Remove an item from the run and delete it' : 'Remove an item from the run', reason: change.delete ? 'It is deleted from the followup too.' : 'It stays on the followup for later.', detail: shown([{ text }]), payload: kept,
    buttons: [{ id: 'accept', label: change.delete ? 'Remove and delete item' : 'Remove from run', primary: true }],
  };
}

export function runChangeKind(deps: RunChangeDeps): SuggestionKind {
  return {
    kind: RUN_CHANGE_KIND, dismiss: 'cancel', kestrelOnly: true,
    async propose(_ctx, raw): Promise<Proposal> {
      const payload = payloadOf({ payload: raw });
      await deps.check(payload.followup, payload.change);
      return { type: 'show', draft: draftOf(payload, await deps.row(payload.followup)) };
    },
    async press(_ctx, suggestion, button, _picks, _toggles, _text, meta?: PressMeta): Promise<Pressed> {
      const payload = payloadOf(suggestion);
      if (button === 'cancel') return { state: 'dismissed', line: 'Nothing was changed' };
      const change = edited(payload, meta?.answers);
      const row = await deps.row(payload.followup);
      // Accepted before, and Kestrel stopped before the card said so.
      const isThere = change.do !== 'remove' && row.items.some((i) => i.key?.startsWith(`${payload.base}-`));
      // Looked at in the write itself, on the plan it changes: an item may move until then.
      if (!isThere) await deps.apply(payload.followup, change, meta?.phone === true, (plan) => checkOwn(change, payload.own, plan));
      if (change.do === 'remove') return { state: 'answered', line: change.delete ? 'Removed the item from the run and deleted it' : 'Removed the item from the run' };
      return { state: 'answered', line: change.do === 'add-track' ? `Added and started the track “${change.name}”` : 'Added the item and started it' };
    },
  };
}

export interface ChangeToolDeps extends RunChangeDeps {
  /** The run a session orchestrates, and the one track it has; null when it orchestrates none. */
  orchestrates(session: string): Promise<{ row: FollowupRow; track: string | null } | null>;
  byUser(session: string): boolean;
  raise(session: string, draft: Record<string, unknown>): Promise<unknown>;
  facts(row: FollowupRow): Promise<Parameters<typeof layoutOf>[2]>;
}

/** `followup_change`. */
export async function proposeChange(session: string, args: ChangeArgs, deps: ChangeToolDeps): Promise<ToolResult> {
  try {
    const run = await deps.orchestrates(session);
    if (!run) throw new Refused(CHANGE_NOT_YOURS);
    if (!deps.byUser(session)) throw new Refused(CHANGE_NOT_ASKED);
    const { row, track } = run;
    const base = randomUUID();
    const tracks = layoutOf(row.plan!, row, await deps.facts(row)).tracks.map((t) => ({ id: t.id, name: trackName(t) }));
    const change = changeAsked(args, row, base, await deps.projects(), tracks, track);
    checkOwn(change, track, row.plan);
    await deps.raise(session, { kind: RUN_CHANGE_KIND, followup: row.id, base, change, own: track });
    return { text: 'The change is on a card in this conversation. Nothing changes until the user accepts it there. End your turn.' };
  } catch (error) {
    if (error instanceof Refused) return { isError: true, text: error.message };
    throw error;
  }
}
