// Changes of a run's list shown before they are answered: worked out here by the server's own rule (`changeRun`), so
// what is seen at the click is what the answer brings. The answer has the plan alone and the list arrives after it, so
// the items stay added, or gone, until the list says so too. Pure.
import type { FollowupPlan } from '@kestrel/agent-contract/core';
import { changeRun, type ChangeContext, type FollowupRow, type RunChange } from '@kestrel/factories';

type Item = FollowupRow['items'][number];

export type Row = FollowupRow & { plan: FollowupPlan };
export type Context = Omit<ChangeContext, 'mint'>;

/** One request of a change, made from the run as the one before it left it; null when there is nothing to ask. */
export type Step = (row: Row, ctx: Context) => RunChange | null;

/** What an answer brought that the list held by this window still lacked when it came. */
interface Answered {
  /** The list as it was then: a later one has it all. */
  items: readonly Item[];
  added: readonly { item: Item; at: number }[];
  gone: readonly string[];
}

export interface PendingChange {
  id: string;
  /** Those not answered yet, in order: an item added, then its settings, then its start. */
  steps: readonly Step[];
  answered?: Answered;
}

function stepped(row: Row, step: Step, ctx: Context, id: string): Row {
  let n = 0;
  try {
    const change = step(row, ctx);
    if (!change) return row;
    // The same ids each time it is worked out, so what is drawn keeps its place.
    const { plan, list } = changeRun(row.plan, row, change, { ...ctx, mint: () => `${id}-${n++}` });
    return { ...row, items: list.items, plan };
  } catch {
    // The server says why when it answers.
    return row;
  }
}

function caughtUp(row: Row, { added, gone }: Answered): Row {
  const kept = row.items.filter((i) => !gone.includes(i.key ?? ''));
  return { ...row, items: added.reduce<Item[]>((all, { item, at }) => (all.some((i) => i.key === item.key) ? all : [...all.slice(0, at), item, ...all.slice(at)]), kept) };
}

/** The row with the changes on their way laid over it. */
export const withPending = (row: Row, pending: readonly PendingChange[], ctx: Context): Row =>
  pending.reduce((now, { id, steps, answered }) => steps.reduce((r, step, i) => stepped(r, step, ctx, `${id}-${steps.length - i}`), answered ? caughtUp(now, answered) : now), row);

/** A change whose first request was answered; `row` is the run as this window holds it then, `change` what was asked. */
export function answeredStep(pending: PendingChange, change: RunChange, row: Row, ctx: Context): PendingChange {
  const steps = pending.steps.slice(1);
  if (pending.answered) return { ...pending, steps };
  const after = stepped(row, () => change, ctx, pending.id).items;
  const had = new Set(row.items.map((i) => i.key));
  const has = new Set(after.map((i) => i.key));
  return { ...pending, steps, answered: {
    items: row.items, added: after.flatMap((item, at) => (had.has(item.key) ? [] : [{ item, at }])), gone: row.items.flatMap((i) => (i.key && !has.has(i.key) ? [i.key] : [])),
  } };
}

/** Whether a list has what an answer brought. A checkbox changed here alone replaces the items too, and does not bring it. */
export const hasArrived = ({ answered }: PendingChange, { items }: Pick<Row, 'items'>): boolean => {
  if (!answered) return true;
  const keys = new Set(items.map((i) => i.key));
  return answered.added.every(({ item }) => keys.has(item.key)) && !answered.gone.some((key) => keys.has(key));
};

/** Whether nothing of it is left to show: every request is answered, and the list has caught up or lacked nothing. */
export const isSettled = ({ steps, answered }: PendingChange, row: Row): boolean =>
  !steps.length && answered !== undefined && (answered.items !== row.items || (!answered.added.length && !answered.gone.length));
