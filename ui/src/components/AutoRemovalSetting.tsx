// Settings → Git, beside "After a merge": worktrees removed by themselves when their work is safe elsewhere
// (server: shared/account-cleanup.ts, cleanup/auto.ts; worker-nodes.md 17.2). The account's, like the merge policy:
// a switch for worker nodes, one for desktops, and the idle days. The switches save as they change; the days are a
// draft under the page's Save bar. Held once in the app store through the same resource as the merge policy.
import { useEffect, useId, useState } from 'react';
import { IDLE_DAYS_DEFAULT, IDLE_DAYS_MAX, IDLE_DAYS_MIN, idleDaysProblem, type AutoRemoval } from '@kestrel/server/account-cleanup';
import { ready } from '@kestrel/agent-contract/shared/sourced';
import { useResource } from '../data/resources.ts';
import { useDraft } from '../unsaved.ts';
import { act, call, OLDER_SERVER, putResource, RESTART_REASON } from '../store.ts';
import { SettingSection } from './SettingHelp.tsx';
import { asCleanup, CLEANUP_PATH } from './CleanupPolicySetting.tsx';

const AUTO_PATH = '/api/cleanup-policy/auto';

const HELP = (
  <p className="settings-help">
    Marking a session complete or archiving it removes its worktree on every computer. With these switches on, Kestrel also removes a worktree by itself once its work is safe
    elsewhere: a day after its pull request is merged, or when nobody has used it for the number of days below. Only when nothing in it is uncommitted and every commit on its branch
    is pushed; the branch is kept, and a reply to the session checks the worktree out again. When a computer is nearly out of disk, it removes safe worktrees at once, however
    recently they were used. These settings are your account's, on every computer.
  </p>
);

function Controls() {
  const loaded = useResource(CLEANUP_PATH, asCleanup).value;
  const id = useId();
  const stored = loaded.state === 'ready' ? loaded.value.auto : null;
  const [text, setText] = useState('');
  useEffect(() => void (stored && setText(String(stored.idleDays))), [stored?.idleDays]);
  const days = text.trim() === '' ? NaN : Number(text);
  const problem = idleDaysProblem(days);
  const write = async (body: object): Promise<boolean> => {
    const answer = await act(() => call<{ auto: AutoRemoval }>(AUTO_PATH, { method: 'PUT', body: JSON.stringify(body) }));
    if (answer && loaded.state === 'ready') putResource(CLEANUP_PATH, ready({ ...loaded.value, auto: answer.auto }));
    return Boolean(answer);
  };
  const anchor = useDraft({ what: 'Idle days', changed: stored !== null && days !== stored.idleDays, problem, save: () => write({ idleDays: days }), discard: () => setText(String(stored?.idleDays ?? IDLE_DAYS_DEFAULT)) });
  if (loaded.state !== 'ready' || !stored) return <p className="settings-help">{loaded.state === 'loading' ? 'Loading…' : loaded.state === 'unavailable' && loaded.reason === RESTART_REASON ? OLDER_SERVER : loaded.state === 'unavailable' ? loaded.reason : ''}</p>;
  return (
    <>
      <fieldset className="notify-events">
        <legend>Remove worktrees whose work is safe elsewhere</legend>
        <label className="tag-rule-switch">
          <input type="checkbox" checked={stored.node} onChange={(e) => void write({ kind: 'node', on: e.target.checked })} />
          On worker nodes
        </label>
        <label className="tag-rule-switch">
          <input type="checkbox" checked={stored.desktop} onChange={(e) => void write({ kind: 'desktop', on: e.target.checked })} />
          On desktops
        </label>
      </fieldset>
      <div className="delegation-limit">
        <label htmlFor={id}>Remove after idle for</label>
        <span className="delegation-limit-field">
          <input id={id} type="number" min={IDLE_DAYS_MIN} max={IDLE_DAYS_MAX} step={1} inputMode="numeric" value={text} aria-invalid={problem !== null} onChange={(e) => setText(e.target.value)} />
          <span className="delegation-limit-default">days · default {IDLE_DAYS_DEFAULT}</span>
        </span>
        {problem && <span className="delegation-limit-problem">{problem}</span>}
      </div>
      <span ref={anchor} className="draft-anchor" />
    </>
  );
}

export function AutoRemovalSetting() {
  return (
    <SettingSection title="Worktrees removed by themselves" help={HELP}>
      <Controls />
    </SettingSection>
  );
}
