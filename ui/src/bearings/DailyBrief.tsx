import { opener } from '../route.ts';
import { useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, Compass, ListChecks } from 'lucide-react';
import { doneCount, followupForMoment } from '@kestrel/server/followups';
import type { BearingsMomentRow, BearingsView } from '@kestrel/server/bearings-status';
import { DialogShell } from '../components/DialogShell.tsx';
import { useApp } from '../store.ts';
import { briefHeadline, type dailyBrief, type DailyStory } from './briefOutcomes.ts';
import { toasts } from '../toasts.ts';
import { bearingsActions } from './actions.ts';
import { openExchange } from './openExchange.ts';
import { MomentItem } from './MomentItem.tsx';
import { ThreadDrawing } from './ThreadDrawing.tsx';

function StoryLabel({ row }: { row: BearingsMomentRow }) {
  const project = useApp(s => s.workspace?.projects.find(p => p.id === row.projectId)?.name ??
    s.workspace?.archived.projects.find(p => p.id === row.projectId)?.name);
  const reference = (row.text + ' ' + (row.objective ?? '')).match(/\b(?:MR|PR)\s*[!#]\d+/i)?.[0];
  return <small>{[project, reference].filter(Boolean).join('  /  ') || row.kind}</small>;
}

function storySummary(group: DailyStory) {
  const lead = group.outcomes[0];
  if (!lead) return '';
  const themes = [...new Set(group.outcomes.map(row => row.objective).filter((name): name is string => !!name))];
  if (themes.length > 1) return new Intl.ListFormat(undefined, { style: 'long', type: 'conjunction' }).format(
    themes.length > 3 ? [...themes.slice(0, 2), `${themes.length - 2} more initiatives`] : themes
  ) + '.';
  return lead.brief?.summary ?? lead.text;
}

/** Still open shows three rows of three, and Show more brings in three more rows. */
const STILL_OPEN_PAGE = 9;

/** A Still open card's link to the followup made in its exchange, when there is one (design/bearings-followups/). */
function FollowupLink({ row, show }: { row: BearingsMomentRow; show: (id: string) => void }) {
  const followup = useApp((s) => (s.followups ? followupForMoment(s.followups.rows, row) : null));
  if (!followup) return null;
  return <button type="button" className="br-followup-link" aria-label={`View followup for ${followup.title}`}
    title={`${followup.title}: ${doneCount(followup)} of ${followup.items.length} complete`} onClick={() => show(followup.id)}>
    <ListChecks size={15} aria-hidden />
  </button>;
}

export function DailyBrief({ view, brief: { date, end, heading, stories, open }, showFollowup }: { view: BearingsView; brief: ReturnType<typeof dailyBrief>; showFollowup: (id: string) => void }) {
  const [expandedId, setExpanded] = useState('');
  const expanded = stories.find(group => group.id === expandedId);
  const [dismissing, setDismissing] = useState(false);
  async function dismiss(id: string) {
    setDismissing(true);
    try {
      if (await bearingsActions.dismissFollowUp(id, true)) {
        toasts.show('Follow-up dismissed', async () => { await bearingsActions.dismissFollowUp(id, false); });
      }
    } finally {
      setDismissing(false);
    }
  }
  const [openPages, setOpenPages] = useState(1);
  const visibleOpen = open.slice(0, openPages * STILL_OPEN_PAGE);
  const [selected, select] = useState('');
  const [outgoing, setOutgoing] = useState<DailyStory | null>(null);
  const index = Math.max(0, stories.findIndex(m => m.id === selected));
  const story = stories[index];
  function move(next: number) {
    if (!story || !stories[next]) return;
    setOutgoing(story);
    select(stories[next].id);
  }
  const dates = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: '2-digit' });
  const dateLabel = dates.formatRange(date, new Date(end - 1));
  const seed = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 1000;
  return <div className="br-daily">
    <section className="br-yesterday" aria-label={heading}>
      <header><h2>{heading}</h2><small>{dateLabel}</small></header>
      {story ? <>
        <div className="br-ribbon-layer"><ThreadDrawing seed={seed} count={stories.length} index={index}/></div>
        <div className="br-feature" aria-live="polite">
          {outgoing && outgoing.id !== story.id && <div key={'old-' + outgoing.id} className="br-feature-copy br-outgoing" aria-hidden="true">
            <small>{outgoing.outcomes.length} {outgoing.outcomes.length === 1 ? 'outcome' : 'outcomes'}</small><h3>{outgoing.title}</h3>
            <div className="br-feature-summary"><p>{storySummary(outgoing)}</p></div>
          </div>}
          <div key={story.id} className={outgoing ? "br-feature-copy br-incoming" : "br-feature-copy"} onAnimationEnd={() => setOutgoing(null)}><small>{story.outcomes.length} {story.outcomes.length === 1 ? 'outcome' : 'outcomes'}</small>
            <h3><button type="button" {...(story.outcomes.length === 1
              ? opener(newTab => openExchange(story.outcomes[0]!, newTab))
              : { onClick: () => setExpanded(story.id) })}>{story.title}</button></h3>
            <div className="br-feature-summary">
              <p>{storySummary(story)}</p>
              <button className="br-show-all" aria-haspopup="dialog" onClick={() => setExpanded(story.id)}>Show all</button>
            </div>
          </div>
        </div>
        <footer><span className="br-position">{stories.map((m, i) => <i key={m.id} data-active={i === index} />)} {index + 1} / {stories.length}</span>
          <div>
            <button disabled={!index} aria-label="Previous outcome" onClick={() => move(index - 1)}><ArrowLeft size={18}/></button>
            <button disabled={index + 1 >= stories.length} aria-label="Next outcome" onClick={() => move(index + 1)}><ArrowRight size={18}/></button>
          </div>
        </footer>
      </> : <p className="br-no-story">No outcomes recorded {heading === 'Yesterday' ? 'yesterday' : heading}.</p>}
    </section>
    {expanded && <DialogShell icon={<Compass size={20} />} eyebrow={heading} title={expanded.title}
      busy={false} dismissOnBackdrop closeLabel="Close" onClose={() => setExpanded('')} actions={null}>
      <ul className="br-day-outcomes">{expanded.outcomes.map(row =>
        <li key={row.id} className="br-feed br-individual">
          <MomentItem moment={row} open={(moment, newTab) => {
            openExchange(moment, newTab);
            setExpanded('');
          }} />
        </li>
      )}</ul>
    </DialogShell>}
    <section className="br-ongoing"><h2>Still open</h2>
      {open.length ? <div>{visibleOpen.map(m => <article key={m.id}><div className="br-open-head"><StoryLabel row={m} /><FollowupLink row={m} show={showFollowup} /></div>
        <h3>{briefHeadline(m)}</h3><p>{m.brief?.summary ?? m.text}</p>
        <footer>
          <button {...opener(newTab => openExchange(m, newTab))}>Resume session <ArrowUpRight size={14}/></button>
          <button className="br-dismiss-follow-up" disabled={dismissing} onClick={() => void dismiss(m.id)}>Dismiss</button>
        </footer>
      </article>)}</div> : <p>No outstanding follow-ups recorded.</p>}
      {visibleOpen.length < open.length && <button className="secondary-button small br-more" onClick={() => setOpenPages(pages => pages + 1)}>Show more</button>}
    </section>
  </div>;
}
