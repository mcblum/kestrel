// Whether and when a failed scheduled run's worktree is removed: the account's choice (Settings → Git,
// components/AutoRemovalSetting.tsx), or the workflow's own once "Override the default" is ticked on its Stage flow.
import { useState } from 'react';
import { FAILED_RUN_DAYS_DEFAULT, FAILED_RUN_DAYS_MAX, FAILED_RUN_DAYS_MIN, type FailedRunKeepTime, type Workflow } from '@kestrel/agent-contract/workflows';
import { failedRunKeepDays } from '@kestrel/settings';
import { asCleanup, CLEANUP_PATH } from '../components/CleanupPolicySetting.tsx';
import { useResource } from '../data/resources.ts';

const held = () => true;

/** The account's days (`Infinity`: until somebody removes it); the default until they are read. A listing asks once for all its rows; `fresh` reads it again. */
export function useFailedRunDays(fresh = false): number {
  const loaded = useResource(CLEANUP_PATH, asCleanup, '', fresh ? undefined : held).value;
  return loaded.state === 'ready' ? failedRunKeepDays(loaded.value.auto) : FAILED_RUN_DAYS_DEFAULT;
}

/** What happens to the worktree, in one sentence. */
export function keepWords(days: number): string {
  if (days === Infinity) return 'Its worktree is kept until you remove it.';
  if (days === 0) return 'Its worktree is removed as soon as its report is saved.';
  return `Its clean worktree is removed after ${days === 1 ? '1 day' : `${days} days`}.`;
}

const keepTime = (days: number): FailedRunKeepTime => (days === Infinity ? 'always' : days);

/** The workflow's own days. Typing holds what is not a number of days yet; leaving the field puts the kept number back. */
function Days({ days, set, disabled }: { days: number; set: (days: number) => void; disabled: boolean }) {
  const [text, setText] = useState<string | null>(null);
  return <input type="number" className="wf-days" aria-label="Days a failed run keeps its worktree" data-workflow-field="keepFailedRunDays" disabled={disabled}
    min={FAILED_RUN_DAYS_MIN} max={FAILED_RUN_DAYS_MAX} step={1} value={text ?? String(days)} onBlur={() => setText(null)}
    onChange={(e) => {
      setText(e.target.value);
      const next = e.target.value.trim() === '' ? NaN : Number(e.target.value);
      if (Number.isInteger(next) && next >= FAILED_RUN_DAYS_MIN && next <= FAILED_RUN_DAYS_MAX) set(next);
    }} />;
}

export function FailedRunKeep({ def, set, locked }: { def: Workflow; set: (def: Workflow) => void; locked: boolean }) {
  const account = useFailedRunDays(true);
  const own = def.keepFailedRunDays;
  const keep = (time: FailedRunKeepTime | undefined) => set({ ...def, keepFailedRunDays: time });
  const days = typeof own === 'number' ? own : Number.isFinite(account) ? account : FAILED_RUN_DAYS_DEFAULT;
  return <div className="wf-setup">
    <strong>After a scheduled run fails</strong>
    <div className="wf-form">
      <label className="wf-check"><input type="checkbox" checked={own !== undefined} disabled={locked} onChange={(e) => keep(e.target.checked ? keepTime(account) : undefined)} />Override the default</label>
      {own !== undefined && <div className="wf-check-days">
        <label className="wf-check"><input type="checkbox" checked={own !== 'always'} disabled={locked} onChange={(e) => keep(e.target.checked ? days : 'always')} />Remove its clean worktree after</label>
        <Days days={days} set={keep} disabled={locked || own === 'always'} />
        <span>days</span>
      </div>}
      <small>{own === undefined ? `Follows Settings → Git. ${keepWords(account)}` : keepWords(own === 'always' ? Infinity : own)} The report and history are always kept. Retry stage needs the worktree.</small>
    </div>
  </div>;
}
