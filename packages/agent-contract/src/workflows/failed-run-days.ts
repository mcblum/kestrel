// The days a scheduled run that ended as failed keeps its worktree for Retry stage, as a number: the account's
// (Settings → Git) and a workflow's own (`keepFailedRunDays`) are checked by the one rule. 0 keeps none. A workflow may also say `always`: kept until somebody removes it.
export const FAILED_RUN_DAYS_DEFAULT = 7;
export const FAILED_RUN_DAYS_MIN = 0;
export const FAILED_RUN_DAYS_MAX = 90;

/** How long a workflow keeps a failed run's worktree: days, or until somebody removes it. */
export type FailedRunKeepTime = number | 'always';

/** Why a workflow cannot say this, or null when it can. */
export const failedRunKeepProblem = (value: unknown): string | null => {
  const problem = value === 'always' ? null : failedRunDaysProblem(value);
  return problem && `${problem.slice(0, -1)}, or "always" to keep it until somebody removes it.`;
};

/** Why this cannot be a number of days to keep a failed run's worktree, or null when it can. */
export function failedRunDaysProblem(value: unknown): string | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= FAILED_RUN_DAYS_MIN && value <= FAILED_RUN_DAYS_MAX
    ? null
    : `Choose a whole number of days from ${FAILED_RUN_DAYS_MIN} to ${FAILED_RUN_DAYS_MAX}.`;
}
