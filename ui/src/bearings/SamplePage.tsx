import { ProjectChoicePicker } from '../components/ProjectPicker.tsx';
// Sample scenarios for the opt-in development preview.
import { useRef, useState, type MouseEvent } from 'react';
import { RotateCw, X } from 'lucide-react';
import { contextMenu } from '../menuState.ts';
import { toasts } from '../toasts.ts';
import { openView, showLocal } from '../route.ts';
import { BearingsFrame } from './BearingsFrame.tsx';
import { InboxRowMenu } from '../components/InboxList';
import { Exchange } from './Exchange.tsx';
import { Chip, MomentRow, ThreadRow } from './Rows.tsx';
import { Expanded } from './Expanded.tsx';
import { Brief } from './Brief';
import { bearingsBrief, leftForLater, rowLead, threadOrder } from './view.ts';
import * as sample from './sample.ts';
import type { Moment, Thread } from './sample.ts';
import type { MenuItem } from '@kestrel/agent-contract/shared/menu';
import './bearings.css';

const settings = () => openView({ kind: 'settings', section: 'bearings' });
const action = (label: string): MenuItem => ({ id: label, label });
function menu(event: MouseEvent, items: MenuItem[], pick: (id: string) => void) {
  event.preventDefault();
  const options = { onPick: (item: MenuItem) => pick(item.id) };
  if (event.type === 'contextmenu') contextMenu.open(event.clientX, event.clientY, items, options);
  else contextMenu.openFrom(event.currentTarget, items, options);
}

const scenarios = [
  ['Threads', 'A week away'],
  ['Only still open', 'Only open items'],
  ['Nothing left hanging', 'Nothing left hanging'],
  ['First visit', 'First visit'],
  ['Switched off', 'Switched off'],
  ['Nothing read', 'Nothing read yet'],
  ['No sessions', 'No sessions'],
] as const;

const statusNames: Record<string, string> = {
  'Daily limit': 'Paused at the daily limit', 'Plan limit': 'Held back by the plan',
  'Other lead': 'Another computer creates them', 'Lead away': 'That computer is away',
  'No lead': 'No computer chosen', 'Agent unavailable': 'No agent can read',
};

const sourceChoices = ['Available here', 'Not arrived yet', 'Original message missing', 'Archived session', 'Imported session'];

export function SamplePage({ threadId }: { threadId?: string }) {
  const liveUrl = new URL(location.href);
  liveUrl.searchParams.delete('bearings-preview');
  const [choice, pick] = useState({ state: 'Threads', source: 0 });
  const [threads, setThreads] = useState(sample.threads);
  const [moments, setMoments] = useState(sample.moments);
  const { state, source } = choice;
  const [jots, setJots] = useState(sample.jots);
  const [hidden, setHidden] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const [project, setProject] = useState('');
  const [editing, setEditing] = useState<{ id: string; field: 'note' | 'title' }>();
  const [exchange, setExchange] = useState<Moment>();
  const [inventory, setInventory] = useState('');
  const [shownState, setShownState] = useState(state);
  if (shownState !== state) {
    setShownState(state);
    setInventory('');
  }
  const [backfill, setBackfill] = useState(true);
  const [refresh, setRefresh] = useState(false);
  const patch = (id: string, change: Partial<Thread>) => setThreads((list) => list.map((t) => (t.id === id ? { ...t, ...change } : t)));
  const place = (id: string, thread?: string) => setMoments((list) => list.map((m) => (m.id === id ? { ...m, thread } : m)));
  const expand = (id?: string) => showLocal({ kind: 'bearings', threadId: id });
  const owner = (id: string | undefined): string | undefined =>
    threads.find((t) => t.id === id)?.into ? owner(threads.find((t) => t.id === id)!.into) : id;
  const children = (id?: string) => moments.filter((m) => owner(m.thread) === id).sort((a, b) => b.at - a.at);
  const targets = (id?: string) => workspace.filter((t) => !t.into && !t.done && t.id !== id).map((t) => ({ id: t.id, label: t.title }));
  const save = (t: Thread, s?: string) => {
    if (editing && s !== undefined && (editing.field === 'note' || s)) patch(t.id, { [editing.field]: s, touched: true });
    setEditing(undefined);
  };
  const refreshPreview = () => {
    setRefresh(true);
    window.setTimeout(() => setRefresh(false), 600);
  };
  const threadMenu = (e: MouseEvent, t: Thread) =>
    menu(
      e,
      [action('Rename'), action('Add a note'), action('Mark done'), { ...action('Merge into…'), children: targets(t.id) }, action('Refresh summary')],
      (id) => {
        if (id === 'Rename' || id === 'Add a note') {
          if (id === 'Add a note') expand(t.id);
          setEditing({ id: t.id, field: id === 'Rename' ? 'title' : 'note' });
        } else if (id === 'Mark done') {
          patch(t.id, { done: true });
          toasts.show(`Marked '${t.title}' done`, () => patch(t.id, { done: false }));
        } else if (id === 'Refresh summary') refreshPreview();
        else {
          patch(t.id, { into: id });
          expand(id);
          toasts.show(`Merged '${t.title}' into '${threads.find((target) => target.id === id)!.title}'`, () => patch(t.id, { into: undefined }));
        }
      },
    );
  function row(original: Moment, showProject = true, wait?: string) {
    const m = { ...original, source: sample.sources[source] };
    const open = () => {
      if (m.source !== 'waiting') setExchange(m);
    };
    const momentMenu = (e: MouseEvent) =>
      menu(
        e,
        [
          { ...action("Doesn't belong here"), disabled: !m.thread },
          { ...action('Move to…'), children: targets(owner(m.thread)) },
          { ...action('Open'), disabled: m.source === 'waiting' },
        ],
        (id) => {
          if (id === 'Open') open();
          else if (id === "Doesn't belong here") {
            place(m.id);
            toasts.show(`Taken out of '${threads.find((thread) => thread.id === owner(m.thread))!.title}'`, () => place(m.id, m.thread));
          } else {
            place(m.id, id);
            patch(id, { touched: true });
          }
        },
      );
    return <MomentRow key={m.id} moment={m} showProject={showProject} wait={wait} open={open} menu={momentMenu} />;
  }
  const workspace =
    state === 'Only still open'
      ? threads.filter((t) => t.id === 'thread-1' || t.into === 'thread-1')
      : state === 'Nothing left hanging'
        ? threads.filter((t) => sample.clearThreadIds.has(t.id))
        : threads;
  const viewMoments = moments.map((m) => ({ ...m, thread: owner(m.thread) })).filter((m) => !m.thread || workspace.some((t) => t.id === m.thread));
  const brief = bearingsBrief(
    workspace,
    viewMoments,
    state === 'Only still open' ? sample.now : state === 'First visit' ? sample.switchedOn : sample.lastVisit,
    sample.now,
  );
  const ideas = leftForLater(viewMoments).filter(
    (m) => !m.thread || (workspace.some((t) => t.id === m.thread && !t.done) && new Set(children(m.thread).map((item) => item.session)).size === 1),
  );
  function ideaRow(item: Moment | sample.Jot, inThread = false) {
    const captured = 'session' in item;
    const body = <><span>{item.text}</span><span className="br-source">
      {!captured && item.project && <Chip project={item.project} />}
      {captured ? item.sessionTitle : 'Added by you'}
      <time>{new Date(item.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time>
    </span></>;
    return <div className="br-moment br-idea" key={item.id}>
      {captured ? <button className="br-moment-open" disabled={sample.sources[source] === 'waiting'} onClick={() => setExchange({ ...item, source: sample.sources[source] })}>{body}</button>
        : <div className="br-jotted">{body}</div>}
      <InboxRowMenu label={'Actions for ' + item.text} onClick={e => menu(e, [{ ...action('Move to…'), children: targets(owner(item.thread)) }], id => {
        if (captured) {
          place(item.id, id);
          setHidden(list => [...list, item.id]);
        } else setJots(list => list.map(j => j.id === item.id ? { ...j, thread: id } : j));
        patch(id, { touched: true });
      })} />
      {!inThread && <button className="icon-button" aria-label={'Remove ' + item.text} onClick={() => {
        setHidden(list => [...list, item.id]);
        toasts.show(`Removed '${item.text}' from captured ideas`, () => setHidden(list => list.filter(id => id !== item.id)));
      }}><X size={14} /></button>}
    </div>;
  }
  const inventoryIdeas = [...ideas, ...jots.filter(j => !j.thread)].filter(i => !hidden.includes(i.id)).sort((a,b) => b.at - a.at);
  const { listed: visible, single } = threadOrder(workspace, children);
  const ongoing = visible.filter((t) => !t.done),
    completed = [...visible, ...single].filter((t) => t.done);
  const unthreaded = children();
  const draw = (t: Thread) => {
    const ms = children(t.id),
      merged = threads.find((other) => other.into === t.id),
      age = Math.round((sample.now - (ms[0]?.at ?? sample.now)) / 60000);
    return (
      <article className="br-card" key={t.id} data-done={t.done}>
        <ThreadRow
          thread={t}
          lead={rowLead(t, ms, sample.now)}
          projects={[...new Set(ms.map((m) => m.project))]}
          age={age < 60 ? age + 'm ago' : Math.floor(age / 60) + 'h ago'}
          open={threadId === t.id}
          toggle={() => expand(threadId === t.id ? undefined : t.id)}
          menu={(e) => threadMenu(e, t)}
          rename={editing?.id === t.id && editing.field === 'title'}
          save={(s) => save(t, s)}
        />
        {threadId === t.id && (
          <Expanded
            thread={t}
            moments={ms}
            claims={single.includes(t) ? [] : sample.claims}
            editing={editing?.id === t.id && editing.field === 'note'}
            save={(s) => save(t, s)}
            now={sample.now}
            row={(m, wait) => row(m, new Set(ms.map((item) => item.project.name)).size > 1, wait)}
            merged={merged?.title}
            undo={() => merged && patch(merged.id, { into: undefined })}
          />
        )}
        {threadId === t.id && jots.filter(j => j.thread && owner(j.thread) === t.id).map(j => ideaRow(j, true))}
      </article>
    );
  };
  if (exchange)
    return (
      <Exchange
        moment={exchange}
        title={threads.find((t) => t.id === threadId)?.title ?? exchange.sessionTitle}
        back={() => {
          setExchange(undefined);
          requestAnimationFrame(() =>
            document.querySelector<HTMLElement>('[aria-label="' + CSS.escape('Actions for ' + exchange.text) + '"]')?.scrollIntoView({ block: 'center' }),
          );
        }}
      />
    );
  return (
    <BearingsFrame>
      <fieldset className="br-preview-tools">
        <legend>Development preview</legend>
        <label>Example
          <select value={state} onChange={e => {
            pick({ ...choice, state: e.target.value });
            showLocal({ kind: 'bearings' });
          }}>
            <optgroup label="Page states">{scenarios.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</optgroup>
            <optgroup label="Reading status">{Object.entries(statusNames).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</optgroup>
          </select>
        </label>
        <label>Conversation
          <select value={source} onChange={e => pick({ ...choice, source: Number(e.target.value) })}>
            {sourceChoices.map((label, i) => <option key={label} value={i}>{label}</option>)}
          </select>
        </label>
        <a href={liveUrl.href}>Exit preview</a>
      </fieldset>
      {sample.statuses[state] && (
        <p className="br-muted">
          {sample.statuses[state]}{' '}
          {state === 'No lead' && (
            <button className="link-button" onClick={settings}>
              Choose a computer
            </button>
          )}
        </p>
      )}
      {state === 'Switched off' ? (
        <div className="empty">
          <h2>Pick up where you left off</h2>
          <p>
            Bearings reads your sessions and groups decisions, changes and things left for later into threads. Each ask uses tokens from your own plan.
          </p>
          <p>
            <label>
              <input type="checkbox" checked={backfill} onChange={(e) => setBackfill(e.target.checked)} /> Also read the last 7 days (23 sessions, about 40
              asks)
            </label>
          </p>
          <button className="primary-button" onClick={() => pick({ ...choice, state: backfill ? 'Threads' : 'Nothing read' })}>
            Turn on
          </button>
          <p>Projects kept off Kestrel Connect are not considered.</p>
        </div>
      ) : state === 'Nothing read' || state === 'No sessions' ? (
        <div className="empty">
          <h2>Nothing to show yet.</h2>
          {state === 'Nothing read' && (
            <>
              <p>Bearings reads a conversation a few minutes after its turn ends.</p>
              <button className="secondary-button" onClick={settings}>
                Read earlier sessions
              </button>
            </>
          )}
        </div>
      ) : (
        <section className="br-content">
          <Brief
            refreshControl={<button className="secondary-button small" onClick={refreshPreview}><RotateCw />{refresh ? 'Refreshing…' : 'Refresh'}</button>}
            key={state}
            brief={brief}
            now={sample.now}
            first={state === 'First visit'}
            threadId={threadId}
            expand={expand}
            card={draw}
            row={row}
            waiting={sample.sources[source] === 'waiting'}
            open={(m) => setExchange({ ...m, source: sample.sources[source] })}
          />
          <nav className="br-inventory" aria-label="Inventory">
            {['All threads', 'Done', 'Captured ideas'].map((label) => (
              <button key={label} aria-expanded={inventory === label} onClick={() => setInventory(inventory === label ? '' : label)}>
                {label}
              </button>
            ))}
            <button onClick={() => { setInventory('Captured ideas'); requestAnimationFrame(() => input.current?.focus()); }}>Jot an idea</button>
          </nav>
          {inventory === 'All threads' && (
            <>
              {ongoing.map(draw)}
              <details>
                <summary>Threads in one session</summary>
                {single.filter((t) => !t.done).map(draw)}
              </details>
              <details>
                <summary>Not in a thread</summary>
                {unthreaded.map((m) => row(m))}
              </details>
            </>
          )}
          {inventory === 'Done' && completed.map(draw)}
          {inventory === 'Captured ideas' && <div>
            <div className="br-quick-add">
              <input ref={input} className="inline-input" aria-label="Jot an idea" placeholder="Jot an idea" maxLength={240} onKeyDown={e => {
                if (e.nativeEvent.isComposing) return;
                const field = e.currentTarget;
                if (e.key === 'Escape') field.value = '';
                const text = field.value.trim();
                if (e.key === 'Enter' && text) {
                  const jot = { id: crypto.randomUUID(), text, project: sample.projects.find(p => p.name === project), at: Math.max(Date.now(), sample.now) };
                  setJots(list => [jot, ...list]);
                  field.value = '';
                  setProject('');
                }
              }} />
              <ProjectChoicePicker value={project} onSelect={setProject}
                choices={[{ value: '', label: 'No project' }, ...sample.projects.map(p => ({ value: p.name, label: p.name }))]} />
            </div>
            {inventoryIdeas.length ? inventoryIdeas.map(i => ideaRow(i)) : <p className="br-muted">No captured ideas yet.</p>}
          </div>}
        </section>
      )}
    </BearingsFrame>
  );
}
