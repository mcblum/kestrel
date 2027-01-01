// The tracks of a plan side by side, each one card: its header, then its boxes in order with what stands between them
// (docs/designs/kestrel.md, "The plan of a followup's run"). A box is one Listing: its header is the first row, so checkboxes, names, icons and grips share one set of
// columns, and what stands in a checkbox's place while work runs moves nothing. A box of one item has no header: the item's
// row holds what the header would.
import { useEffect, useRef, type ReactNode } from 'react';
import { ArrowDown, ArrowUpRight, CalendarDays, ChevronRight, Factory, GripVertical, MessagesSquare, Plus, Settings2, Trash2, UserRound } from 'lucide-react';
import { ANOTHER_TRACK, boxStand, canTroubleshoot, NEW_TRACK, dayOf, itemStand, itemsToStart, mainStarted, ownItem, startedByItem, startedBySession, startedByWork, trackName, trackStand, workStand, type BoxStand, type LaidBox, type LaidItem, type LaidTrack, type PlanFacts, type PlanStand, type StartedWork } from '@kestrel/factories';
import { InboxPick } from '../../components/InboxList.tsx';
import { Listing } from '../../components/Listing.tsx';
import { ListingCheckbox, type RowSelection } from '../../components/ListingSelection.tsx';
import { SelectAll } from '../../components/SelectAll.tsx';
import { useFactories } from '../../factories/factoryData.ts';
import { actionClick, openSession } from '../../route.ts';
import { useApp } from '../../store.ts';
import { BoxSettings } from './BoxSettings.tsx';
import { bridgesOf, isAlone, itemPlaces, moveInto, moveToTrack, spotOf, waitsOf, type Moving } from './moves.ts';
import { contextOf, saidLines } from './item-words.ts';
import { StandChip, StandDot, type ChipWay } from './PlanStand.tsx';
import { needsId, OwnActions, Said, TroubleshootButton } from './RunNeeds.tsx';
import { ItemRequest } from './RunResults.tsx';
import type { TermsOf } from './run-terms.ts';
import { ReplyField, ReplySent } from './RunReply.tsx';
import { openStarted, openStartedLabel, StartedIcon, StartedPlace, useStartedFrom } from './RunStarted.tsx';
import { useRunReplies } from './run-replies.ts';
import { isWithoutChanges } from './run-work.ts';
import { canReply, needOfMark } from './run-words.ts';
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
  /** Opens one of the user's own items, which says what it needs of them, and goes to it. */
  focusYours: (item: string) => void;
  /** Marks one of the user's own items, or one a session left open, done. */
  markDone: (item: LaidItem) => Promise<void>;
  /** Asks what to start a session with for one of the user's own items. */
  startSession: (item: LaidItem) => void;
  /** An empty track the user asked for: it is part of the plan once something is in it. */
  adding: boolean;
  stopAdding: () => void;
  /** Where each step stands, by its id. */
  stands: ReadonlyMap<string, PlanStand>;
  termsOf: TermsOf;
  /** Asks what to add to a track of the run. */
  addTo: (track: string) => void;
  /** Asks before an item that has not started leaves the run. */
  remove: (item: LaidItem, place: string) => void;
}

/** The run goes on and is only looked at, or added to. */
const isGoing = (p: TracksProps): boolean => p.running && !p.editing;

/** Goes to the panel of what a step asks, above the tracks. */
function showNeeds(box: string): void {
  const panel = document.getElementById(needsId(box));
  panel?.scrollIntoView({ block: 'center' });
  const folded = panel?.querySelector<HTMLElement>('.run-question > [aria-expanded=false]');
  folded?.click();
  (panel?.querySelector<HTMLElement>('.run-card button:not(:disabled), .run-card input') ?? panel)?.focus();
}

const free = (items: readonly LaidItem[]): LaidItem[] => items.filter((i) => !i.locked);
const stateOf = (items: readonly LaidItem[]): 'all' | 'some' | 'none' => {
  const on = items.filter((i) => i.pick !== 'off').length;
  return on === 0 ? 'none' : on === items.length ? 'all' : 'some';
};

const dayWords = (day: string): string => new Date(`${day}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(day.slice(0, 4) === dayOf(Date.now()).slice(0, 4) ? {} : { year: 'numeric' }) });

/**
 * Who does a box, as an icon: its tooltip has the rest. In a run that goes on a session's icon is a link to it, which its
 * items have, so a step a session does has none of its own.
 */
function Doer({ box, computers, isGoing }: { box: LaidBox; computers: PlanComputers; isGoing: boolean }) {
  const project = useApp((s) => s.workspace?.projects.find((p) => p.id === box.project)?.name ?? null);
  const factory = useFactories().find((f) => f.id === box.factory)?.name;
  if (isGoing && box.by === 'session') return null;
  const [Icon, words] = box.by === 'you' ? [UserRound, 'You do this']
    : box.by === 'factory' ? [Factory, ['Factory request', factory ?? 'a factory that is gone', project].filter(Boolean).join(' · ')]
    : [MessagesSquare, ['Session', project ?? 'No project', computers.whereOf(box)].filter(Boolean).join(' · ')] as const;
  return <span className="plan-doer" role="img" aria-label={words} title={words}><Icon aria-hidden /></span>;
}

/**
 * Where the work of a box is: what it started (a workflow that goes on before the session that started it), or the user's
 * own item. A step that asks something or stopped leads to its panel above the tracks, where it is answered.
 */
function useWorkPlace(box: LaidBox, stand: PlanStand, hasPanel: boolean, focusYours: (item: string) => void): { open: (newTab: boolean) => void; label: string; way?: ChipWay } | null {
  const from = useStartedFrom();
  const own = box.open ? undefined : ownItem(box);
  // One the user gave to a session leads to that session, like any other.
  if (box.by === 'you' && !own) {
    const first = itemsToStart(box)[0];
    return first ? { open: () => focusYours(first.key), label: `Show what #${first.number} needs from you`, way: 'down' } : null;
  }
  if (hasPanel && (stand === 'needs' || stand === 'stopped')) return { open: () => showNeeds(box.id), label: stand === 'needs' ? 'Show what it asks' : 'Show why it stopped', way: 'up' };
  const work = box.open ?? box.work.at(-1);
  const started = own ? (own.own.session === null ? [] : startedBySession(own.own.session, from)) : work ? startedByWork(work, box.factory, from) : [];
  const to: StartedWork | null = stand === 'working' ? mainStarted(started) : started[0] ?? null;
  return to && { open: (newTab) => openStarted(to, newTab), label: openStartedLabel(to) };
}

function Grip({ moving, of, name }: { moving: MovingWork; of: Moving; name: string }) {
  return <button type="button" className="icon-button inbox-row-menu plan-grip" {...moving.grip(of, name)}><GripVertical aria-hidden /></button>;
}

/** One of the user's own that can be given to a session, or marked done. */
const isUnassigned = (p: TracksProps, box: LaidBox, item: LaidItem): boolean => isGoing(p) && box.by === 'you' && itemsToStart(box).includes(item);

/** Under an item's row: all there is once it is opened, and before that only what the user does about it. */
function ItemDetail({ p, box, item, isOpen }: { p: TracksProps; box: LaidBox; item: LaidItem; isOpen: boolean }) {
  const waits = waitsOf(p.view.layout, box).filter((w) => w.item === item);
  const places = p.editing && !item.locked ? itemPlaces(p.view.layout, item.key) : [];
  const isOwn = isUnassigned(p, box, item);
  const mine = !isOwn && !item.checked && (p.running ? item.pick === 'go' : false) && (box.by === 'you' || item.own?.stand === 'needs' || (box.open !== null && workStand(box.open, p.view.facts) === 'idle'));
  const started = startedByItem(box, item, p.view.needs.items[item.key]?.session ?? null, useStartedFrom());
  const last = p.view.needs.steps[box.id]?.reply;
  // The end of what its session said: a question it only wrote is found here.
  const said = last && (item.own ? item.own.session === last.session : box.work.some((w) => w.id === last.session && w.items.includes(item.key))) ? last : null;
  const session = item.own ? item.own.session : [...box.work].reverse().find((w) => w.kind === 'session' && !w.over && w.items.includes(item.key))?.id ?? null;
  // What still needs the user is written back to in its panel, above the tracks.
  const hasPanel = p.view.needs.steps[box.id]?.needs.some((n) => n.session === said?.session && n.kind !== 'request') ?? false;
  const reply = useRunReplies().get(session ?? '');
  const result = item.checked ? p.view.needs.items[item.key]?.result ?? null : null;
  const replied = reply?.from === 'item' && p.view.facts.sessionOf(session!)?.status === 'working' ? reply : null;
  const context = contextOf(p.view.row, item);
  const actions = <>
    {isOwn && <div className="plan-detail-actions"><OwnActions item={item} start={p.startSession} done={p.markDone} /></div>}
    <StartedPlace started={started} />
  </>;
  if (!isOpen) return <li className="plan-detail run-own-detail">{actions}</li>;
  return <li className="plan-detail run-own-detail">
    {actions}
    {item.checked && started.length > 0 && <div className="plan-detail-actions"><ItemRequest view={p.view} box={box} item={item} termsOf={p.termsOf} /></div>}
    {item.under && <small>Under “{item.under}”</small>}
    {context && saidLines(context).map((line, i) => <p key={i} className="run-said-line">{line.label && <><strong>{line.label}</strong>{' '}</>}{line.text}</p>)}
    {item.notes && <p className="run-result-said"><strong>Your notes</strong>{item.notes}</p>}
    {!context && !item.notes && !item.under && !waits.length && !said && !result && <small>No more details were saved with this item.</small>}
    {waits.map((w) => <small key={w.on.key}><span className="plan-todo">Waits for #{w.on.number} {w.on.text}</span>{w.why}</small>)}
    {result && <p className="run-result-said"><strong>Result</strong>{result}</p>}
    {said && <Said reply={said.said} session={said.session} />}
    {said && !hasPanel && canReply(said.session, p.view.facts) && <ReplyField session={said.session} from="item" />}
    {replied && <ReplySent session={session!} reply={replied} />}
    {(places.length > 0 || mine) && <div className="plan-detail-actions">
      {places.length > 0 && <InboxPick label={`Move ${item.text}`} any="Move to…" value="" choices={places} onChange={(value) => p.moving.move({ item: item.key }, places.find((c) => c.value === value)?.move ?? null)} />}
      {mine && <button type="button" className="secondary-button small" onClick={() => void p.markDone(item)}>Mark as done</button>}
    </div>}
  </li>;
}

/** `whole`: the item is all of its step, so its row has the step's mark, and `status`, what the step's header would hold. */
function Item({ p, track, box, item, stand, whole }: { p: TracksProps; track: LaidTrack; box: LaidBox; item: LaidItem; stand: BoxStand; whole?: { stand: PlanStand; status: ReactNode } }) {
  const { layout } = p.view;
  const started = mainStarted(startedByItem(box, item, p.view.needs.items[item.key]?.session ?? null, useStartedFrom()));
  const expanded = p.opened.has(item.key);
  const at = whole ? whole.stand : itemStand(box, item, stand.stand);
  const checkbox = p.editing && !item.locked;
  const mark = p.moving.mark?.on === `item:${item.key}` ? p.moving.mark.side : undefined;
  const drop = p.moving.drop((moving, e) => {
    const next = box.items[box.items.indexOf(item) + 1];
    const upper = inUpperHalf(e);
    const move = moveInto(layout, moving, box.id, upper ? item.key : next?.key);
    return move && { move, mark: { on: `item:${item.key}`, side: upper ? 'before' : 'after' } };
  });
  const later = item.pick === 'off' && !item.locked;
  // The one the user is on says so and has its buttons without being opened; the step's others once they are.
  const isCurrent = at === 'needs' && isUnassigned(p, box, item);
  const isOwn = isCurrent || (expanded && isUnassigned(p, box, item));
  const isGiven = isGoing(p) && box.by === 'you' && !item.checked && item.own !== undefined && item.own.session !== null;
  const remove = isGoing(p) && !item.locked && <button type="button" className="icon-button inbox-row-menu" title="Remove from this run…" aria-label={`Remove #${item.number} ${item.text} from this run`} onClick={() => p.remove(item, `${trackName(track)} · ${box.name}`)}><Trash2 aria-hidden /></button>;
  const doer = whole && <Doer box={box} computers={p.computers} isGoing={isGoing(p)} />;
  const link = !p.editing && started && <StartedIcon started={started} item={`#${item.number} ${item.text}`} where={box.by === 'session' && !item.own ? p.computers.whereOf(box) : null} gone={doer} />;
  return <>
    <li className={`inbox-row plan-item${whole ? ' plan-whole' : ''}`} data-target={mark} data-later={later || undefined} data-done={item.checked || undefined} data-own={isCurrent || undefined} {...('item' in (p.moving.dragging ?? {}) && !swaps(p, box) ? drop : {})}>
      {checkbox ? <ListingCheckbox id={item.key} label={`#${item.number} ${item.text}`} checked={item.pick !== 'off'} toggle={p.toggle} /> : <StandDot stand={at} />}
      <button type="button" className="inbox-open" aria-expanded={expanded} data-plan-item={item.key} onClick={() => p.open(item.key, !expanded)}>
        <span className="plan-number">#{item.number}</span>
        {isOwn ? <span className="run-own-title"><span className="run-own-mark">Yours to do</span><span className="inbox-title">{item.text}</span></span> : <span className="inbox-title">{item.text}</span>}
        <ChevronRight className="plan-chevron" aria-hidden />
        {item.date && !item.checked && <span className="inbox-meta"><CalendarDays aria-hidden />{dayWords(item.date)} or later</span>}
        {!p.editing && later && <span className="inbox-meta">For later</span>}
      </button>
      {whole ? <span className="inbox-status">{!link && doer}{whole.status}{remove}{link}</span> : /* Room for one: its session is in what the row opens to. */ remove || link}
      {p.editing && <Grip moving={p.moving} of={{ item: item.key }} name={`#${item.number} ${item.text}`} />}
    </li>
    {(expanded || isCurrent || isGiven) && <ItemDetail p={p} box={box} item={item} isOpen={expanded} />}
  </>;
}

/** What is dragged and this box are both a single item: they change places, and are put together from the item's own menu. */
function swaps(p: TracksProps, box: LaidBox): boolean {
  const { dragging } = p.moving;
  const from = dragging && 'item' in dragging ? spotOf(p.view.layout, dragging) : null;
  return from !== null && isAlone(from.box) && isAlone(box);
}

function Box({ p, track, box }: { p: TracksProps; track: LaidTrack; box: LaidBox }) {
  const { layout, facts, act } = p.view;
  const own = boxStand(layout, box, facts);
  const stand: BoxStand = { ...own, stand: p.stands.get(box.id) ?? own.stand };
  const needs = p.view.needs.steps[box.id]?.needs ?? [];
  const hasPanel = isGoing(p) && needOfMark(box, needs, stand.stand) !== undefined;
  // Why it waits or stopped, and what to do about it, is in the panel: its mark leads there, and nothing is said twice.
  const isInPanel = hasPanel && (stand.stand === 'needs' || stand.stand === 'stopped');
  const nothing = box.by === 'session' && stand.stand === 'done' && isWithoutChanges(p.view.plan, box);
  const items = free(box.items);
  const settings = p.editing && p.settings === box.id;
  const place = useWorkPlace(box, stand.stand, hasPanel, p.focusYours);
  const gear = useRef<HTMLButtonElement>(null);
  const chip = box.started || (p.running && !p.editing);
  const failed = box.open !== null && !box.checking && ['stopped', 'idle'].includes(workStand(box.open, facts));
  const next = track.boxes[track.boxes.indexOf(box) + 1];
  const mark = p.moving.mark?.on === `box:${box.id}` ? p.moving.mark.side : undefined;
  const drop = p.moving.drop((moving, e) => {
    if ('item' in moving && !swaps(p, box)) {
      const move = moveInto(layout, moving, box.id);
      return move && { move, mark: { on: `box:${box.id}`, side: 'in' } };
    }
    const upper = inUpperHalf(e);
    const move = moveToTrack(layout, moving, track.id, upper ? box.id : next?.id);
    return move && { move, mark: { on: `box:${box.id}`, side: upper ? 'before' : 'after' } };
  });
  const close = () => { p.setSettings(null); gear.current?.focus(); };
  const only = isAlone(box) ? box.items[0] : undefined;
  const status = <>
    {chip && <StandChip stand={stand.stand} {...(place ? { open: place.open, openLabel: place.label, way: place.way } : {})} />}
    {p.editing && <button ref={gear} type="button" className="icon-button inbox-row-menu" aria-expanded={settings} title="Settings" aria-label={`Settings of ${box.name}`} onClick={() => p.setSettings(settings ? null : box.id)}><Settings2 aria-hidden /></button>}
  </>;
  return <section className="plan-box" aria-label={box.name} data-plan-box={box.id} tabIndex={-1} data-stand={chip ? stand.stand : undefined} data-target={mark} {...drop}>
    {chip && (stand.stand === 'working' || stand.stand === 'needs') && <span className="working-trace" aria-hidden />}
    <Listing layout="list">
      {only ? <Item p={p} track={track} box={box} item={only} stand={own} whole={{ stand: stand.stand, status }} /> : <li className="inbox-row plan-head">
        {p.editing && items.length ? <SelectAll label={`Select ${box.name}`} selection={{ keys: items.map((i) => i.key), state: stateOf(items) }} onChange={p.view.pick} /> : <StandDot stand={stand.stand} />}
        <h3>{box.name}</h3>
        <span className="inbox-status"><Doer box={box} computers={p.computers} isGoing={isGoing(p)} />{status}</span>
        {p.editing && <Grip moving={p.moving} of={{ box: box.id }} name={box.name} />}
      </li>}
      {settings && <li className="plan-detail"><BoxSettings view={p.view} box={box} computers={p.computers} move={(to) => p.moving.move({ box: box.id }, to)} done={close} /></li>}
      {chip && !isInPanel && (stand.note || failed || stand.stand === 'room') && <li className="plan-detail plan-note" role={failed ? 'status' : undefined}>
        <small>{stand.note ?? (stand.stand === 'room' ? 'It starts by itself when a session is free.' : null)}</small>
        {failed && <span className="plan-panel-actions">
          {canTroubleshoot(box.open!, facts) && <TroubleshootButton view={p.view} box={box} />}
          <button type="button" className="secondary-button small" disabled={p.view.busy} onClick={() => void act({ do: 'retry', box: box.id })}>Try again</button></span>}
      </li>}
      {!only && box.items.map((item) => <Item key={item.key} p={p} track={track} box={box} item={item} stand={own} />)}
      {isGoing(p) && nothing && <li className="plan-detail plan-note"><small>No code changes · No {p.termsOf(box.project).short} needed</small></li>}
      {isGoing(p) && !next && track.id !== NEW_TRACK && <li className="inbox-row plan-item plan-add">
        <span className="inbox-indicator"><Plus aria-hidden /></span>
        <button type="button" className="inbox-open" aria-label={`Add work to ${trackName(track)}`} onClick={() => p.addTo(track.id)}><span className="inbox-title">Add work</span></button>
      </li>}
    </Listing>
  </section>;
}

function TrackHead({ p, track }: { p: TracksProps; track: LaidTrack }) {
  const all = track.boxes.flatMap((b) => b.items);
  const isChoosing = p.editing && free(all).length > 0;
  const wanted = all.filter((i) => i.locked || i.pick !== 'off');
  const lead = p.running && !p.editing ? p.view.plan.orchestrators?.[track.id] : undefined;
  return <header className="plan-track-head">
    <h2>{trackName(track)}</h2>
    <span className="plan-track-count">{!isChoosing && <StandDot stand={track.boxes.some((b) => p.stands.get(b.id) === 'needs') ? 'needs' : trackStand(p.view.layout, track, p.view.facts)} />}{p.editing ? `${wanted.length} of ${all.length}` : `${all.filter((i) => i.checked).length} of ${wanted.length} done`}</span>
    {lead && <p className="run-track-lead">{lead.state === 'refused' ? <small title={lead.why}>The run’s orchestrator has this track.</small> : lead.state === 'starting' ? <small>Starting its orchestrator…</small>
      : <button type="button" className="link-button run-link" {...actionClick((newTab) => openSession(lead.id, newTab))}><span>Track orchestrator</span><ArrowUpRight aria-hidden /></button>}</p>}
  </header>;
}

function Track({ p, track }: { p: TracksProps; track: LaidTrack }) {
  const { layout } = p.view;
  const end = p.moving.drop((moving) => {
    const move = moveToTrack(layout, moving, track.id);
    return move && { move, mark: { on: `end:${track.id}`, side: 'before' } };
  });
  return <section className="plan-track" aria-label={trackName(track)}>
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
    {p.moving.dragging && <div className="plan-track-end" data-target={p.moving.mark?.on === `end:${track.id}` ? 'before' : undefined} {...end} />}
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
  return <section ref={ref} className="plan-track plan-track-new" aria-label="New track" data-target={p.moving.mark?.on === 'new-track' ? 'in' : undefined} {...drop}>
    <header className="plan-track-head"><h2>New track</h2>{adding && <button type="button" className="link-button" onClick={p.stopAdding}>Cancel</button>}</header>
    <div className="plan-empty">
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

