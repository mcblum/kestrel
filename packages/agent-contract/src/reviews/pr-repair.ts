// What a pull request workflow keeps of repairing its own failures (docs/designs/pr-autopilot.md, "The workflow repairs
// itself"): the notes its card lists in plain words, and the one question it asks once it cannot go on. The rules that
// decide them are the server's (server/src/pull-requests/repair.ts). Pure and browser-safe.
import type { PRStep } from './pr-workflow-definition.ts';

/** One thing that was tried, as the card says it. */
export interface PRRepairNote {
  at: number;
  /** The step it was tried at: the card lists it there. */
  step: PRStep;
  text: string;
  /** What it is about: trying the same failure again rewrites its note instead of adding one. */
  key: string;
}

/** A check the user may choose to skip once: which one, and the one commit the choice counts for. */
export interface PRRepairCheck {
  /** Names this refusal of this check on this commit; the answer has to name the same one. */
  id: string;
  /** As the card says it: "the pre-push hook". */
  name: string;
  /** The full id of the commit it refused. */
  commit: string;
}

export interface PRRepairQuestion {
  at: number;
  /** Present when the user may let this commit past the check once. */
  check?: PRRepairCheck;
  /** The user took the session over during a repair: nothing to tell them. */
  takenOver?: true;
}

/** What a window is told of a repair; the workflow's own record holds more (server `PRRepair`). */
export interface PRRepairView {
  question?: PRRepairQuestion;
}

/** How the workflow's line begins while it repairs itself, so the card shows the line though the step is working. */
export const TRYING_AGAIN = 'Trying again';
export const BEING_FIXED = 'The agent is fixing this';
export const isRepairLine = (line: string): boolean => line.startsWith(TRYING_AGAIN) || line.startsWith(BEING_FIXED);

/** How many notes a workflow keeps: the newest. */
export const REPAIR_NOTES_KEPT = 12;

/** The notes with one more: one about the same thing at the same step takes the earlier one's place. */
export function withRepairNote(notes: readonly PRRepairNote[] | undefined, note: PRRepairNote): PRRepairNote[] {
  return [...(notes ?? []).filter((n) => n.key !== note.key || n.step !== note.step), note].slice(-REPAIR_NOTES_KEPT);
}

/** The short name of a commit, as the card and the button write it. */
export const shortCommit = (sha: string): string => sha.slice(0, 7);

/** A note as it reads above the question `line`: a question starts with what failed, so the note does not say it again. */
export function noteBeside(text: string, line: string): string {
  const at = text.indexOf(': ');
  return at > 0 && line.startsWith(text.slice(at + 2)) ? `${text.slice(0, at)}.` : text;
}
