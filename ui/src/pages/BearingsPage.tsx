import { lazy, Suspense, useState } from 'react';
import { Compass, RotateCw } from 'lucide-react';
import { BearingsFeed } from '../bearings/BearingsFeed.tsx';
import { toasts } from '../toasts.ts';
import { useApp } from '../store.ts';
import { BearingsFrame } from '../bearings/BearingsFrame.tsx';
import { bearingsActions, useBackfillCount, useBearings } from '../bearings/actions.ts';
import { backfillOffer, OFF_STATE_TEXT, pageStateOf, plural, statusLineOf } from '../bearings/liveView.ts';
import { openBearingsSettings } from '../bearings/settingsLink.ts';
import '../bearings/bearings.css';

const Sample = import.meta.env.DEV && new URLSearchParams(location.search).has('bearings-preview')
  ? lazy(() => import('../bearings/SamplePage.tsx').then((m) => ({ default: m.SamplePage })))
  : null;

export function BearingsPage({ threadId }: { threadId?: string }) {
  if (Sample) {
    return <Suspense fallback={<p className="br-muted">Loading preview…</p>}><Sample threadId={threadId} /></Suspense>;
  }
  return <LivePage />;
}

function LivePage() {
  const view = useBearings();
  const [grouped, setGrouped] = useState(true);
  const [requesting, setRequesting] = useState(false);
  const hasSessions = useApp((s) => (s.workspace?.sessions.length ?? 0) + (s.workspace?.archived.sessions.length ?? 0) > 0);
  const state = pageStateOf(view, hasSessions);
  const line = view ? statusLineOf(view.status) : null;
  return (
    <BearingsFrame
      title={state === 'moments' ? (grouped ? 'Bearings' : 'Recent moments') : undefined}
      actions={view?.status.on && <>
        {state === 'moments' && (
          <button className="secondary-button small" disabled={requesting || view.status.reading}
            title="Rebuild groups from saved moments across all dates"
            onClick={async () => {
              setRequesting(true);
              try {
                const count = await bearingsActions.regenerateCount();
                if (!count) return;
                if (!count.moments) {
                  toasts.show('No eligible saved moments to regroup');
                  return;
                }
                if (!window.confirm(`Regroup ${plural(count.moments, 'moment')} from ${plural(count.sessions, 'session')} across all dates? Allow at least ${plural(count.asks, 'model ask')} on your plan. Long moments or retries can use more.`)) return;
                if (await bearingsActions.regenerate()) setGrouped(true);
              } finally {
                setRequesting(false);
              }
            }}>
            Regenerate bearings
          </button>
        )}
        <RefreshButton />
      </>}
      line={line}
    >
      {state === 'loading' ? (
        <p className="br-muted">Loading…</p>
      ) : state === 'off' ? (
        <SwitchedOff keptOffNote={view!.status.keptOffNote} />
      ) : state === 'moments' ? (
        <BearingsFeed view={view!} grouped={grouped} setGrouped={setGrouped} />
      ) : (
        <div className="empty">
          <h2>Nothing to show yet.</h2>
          {state === 'nothing-read' && (
            <>
              <p>Bearings reads a conversation a few minutes after its turn ends.</p>
              <button className="secondary-button" onClick={() => openBearingsSettings('earlier')}>
                Read earlier sessions
              </button>
            </>
          )}
        </div>
      )}
    </BearingsFrame>
  );
}

/** Refresh: says so at once, and a refusal's reason shows in the toast stack. */
function RefreshButton() {
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    await bearingsActions.refresh();
    setRefreshing(false);
  };
  return (
    <button className="secondary-button small" disabled={refreshing} onClick={() => void refresh()}>
      <RotateCw />
      {refreshing ? 'Refreshing…' : 'Refresh'}
    </button>
  );
}

function SwitchedOff({ keptOffNote }: { keptOffNote: string | null }) {
  const count = useBackfillCount('7');
  const [also, setAlso] = useState(true);
  const offer = backfillOffer(count);
  return (
    <div className="empty">
      <Compass className="br-compass" aria-hidden />
      <h2>Pick up where you left off</h2>
      <p>{OFF_STATE_TEXT}</p>
      <p>
        <label>
          <input type="checkbox" checked={offer.enabled && also} disabled={!offer.enabled} onChange={(e) => setAlso(e.target.checked)} /> {offer.text}
        </label>
      </p>
      {offer.reason && <p className="br-muted">{offer.reason}</p>}
      <button className="primary-button" onClick={() => void bearingsActions.setOn(true, offer.enabled && also ? { days: '7' } : undefined)}>
        Turn on
      </button>
      {keptOffNote && <p>{keptOffNote}</p>}
    </div>
  );
}
