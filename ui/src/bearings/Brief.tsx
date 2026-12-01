import { useState, type ReactNode } from 'react';
import type { Moment, Thread } from './sample';
import type { bearingsBrief } from './view';

function ago(now: number, at: number) {
  const minutes = Math.max(1, Math.floor((now - at) / 60000));
  const [n, unit] =
    minutes >= 1440
      ? ([Math.floor(minutes / 1440), 'day'] as const)
      : minutes >= 60
        ? ([Math.floor(minutes / 60), 'hour'] as const)
        : ([minutes, 'minute'] as const);
  const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
  return (words[n] ?? n) + ' ' + unit + (n === 1 ? '' : 's') + ' ago';
}

export function Brief({
  brief,
  now,
  first,
  threadId,
  expand,
  card,
  row,
  open,
  refreshControl,
  waiting,
}: {
  brief: ReturnType<typeof bearingsBrief>;
  now: number;
  first: boolean;
  threadId?: string;
  expand: (id?: string) => void;
  card: (t: Thread) => ReactNode;
  row: (m: Moment) => ReactNode;
  open: (m: Moment) => void;
  refreshControl: ReactNode;
  waiting: boolean;
}) {
  const [citation, setCitation] = useState('');
  const { pickup } = brief;
  return (
    <div className="br-brief">
      <header>
        <small>{new Date(now).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })}</small>
        <h2>Where things stand</h2>
        {refreshControl}
      </header>
      {brief.open.length > 0 && (
        <section>
          <h3>Still open</h3>
          {brief.open.map(({ thread, moment }, i) => (
            <article key={thread.id}>
              <h4 className={i === 0 ? 'br-headline' : ''}>
                <button aria-expanded={threadId === thread.id} onClick={() => expand(threadId === thread.id ? undefined : thread.id)}>
                  {thread.title}
                </button>
              </h4>
              <p>
                {moment.text} <span>This came up {ago(now, moment.at)}.</span>
              </p>
              <footer>
                <button disabled={waiting} onClick={() => open(moment)}>
                  Open session →
                </button>
                <small>{moment.project.name}</small>
              </footer>
              {threadId === thread.id && card(thread)}
            </article>
          ))}
        </section>
      )}
      {brief.moved.length > 0 && (
        <section>
          <h3>{first ? 'Since Bearings was switched on' : 'Since your last visit'}</h3>
          {brief.moved.map(({ thread, text, cites, at }) => (
            <article key={thread.id}>
              <h4>{thread.title}</h4>
              <p>
                {text} <span>{ago(now, at).replace(/^./, (c) => c.toUpperCase())}.</span>
              </p>
              <footer>
                <button aria-expanded={citation === thread.id} onClick={() => setCitation(citation === thread.id ? '' : thread.id)}>
                  View {[...new Set(cites.map((m) => m.kind))].join(' and ')} →
                </button>
                <small>{[...new Set(cites.map((m) => m.project.name))].join(' · ')}</small>
              </footer>
              {citation === thread.id && cites.map((m) => row(m))}
            </article>
          ))}
        </section>
      )}
      {pickup && (
        <section>
          <h3>Pick up where you left off</h3>
          <h4>{pickup.thread.title}</h4>
          <p>
            {pickup.text} <span>Last worked on {ago(now, pickup.moment.at)}.</span>
          </p>
          <footer>
            <button disabled={waiting} onClick={() => open(pickup.moment)}>
              Resume session →
            </button>
            <small>{pickup.moment.project.name}</small>
          </footer>
        </section>
      )}
      {!pickup && !brief.moved.length && !brief.open.length && (
        <section>
          <h4>Nothing left hanging.</h4>
          <p>Nothing was put off, and nothing has moved since you were last here.</p>
        </section>
      )}
    </div>
  );
}
