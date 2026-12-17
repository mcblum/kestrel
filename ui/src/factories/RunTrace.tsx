// A run's history on its page as Design drew it (design/run-trace, "History"): every visit in time order, connected
// down the left, each with its own recorded time (a date when the day changes), the attempt when a stage came round
// again, and its report folded under it; the step the run is on now last and drawn apart from what is recorded, with
// what can be done about it there. Enter or Space opens one event; Expand all opens every one.
import { useMemo, type ReactNode } from 'react';
import { useRemembered } from './remembered.ts';
import { ChevronRight } from 'lucide-react';
import type { Run } from '@kestrel/server/workflow-run';
import { opener, openSession } from '../route.ts';
import { PageSection } from '../components/PageSection.tsx';
import { receiptOf } from '../components/WorkflowAskCard.tsx';
import { ToneMark } from './RunMarks.tsx';
import { endedInFailure, traceOf, type TraceEvent } from './runTrace.ts';
import { clockOf, dayOf, sameDay } from './runWords.ts';

function CommandOutput({ output, storage }: { output: string; storage: string }) {
  const [expanded, show] = useRemembered(storage, '');
  const preview = output.split('\n', 6).join('\n').slice(0, 480);
  const long = preview.length < output.length;
  if (!output) return <p>No command output was recorded.</p>;
  return <>
    <pre className="trace-detail">{long && !expanded ? preview + '…' : output}</pre>
    {long && <button type="button" className="secondary-button small" aria-expanded={!!expanded}
      onClick={() => show(expanded ? '' : 'all')}>{expanded ? 'Show less' : 'Show all output'}</button>}
  </>;
}

function TraceRow({ storage, event, open, toggle, previous, children }: { storage: string; event: TraceEvent; open: boolean; toggle: () => void; previous: number; children?: ReactNode }) {
  const id = `trace-${event.key.replace(/[^\w-]/g, '-')}`;
  const day = sameDay(event.at, previous) ? null : dayOf(event.at);
  return <li className={`trace-event${event.live ? ' live' : ''}${open ? ' open' : ''}`}>
    <button type="button" className="trace-summary" aria-expanded={open} aria-controls={id} onClick={toggle}>
      <ToneMark tone={event.tone} label={event.live ? `Now: ${event.outcome}` : event.outcome} />
      <span className="trace-what">
        <b>{event.title}</b>{event.attempt > 1 && <span className="trace-attempt">Attempt {event.attempt}</span>}{event.live && <span className="trace-attempt">Now</span>}
        <span className="trace-line">{!event.command && open && !event.live ? event.outcome : event.line || (event.live ? event.outcome : 'No report was recorded.')}</span>
      </span>
      <time dateTime={new Date(event.at).toISOString()}>{day ? `${day} · ` : ''}{clockOf(event.at)}</time>
      <ChevronRight className="trace-chevron" size={14} aria-hidden />
    </button>
    {open && <div className="trace-report" id={id}>
      {event.command ? <CommandOutput output={event.command.output} storage={storage} />
        : !event.live && <p>{event.report || 'No report was recorded for this visit.'}</p>}
      {(event.next || event.session) && <p className="trace-links">
        {event.next && <span>Next · {event.next}</span>}
        {event.session && <a role="link" tabIndex={0} {...opener((newTab) => openSession(event.session!, newTab))}>Open session ↗</a>}
      </p>}
      {children}
    </div>}
  </li>;
}

/** The run's history; `live` is what can be done about the step it is on now, drawn under that step. */
export function RunTrace({ run, live }: { run: Run; live?: ReactNode }) {
  const events = traceOf(run, receiptOf);
  const failedAtEnd = endedInFailure(run);
  // Open by default: the step the run is on now, and the visit a stopped run failed at.
  const opensByDefault = (e: TraceEvent, i: number) => e.live || (failedAtEnd && i === events.length - 1);
  const [saved, remember] = useRemembered(`trace.${run.id}`, '[]');
  const opened = useMemo(() => {
    try { return new Map<string, boolean>(JSON.parse(saved)); } catch { return new Map<string, boolean>(); }
  }, [saved]);
  const setOpened = (next: Map<string, boolean>) => remember(JSON.stringify([...next]));
  const isOpen = (e: TraceEvent, i: number) => opened.get(e.key) ?? opensByDefault(e, i);
  const allOpen = events.length > 0 && events.every(isOpen);
  const setAll = (open: boolean) => setOpened(new Map(events.map((e) => [e.key, open])));
  return <PageSection title="Run history" className="run-trace"
    headingAction={events.length > 1 && <button type="button" className="secondary-button small" onClick={() => setAll(!allOpen)}>{allOpen ? 'Collapse all' : 'Expand all'}</button>}>
    {events.length === 0 ? <p className="note">Nothing has happened in this run yet.</p>
      : <ol className="trace">{events.map((e, i) => <TraceRow key={e.key} storage={`output.${run.id}.${e.key}`} event={e} open={isOpen(e, i)} previous={i === 0 ? run.startedAt : events[i - 1]!.at}
        toggle={() => setOpened(new Map(opened).set(e.key, !isOpen(e, i)))}>{e.live ? live : null}</TraceRow>)}</ol>}
  </PageSection>;
}
