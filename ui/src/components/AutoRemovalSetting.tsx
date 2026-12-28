// Settings → Git, beside "After a merge": worktrees removed by themselves when their work is safe elsewhere
// (server: shared/account-cleanup.ts, cleanup/auto.ts; worker-nodes.md 17.2). The account's, like the merge policy:
// the idle removal and its days, and a switch per kind of computer for a merge or a low disk. Under it, whether and when
// a failed scheduled run's worktree goes, which a workflow can choose for itself (factories/FailedRunKeep.tsx). The switches save
// as they change; the days are drafts under the page's Save bar. Held once in the app store through the same resource as the merge policy.
import { useEffect, useState } from 'react';
import { IDLE_DAYS_DEFAULT, IDLE_DAYS_MAX, IDLE_DAYS_MIN, idleDaysProblem, type AutoRemoval } from '@kestrel/settings';
import { FAILED_RUN_DAYS_DEFAULT, FAILED_RUN_DAYS_MAX, FAILED_RUN_DAYS_MIN, failedRunDaysProblem } from '@kestrel/agent-contract/workflows';
import { ready } from '@kestrel/agent-contract/core';
import { useResource } from '../data/resources.ts';
import { useDraft } from '../unsaved.ts';
import { act, call, OLDER_SERVER, putResource, RESTART_REASON } from '../store.ts';
import { SettingSection } from './SettingHelp.tsx';
import { asCleanup, CLEANUP_PATH } from './CleanupPolicySetting.tsx';

const AUTO_PATH = '/api/cleanup-policy/auto';

const HELP = (
  <p className="settings-help">
    Marking a session complete or archiving it removes its worktree on every computer. Kestrel also removes a worktree nobody has used for the number of days here, on every computer.
    With the switches below it, it removes one a day after its pull request is merged too, and at once when that computer is nearly out of disk. A worktree with uncommitted files, or
    commits that were never pushed, always stays. The branch is kept, and a reply to the session checks the worktree out again. These settings are your account's.
  </p>
);

const FAILED_HELP = (
  <p className="settings-help">
    When a scheduled workflow run fails, its report and history are always kept. Its worktree is kept for this many days too, so Retry stage can go on in it. Choose 0 to remove it as
    soon as the report is saved, or switch this off to keep it until you remove it. A worktree with uncommitted files, or one somebody is working in, stays. A workflow can override
    this on its Stage flow.
  </p>
);

/** The stored settings, or why there are none to show yet; and the write that puts back what the server stored. */
function useAuto() {
  const loaded = useResource(CLEANUP_PATH, asCleanup).value;
  const write = async (body: object): Promise<boolean> => {
    const answer = await act(() => call<{ auto: AutoRemoval }>(AUTO_PATH, { method: 'PUT', body: JSON.stringify(body) }));
    if (answer && loaded.state === 'ready') putResource(CLEANUP_PATH, ready({ ...loaded.value, auto: answer.auto }));
    return Boolean(answer);
  };
  const waiting = loaded.state === 'ready' ? null : loaded.state === 'loading' ? 'Loading…' : loaded.reason === RESTART_REASON ? OLDER_SERVER : loaded.reason;
  return { stored: loaded.state === 'ready' ? loaded.value.auto : null, waiting, write };
}

/** A switch, saved as it changes, with the number of days it waits: a draft under the page's Save bar. */
function DaysSwitch({ label, daysLabel, what, on, setOn, stored, fallback, min, max, problemOf, save }: {
  label: string; daysLabel: string; what: string; on: boolean; setOn: (on: boolean) => void; stored: number; fallback: number; min: number; max: number;
  problemOf: (days: number) => string | null; save: (days: number) => Promise<boolean>;
}) {
  const [text, setText] = useState(String(stored));
  useEffect(() => setText(String(stored)), [stored]);
  const days = text.trim() === '' ? NaN : Number(text);
  const problem = on ? problemOf(days) : null;
  const anchor = useDraft({ what, changed: on && days !== stored, problem, save: () => save(days), discard: () => setText(String(stored)) });
  return (
    <>
      <div className="delegation-limit">
        <label className="tag-rule-switch"><input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />{label}</label>
        <span className="delegation-limit-field">
          <input type="number" aria-label={daysLabel} disabled={!on} min={min} max={max} step={1} inputMode="numeric" value={text} aria-invalid={problem !== null} onChange={(e) => setText(e.target.value)} />
          <span className="delegation-limit-default">days · default {fallback}</span>
        </span>
        {problem && <span className="delegation-limit-problem">{problem}</span>}
      </div>
      <span ref={anchor} className="draft-anchor" />
    </>
  );
}

function Controls() {
  const { stored, waiting, write } = useAuto();
  if (!stored) return <p className="settings-help">{waiting}</p>;
  return (
    <>
      <DaysSwitch label="Remove clean worktrees when idle for" daysLabel="Idle days" what="Idle days" on={stored.idle} setOn={(idle) => void write({ idle })}
        stored={stored.idleDays} fallback={IDLE_DAYS_DEFAULT} min={IDLE_DAYS_MIN} max={IDLE_DAYS_MAX} problemOf={idleDaysProblem} save={(idleDays) => write({ idleDays })} />
      <fieldset className="notify-events">
        <legend>Also after a merge, or when the disk is low</legend>
        <label className="tag-rule-switch">
          <input type="checkbox" checked={stored.node} onChange={(e) => void write({ kind: 'node', on: e.target.checked })} />
          On worker nodes
        </label>
        <label className="tag-rule-switch">
          <input type="checkbox" checked={stored.desktop} onChange={(e) => void write({ kind: 'desktop', on: e.target.checked })} />
          On desktops
        </label>
      </fieldset>
    </>
  );
}

function FailedRunControls() {
  const { stored, waiting, write } = useAuto();
  if (!stored) return <p className="settings-help">{waiting}</p>;
  return <DaysSwitch label="Remove its clean worktree after" daysLabel="Days a failed run keeps its worktree" what="Failed run days" on={stored.failedRuns} setOn={(failedRuns) => void write({ failedRuns })}
    stored={stored.failedRunDays} fallback={FAILED_RUN_DAYS_DEFAULT} min={FAILED_RUN_DAYS_MIN} max={FAILED_RUN_DAYS_MAX} problemOf={failedRunDaysProblem} save={(failedRunDays) => write({ failedRunDays })} />;
}

export function AutoRemovalSetting() {
  return (
    <SettingSection title="Worktrees removed by themselves" help={HELP}>
      <Controls />
    </SettingSection>
  );
}

/** Settings → Git, "After a scheduled run fails": the account's time, which a workflow's own goes before. */
export function FailedRunKeepSetting() {
  return (
    <SettingSection title="After a scheduled run fails" help={FAILED_HELP}>
      <FailedRunControls />
    </SettingSection>
  );
}
