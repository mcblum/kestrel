// An item's saved words as the run's page draws them: its lines, each with the label it starts with, and the one that says
// what to do. Lists are written by workflows, agents and people, so nothing is taken for granted of them. Pure.
import { answeredWith, type FollowupRow, type LaidItem } from '@kestrel/factories';

export interface SaidLine {
  /** "Evidence" of "Evidence: 12 files are missing."; null for a line with no label. */
  label: string | null;
  text: string;
}

/** A capital, then a few words at most before the colon. A link or a time of day is no label. */
const LABELLED = /^(\p{Lu}[\p{L} ]{1,23}): +(\S.*)$/u;
const NEXT_STEP = /(?:^|· )Next step: +(\S.*)$/i;

/** What is saved with an item for the user to read: an answered question's has the question first. */
export function contextOf(row: Pick<FollowupRow, 'items'>, item: Pick<LaidItem, 'key' | 'context'>): string | undefined {
  const question = row.items.find((i) => i.key === item.key && i.decision);
  return question ? answeredWith(question) : item.context;
}

export const saidLines = (context: string): SaidLine[] => context.split('\n').filter((line) => line.trim()).map((line) => {
  const [, label, text] = LABELLED.exec(line) ?? [];
  return label && text ? { label, text } : { label: null, text: line };
});

/** What to do, in one line: the one that says so, else how the words start. */
export function nextStepOf(context: string | undefined): string | null {
  const lines = (context ?? '').split('\n').filter((line) => line.trim());
  return lines.map((line) => NEXT_STEP.exec(line)?.[1]).find(Boolean) ?? lines[0] ?? null;
}
