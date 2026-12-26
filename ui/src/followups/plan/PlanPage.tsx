// The plan of a followup's run on a page of its own (#/followup/<id>; docs/designs/kestrel.md, "The plan of a followup's
// run"): the review of the list while an agent makes it, then the plan to rearrange and confirm, then how the work
// stands. Reached from the followup, and kept with it.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, GitFork, LoaderCircle, Plus, Undo2 } from 'lucide-react';
import { ready, type Sourced } from '@kestrel/agent-contract/core';
import type { DelegationLimitsView } from '@kestrel/settings';
import { boxesNowhere, boxesOf, boxStand, conflictsOf, conflictText, isRunning, itemsToPlan, nowhereText, type FollowupRow, type LaidBox, type LaidItem, type PlanConflict } from '@kestrel/factories';
import { DELEGATION_LIMITS_PATH } from '../../components/DelegationLimitsSetting.tsx';
import { ListingActionButton } from '../../components/ListingActionButton.tsx';
import { ListingControls } from '../../components/ListingSelection.tsx';
import { ComputersControl } from '../../components/controls/ComputerControl.tsx';
import { useResource } from '../../data/resources.ts';
import { PageHeader } from '../../pages/PageHeader.tsx';
import { actionClick, openSession, openView } from '../../route.ts';
import { useApp } from '../../store.ts';
import { checkItem } from '../actions.ts';
import { chosenItems, laterItems, runWords, startWords } from './moves.ts';
import { PlanTracks } from './PlanTracks.tsx';
import { useMoving } from './useMoving.ts';
import { usePlan, type PlanView } from './usePlan.ts';
import { usePlanComputers, type PlanComputers } from './usePlanComputers.ts';
import '../../pages/session-canvas.css';
import './plan.css';

const back = () => <button type="button" className="link-button plan-back" {...actionClick((newTab) => openView({ kind: 'bearings', tab: 'followups' }, newTab))}><ArrowLeft aria-hidden /> Followups</button>;

function Frame({ title, line, actions, children }: { title: string; line?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return <div className="page column inbox-page plan-page">
    <div className="plan-top">{back()}<PageHeader title={title} line={line} actions={actions} /></div>
    {children}
  </div>;
}

/** A sentence and its actions in the plan's panel: the review, and what stops the run. */
function Panel({ mark, title, children, actions, alert }: { mark?: ReactNode; title: string; children?: ReactNode; actions?: ReactNode; alert?: boolean }) {
  return <section className="plan-panel" role={alert ? 'alert' : undefined}>
    {mark ?? <GitFork aria-hidden />}
    <div><p><strong>{title}</strong></p>{children}</div>
    {actions && <div className="plan-panel-actions">{actions}</div>}
  </section>;
}

function OpenReview({ row }: { row: FollowupRow }) {
  const id = row.runSessionId;
  return id ? <button type="button" className="secondary-button small" {...actionClick((newTab) => openSession(id, newTab))}>Open the review</button> : null;
}

/** Before there is a plan: the agent at work, or why it made none. Nothing runs in any of these. */
function Review({ row, view }: { row: FollowupRow; view: PlanView }) {
  const { state, why } = view.plan;
  const again = (label: string) => <button type="button" className="primary-button small" disabled={view.busy} onClick={() => void view.act({ do: 'review' })}>{view.busy ? 'Starting…' : label}</button>;
  const count = itemsToPlan(row, view.facts.sessionOf).length;
  if (state === 'reviewing') return <div role="status"><Panel mark={<LoaderCircle className="plan-spin" aria-hidden />} title={`Reviewing ${count} ${count === 1 ? 'item' : 'items'}`}
    actions={<><OpenReview row={row} /><button type="button" className="secondary-button small" disabled={view.busy} onClick={() => void view.act({ do: 'cancel' })}>Cancel review</button></>}>
    <p>An agent is grouping similar items and putting them in order. You look at its plan first. No work starts until you confirm it.</p>
  </Panel></div>;
  if (state === 'failed') return <Panel alert title="The review did not finish" actions={<><OpenReview row={row} />{again('Try again')}</>}><p>{why ?? 'The agent ended without a plan.'} No work was started.</p></Panel>;
  return <Panel title="The review was cancelled" actions={<><OpenReview row={row} />{again('Review again')}</>}><p>No work was started.</p></Panel>;
}

const pairs = (conflicts: readonly PlanConflict[]): [string, string][] => conflicts.map((c) => [c.before.key, c.after.key]);

/** What is in the way of the chosen work, and the ways out of it. `nowhere`: steps none of their computers could ever do. */
function Conflicts({ conflicts, nowhere, view, settle }: { conflicts: readonly PlanConflict[]; nowhere: readonly LaidBox[]; view: PlanView; settle: (box: string) => void }) {
  if (!conflicts.length && !nowhere.length) return null;
  const orders = conflicts.filter((c) => c.kind === 'order').length;
  const title = !conflicts.length ? 'Some work has no computer to run on' : nowhere.length ? 'Some of this cannot work' : orders === conflicts.length ? 'This order cannot work' : orders ? 'Some of this cannot work' : 'Something selected waits for work that is not selected';
  return <section className="plan-conflicts" role="alert">
    <strong>{title}</strong>
    <ul>{conflicts.map((c) => <li key={`${c.before.key}\n${c.after.key}`}>
      <span>#{c.after.number} {conflictText(c)}{c.why && <small>{c.why}</small>}</span>
      {conflicts.length > 1 && <span className="plan-panel-actions">
        <button type="button" className="secondary-button small" disabled={view.busy} onClick={() => void view.act({ do: 'fix', pairs: pairs([c]) })}>{c.kind === 'order' ? 'Fix order' : `Select #${c.before.number}`}</button>
        <button type="button" className="secondary-button small" disabled={view.busy} onClick={() => void view.act({ do: 'anyway', pairs: pairs([c]) })}>Run anyway</button>
      </span>}
    </li>)}{nowhere.map((box) => <li key={box.id}>
      <span>{nowhereText(box)}</span>
      <span className="plan-panel-actions"><button type="button" className="secondary-button small" onClick={() => settle(box.id)}>Choose its computers</button></span>
    </li>)}</ul>
    {conflicts.length > 0 && <div className="plan-panel-actions">
      {view.undo && <button type="button" className="secondary-button small" disabled={view.busy} onClick={view.undo.run}>Undo</button>}
      <button type="button" className="secondary-button small" disabled={view.busy} onClick={() => void view.act({ do: 'fix', pairs: pairs(conflicts) })}>{orders === conflicts.length ? 'Fix order' : orders ? 'Fix all' : conflicts.length === 1 ? `Select #${conflicts[0]!.before.number}` : 'Select them'}</button>
      <button type="button" className="secondary-button small" disabled={view.busy} onClick={() => void view.act({ do: 'anyway', pairs: pairs(conflicts) })}>{conflicts.length > 1 ? 'Run all anyway' : 'Run anyway'}</button>
    </div>}
  </section>;
}

const asLimits = (raw: unknown): Sourced<DelegationLimitsView> => ready(raw as DelegationLimitsView);

function Summary({ view, running, here, computers }: { view: PlanView; running: boolean; here: boolean; computers: PlanComputers }) {
  const { layout, facts } = view;
  const loaded = useResource(here ? DELEGATION_LIMITS_PATH : null, asLimits).value;
  const limit = here && loaded.state === 'ready' ? loaded.value.limits.maxLiveSessionsPerTree : null;
  const stands = useMemo(() => new Map(boxesOf(layout).map((b) => [b.id, boxStand(layout, b, facts).stand])), [layout, facts]);
  const words = running ? runWords(layout, stands) : { done: 'No tasks started', rest: startWords(layout) };
  const tracks = layout.tracks.length;
  return <section className="plan-panel" aria-label="Summary">
    <GitFork aria-hidden />
    <div>
      <p role="status"><strong>{words.done}</strong>{words.rest}</p>
      <div className="plan-uses">
        <small>{tracks} {tracks === 1 ? 'track' : 'parallel tracks'}{limit !== null && ` · Up to ${limit} sessions at once`}</small>
        {computers.several && <span><small>Runs on</small><ComputersControl value={view.plan.computers ?? computers.runner} choices={computers.all} onChange={(ids) => view.act({ do: 'computers', computers: ids })} /></span>}
      </div>
    </div>
  </section>;
}

function Outside({ view }: { view: PlanView }) {
  const { outside } = view.layout;
  if (!outside.length) return null;
  return <footer className="plan-outside"><strong>Outside this run</strong>
    {outside.map((o) => <span key={o.key} className="plan-todo"><span className="plan-number">#{o.number}</span>{o.text} · {o.why === 'done' ? 'Complete' : 'Existing session'}</span>)}
  </footer>;
}

function Plan({ row, view }: { row: FollowupRow; view: PlanView }) {
  const { layout, act, pick, undo } = view;
  const running = isRunning(view.plan);
  const [changing, setChanging] = useState(false);
  const editing = !running || changing;
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [settings, setSettings] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [starting, setStarting] = useState(false);
  const [toDo, setToDo] = useState<string | null>(null);
  const anchor = useRef<string | null>(null);
  const moving = useMoving(layout, async (change) => {
    const done = await act(change);
    if (done) setAdding(false);
    return done;
  });
  const session = useApp((s) => (row.runSessionId ? s.sessionsById.get(row.runSessionId) : undefined));
  const runsOn = session?.runsOn ?? null;
  const computers = usePlanComputers(row, runsOn);
  const away = useApp((s) => !row.runSessionId || s.sessionsById.has(row.runSessionId) || !s.workspace ? null : s.workspace.archived.sessions.some((x) => x.id === row.runSessionId) ? 'archived' : 'gone');

  const visible = useMemo(() => boxesOf(layout).flatMap((b) => b.items.filter((i) => !i.locked).map((i) => i.key)), [layout]);
  const selected = useMemo(() => boxesOf(layout).flatMap((b) => b.items.filter((i) => !i.locked && i.pick !== 'off').map((i) => i.key)), [layout]);
  const toggle = (key: string, on: boolean, range: boolean) => {
    const [a, b] = [visible.indexOf(anchor.current ?? key), visible.indexOf(key)];
    anchor.current = key;
    pick(range && a >= 0 ? visible.slice(Math.min(a, b), Math.max(a, b) + 1) : [key], on);
  };
  const conflicts = conflictsOf(layout);
  const nowhere = boxesNowhere(view.plan, layout, computers.canTake);
  const chosen = chosenItems(layout);
  const later = laterItems(layout).length;
  const start = async () => {
    setStarting(true);
    const done = await act({ do: 'start', items: chosen.map((i) => i.key) });
    setStarting(false);
    if (done) { setChanging(false); setSettings(null); setAdding(false); }
  };
  const open = (item: string, on: boolean) => setOpened((o) => new Set(on ? [...o, item] : [...o].filter((x) => x !== item)));
  const focusYours = (item: string) => { open(item, true); setToDo(item); };
  useEffect(() => {
    if (!toDo) return;
    const button = document.querySelector<HTMLElement>(`[data-plan-done="${CSS.escape(toDo)}"]`);
    button?.scrollIntoView({ block: 'nearest' });
    button?.focus();
    setToDo(null);
  }, [toDo]);
  const markDone = async (item: LaidItem) => { await checkItem(row, item.index, true, row.items); };

  const actions = editing ? <>
    {running && <button type="button" className="secondary-button small" onClick={() => { setChanging(false); setSettings(null); setAdding(false); }}>Back to run</button>}
    <button type="button" className="secondary-button small" disabled={!undo} onClick={undo?.run}><Undo2 aria-hidden />{undo && !undo.move ? 'Undo selection' : 'Undo move'}</button>
    <button type="button" className="secondary-button small" disabled={adding} onClick={() => setAdding(true)}><Plus aria-hidden />Add track</button>
  </> : visible.length > 0 && <button type="button" className="secondary-button small" onClick={() => setChanging(true)}>{later ? `Add deferred items (${later})` : 'Change plan'}</button>;

  return <Frame title={row.title} line={`${running ? 'Run progress' : 'Run plan'} · Saved with this followup`} actions={actions}>
    <div className="visually-hidden" role="status" aria-live="polite">{moving.spoken}</div>
    {running && away && <Panel alert title={away === 'archived' ? 'This run’s session is archived' : 'This run’s session is gone'} actions={<button type="button" className="primary-button small" disabled={view.busy} onClick={() => void act({ do: 'resume' })}>Resume the run</button>}><p>Nothing more of the plan starts until you take the run up again.</p></Panel>}
    <Summary view={view} running={running} here={runsOn === null} computers={computers} />
    {editing && <Conflicts conflicts={conflicts} nowhere={nowhere} view={view} settle={setSettings} />}
    {editing && visible.length > 0 && <ListingControls label="Select all items" selection={{ visible, picked: new Set(selected), selected, toggle, selectShown: pick }}>
      <span className="plan-hint">Drag a grip to move work, or use the arrow keys on it.</span>
      <ListingActionButton label={starting ? 'Starting…' : running ? 'Add selected' : 'Start selected'} disabled={starting || !chosen.length || conflicts.length > 0 || nowhere.length > 0} onClick={() => void start()} />
    </ListingControls>}
    <PlanTracks view={view} moving={moving} editing={editing} running={running} computers={computers} toggle={toggle} opened={opened} open={open} settings={settings} setSettings={setSettings}
      focusYours={focusYours} markDone={markDone} adding={adding} stopAdding={() => setAdding(false)} />
    <Outside view={view} />
  </Frame>;
}

function Planned({ row }: { row: FollowupRow }) {
  const view = usePlan(row);
  if (view.plan.state === 'ready') return <Plan row={row} view={view} />;
  return <Frame title={row.title} line="Run plan · Saved with this followup"><Review row={row} view={view} /></Frame>;
}

export function PlanPage({ id }: { id: string }) {
  const row = useApp((s) => s.followups?.rows.find((r) => r.id === id));
  const loaded = useApp((s) => s.followups !== null);
  if (row?.plan) return <Planned row={row} />;
  return <Frame title={row?.title ?? 'Run plan'}>
    {loaded ? <p className="plan-hint">{row ? 'This followup has no plan. Choose Run list on it to have one made.' : 'This followup is no longer here.'}</p> : <p className="plan-hint" role="status">Loading…</p>}
  </Frame>;
}
