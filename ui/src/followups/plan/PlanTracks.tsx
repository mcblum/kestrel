// The tracks of a plan side by side, each a column of boxes in order (docs/designs/kestrel.md, "The plan of a followup's
// run"). A box is one Listing: its header is the first row, so checkboxes, names, icons and grips share one set of
// columns, and what stands in a checkbox's place while work runs moves nothing.
import { useEffect, useRef } from 'react';
import { ArrowDown, CalendarDays, ChevronRight, Factory, GripVertical, MessagesSquare, Settings2, UserRound } from 'lucide-react';
import { ANOTHER_TRACK, boxStand, dayOf, itemStand, ownItem, trackStand, workStand, type BoxStand, type LaidBox, type LaidItem, type LaidTrack, type PlanFacts } from '@kestrel/factories';
import { InboxPick } from '../../components/InboxList.tsx';
import { Listing } from '../../components/Listing.tsx';
import { ListingCheckbox, type RowSelection } from '../../components/ListingSelection.tsx';
import { SelectAll } from '../../components/SelectAll.tsx';
import { useFactories } from '../../factories/factoryData.ts';
import { openSession, openView } from '../../route.ts';
import { useApp } from '../../store.ts';
import { BoxSettings } from './BoxSettings.tsx';
import { bridgesOf, itemPlaces, moveInto, moveToTrack, waitsOf, type Moving } from './moves.ts';
import { StandChip, StandDot } from './PlanStand.tsx';
import { inUpperHalf, type MovingWork } from './useMoving.ts';
import type { PlanView } from './usePlan.ts';
import type { PlanComputers } from './usePlanComputers.ts';

/** What the tracks need of the page. */
export interface TracksProps {
  view: PlanView;
  moving: MovingWork;
  /** The plan can be changed: checkboxes, settings and grips. Else it is the run's progress. */
  editing: boolean;
  running: boolean;
  computers: PlanComputers;
  toggle: RowSelection['toggle'];
  /** The items opened for their details, and the box whose settings are. */
  opened: ReadonlySet<string>;
  open: (item: string, on: boolean) => void;
  settings: string | null;
  setSettings: (box: string | null) => void;
  /** Goes to what waits on the user in a box of theirs. */
  focusYours: (item: string) => void;
  /** Marks one of the user's own items, or one a session left open, done. */
  markDone: (item: LaidItem) => Promise<void>;
  /** An empty track the user asked for: it is part of the plan once something is in it. */
  adding: boolean;
  stopAdding: () => void;
}

const free = (items: readonly LaidItem[]): LaidItem[] => items.filter((i) => !i.locked);
const stateOf = (items: readonly LaidItem[]): 'all' | 'some' | 'none' => {
  const on = items.filter((i) => i.pick !== 'off').length;
  return on === 0 ? 'none' : on === items.length ? 'all' : 'some';
};

const dayWords = (day: string): string => new Date(`${day}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(day.slice(0, 4) === dayOf(Date.now()).slice(0, 4) ? {} : { year: 'numeric' }) });

/** Who does a box, as an icon: its tooltip has the rest. */
function Doer({ box, computers }: { box: LaidBox; computers: PlanComputers }) {
  const project = useApp((s) => s.workspace?.projects.find((p) => p.id === box.project)?.name ?? null);
  const factory = useFactories().find((f) => f.id === box.factory)?.name;
  const [Icon, words] = box.by === 'you' ? [UserRound, 'You do this']
    : box.by === 'factory' ? [Factory, ['Factory request', factory ?? 'a factory that is gone', project].filter(Boolean).join(' · ')]
    : [MessagesSquare, ['Session', project ?? 'No project', computers.whereOf(box)].filter(Boolean).join(' · ')] as const;
  return <span className="plan-doer" role="img" aria-label={words} title={words}><Icon aria-hidden /></span>;
}

/** Where the work of a box is: its session, the request at its factory, or the user's own item. */
function useWorkPlace(box: LaidBox, focusYours: (item: string) => void): { open: (newTab: boolean) => void; label: string } | null {
  if (box.by === 'you') {
    const first = box.items.find((i) => !i.checked && i.pick === 'go');
    return first ? { open: () => focusYours(first.key), label: `Go to #${first.number}` } : null;
  }
  const own = box.open ? undefined : ownItem(box);
  if (own) {
    const { session } = own.own;
    return session === null ? null : { open: (newTab) => openSession(session, newTab), label: `Open the session of #${own.number}` };
  }
  const work = box.open ?? box.work.at(-1);
  if (!work || work.state === 'refused') return null;
  if (work.kind === 'session') return { open: (newTab) => openSession(work.id, newTab), label: 'Open its session' };
  return box.factory ? { open: (newTab) => openView({ kind: 'factories', factory: box.factory!, ...(work.arrival ? { section: 'arrival' as const, item: work.arrival } : {}) }, newTab), label: 'Open the request' } : null;
}

function Grip({ moving, of, name }: { moving: MovingWork; of: Moving; name: string }) {
  return <button type="button" className="icon-button inbox-row-menu plan-grip" {...moving.grip(of, name)}><GripVertical aria-hidden /></button>;
}

function ItemDetail({ p, box, item }: { p: TracksProps; box: LaidBox; item: LaidItem }) {
  const waits = waitsOf(p.view.layout, box).filter((w) => w.item === item);
  const places = p.editing && !item.locked ? itemPlaces(p.view.layout, item.key) : [];
  const mine = !item.checked && (p.running ? item.pick === 'go' : false) && (box.by === 'you' || item.own?.stand === 'needs' || (box.open !== null && workStand(box.open, p.view.facts) === 'idle'));
  return <li className="plan-detail">
    {item.under && <small>Under “{item.under}”</small>}
    {item.context ? <p>{item.context}</p> : !item.under && !waits.length && <small>No more details were saved with this item.</small>}
    {waits.map((w) => <small key={w.on.key}><span className="plan-todo">Waits for #{w.on.number} {w.on.text}</span>{w.why}</small>)}
    {(places.length > 0 || mine) && <div className="plan-detail-actions">
      {places.length > 0 && <InboxPick label={`Move ${item.text}`} any="Move to…" value="" choices={places} onChange={(value) => p.moving.move({ item: item.key }, places.find((c) => c.value === value)?.move ?? null)} />}
      {mine && <button type="button" className="secondary-button small" data-plan-done={item.key} onClick={() => void p.markDone(item)}>Mark done</button>}
    </div>}
  </li>;
}

function Item({ p, box, item, stand }: { p: TracksProps; box: LaidBox; item: LaidItem; stand: BoxStand }) {
  const { layout } = p.view;
  const expanded = p.opened.has(item.key);
  const at = itemStand(box, item, stand.stand);
  const checkbox = p.editing && !item.locked;
  const mark = p.moving.mark?.on === `item:${item.key}` ? p.moving.mark.side : undefined;
  const drop = p.moving.drop((moving, e) => {
    const next = box.items[box.items.indexOf(item) + 1];
    const upper = inUpperHalf(e);
    const move = moveInto(layout, moving, box.id, upper ? item.key : next?.key);
    return move && { move, mark: { on: `item:${item.key}`, side: upper ? 'before' : 'after' } };
  });
  const later = item.pick === 'off' && !item.locked;
  return <>
    <li className="inbox-row plan-item" data-target={mark} data-later={later || undefined} data-done={item.checked || undefined} {...('item' in (p.moving.dragging ?? {}) ? drop : {})}>
      {checkbox ? <ListingCheckbox id={item.key} label={`#${item.number} ${item.text}`} checked={item.pick !== 'off'} toggle={p.toggle} /> : <StandDot stand={at} />}
      <button type="button" className="inbox-open" aria-expanded={expanded} data-plan-item={item.key} onClick={() => p.open(item.key, !expanded)}>
        <span className="plan-number">#{item.number}</span>
        <span className="inbox-title">{item.text}</span>
        <ChevronRight className="plan-chevron" aria-hidden />
        {item.date && !item.checked && <span className="inbox-meta"><CalendarDays aria-hidden />{dayWords(item.date)} or later</span>}
        {!p.editing && later && <span className="inbox-meta">For later</span>}
      </button>
      {p.editing && <Grip moving={p.moving} of={{ item: item.key }} name={`#${item.number} ${item.text}`} />}
    </li>
    {expanded && <ItemDetail p={p} box={box} item={item} />}
  </>;
}

function Box({ p, track, box }: { p: TracksProps; track: LaidTrack; box: LaidBox }) {
  const { layout, facts, act } = p.view;
  const stand = boxStand(layout, box, facts);
  const items = free(box.items);
  const settings = p.editing && p.settings === box.id;
  const place = useWorkPlace(box, p.focusYours);
  const gear = useRef<HTMLButtonElement>(null);
  const chip = box.started || (p.running && !p.editing);
  const failed = box.open !== null && ['stopped', 'idle'].includes(workStand(box.open, facts));
  const next = track.boxes[track.boxes.indexOf(box) + 1];
  const mark = p.moving.mark?.on === `box:${box.id}` ? p.moving.mark.side : undefined;
  const drop = p.moving.drop((moving, e) => {
    if ('item' in moving) {
      const move = moveInto(layout, moving, box.id);
      return move && { move, mark: { on: `box:${box.id}`, side: 'in' } };
    }
    const upper = inUpperHalf(e);
    const move = moveToTrack(layout, moving, track.id, upper ? box.id : next?.id);
    return move && { move, mark: { on: `box:${box.id}`, side: upper ? 'before' : 'after' } };
  });
  const close = () => { p.setSettings(null); gear.current?.focus(); };
  return <section className="plan-box" aria-label={box.name} data-stand={chip ? stand.stand : undefined} data-target={mark} {...drop}>
    {chip && (stand.stand === 'working' || stand.stand === 'needs') && <span className="working-trace" aria-hidden />}
    <Listing layout="list">
      <li className="inbox-row plan-head">
        {p.editing && items.length ? <SelectAll label={`Select ${box.name}`} selection={{ keys: items.map((i) => i.key), state: stateOf(items) }} onChange={p.view.pick} /> : <StandDot stand={stand.stand} />}
        <h3>{box.name}</h3>
        <span className="inbox-status">
          <Doer box={box} computers={p.computers} />
          {chip && <StandChip stand={stand.stand} {...(place ? { open: place.open, openLabel: place.label } : {})} />}
          {p.editing && <button ref={gear} type="button" className="icon-button inbox-row-menu" aria-expanded={settings} title="Settings" aria-label={`Settings of ${box.name}`} onClick={() => p.setSettings(settings ? null : box.id)}><Settings2 aria-hidden /></button>}
        </span>
        {p.editing && <Grip moving={p.moving} of={{ box: box.id }} name={box.name} />}
      </li>
      {settings && <li className="plan-detail"><BoxSettings view={p.view} box={box} computers={p.computers} move={(to) => p.moving.move({ box: box.id }, to)} done={close} /></li>}
      {chip && (stand.note || failed || stand.stand === 'room') && <li className="plan-detail plan-note" role={failed ? 'status' : undefined}>
        <small>{stand.note ?? (stand.stand === 'room' ? 'It starts by itself when a session is free.' : null)}</small>
        {failed && <button type="button" className="secondary-button small" disabled={p.view.busy} onClick={() => void act({ do: 'retry', box: box.id })}>Try again</button>}
      </li>}
      {box.items.map((item) => <Item key={item.key} p={p} box={box} item={item} stand={stand} />)}
    </Listing>
  </section>;
}

function TrackHead({ p, track }: { p: TracksProps; track: LaidTrack }) {
  const all = track.boxes.flatMap((b) => b.items);
  const items = free(all);
  const wanted = all.filter((i) => i.locked || i.pick !== 'off');
  return <header className="plan-track-head">
    {p.editing && items.length ? <SelectAll label={`Select track ${track.number}`} selection={{ keys: items.map((i) => i.key), state: stateOf(items) }} onChange={p.view.pick} /> : <StandDot stand={trackStand(p.view.layout, track, p.view.facts)} />}
    <h2>Track {track.number}</h2>
    <span>{p.editing ? `${wanted.length} of ${all.length}` : `${all.filter((i) => i.checked).length} of ${wanted.length} done`}</span>
  </header>;
}

function Track({ p, track }: { p: TracksProps; track: LaidTrack }) {
  const { layout } = p.view;
  const end = p.moving.drop((moving) => {
    const move = moveToTrack(layout, moving, track.id);
    return move && { move, mark: { on: `end:${track.id}`, side: 'before' } };
  });
  return <section className="plan-track" aria-label={`Track ${track.number}`}>
    <TrackHead p={p} track={track} />
    {track.boxes.map((box) => {
      // Between two boxes an item gets a box of its own.
      const between = p.moving.drop((moving) => {
        const move = moveToTrack(layout, moving, track.id, box.id);
        return move && { move, mark: { on: `between:${box.id}`, side: 'before' } };
      });
      return <div key={box.id} className="plan-step">
        <div className="plan-bridges" data-target={p.moving.mark?.on === `between:${box.id}` ? 'before' : undefined} {...between}>
          {bridgesOf(layout, track, box).map((b) => <p key={b.text} title={b.more}><ArrowDown aria-hidden />{b.text}</p>)}
        </div>
        <Box p={p} track={track} box={box} />
      </div>;
    })}
    <div className="plan-track-end" data-target={p.moving.mark?.on === `end:${track.id}` ? 'before' : undefined} {...end} />
  </section>;
}

/** A track to put something in: dropped on it, or chosen by name. */
function NewTrack({ p }: { p: TracksProps }) {
  const { layout } = p.view;
  const ref = useRef<HTMLElement>(null);
  const choices = layout.tracks.flatMap((t) => t.boxes.flatMap((b) => {
    const move = moveToTrack(layout, { box: b.id }, ANOTHER_TRACK);
    return move ? [{ value: b.id, label: b.name, move }] : [];
  }));
  const drop = p.moving.drop((moving) => {
    const move = moveToTrack(layout, moving, ANOTHER_TRACK);
    return move && { move, mark: { on: 'new-track', side: 'in' } };
  });
  const adding = p.adding;
  useEffect(() => { if (adding) ref.current?.querySelector('select')?.focus(); }, [adding]);
  return <section ref={ref} className="plan-track" aria-label="New track" {...drop}>
    <header className="plan-track-head"><span /><h2>New track</h2>{adding && <button type="button" className="link-button" onClick={p.stopAdding}>Cancel</button>}</header>
    <div className="plan-empty" data-target={p.moving.mark?.on === 'new-track' ? 'in' : undefined}>
      <p>Drag work here to run it beside the other tracks.</p>
      {adding && (choices.length ? <InboxPick label="Work for the new track" any="Choose a step…" value="" choices={choices} onChange={(value) => p.moving.move({ box: value }, choices.find((c) => c.value === value)?.move ?? null)} />
        : <p>Every step has a track of its own already.</p>)}
    </div>
  </section>;
}

export function PlanTracks(p: TracksProps) {
  return <div className="plan-tracks" onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) p.moving.leave(); }}>
    {p.view.layout.tracks.map((track) => <Track key={track.id} p={p} track={track} />)}
    {p.editing && (p.adding || p.moving.dragging) && <NewTrack p={p} />}
  </div>;
}

