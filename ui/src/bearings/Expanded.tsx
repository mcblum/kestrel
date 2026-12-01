import { Editor } from './Rows.tsx';
import { leftForLater, rowLead } from './view.ts';
import type { Thread, Moment, Claim } from './sample.ts';
export function Expanded({
  thread,
  claims,
  now,
  moments,
  editing,
  save,
  row,
  merged,
  undo,
}: {
  now: number;
  thread: Thread;
  claims: Claim[];
  moments: Moment[];
  editing: boolean;
  save: (s?: string) => void;
  row: (m: Moment, wait?: string) => React.ReactNode;
  merged?: string;
  undo: () => void;
}) {
  const deferred = leftForLater(moments);
  const rendered = new Set(deferred.map((m) => m.id));
  const claimRows = (inferred: boolean) =>
    claims
      .filter((c) => !!c.inferred === inferred && c.cites.every((id) => moments.some((m) => m.id === id)))
      .map((c) => (
        <div key={c.text} className={inferred ? 'br-muted' : ''}>
          <h3>{inferred ? 'Inferred' : 'Summary'}</h3>
          <p>{c.text}</p>
          <div className="br-citations">{moments.filter((m) => c.cites.includes(m.id)).map((m) => {
            if (rendered.has(m.id)) return <a key={m.id} href={'#' + m.id} onClick={(event) => {
              event.preventDefault();
              document.getElementById(m.id)?.querySelector('button')?.focus();
            }}>{m.sessionTitle}</a>;
            rendered.add(m.id);
            return <div key={m.id} id={m.id}>{row(m)}</div>;
          })}</div>
        </div>
      ));
  const summaries = claimRows(false);
  const inferred = claimRows(true);
  const remaining = moments.filter((m) => !rendered.has(m.id));
  return (
    <div className="br-detail">
      {merged && (
        <p className="br-muted">
          Merged with '{merged}'{' '}
          <button className="link-button" onClick={undo}>
            Undo
          </button>
        </p>
      )}
      {(editing || thread.note) && (
        <section>
          <h3>Your note</h3>
          {editing ? <Editor label="Your note" value={thread.note || ''} limit={2000} save={save} /> : <p>{thread.note}</p>}
        </section>
      )}
      {deferred.length > 0 && (
        <section>
          <h3>Left for later</h3>
          {deferred.map((m) => (
            <div key={m.id} id={m.id}>{row(m, rowLead(thread, [m], now).wait)}</div>
          ))}
        </section>
      )}
      {summaries}
      {inferred}
      {remaining.length > 0 && <section>
        <h3>Moments</h3>
        {remaining.map((m) => row(m))}
      </section>}
    </div>
  );
}
