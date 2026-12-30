// What a run tells the user through Kestrel's own notification: a notify stage's or step's words, and a step that failed
// and was only noted. Each is news once, by its key (`runTold` in workflow-run.ts). Pure and browser-safe.
import type { Run } from './workflow-run.ts';

/** One thing a run told the user: news once, by its key. */
export interface RunTold {
  key: string;
  stage: string;
  text: string;
  at: number;
}
/** What a run keeps of what it told. */
export const RUN_TOLD_MAX = 20;
/** What one Kestrel notification from a run says. */
export const RUN_TOLD_TEXT_MAX = 1_000;

/** The run with one more thing told. */
export const withTold = (run: Run, told: RunTold): Run => ({ ...run, told: [...(run.told ?? []), { ...told, text: told.text.length > RUN_TOLD_TEXT_MAX ? `${told.text.slice(0, RUN_TOLD_TEXT_MAX - 1)}…` : told.text }].slice(-RUN_TOLD_MAX) });
