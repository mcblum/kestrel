import { lazy, Suspense, useMemo, useState } from 'react';
import { Compass, RotateCw } from 'lucide-react';
import type { BearingsMomentRow } from '@kestrel/server/bearings-status';
import { useApp } from '../store.ts';
import { BearingsFrame } from '../bearings/BearingsFrame.tsx';
import { bearingsActions, useBackfillCount, useBearings } from '../bearings/actions.ts';
import { backfillOffer, momentsShown, OFF_STATE_TEXT, pageStateOf, statusLineOf } from '../bearings/liveView.ts';
import { MomentItem } from '../bearings/MomentItem.tsx';
import { openExchange } from '../bearings/openExchange.ts';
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
  const hasSessions = useApp((s) => (s.workspace?.sessions.length ?? 0) + (s.workspace?.archived.sessions.length ?? 0) > 0);
  const state = pageStateOf(view, hasSessions);
  const line = view ? statusLineOf(view.status) : null;
  return (
    <BearingsFrame
      title={state === 'moments' ? 'Recent moments' : undefined}
      actions={view?.status.on && <RefreshButton />}
      line={line}
    >
      {state === 'loading' ? (
        <p className="br-muted">Loading…</p>
      ) : state === 'off' ? (
        <SwitchedOff keptOffNote={view!.status.keptOffNote} />
      ) : state === 'moments' ? (
        <Moments moments={view!.moments} pageSize={view!.status.settings.limits.threadsAPage} />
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

/** The recent moments by time, `pageSize` a page; how many pages are shown is this view's alone and not saved. */
function Moments({ moments, pageSize }: { moments: readonly BearingsMomentRow[]; pageSize: number }) {
  const [pages, setPages] = useState(1);
  const { shown, more } = useMemo(() => momentsShown(moments, pages, pageSize), [moments, pages, pageSize]);
  return (
    <section className="br-content">
      <div className="br-feed">
        {shown.map((m) => <MomentItem key={m.id} moment={m} open={openExchange} />)}
      </div>
      {more && (
        <button className="secondary-button small br-more" onClick={() => setPages((n) => n + 1)}>
          Show more
        </button>
      )}
    </section>
  );
}
