// Settings → Workflow: "Review rounds" (server: review-rounds.ts; the default and range in
// @kestrel/server/review-rounds). How many rounds a review of a session's own work runs between reviewer and
// author. The number in force is held once in the app store through useResource; what is typed is a draft until
// the screen's Save bar saves it, checked as it is typed with the same function the server uses. Drawn like the
// delegation limits beside it. Not Autopilot's rounds (Settings → Git → Autopilot).
import { useState } from 'react';
import { REVIEW_ROUNDS_LABEL, REVIEW_ROUNDS_RANGE, reviewRoundsProblem, type ReviewRoundsView } from '@kestrel/server/review-rounds';
import { ready, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import { useResource } from '../data/resources.ts';
import { act, call, OLDER_SERVER, putResource, RESTART_REASON } from '../store.ts';
import { useDraft } from '../unsaved.ts';
import { SettingSection } from './SettingHelp.tsx';

export const REVIEW_ROUNDS_PATH = '/api/review-rounds';
/** The part's id on the Workflow page, which Who does what links to. */
export const REVIEW_ROUNDS_ANCHOR = 'review-rounds';
const asView = (raw: unknown): Sourced<ReviewRoundsView> => ready(raw as ReviewRoundsView);

/** What a typed value means: blank is no number at all, so it is refused as one. */
const typed = (text: string): number => (text.trim() === '' ? Number.NaN : Number(text));

async function send(init: RequestInit): Promise<boolean> {
  const view = await act(() => call<ReviewRoundsView>(REVIEW_ROUNDS_PATH, init));
  if (view) putResource(REVIEW_ROUNDS_PATH, ready(view));
  return view !== undefined;
}

function RoundsForm({ view }: { view: ReviewRoundsView }) {
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? String(view.rounds);
  const problem = reviewRoundsProblem(typed(text));
  const changed = draft !== null && typed(draft) !== view.rounds;
  const save = async () => {
    const saved = await send({ method: 'PUT', body: JSON.stringify({ rounds: typed(text) }) });
    if (saved) setDraft(null);
    return saved;
  };
  const anchor = useDraft({ what: 'Review rounds', changed, problem, save, discard: () => setDraft(null) });
  const { min, max } = REVIEW_ROUNDS_RANGE;
  return (
    <>
      <div className="delegation-limit">
        <label htmlFor="review-rounds-input">{REVIEW_ROUNDS_LABEL}</label>
        <span className="delegation-limit-field">
          <input id="review-rounds-input" type="number" min={min} max={max} step={1} value={text} aria-invalid={problem !== null} onChange={(e) => setDraft(e.target.value)} />
          <span className="delegation-limit-default">
            Default {view.defaultRounds} · {min} to {max}
          </span>
        </span>
        {problem && <span className="delegation-limit-problem">{problem}</span>}
      </div>
      <span ref={anchor} className="draft-anchor" />
    </>
  );
}

function Controls() {
  const loaded = useResource(REVIEW_ROUNDS_PATH, asView).value;
  if (loaded.state !== 'ready') return <p className="settings-help">{loaded.state === 'loading' ? 'Loading…' : loaded.reason === RESTART_REASON ? OLDER_SERVER : loaded.reason}</p>;
  return <RoundsForm view={loaded.value} />;
}

const HELP = (
  <p className="settings-help">
    How many rounds a review of a session's own work runs: the reviewer's findings, the author's fixes, and another look, until the rounds are used up or nothing is left. What is still open after the last round stays on a card for you. A
    review already under way keeps the number it started with. Autopilot's rounds for a pull request are set in Git.
  </p>
);

export function ReviewRoundsSetting() {
  return (
    <SettingSection title="Review rounds" help={HELP} id={REVIEW_ROUNDS_ANCHOR}>
      <Controls />
    </SettingSection>
  );
}
