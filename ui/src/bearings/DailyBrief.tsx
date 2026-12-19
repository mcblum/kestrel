import { openSession, opener } from '../route.ts';
import { useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, ChevronDown, Compass, ListChecks } from 'lucide-react';
import { doneCount, followupForMoment } from '@kestrel/server/followups';
import type { BearingsMomentRow, BearingsView, DailyFeature } from '@kestrel/server/bearings-status';
import { menuOpenFrom, openFrom } from '../components/controls/anchor.ts';
import { DialogShell } from '../components/DialogShell.tsx';
import { ready } from '@kestrel/agent-contract/shared/sourced';
import { useResource } from '../data/resources.ts';
import { useApp } from '../store.ts';
import { briefHeadline, recapSteps, type dailyBrief, type DailyStory } from './briefOutcomes.ts';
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

const asDailySessions = (raw: unknown) => ready(raw as DailyFeature[]);

function RecapHeading({ feature }: { feature: DailyFeature }) {
  const { title, sessions } = feature;
  const wasOpen = useRef(false);
  if (sessions.length === 1) {
    const session = sessions[0]!;
    return <h4><button type="button" title={session.title} {...opener(newTab => openSession(session.id, newTab))}>
      {title} <ArrowUpRight size={14} aria-hidden />
    </button></h4>;
  }
  return <h4>
    <button type="button" className="br-recap-heading" aria-haspopup="menu"
      onPointerDown={event => { wasOpen.current = menuOpenFrom(event.currentTarget); }}
      onClick={event => {
        if (!wasOpen.current || event.detail === 0) {
          openFrom(event.currentTarget, sessions.map(session => ({ id: session.id, label: session.title })),
            item => openSession(item.id));
        }
        wasOpen.current = false;
      }}>
      <span>{title}</span>
      <span className="br-recap-sessions">{sessions.length} sessions <ChevronDown size={13} aria-hidden /></span>
    </button>
  </h4>;
}

function SessionRecap({ start, end, seed, refreshKey, showFollowup }: {
  start: number; end: number; seed: number; refreshKey: string; showFollowup: (id: string) => void;
}) {
  const followups = useApp(s => s.followups?.rows);
  const { value, refresh } = useResource(`/api/bearings/daily-sessions?start=${start}&end=${end}`, asDailySessions, refreshKey, undefined, true);
  return <>
    <div className="br-ribbon-layer br-quiet-ribbon"><ThreadDrawing seed={seed} count={1} index={0} /></div>
    <div className="br-session-recap" aria-live="polite">
      {value.state === 'loading' ? <p>Reading session activity…</p>
        : value.state === 'unavailable' ? <><p>{value.reason}</p><button onClick={() => void refresh()}>Try again</button></>
        : value.value.length ? <>
          <h3>What you worked on</h3>
          <ul>{value.value.map(feature => {
            const { next, lists } = recapSteps(feature, followups ?? []);
            return <li key={feature.title}>
              <RecapHeading feature={feature} />
              {feature.summary && <p>{feature.summary}</p>}
              {(next || lists.length > 0) && <div className="br-recap-next">
                <div className="br-recap-actions">
                  <small>Next up</small>
                  {lists.map(list => <button key={list.id} type="button" onClick={() => showFollowup(list.id)}
                    aria-label={`View followup for ${list.title}`} title={list.title}>
                    <ListChecks size={14} aria-hidden /> {lists.length === 1 ? 'View followup' : list.title}
                  </button>)}
                </div>
                {next && <p>{next}</p>}
              </div>}
            </li>;
          })}</ul>
        </> : <><h3>A quiet stretch</h3><p>No session activity recorded for this period.</p></>}
    </div>
  </>;
}

export function DailyBrief({ view, brief: { date, end, heading, stories, open, progressOnly }, showFollowup }: { view: BearingsView; brief: ReturnType<typeof dailyBrief>; showFollowup: (id: string) => void }) {
  const [expandedId, setExpanded] = useState('');
  const storyLabel = (story: DailyStory) => progressOnly ? 'Work in progress' : `${story.outcomes.length} ${story.outcomes.length === 1 ? 'outcome' : 'outcomes'}`;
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
            <small>{storyLabel(outgoing)}</small><h3>{outgoing.title}</h3>
            <div className="br-feature-summary"><p>{storySummary(outgoing)}</p></div>
          </div>}
          <div key={story.id} className={outgoing ? "br-feature-copy br-incoming" : "br-feature-copy"} onAnimationEnd={() => setOutgoing(null)}><small>{storyLabel(story)}</small>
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
            <button disabled={!index} aria-label="Previous story" onClick={() => move(index - 1)}><ArrowLeft size={18}/></button>
            <button disabled={index + 1 >= stories.length} aria-label="Next story" onClick={() => move(index + 1)}><ArrowRight size={18}/></button>
          </div>
        </footer>
      </> : <SessionRecap showFollowup={showFollowup} start={+date} end={end} seed={seed} refreshKey={JSON.stringify([view.recapStamp, view.status.since, view.status.includeImported, view.status.keptOffNote, view.hiddenBearings, view.status.lastRead?.at])} />}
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
