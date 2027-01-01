// The plan of a followup's run on a page of its own (#/followup/<id>; docs/designs/kestrel.md, "The plan of a followup's
// run"): the review of the list while an agent makes it, then the plan to rearrange and confirm, then how the work
// stands. Reached from the followup, and kept with it.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowLeft, ChevronRight, GitFork, LoaderCircle, MessagesSquare, Plus, Undo2 } from 'lucide-react';
import type { Machine } from '@kestrel/agent-contract/computers';
import { ready, type Sourced } from '@kestrel/agent-contract/core';
import type { DelegationLimitsView } from '@kestrel/settings';
import { ANOTHER_TRACK, boxesNowhere, boxesOf, conflictsOf, conflictText, hasUnassignedWork, isRunning, itemsToPlan, nowhereText, startedBySession, trackName, type FollowupRow, type LaidBox, type LaidItem, type OutsideItem, type PlanConflict, type PlanStand } from '@kestrel/factories';
import { DELEGATION_LIMITS_PATH } from '../../components/DelegationLimitsSetting.tsx';
import { ListingActionButton } from '../../components/ListingActionButton.tsx';
import { ListingControls } from '../../components/ListingSelection.tsx';
import { ComputerControl, ComputersControl } from '../../components/controls/ComputerControl.tsx';
import { useResource } from '../../data/resources.ts';
import { PageHeader, PageHeaderTab } from '../../pages/PageHeader.tsx';
import { actionClick, openSession, openView } from '../../route.ts';
import { useOtherComputers } from '../../startComputers.ts';
import { useApp } from '../../store.ts';
import { pinFollowup } from '../actions.ts';
import { focusDecision } from '../Decision.tsx';
import { ItemDialog, type ItemAction } from '../ItemDialog.tsx';
import { useRemembered } from '../../factories/remembered.ts';
import { toasts } from '../../toasts.ts';
import { AddWork, draftOf, type Draft } from './AddWork.tsx';
import { chosenItems, laterItems, startWords } from './moves.ts';
import { PlanTracks } from './PlanTracks.tsx';
import { RemoveItem } from './RemoveItem.tsx';
import { onStepWanted, takeStep } from './run-focus.ts';
import { useListRun } from '../RunFollowup.tsx';
import { DefaultInstructions, RunInstructionsPage } from './RunInstructions.tsx';
import { RunNeeds, SessionLink, shownNeeds } from './RunNeeds.tsx';
import { StartedLinks, useStartedFrom } from './RunStarted.tsx';
import { InstructionsPanel, PolicyPanel } from './RunPolicy.tsx';
import { RunResults } from './RunResults.tsx';
import { RunWork, useProjectName } from './RunWork.tsx';
import { planCounts, startLabel } from './run-policy.ts';
import { useTermsOf, type TermsOf } from './run-terms.ts';
import { activityOf, workGroups, workLine, type WorkGroup } from './run-work.ts';
import { needWords, progressOf, runLine, runNow, stepStands } from './run-words.ts';
import { useMoving } from './useMoving.ts';
import { usePlan, type Added, type PlanView } from './usePlan.ts';
import { usePlanComputers, type PlanComputers } from './usePlanComputers.ts';
import '../../pages/session-canvas.css';
import './plan.css';
import './run.css';

const back = () => <button type="button" className="link-button plan-back" {...actionClick((newTab) => openView({ kind: 'bearings', tab: 'followups' }, newTab))}><ArrowLeft aria-hidden /> Followups</button>;

function Frame({ title, line, actions, views, children }: { title: string; line?: ReactNode; actions?: ReactNode; views?: ReactNode; children: ReactNode }) {
  return <div className="page column inbox-page plan-page">
    <div className="plan-top">{back()}<PageHeader title={title} line={line} actions={actions} views={views} /></div>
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

/** Which of the pages about a run's instructions is open over its plan. */
type Words = 'run' | 'defaults';

function OpenReview({ row }: { row: FollowupRow }) {
  const id = row.runSessionId;
  return id ? <button type="button" className="secondary-button small" {...actionClick((newTab) => openSession(id, newTab))}>Open the review</button> : null;
}

/** Before there is a plan: the agent at work, or why it made none. Nothing runs in any of these. */
function Review({ row, view, edit }: { row: FollowupRow; view: PlanView; edit: () => void }) {
  const { state, why } = view.plan;
  const again = (label: string) => <button type="button" className="primary-button small" disabled={view.busy} onClick={() => void view.act({ do: 'review' })}>{view.busy ? 'Starting…' : label}</button>;
  const words = <button type="button" className="secondary-button small" onClick={edit}>Edit instructions</button>;
  const count = itemsToPlan(row, view.facts.sessionOf).length;
  if (state === 'reviewing') return <div role="status"><Panel mark={<LoaderCircle className="plan-spin" aria-hidden />} title={`Reviewing ${count} ${count === 1 ? 'item' : 'items'}`}
    actions={<><OpenReview row={row} /><button type="button" className="secondary-button small" disabled={view.busy} onClick={() => void view.act({ do: 'cancel' })}>Cancel review</button></>}>
    <p>An agent is grouping similar items and putting them in order. You look at its plan first. No work starts until you confirm it.</p>
  </Panel></div>;
  if (state === 'failed') return <Panel alert title="The review did not finish" actions={<><OpenReview row={row} />{words}{again('Try again')}</>}><p>{why ?? 'The agent ended without a plan.'} No work was started.</p></Panel>;
  return <Panel title="The review was cancelled" actions={<><OpenReview row={row} />{words}{again('Review again')}</>}><p>No work was started.</p></Panel>;
}

const pairs = (conflicts: readonly PlanConflict[]): [string, string][] => conflicts.map((c) => [c.before.key, c.after.key]);

/** What is in the way of the chosen work, and the ways out of it. `nowhere`: steps none of their computers could ever do. */
function Conflicts({ conflicts, nowhere, view, settle, choose }: { conflicts: readonly PlanConflict[]; nowhere: readonly LaidBox[]; view: PlanView; settle: (box: string) => void; choose: (item: string) => void }) {
  if (!conflicts.length && !nowhere.length) return null;
  const orders = conflicts.filter((c) => c.kind === 'order').length;
  // One that waits for a decision outside the run cannot be put right here: it is answered and added, or started without.
  const fixable = conflicts.filter((c) => c.kind !== 'decision');
  const title = !conflicts.length ? 'Some work has no computer to run on' : nowhere.length ? 'Some of this cannot work' : orders === conflicts.length ? 'This order cannot work' : orders ? 'Some of this cannot work' : fixable.length < conflicts.length ? 'Something selected waits for a decision' : 'Something selected waits for work that is not selected';
  return <section className="plan-conflicts" role="alert">
    <strong>{title}</strong>
    <ul>{conflicts.map((c) => <li key={`${c.before.key}\n${c.after.key}`}>
      <span>#{c.after.number} {conflictText(c)}{c.why && <small>{c.why}</small>}</span>
      {conflicts.length > 1 && <span className="plan-panel-actions">
        {c.kind === 'decision' ? <button type="button" className="secondary-button small" onClick={() => choose(c.before.key)}>Show #{c.before.number}</button>
          : <button type="button" className="secondary-button small" disabled={view.busy} onClick={() => void view.act({ do: 'fix', pairs: pairs([c]) })}>{c.kind === 'order' ? 'Fix order' : `Select #${c.before.number}`}</button>}
        <button type="button" className="secondary-button small" disabled={view.busy} onClick={() => void view.act({ do: 'anyway', pairs: pairs([c]) })}>Run anyway</button>
      </span>}
    </li>)}{nowhere.map((box) => <li key={box.id}>
      <span>{nowhereText(box)}</span>
      <span className="plan-panel-actions"><button type="button" className="secondary-button small" onClick={() => settle(box.id)}>Choose its computers</button></span>
    </li>)}</ul>
    {conflicts.length > 0 && <div className="plan-panel-actions">
      {view.undo && <button type="button" className="secondary-button small" disabled={view.busy} onClick={view.undo.run}>Undo</button>}
      {fixable.length > 0 ? <button type="button" className="secondary-button small" disabled={view.busy} onClick={() => void view.act({ do: 'fix', pairs: pairs(fixable) })}>{orders === fixable.length ? 'Fix order' : orders ? 'Fix all' : fixable.length === 1 ? `Select #${fixable[0]!.before.number}` : 'Select them'}</button>
        : conflicts.length === 1 && <button type="button" className="secondary-button small" onClick={() => choose(conflicts[0]!.before.key)}>Show #{conflicts[0]!.before.number}</button>}
      <button type="button" className="secondary-button small" disabled={view.busy} onClick={() => void view.act({ do: 'anyway', pairs: pairs(conflicts) })}>{conflicts.length > 1 ? 'Run all anyway' : 'Run anyway'}</button>
    </div>}
  </section>;
}

const asLimits = (raw: unknown): Sourced<DelegationLimitsView> => ready(raw as DelegationLimitsView);

/** The views of a run, along its header. */
const RUN_VIEWS = [{ id: 'tracks', label: 'Tracks' }, { id: 'results', label: 'Results' }, { id: 'instructions', label: 'Instructions' }] as const;
type RunView = (typeof RUN_VIEWS)[number]['id'];
const isRunView = (id: string): id is RunView => RUN_VIEWS.some((v) => v.id === id);

function RunViews({ shown, show, done }: { shown: RunView; show: (view: RunView) => void; /** How many results there are. */ done: number }) {
  return <nav className="local-tabs" aria-label="Views of this run">
    {RUN_VIEWS.map(({ id, label }) => <PageHeaderTab key={id} label={label} selected={id === shown} aria-current={id === shown ? 'page' : undefined} onClick={() => show(id)}>
      {id === 'results' && <span className="chip-count">{done}</span>}</PageHeaderTab>)}
  </nav>;
}

function Summary({ view, stands, groups, termsOf, opened, open, isSaid }: { view: PlanView; stands: ReadonlyMap<string, PlanStand>; groups: readonly WorkGroup[]; termsOf: TermsOf; /** What needs the user is right above, all of it, with its count. */ isSaid: boolean; opened: boolean; open: (on: boolean) => void }) {
  const { layout, needs, plan } = view;
  const project = useProjectName();
  const terms = (g: WorkGroup) => termsOf(g.work.project, g.work.combine ?? g.work.sessions[0], g.work.request?.url);
  const words = runNow(layout, stands, needs.needs.length, workLine(groups, project, terms));
  const trackOf = (id: string) => { const track = layout.tracks.find((t) => t.id === id); return track ? trackName(track) : 'A track that is gone'; };
  return <section className="plan-panel run-summary" aria-label="Summary">
    <GitFork aria-hidden />
    <div role="status"><p className={isSaid ? 'visually-hidden' : undefined}><strong>{words.title}</strong></p><p>{words.line}</p></div>
    <button type="button" className="link-button run-reveal" aria-expanded={opened} onClick={() => open(!opened)}>Activity<ChevronRight aria-hidden /></button>
    {opened && <ul className="run-activity" aria-label="Activity">
      {activityOf(layout, needs, groups, plan, { project, terms, track: trackOf }).map((line) => <li key={line.id}><span>{line.text}</span>{line.session !== null && <SessionLink id={line.session} />}</li>)}
    </ul>}
  </section>;
}

/** Where the plan's work and its orchestrator run: above the tracks while they are being decided, under them after. */
function RunsOn({ view, here, computers }: { view: PlanView; here: boolean; computers: PlanComputers }) {
  const loaded = useResource(here ? DELEGATION_LIMITS_PATH : null, asLimits).value;
  const limit = here && loaded.state === 'ready' ? loaded.value.limits.maxLiveSessionsPerTree : null;
  const tracks = view.layout.tracks.length;
  const orchestrator = computers.all.find((c) => c.id === computers.runner[0])?.name ?? 'a computer that is gone';
  return <div className="plan-uses">
    {computers.several && <span><small>Tasks run on</small><ComputersControl value={view.plan.computers ?? computers.runner} choices={computers.all} onChange={(ids) => view.act({ do: 'computers', computers: ids })} /></span>}
    <small>{computers.several && `Orchestrator on ${orchestrator} · `}{tracks} {tracks === 1 ? 'track' : 'parallel tracks'}{limit !== null && ` · Up to ${limit} sessions at once`}</small>
  </div>;
}

const OUTSIDE: Record<OutsideItem['why'], string> = { done: 'Complete', later: 'For later', session: 'Existing session', decision: 'Needs a decision' };

function Outside({ view, running, choose, addBack }: { view: PlanView; running: boolean; /** Shows a question where it is answered. */ choose: (item: string) => void; /** Puts an item left for later in the run again: before it runs, only a question answered since the plan was made. */ addBack: (item: OutsideItem) => void }) {
  const { outside } = view.layout;
  const from = useStartedFrom();
  if (!outside.length) return null;
  return <footer className="plan-outside"><strong>Outside this run</strong>
    {outside.map((o) => <span key={o.key} className="plan-todo"><span className="plan-number">#{o.number}</span>{o.text} · {OUTSIDE[o.why]}{' '}
      {o.session !== undefined && <StartedLinks started={startedBySession(o.session, from)} />}
      {o.why === 'decision' && <button type="button" className="link-button" aria-label={`Choose an option for #${o.number} ${o.text}`} onClick={() => choose(o.key)}>Choose</button>}
      {addBack && o.why === 'later' && (running || view.plan?.chose?.[o.key] !== undefined || view.row.items.some((i) => i.key === o.key && i.decision)) && <button type="button" className="link-button" disabled={view.busy} aria-label={`Add #${o.number} ${o.text} to this run`} onClick={() => addBack(o)}>Add to run</button>}</span>)}
  </footer>;
}

function Plan({ row, view, edit }: { row: FollowupRow; view: PlanView; edit: (words: Words) => void }) {
  const { layout, act, pick, undo } = view;
  const running = isRunning(view.plan);
  const [changing, setChanging] = useState(false);
  const editing = !running || changing;
  const [saved, setShown] = useRemembered(`run.${row.id}.view`, 'tracks', isRunView);
  const shown = running && !changing ? (saved as RunView) : 'tracks';
  const termsOf = useTermsOf(view.needs.requests);
  const groups = useMemo(() => workGroups(view.needs), [view.needs]);
  const [savedOpened, saveOpened] = useRemembered(`run.${row.id}.opened`, '');
  const opened = useMemo(() => new Set(savedOpened.split(' ').filter(Boolean)), [savedOpened]);
  const [savedDraft, saveDraft] = useRemembered(`run.${row.id}.draft`, '');
  const draft = useMemo(() => draftOf(savedDraft), [savedDraft]);
  const setDraft = (next: Draft | null) => saveDraft(next ? JSON.stringify(next) : '');
  const [removing, setRemoving] = useState<{ item: LaidItem; place: string } | null>(null);
  const [settings, setSettings] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [starting, setStarting] = useState(false);
  const [toDo, setToDo] = useState<string | null>(null);
  const [action, setAction] = useState<(ItemAction & { row: FollowupRow }) | null>(null);
  const [toNeed, setToNeed] = useState(false);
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
  const { policy } = view.plan;
  const terms = termsOf(boxesOf(layout).find((b) => b.project)?.project ?? row.projectId);
  const tracksChosen = layout.tracks.filter((t) => t.boxes.some((b) => b.items.some((i) => i.checked || i.pick !== 'off'))).length;
  const start = async () => {
    setStarting(true);
    // Exactly what is shown is granted. Changed meanwhile somewhere else, it is refused and shown again.
    const done = await act({ do: 'start', items: chosen.map((i) => i.key), ...(policy ? { policy } : {}) });
    setStarting(false);
    if (done) { setChanging(false); setSettings(null); setAdding(false); }
  };
  const open = (item: string, on: boolean) => saveOpened([...[...opened].filter((x) => x !== item), ...(on ? [item] : [])].join(' '));
  const focusYours = (item: string) => { open(item, true); setToDo(item); };
  useEffect(() => {
    if (!toDo) return;
    const title = document.querySelector<HTMLElement>(`[data-plan-item="${CSS.escape(toDo)}"]`);
    const row = title?.closest('li');
    // What it says under its title comes into view with it, and where both do not fit, the title stays.
    row?.nextElementSibling?.scrollIntoView({ block: 'nearest' });
    row?.scrollIntoView({ block: 'nearest' });
    title?.focus({ preventScroll: true });
    setToDo(null);
  }, [toDo]);
  const markDone = async (item: LaidItem) => {
    await view.markDone(item.key);
    // Its button went with it: the keyboard goes on from what needs the user next, else from the item itself.
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      (document.querySelector<HTMLElement>('.run-attention .run-need') ?? document.querySelector<HTMLElement>(`[data-plan-item="${CSS.escape(item.key)}"]`))?.focus({ preventScroll: true });
    });
  };
  const startSession = async (item: LaidItem) => {
    const at = await view.storedItem(item.key);
    if (at) setAction({ row: at.row, kind: 'start', item: at.index });
  };
  const needsShown = shownNeeds(view, groups);
  const backToRun = () => { setChanging(false); setSettings(null); setAdding(false); };
  /** To what needs the user: the one item of theirs where that is all, else the first of them, ready to answer. */
  const showNeeds = () => {
    setShown('tracks');
    // What finished work needs is with that work, which is not drawn while the plan is changed.
    if (changing && !needsShown.length) backToRun();
    const [only] = view.needs.needs;
    const mine = view.needs.needs.length === 1 && only?.kind === 'yours' ? only.items[0] : undefined;
    if (mine) focusYours(mine);
    else setToNeed(true);
  };
  useEffect(() => {
    if (!toNeed) return;
    const panel = document.querySelector<HTMLElement>('.run-attention .run-need') ?? document.querySelector<HTMLElement>('.run-work[data-needs]');
    panel?.querySelector<HTMLElement>('.run-question > [aria-expanded=false]')?.click();
    panel?.scrollIntoView({ block: 'center' });
    panel?.focus({ preventScroll: true });
    setToNeed(false);
  }, [toNeed]);

  const stands = useMemo(() => stepStands(layout, view.needs, view.facts), [layout, view.needs, view.facts]);
  const draftFor = (track: string | null): Draft => ({ track, name: '', text: '', by: 'session', project: row.projectId, before: '' });
  /** What was typed is there again when it was refused; what is in the run but not started is the user's to look at. */
  const settle = (from: Draft) => (added: Added) => {
    if (added === 'refused') setDraft(from);
    if (added !== 'selected') return;
    setChanging(true);
    toasts.show('Added to this run and selected. Choose Add selected to start it.');
  };
  const addBack = async (item: OutsideItem) => {
    const track = layout.tracks.at(-1)?.id ?? ANOTHER_TRACK;
    if (await act({ do: 'move', item: item.key, to: { track } })) setChanging(true);
  };
  /** The list beside this page, at the question. */
  const choose = (item: string) => void pinFollowup(row.id).then(() => focusDecision(row.id, item));
  // A step this page was opened at: from the session that does it.
  useEffect(() => {
    const go = () => {
      const id = takeStep(row.id);
      if (id === null) return;
      setShown('tracks');
      setPlace(id);
    };
    go();
    return onStepWanted(go);
  }, [row.id, setShown]);
  const [place, setPlace] = useState<string | null>(null);
  useEffect(() => {
    if (place === null) return;
    const name = CSS.escape(place);
    const at = document.querySelector<HTMLElement>(`[data-plan-box="${name}"], [data-run-work="${name}"]`);
    at?.scrollIntoView({ block: 'center' });
    at?.focus({ preventScroll: true });
    setPlace(null);
  }, [place]);

  const talk = running && session && <button type="button" className="secondary-button small" {...actionClick((newTab) => openSession(session.id, newTab))}><MessagesSquare aria-hidden />Talk to orchestrator</button>;
  const actions = editing ? <>
    {running && <button type="button" className="secondary-button small" onClick={backToRun}>Back to run</button>}
    <button type="button" className="secondary-button small" disabled={!undo} onClick={undo?.run}><Undo2 aria-hidden />{undo && !undo.move ? 'Undo selection' : 'Undo move'}</button>
    <button type="button" className="secondary-button small" disabled={adding} onClick={() => setAdding(true)}><Plus aria-hidden />Add track</button>
  </> : <>
    {talk}
    {visible.length > 0 && <button type="button" className="secondary-button small" onClick={() => setChanging(true)}>{later ? `Add deferred items (${later})` : 'Change plan'}</button>}
    <button type="button" className="secondary-button small" disabled={draft !== null && draft.track === null} onClick={() => setDraft(draftFor(null))}><Plus aria-hidden />Add track</button>
  </>;

  const { instructions } = view.plan;
  const panel = policy && <>
    {instructions && <InstructionsPanel instructions={instructions} action={<button type="button" className="secondary-button small" onClick={() => edit(running ? 'defaults' : 'run')}>{running ? 'Edit default instructions' : 'Edit instructions'}</button>} />}
    <PolicyPanel policy={policy} tracks={tracksChosen} terms={terms} set={view.setPolicy} />
  </>;
  const summary = <Summary view={view} stands={stands} groups={groups} termsOf={termsOf} isSaid={needsShown.length > 0 && needsShown.length === view.needs.needs.length && shown === 'tracks'} opened={opened.has('activity')} open={(on) => open('activity', on)} />;
  const runs = <RunsOn view={view} here={runsOn === null} computers={computers} />;
  const frame = (children: ReactNode) => <Frame title={row.title} line={running ? <span className="run-counts">{runLine(layout, stands)}{view.needs.needs.length > 0 && <button type="button" className="canvas-state plan-chip" data-stand="needs" title="Go to what needs you" onClick={showNeeds}>{needWords(view.needs.needs.length)}<ArrowDown size={12} aria-hidden /></button>}</span> : 'Run plan · No work has started'} actions={actions}
    views={running && !changing && <RunViews shown={shown} show={setShown} done={progressOf(layout).done} />}>{children}</Frame>;

  if (shown === 'instructions') return frame(panel ?? <p className="plan-hint">This run was planned before runs had instructions. Its orchestrator does nothing by itself. You can still combine the finished work.</p>);
  if (shown === 'results') return frame(<>{summary}<RunResults view={view} stands={stands} termsOf={termsOf} /></>);
  return frame(<>
    <div className="visually-hidden" role="status" aria-live="polite">{moving.spoken}</div>
    {running && away && <Panel alert title={away === 'archived' ? 'This run’s session is archived' : 'This run’s session is gone'} actions={<button type="button" className="primary-button small" disabled={view.busy} onClick={() => void act({ do: 'resume' })}>Resume the run</button>}><p>Nothing more of the plan starts until you take the run up again.</p></Panel>}
    {running && <RunNeeds view={view} groups={groups} stands={stands} own={{ start: (item) => void startSession(item), done: markDone, show: focusYours }} />}
    {running ? summary : panel ?? <Panel title="No tasks started"><p>{startWords(layout)}</p></Panel>}
    {running && !changing && <RunWork view={view} groups={groups} computers={computers} termsOf={termsOf} stands={stands} opened={opened} open={open} />}
    {!editing && draft && <AddWork draft={draft} set={setDraft} tracks={layout.tracks} computers={computers} talk={talk}
      addStep={(step) => { setDraft(null); void view.addStep(step).then(settle(draft)); }} addTrack={(track) => { setDraft(null); void view.addTrack(track).then(settle(draft)); }} />}
    {editing && runs}
    {editing && <Conflicts conflicts={conflicts} nowhere={nowhere} view={view} settle={setSettings} choose={choose} />}
    {editing && visible.length > 0 && <ListingControls label="Select all items" selection={{ visible, picked: new Set(selected), selected, toggle, selectShown: pick }}>
      <span className="plan-hint" title="Drag a grip to move work, or use the arrow keys on it.">{running ? 'Drag a grip to move work, or use the arrow keys on it.' : planCounts(layout, policy)}</span>
      <ListingActionButton label={starting ? 'Starting…' : startLabel(policy, terms, running)} disabled={starting || !chosen.length || conflicts.length > 0 || nowhere.length > 0} onClick={() => void start()} />
    </ListingControls>}
    <PlanTracks view={view} moving={moving} editing={editing} running={running} computers={computers} toggle={toggle} opened={opened} open={open} settings={settings} setSettings={setSettings}
      focusYours={focusYours} markDone={markDone} startSession={(item) => void startSession(item)} adding={adding} stopAdding={() => setAdding(false)} termsOf={termsOf}
      stands={stands} addTo={(track) => setDraft(draftFor(track))} remove={(item, place) => setRemoving({ item, place })} />
    {!editing && runs}
    <Outside view={view} running={running} choose={choose} addBack={addBack} />
    {action && <ItemDialog row={action.row} action={action} onClose={() => setAction(null)} />}
    {removing && <RemoveItem item={removing.item} place={removing.place} close={() => setRemoving(null)} remove={(deletes) => view.remove(removing.item, deletes)} />}
  </>);
}

function Planned({ row }: { row: FollowupRow }) {
  const view = usePlan(row);
  const [words, setWords] = useState<Words | null>(null);
  const [isManaging, setManaging] = useState(false);
  if (words === 'defaults' || isManaging) return <DefaultInstructions back={() => { setManaging(false); if (words === 'defaults') setWords(null); }} />;
  if (words === 'run' && !isRunning(view.plan)) return <RunInstructionsPage id={row.id} title={row.title} held={view.plan.instructions} busy={view.busy} manage={() => setManaging(true)} back={{ label: 'Run plan', go: () => setWords(null) }}
    review={(text, taken) => void view.act({ do: 'review', instructions: text }).then((isTaken) => { if (isTaken) { taken(); setWords(null); } })} />;
  if (view.plan.state === 'ready') return <Plan row={row} view={view} edit={setWords} />;
  return <Frame title={row.title} line="Run plan · Saved with this followup"><Review row={row} view={view} edit={() => setWords('run')} /></Frame>;
}

/** The computer whose session will review the list and orchestrate its run. Nothing on an account of one computer. */
function OrchestratorOn({ value, others, onChange }: { value: string | null; others: readonly Machine[]; onChange: (machine: string | null) => void }) {
  if (!others.length) return null;
  return <div className="plan-field run-on">
    <span aria-hidden>Orchestrator runs on</span>
    <ComputerControl value={value} others={others} onChange={onChange} field />
    <small>You choose the computers for its tasks on the plan, before any of them start.</small>
  </div>;
}

/** A list that was not run yet: how its run is to go, and where its orchestrator runs, is said here, before it is reviewed. */
function NotRun({ row }: { row: FollowupRow }) {
  const { run, pending, dialog } = useListRun(row);
  const [isManaging, setManaging] = useState(false);
  const others = useOtherComputers() ?? [];
  const [kept, keep] = useRemembered(`run.${row.id}.on`, '');
  // One that left the account since is no choice any more.
  const on = others.some((m) => m.id === kept) ? kept : null;
  if (isManaging) return <DefaultInstructions back={() => setManaging(false)} />;
  return <><RunInstructionsPage id={row.id} title={row.title} held={undefined} busy={pending} manage={() => setManaging(true)} back={{ label: 'Followups', go: () => openView({ kind: 'bearings', tab: 'followups' }) }}
    computer={<OrchestratorOn value={on} others={others} onChange={(machine) => keep(machine ?? '')} />}
    review={(text, taken) => void run(undefined, { instructions: text, on, taken: () => { taken(); keep(''); } })} />{dialog}</>;
}

export function PlanPage({ id }: { id: string }) {
  const row = useApp((s) => s.followups?.rows.find((r) => r.id === id));
  const loaded = useApp((s) => s.followups !== null);
  if (row?.plan) return <Planned key={row.id} row={row} />;
  if (row && !row.runSessionId && !row.followupArchived && hasUnassignedWork(row)) return <NotRun key={row.id} row={row} />;
  return <Frame title={row?.title ?? 'Run plan'}>
    {loaded ? <p className="plan-hint">{row ? 'This followup has no plan. Choose Run list on it to have one made.' : 'This followup is no longer here.'}</p> : <p className="plan-hint" role="status">Loading…</p>}
  </Frame>;
}
