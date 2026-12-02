import { useState } from 'react';
import type { BearingsView } from '@kestrel/server/bearings-status';
import { toasts } from '../toasts.ts';
import { bearingsActions } from './actions.ts';
import { matchingMoments, momentsByBearing, momentsShown, plural, type MomentStatus, type WorkPeriod } from './liveView.ts';
import { MomentItem } from './MomentItem.tsx';
import { openExchange } from './openExchange.ts';

export function BearingsFeed({ view, grouped, setGrouped }: {
  view: BearingsView;
  grouped: boolean;
  setGrouped: (grouped: boolean) => void;
}) {
  const [status, setStatus] = useState<MomentStatus>('all');
  const [period, setPeriod] = useState<WorkPeriod>('any');
  const [kind, setKind] = useState('');
  const [pages, setPages] = useState(1);
  const [pending, setPending] = useState<string | null>(null);
  const matching = matchingMoments(view, status, kind, period);
  const groups = grouped ? momentsByBearing(matching) : [];
  const pageSize = view.status.settings.limits.threadsAPage;
  const rows = momentsShown(matching, pages, pageSize);
  const bearings = momentsShown(groups, pages, pageSize);
  const updateHidden = async (id: string, hide: boolean) => {
    setPending(id);
    try {
      if (await bearingsActions.setHidden(id, hide)) {
        toasts.show(hide ? 'Bearing hidden' : 'Bearing restored', async () => {
          await bearingsActions.setHidden(id, !hide);
        });
      }
    } finally {
      setPending(null);
    }
  };

  return (
    <section className="br-content">
      <div className="br-views">
        <div className="br-layout" role="group" aria-label="View">
          {[false, true].map((mode) => (
            <button key={String(mode)} className="secondary-button small" aria-pressed={grouped === mode}
              onClick={() => { setGrouped(mode); setPages(1); }}>
              {mode ? 'Grouped' : 'Whole list'}
            </button>
          ))}
        </div>
        <div className="br-filters">
          <select aria-label="Period" value={period} onChange={(e) => { setPeriod(e.target.value as WorkPeriod); setPages(1); }}>
            <option value="any">Any time</option>
            <option value="yesterday">Yesterday</option>
            <option value="last-week">Last week</option>
          </select>
          <select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value as MomentStatus); setPages(1); }}>
            <option value="all">All work</option>
            <option value="open">Open</option>
            <option value="completed">Completed</option>
            <option value="hidden">Hidden</option>
          </select>
          <select aria-label="Kind" value={kind} onChange={(e) => { setKind(e.target.value); setPages(1); }}>
            <option value="">All kinds</option>
            <option value="decision">Decision</option>
            <option value="change">Change</option>
            <option value="deferred">Deferred</option>
          </select>
        </div>
      </div>
      {matching.length === 0 ? <p className="br-muted">No matching moments.</p> : grouped ? (
        <div className="br-groups">
          {bearings.shown.map(([id, moments]) => {
            const lead = moments[0]!;
            return (
              <div key={id} className="br-group">
                {lead.objective ? <details className="br-feed">
                  <summary>
                    <span className="br-caret" aria-hidden="true" />
                    <span>
                      <strong>{lead.objective}</strong>
                      <small>{plural(moments.length, 'moment')} · {lead.brief?.role === 'omit' ? lead.text : lead.brief?.summary ?? lead.text}</small>
                    </span>
                  </summary>
                  {moments.map((m) => <MomentItem key={m.id} moment={m} open={openExchange} />)}
                </details> : <div className="br-feed br-individual"><MomentItem moment={lead} open={openExchange} /></div>}
                {lead.bearingId && (
                  <button className="secondary-button small br-dismiss" disabled={pending !== null}
                    onClick={() => void updateHidden(id, status !== 'hidden')}>
                    {status === 'hidden' ? 'Restore' : 'Hide'}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="br-groups">
          {rows.shown.map((m) => <div className="br-feed br-individual" key={m.id}><MomentItem moment={m} open={openExchange} /></div>)}
        </div>
      )}
      {(grouped ? bearings.more : rows.more) && (
        <button className="secondary-button small br-more" onClick={() => setPages((n) => n + 1)}>
          Show more
        </button>
      )}
    </section>
  );
}
