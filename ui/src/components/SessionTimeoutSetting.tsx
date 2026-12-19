import { useState } from 'react';
import { DEFAULT_TIMEOUT_MINUTES, MAX_TIMEOUT_MINUTES, TIMEOUT_PROBLEM, validTimeoutMinutes } from '@kestrel/agent-contract/shared/session-timeout';
import { ready, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import { useResource } from '../data/resources.ts';
import { act, call, OLDER_SERVER, putResource, RESTART_REASON } from '../store.ts';
import { useDraft } from '../unsaved.ts';
import { SettingSection } from './SettingHelp.tsx';

const TIMEOUT_PATH = '/api/session-timeout';
interface TimeoutView { minutes: number }
const asView = (raw: unknown): Sourced<TimeoutView> => ready(raw as TimeoutView);

/** What a typed value means: blank is no number at all, so it is refused as one. */
const typed = (text: string): number => (text.trim() === '' ? Number.NaN : Number(text));

async function send(init: RequestInit): Promise<boolean> {
  const view = await act(() => call<TimeoutView>(TIMEOUT_PATH, init));
  if (view) putResource(TIMEOUT_PATH, ready(view));
  return view !== undefined;
}

function TimeoutForm({ view }: { view: TimeoutView }) {
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? String(view.minutes);
  const problem = validTimeoutMinutes(typed(text)) ? null : TIMEOUT_PROBLEM;
  const changed = draft !== null && typed(draft) !== view.minutes;
  const save = async () => {
    const saved = await send({ method: 'PUT', body: JSON.stringify({ minutes: typed(text) }) });
    if (saved) setDraft(null);
    return saved;
  };
  const anchor = useDraft({ what: 'Session inactivity timeout', changed, problem, save, discard: () => setDraft(null) });
  return (
    <>
      <div className="delegation-limit">
        <label htmlFor="session-timeout-input">Minutes without activity</label>
        <span className="delegation-limit-field">
          <input id="session-timeout-input" type="number" min={1} max={MAX_TIMEOUT_MINUTES} step={1} value={text} aria-invalid={problem !== null} onChange={(e) => setDraft(e.target.value)} />
          <span className="delegation-limit-default">
            Default {DEFAULT_TIMEOUT_MINUTES} minutes
          </span>
        </span>
        {problem && <span className="delegation-limit-problem">{problem}</span>}
      </div>
      <span ref={anchor} className="draft-anchor" />
    </>
  );
}

function Controls() {
  const loaded = useResource(TIMEOUT_PATH, asView).value;
  if (loaded.state !== 'ready') return <p className="settings-help">{loaded.state === 'loading' ? 'Loading…' : loaded.reason === RESTART_REASON ? OLDER_SERVER : loaded.reason}</p>;
  return <TimeoutForm view={loaded.value} />;
}

const HELP = (
  <p className="settings-help">
    Kestrel stops a turn when its agent has been silent for this long. Waiting for your approval or for background work pauses the timer.
    New sessions sent to another computer carry this limit. It also sets how long Kestrel waits for a delegated worker to reconnect.
  </p>
);

export function SessionTimeoutSetting() {
  return (
    <SettingSection title="Session inactivity timeout" help={HELP}>
      <Controls />
    </SettingSection>
  );
}
