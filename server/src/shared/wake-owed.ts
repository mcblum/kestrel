// Whether a session's waiting news should start a turn in it (delegation.ts `mayWake` says when it may). News that only
// goes along with the next turn (a move, a ticket picked) sits in the same inbox and never starts one by itself.
import type { InboxNews } from '@kestrel/agent-contract/delegation';

/** `workflow`: some of it is how a workflow ended, which also wakes a workflow's stage that has no agent process. */
export type WakeOwed = boolean | 'workflow';

export const moreOwed = (a: WakeOwed, b: WakeOwed): WakeOwed => (a === 'workflow' || b === 'workflow' ? 'workflow' : a || b);

export interface WaitingNews {
  inbox?: readonly InboxNews[] | undefined;
  /** Absent on records stored before it was kept: read from the news itself then (`wokeBefore`). */
  wakeOwed?: WakeOwed | undefined;
}

export function owesWake({ inbox = [], wakeOwed }: WaitingNews): boolean {
  return inbox.length > 0 && (wakeOwed === undefined ? inbox.some(wokeBefore) : wakeOwed !== false);
}

/** How the news that starts a turn began, in every Kestrel that stored it as plain text (wake-owed.test.ts builds each). */
const REPORTS: readonly RegExp[] = [
  /^\[Kestrel\] Your delegated session "/,
  /^\[Kestrel\] The session "/,
  /^\[Kestrel\] The queued part ".*" \([\w-]+\) in your Scope of Work cannot start: /,
  /^\[Kestrel\] You asked for a review of the work of the session /,
  /^\[Kestrel\] .+ finished the .+ part \(".*", [\w-]+\) in your worktree:/,
  /^\[Kestrel\] The user (?:looked at the design|sent the design|cancelled the design review of|removed the work you asked) /,
  /^\[Kestrel\] The (?:run|workflow) ".*" \([\w-]+\) (?:finished|failed|stopped)\b/,
  /^\[Kestrel\] The user (?:sent the (?:claim|\d+ claims) that failed in|accepted the report of|declined the report of) /,
  /^The factory ".*" (?:finished|declined|could not do) your request\./,
];

/** An entry with a card was always a report; plain text is one by its words. */
const wokeBefore = (item: InboxNews): boolean => typeof item !== 'string' || REPORTS.some((report) => report.test(item));
