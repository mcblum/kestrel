import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Compass, Ellipsis } from 'lucide-react';
import { menuOpenFrom, openFrom } from '../components/controls/anchor.ts';
import { dailyBrief } from '../bearings/briefOutcomes.ts';
import { DailyBrief } from '../bearings/DailyBrief.tsx';
import { BearingsFeed } from '../bearings/BearingsFeed.tsx';
import { toasts } from '../toasts.ts';
import { useApp } from '../store.ts';
import { BearingsFrame } from '../bearings/BearingsFrame.tsx';
import { bearingsActions, useBackfillCount, useBearings } from '../bearings/actions.ts';
import { backfillOffer, OFF_STATE_TEXT, pageStateOf, plural, statusLineOf, workPeriodBounds } from '../bearings/liveView.ts';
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
  const [activity, setActivity] = useState(false);
  const [grouped, setGrouped] = useState(false);
  const hasSessions = useApp((s) => (s.workspace?.sessions.length ?? 0) + (s.workspace?.archived.sessions.length ?? 0) > 0);
  const state = pageStateOf(view, hasSessions);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const next = new Date(now);
    next.setHours(24, 0, 0, 0);
    const timer = setTimeout(() => setNow(new Date()), Math.max(0, next.getTime() - Date.now()));
    return () => clearTimeout(timer);
  }, [now]);
  const [limit, setLimit] = useState(5);
  const brief = state === 'moments' && view && !activity ? dailyBrief(view, now, limit) : null;
  const line = view ? statusLineOf(view.status) : null;
  return (
    <BearingsFrame
      title={state === 'moments' ? (activity ? 'Activity' : 'Bearings') : undefined}
      actions={view?.status.on && <>
        {state === 'moments' && <button className="secondary-button small" onClick={() => setActivity(!activity)}>{activity ? 'Back to Bearings' : 'View activity'}</button>}
        <BearingsMenu hasMoments={state === 'moments'} reading={view.status.reading}
          yesterday={brief ? { count: brief.stories.length, limit, setLimit, now } : undefined} />
      </>}
      line={line}
    >
      {state === 'loading' ? (
        <p className="br-muted">Loading…</p>
      ) : state === 'off' ? (
        <SwitchedOff keptOffNote={view!.status.keptOffNote} />
      ) : state === 'moments' ? (
        activity ? <BearingsFeed view={view!} grouped={grouped} setGrouped={setGrouped} /> : <DailyBrief view={view!} brief={brief!} />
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

function BearingsMenu({ hasMoments, reading, yesterday }: {
  hasMoments: boolean;
  reading: boolean;
  yesterday?: { count: number; limit: number; setLimit(limit: number): void; now: Date };
}) {
  const [requesting, setRequesting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const wasOpen = useRef(false);
  async function regenerate() {
    setRequesting(true);
    try {
      const count = await bearingsActions.regenerateCount();
      if (!count) return;
      if (!count.moments) {
        toasts.show('No eligible saved moments to regroup');
        return;
      }
      if (window.confirm(`Rewrite summaries for ${plural(count.moments, 'moment')} from ${plural(count.sessions, 'session')} across all dates? Allow at least ${plural(count.asks, 'model ask')} on your plan. Long moments or retries can use more.`)) await bearingsActions.regenerate();
    } finally {
      setRequesting(false);
    }
  }
  return <button type="button" className="secondary-button small header-more" aria-label="Bearings options" title="Bearings options" aria-haspopup="menu"
    onPointerDown={event => { wasOpen.current = menuOpenFrom(event.currentTarget); }}
    onClick={event => {
      if (!wasOpen.current || event.detail === 0) openFrom(event.currentTarget, [
        ...(yesterday ? [
          { id: 'regenerate-day', label: 'Regenerate yesterday', disabled: requesting || reading },
          { id: 'pare', label: 'Pare down', disabled: yesterday.count <= 1 },
          ...(yesterday.limit < 5 ? [{ id: 'reset', label: 'Reset grouping' }] : []),
        ] : []),
        ...(hasMoments ? [{ id: 'regenerate', label: 'Regenerate bearings', separatorBefore: !!yesterday, disabled: requesting || reading }] : []),
        { id: 'refresh', label: refreshing ? 'Refreshing…' : 'Refresh', disabled: refreshing },
        { id: 'settings', label: 'Bearings settings', separatorBefore: true },
      ], item => {
        if (item.id === 'regenerate-day' && yesterday) {
          setRequesting(true);
          void bearingsActions.regenerateDay(...workPeriodBounds('yesterday', yesterday.now)).finally(() => setRequesting(false));
        }
        if (item.id === 'pare' && yesterday) yesterday.setLimit(Math.min(3, yesterday.count - 1));
        if (item.id === 'reset') yesterday?.setLimit(5);
        if (item.id === 'regenerate') void regenerate();
        if (item.id === 'refresh') {
          setRefreshing(true);
          void bearingsActions.refresh().finally(() => setRefreshing(false));
        }
        if (item.id === 'settings') openBearingsSettings();
      });
      wasOpen.current = false;
    }}><Ellipsis aria-hidden /></button>;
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
