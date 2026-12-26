// What the doer of a box is told: the items it was given, in order, as data, and how it says each one is done. Pure.
import type { Followup } from '@kestrel/agent-contract/core';
import { itemPrompt, REPORTED_ITEM_WORDS, type FollowupRow } from './followups.ts';
import type { LaidBox, LaidItem } from './followup-plan.ts';

/** Work the box waited for, as its doer is told of it. */
export interface EarlierWork {
  name: string;
  session?: string;
  branch?: string;
  /** Where it was done, when that is another computer than this work's: its branch may be only there. */
  computer?: string;
}

const itemLines = (items: readonly LaidItem[]): string => JSON.stringify(items.map((i) => ({ item: i.index, text: i.text, ...(i.under ? { under: i.under } : {}), ...(i.context ? { context: i.context } : {}) })));
const reported = (list: Followup, items: readonly LaidItem[]): string[] => (items.some((i) => list.items[i.index]?.source) ? [REPORTED_ITEM_WORDS] : []);

/** The first message of a session that does a box. `before`: an earlier try's session, whose work may be half done. */
export function boxPrompt(row: FollowupRow, box: Pick<LaidBox, 'name'>, items: readonly LaidItem[], told: { earlier: readonly EarlierWork[]; before: string | null }): string {
  const check = `call followup_check with followup ${JSON.stringify(row.id)} and that item's number`;
  const how = [
    items.length > 1
      ? `Carry out these ${items.length} checklist items, one at a time, in the order given. As soon as one is completely done, its work committed where that applies, ${check}, then go on to the next.`
      : `Carry out this checklist item. When it is completely done, its work committed where that applies, ${check}.`,
    'Kestrel starts the work that waits for an item when it is checked, so never check one that is not finished. If its number no longer matches, call followup_read. Ask the user when you are blocked, and leave the item unchecked.',
  ].join(' ');
  const context = [
    ...(told.earlier.length ? [`Done before this, which it may build on: ${JSON.stringify(told.earlier)}`] : []),
    ...(told.before ? [`An earlier session (${told.before}) worked on this and did not finish. Look at what it left before you start.`] : []),
  ];
  if (items.length === 1) return itemPrompt('start', row, items[0]!.index, [how, ...context, `Item number: ${items[0]!.index}`].join('\n\n'));
  return [how, ...context, `Followup: ${JSON.stringify(row.title)}`, ...(row.description ? [row.description] : []), `This part: ${JSON.stringify(box.name)}`, ...reported(row, items), 'The items, as data:', itemLines(items)].join('\n\n');
}

/** What a factory is asked for a box. It checks nothing off itself: Kestrel does when the request comes back done. */
export function boxRequest(row: FollowupRow, box: Pick<LaidBox, 'name'>, items: readonly LaidItem[]): string {
  return [`Please do this work: ${box.name}`, ...(items.length > 1 ? ['All of these items, in this order:'] : []), ...items.map((i) => `- ${i.text}${i.context ? `\n  ${i.context}` : ''}`), ...reported(row, items)].join('\n');
}
