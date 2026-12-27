// The change of its run an orchestrator proposed, as its card shows it and as the user left it (server
// followups/change-kind.ts). Only what was changed is sent: a line left as it was keeps its item's notes there. Pure.
import { FIELD_TEXT_MAX } from '@kestrel/agent-contract/workflows';
import { TRACK_NAME_MAX, type RunChangeEdits } from '@kestrel/factories';

export type RunChangePayload = { followup: string } & (
  | { kind: 'track'; name: string; items: ShownItem[]; project?: string | null }
  | { kind: 'item'; track: string | null; items: ShownItem[]; project?: string | null }
  | { kind: 'remove'; item: string; deletes: boolean }
);
export interface ShownItem { text: string; context: string | null }

const words = (raw: unknown): string => (typeof raw === 'string' ? raw : '');
/** An item on one line, as the server compares it. */
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
const asItem = (raw: unknown): ShownItem => {
  const { text, context } = (raw ?? {}) as Record<string, unknown>;
  return { text: words(text), context: words(context).trim() || null };
};

/** What the card is about; null for a change this version does not know, which is then drawn as any suggestion. */
export function runChangeOf(payload: Record<string, unknown>): RunChangePayload | null {
  const change = (payload.change ?? {}) as Record<string, unknown>;
  const followup = words(payload.followup);
  const project = typeof change.project === 'string' || change.project === null ? { project: change.project } : {};
  if (change.do === 'add-track') return { followup, kind: 'track', name: words(change.name), items: (Array.isArray(change.items) ? change.items : []).map(asItem), ...project };
  if (change.do === 'add') return { followup, kind: 'item', track: words((change.to as { track?: unknown } | undefined)?.track) || null, items: [asItem(change)], ...project };
  if (change.do === 'remove') return { followup, kind: 'remove', item: words(change.item), deletes: change.delete === true };
  return null;
}

/** What a run needs from the user, said of a proposed change. `textOf`: an item's text, by its key. */
export function proposalWords(change: RunChangePayload | null, textOf: (item: string) => string | undefined): string {
  if (change?.kind === 'track') return `The orchestrator proposes a track: ${oneLine(change.name)}`;
  if (change?.kind === 'item') return `The orchestrator proposes an item: ${change.items[0]!.text ? oneLine(change.items[0]!.text) : 'New item'}`;
  if (change?.kind !== 'remove') return 'The orchestrator proposes a change to this run';
  const text = textOf(change.item);
  return `The orchestrator proposes to ${change.deletes ? 'delete' : 'remove'} an item${text ? `: ${oneLine(text)}` : ''}`;
}

export interface RunChangeDraft { name: string; project: string; items: string }

/** The fields as the card opens them. `own`: the followup's own project, where work goes that names none. */
export const draftOfChange = (change: Exclude<RunChangePayload, { kind: 'remove' }>, own: string | null): RunChangeDraft => ({
  name: change.kind === 'track' ? change.name : '', project: (change.project === undefined ? own : change.project) ?? '', items: change.items.map((i) => oneLine(i.text)).join('\n'),
});

export const itemLines = (text: string): string[] => text.split('\n').map(oneLine).filter(Boolean);

/** The answer's fields: those that differ from what was proposed. */
export function editsOf(before: RunChangeDraft, now: RunChangeDraft): RunChangeEdits {
  const items = itemLines(now.items).join('\n');
  return {
    ...(now.name.trim() !== before.name.trim() ? { name: now.name.trim() } : {}), ...(now.project !== before.project ? { project: now.project } : {}),
    ...(items !== itemLines(before.items).join('\n') ? { items } : {}),
  };
}

/** Why the card cannot be accepted as it was edited; null when it can. */
export function editProblem(kind: 'track' | 'item', now: RunChangeDraft, edits: RunChangeEdits): string | null {
  const lines = itemLines(now.items);
  if (kind === 'track' && !now.name.trim()) return 'Give the track a name.';
  if (now.name.trim().length > TRACK_NAME_MAX) return `A track’s name has at most ${TRACK_NAME_MAX} characters.`;
  if (!lines.length) return kind === 'track' ? 'Add at least one item.' : 'Say what is to be done.';
  if (kind === 'item' && lines.length > 1) return 'This card adds one item. Ask for a track to add several.';
  if ((edits.items ?? '').length > FIELD_TEXT_MAX) return `Changed items can have ${FIELD_TEXT_MAX.toLocaleString('en-US')} characters together. Accept the track as it is, or add the rest on the run’s page.`;
  return null;
}
