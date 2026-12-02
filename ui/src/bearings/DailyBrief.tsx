import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, Compass } from 'lucide-react';
import type { BearingsMomentRow, BearingsView } from '@kestrel/server/bearings-status';
import { DialogShell } from '../components/DialogShell.tsx';
import { useApp } from '../store.ts';
import { briefHeadline, dailyBrief } from './briefOutcomes.ts';
import { toasts } from '../toasts.ts';
import { bearingsActions } from './actions.ts';
import { openExchange } from './openExchange.ts';
import { ThreadDrawing } from './ThreadDrawing.tsx';

function StoryLabel({ row }: { row: BearingsMomentRow }) {
  const project = useApp(s => s.workspace?.projects.find(p => p.id === row.projectId)?.name ??
    s.workspace?.archived.projects.find(p => p.id === row.projectId)?.name);
  const reference = (row.text + ' ' + (row.objective ?? '')).match(/\b(?:MR|PR)\s*[!#]\d+/i)?.[0];
  return <small>{[project, reference].filter(Boolean).join('  /  ') || row.kind}</small>;
}

export function DailyBrief({ view }: { view: BearingsView }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const next = new Date(now);
    next.setHours(24, 0, 0, 0);
    const timer = setTimeout(() => setNow(new Date()), Math.max(0, next.getTime() - Date.now()));
    return () => clearTimeout(timer);
  }, [now]);
  const { date, stories, open } = dailyBrief(view, now);
  const [expanded, setExpanded] = useState<BearingsMomentRow | null>(null);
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
  const visibleOpen = open.slice(0, openPages * view.status.settings.limits.threadsAPage);
  const [selected, select] = useState('');
  const [outgoing, setOutgoing] = useState<BearingsMomentRow | null>(null);
  const index = Math.max(0, stories.findIndex(m => m.id === selected));
  const story = stories[index];
  const headline = story && briefHeadline(story);
  const copy = useRef<HTMLDivElement>(null);
  const [clipped, setClipped] = useState<'headline' | 'summary' | null>(null);
  useLayoutEffect(() => {
    const node = copy.current;
    if (!node) return;
    const parts = node.querySelectorAll<HTMLElement>('h3 button, p');
    const measure = () => {
      for (const part of parts) {
        const previewHeight = part.getBoundingClientRect().height;
        part.style.webkitLineClamp = 'unset';
        const fullHeight = part.getBoundingClientRect().height;
        part.style.removeProperty('-webkit-line-clamp');
        if (fullHeight > previewHeight + 1) {
          setClipped(part.tagName === 'BUTTON' ? 'headline' : 'summary');
          return;
        }
      }
      setClipped(null);
    };
    measure();
    const observer = new ResizeObserver(measure);
    parts.forEach(part => observer.observe(part));
    return () => observer.disconnect();
  }, [story]);
  function move(next: number) {
    if (!story || !stories[next]) return;
    setOutgoing(story);
    select(stories[next].id);
  }
  const seed = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 1000;
  return <div className="br-daily">
    <section className="br-yesterday" aria-label="Yesterday">
      <header><h2>Yesterday</h2><small>{date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: '2-digit' })}</small></header>
      {story ? <>
        <div className="br-ribbon-layer"><ThreadDrawing seed={seed} count={stories.length} index={index}/></div>
        <div className="br-feature" aria-live="polite">
          {outgoing && outgoing.id !== story.id && <div key={'old-' + outgoing.id} className="br-feature-copy br-outgoing" aria-hidden="true">
            <StoryLabel row={outgoing}/><h3>{briefHeadline(outgoing)}</h3>
            <p>{outgoing.brief?.summary ?? outgoing.text}</p>
          </div>}
          <div ref={copy} key={story.id} className={outgoing ? "br-feature-copy br-incoming" : "br-feature-copy"} onAnimationEnd={() => setOutgoing(null)}><StoryLabel row={story} />
            <h3><button title={clipped === 'headline' ? headline : undefined} onClick={e => openExchange(story, e.metaKey || e.ctrlKey)}>{headline}</button></h3>
            <p>{story.brief?.summary ?? story.text}</p>
            <button disabled={!clipped} className="br-show-all" aria-haspopup="dialog" onClick={() => setExpanded(story)}>Show all</button>
          </div>
        </div>
        <footer><span className="br-position">{stories.slice(0, 6).map((m, i) => <i key={m.id} data-active={i === Math.min(index, 5)} />)} {index + 1} / {stories.length}</span>
          <div>
            <button disabled={!index} aria-label="Previous outcome" onClick={() => move(index - 1)}><ArrowLeft size={18}/></button>
            <button disabled={index + 1 >= stories.length} aria-label="Next outcome" onClick={() => move(index + 1)}><ArrowRight size={18}/></button>
          </div>
        </footer>
      </> : <p className="br-no-story">No outcomes recorded yesterday.</p>}
    </section>
    {expanded && <DialogShell icon={<Compass size={20} />} eyebrow="Yesterday" title={briefHeadline(expanded)}
      busy={false} closeLabel="Close" onClose={() => setExpanded(null)} actions={<button type="button" className="primary-button" onClick={e => {
        openExchange(expanded, e.metaKey || e.ctrlKey);
        setExpanded(null);
      }}>Open session</button>}>
      <p className="br-full-summary">{expanded.brief?.summary ?? expanded.text}</p>
    </DialogShell>}
    <section className="br-ongoing"><h2>Still open</h2>
      {open.length ? <div>{visibleOpen.map(m => <article key={m.id}><StoryLabel row={m} />
        <h3>{briefHeadline(m)}</h3><p>{m.brief?.summary ?? m.text}</p>
        <footer>
          <button onClick={e => openExchange(m, e.metaKey || e.ctrlKey)}>Resume session <ArrowUpRight size={14}/></button>
          <button className="br-dismiss-follow-up" disabled={dismissing} onClick={() => void dismiss(m.id)}>Dismiss</button>
        </footer>
      </article>)}</div> : <p>No outstanding follow-ups recorded.</p>}
      {visibleOpen.length < open.length && <button className="secondary-button small br-more" onClick={() => setOpenPages(pages => pages + 1)}>Show more</button>}
    </section>
  </div>;
}
