// What the doer of a box is told: the items it was given, in order, as data, and how it says each one is done. Pure.
import type { Followup } from '@kestrel/agent-contract/core';
import { itemPrompt, NOTES_ARE_THE_USERS, REPORTED_ITEM_WORDS, USER_NOTES_WORDS, type FollowupRow } from './followups.ts';
import type { LaidBox, LaidItem } from './followup-plan.ts';
import { WORKS_WITHOUT_USER } from './followup-run-parts.ts';

/** Work the box waited for, as its doer is told of it. */
export interface EarlierWork {
  name: string;
  session?: string;
  branch?: string;
  /** Where it was done, when that is another computer than this work's: its branch may be only there. */
  computer?: string;
}

const itemLines = (items: readonly LaidItem[]): string => JSON.stringify(items.map((i) => ({ key: i.key, text: i.text, ...(i.under ? { under: i.under } : {}), ...(i.context ? { context: i.context } : {}), ...(i.notes ? { notes: i.notes } : {}) })));
const reported = (list: Followup, items: readonly LaidItem[]): string[] => (items.some((i) => list.items[i.index]?.source) ? [REPORTED_ITEM_WORDS] : []);
const noted = (items: readonly LaidItem[]): string[] => (items.some((i) => i.notes) ? [NOTES_ARE_THE_USERS] : []);

/** A try that failed, as the agent that looks into it is told of it. */
export interface FailedTry {
  why: string | null;
  session?: string;
  branch?: string;
  /** Asked of a factory, by its id, and the request's own id there. */
  factory?: string;
  request?: string;
  workflowRuns?: { workflow: string; name: string; run: string }[];
}

const TROUBLESHOOT = [
  'This work was tried and failed, and the user asked you to troubleshoot it. First find out why it failed, from what it left and from the system itself, before you change or repeat anything.',
  'Then put the cause right where that is within this work, and finish the work. When it was a workflow, workflow_read shows its stages and newest runs, and you may start it again once the cause is gone.',
  'When it needs an access, a permission or a step that is not yours to take, ask the user for exactly that and say what you found. Never work around a refusal.',
].join(' ');

/** What a box's session is told besides its items. */
export interface BoxTold {
  earlier: readonly EarlierWork[];
  /** An earlier try's session, whose work may be half done. */
  before: string | null;
  /** The failed try it is to look into first. */
  failed?: FailedTry | null;
  /** It runs on another computer, whose Kestrel may be older: there `followup_check` takes only an item's number. */
  elsewhere?: boolean;
}

const BY_NUMBER = 'If followup_check here takes only a number, call followup_read right before each check and give the number it shows then for the item with the same text.';

/** The first message of a session that does a box. */
export function boxPrompt(row: FollowupRow, box: Pick<LaidBox, 'name'>, items: readonly LaidItem[], told: BoxTold): string {
  const check = `call followup_check with followup ${JSON.stringify(row.id)} and that item's key, with what you did in one or two sentences as result`;
  const how = [
    items.length > 1
      ? `Carry out these ${items.length} checklist items, one at a time, in the order given. As soon as one is completely done, its work committed where that applies, ${check}, then go on to the next.`
      : `Carry out this checklist item. When it is completely done, its work committed where that applies, ${check}.`,
    'Kestrel starts the work that waits for an item when it is checked, so never check one that is not finished.',
    ...(told.elsewhere ? [BY_NUMBER] : []),
    'When you are blocked or need a decision, leave the item unchecked and ask the user with your question tool, or with next_step as the last thing in your turn, so that Kestrel can show them the question. A question written only as text in a reply is easily missed.',
    WORKS_WITHOUT_USER,
  ].join(' ');
  const context = [
    ...(told.failed ? [TROUBLESHOOT, `The failed try, as data: ${JSON.stringify(told.failed)}`] : []),
    ...(told.earlier.length ? [`Done before this, which it may build on: ${JSON.stringify(told.earlier)}`] : []),
    ...(told.before && told.before !== told.failed?.session ? [`An earlier session (${told.before}) worked on this and did not finish. Look at what it left before you start.`] : []),
  ];
  if (items.length === 1) return itemPrompt('start', row, items[0]!.index, [how, ...context, `Item key: ${JSON.stringify(items[0]!.key)}`].join('\n\n'));
  return [how, ...context, `Followup: ${JSON.stringify(row.title)}`, ...(row.description ? [row.description] : []), `This part: ${JSON.stringify(box.name)}`, ...reported(row, items), ...noted(items), 'The items, as data:', itemLines(items)].join('\n\n');
}

/** What a factory is asked for a box. It checks nothing off itself: Kestrel does when the request comes back done. */
export function boxRequest(row: FollowupRow, box: Pick<LaidBox, 'name'>, items: readonly LaidItem[]): string {
  return [`Please do this work: ${box.name}`, ...(items.length > 1 ? ['All of these items, in this order:'] : []), ...items.map((i) => `- ${i.text}${i.context ? `\n  ${i.context}` : ''}${i.notes ? `\n  ${USER_NOTES_WORDS} ${i.notes}` : ''}`), ...reported(row, items)].join('\n');
}
