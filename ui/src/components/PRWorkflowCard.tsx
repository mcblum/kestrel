import { useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, CornerDownRight, Ellipsis, GitMerge, Pin, X } from 'lucide-react';
import type { SessionView } from '@kestrel/server/model';
import type { PullRequestLookup } from '@kestrel/server/details';
import type { Sourced } from '@kestrel/server/sourced';
import { requestCardHome } from '@kestrel/server/request-cards';
import { PR_ORDERS, childWorkflows, resumableStep, workflowCardKey, workflowCardShown, workflowFinished, workflowIssue, workflowShown, workflowsListed, workflowStepStates, type PRStepState, type PRWorkflowChoices, type PRWorkflowProgress } from '@kestrel/server/pr-workflow';
import { activityAt } from '@kestrel/server/session-order';
import { finishedText } from '@kestrel/server/when';
import { useMinuteNow } from '../useNow.ts';
import { act, actions, appStore, bringBackCard, call, putAwayCard, setApp, useApp } from '../store.ts';
import { actionClick, openSession, openView, wantsNewTab } from '../route.ts';
import { changeCompletionPrefs, useCompletionPrefs } from '../completionPrefs.ts';
import { workflowChoicesFrom } from '@kestrel/server/completion-prefs';
import { SettingSection } from './SettingHelp.tsx';
import { ProjectChoicePicker } from './ProjectPicker.tsx';
import { toasts } from '../toasts.ts';
import { TwoLineMenu } from './controls/TwoLineMenu.tsx';
import './pr-workflow.css';

const labels = {
  draft: 'Open a draft PR → adversarial review → mark as ready',
  review: 'Adversarial review → open PR',
  skip: 'Skip adversarial review + open PR',
};
const options = [
  ['ci', 'Watch CI with Autopilot'],
  ['merge', 'Let Autopilot merge when checks pass'],
  ['pipeline', 'Monitor the main pipeline after merge'],
  ['complete', 'Mark session complete after the final step'],
] as const;

/**
 * Opens or closes the column. `show`: a card's Show in sidebar, which shows that card's workflow, `front` being the
 * session in front. A pinned column moves its pin to it (asked for by name, it wins over the pin and stays held).
 */
export function setWorkflowSidebar(open = !appStore.get().workflowSidebar, show?: { id: string; front: string | null }): void {
  if (!show) return setApp({ workflowSidebar: open });
  setApp(appStore.get().workflowPinned ? { workflowSidebar: open, workflowPinned: show.id } : { workflowSidebar: open, workflowChosen: show });
}

/** The key a session's workflow card is minimized under: the session's, so it holds from review through the request opening. */
const minimizedKey = (sessionId: string): string => JSON.stringify(['pr-workflow', sessionId]);

/** A new workflow starts for the session: its card is shown whole again, whatever was done to the last one's. */
export function showWorkflowCard(sessionId: string): void {
  bringBackCard(minimizedKey(sessionId));
  bringBackCard(minimizedKey(sessionId) + '.open');
  // Whichever of the session's cards was closed (`workflowCardKey`: one per request).
  const closed = JSON.stringify(['pr-workflow', sessionId, 'closed']).slice(0, -1);
  for (const key of appStore.get().putAway) if (key.startsWith(closed)) bringBackCard(key);
}

/** The card's head, as drawn: the serif title and the branch line under it. */
function Heading({ branch, base, title, open, minimize, close }: { branch?: string | null; base?: string; title?: string; open?: (e: MouseEvent) => void; minimize?: () => void; close?: () => void }) {
  const line = branch ? (base ? `${branch} → ${base}` : branch) : null;
  return <div className="pr-wf-heading"><h1>Pull request workflow</h1>
    {(minimize || close) && <span className="pr-wf-window">
      {minimize && <button type="button" className="fu-close" aria-label="Minimize pull request workflow" title="Minimize" onClick={minimize}><ChevronDown size={16} aria-hidden /></button>}
      {close && <button type="button" className="fu-close" aria-label="Close this card; the workflow carries on" title="Close this card. The workflow carries on, and stays in the Pull request workflows column." onClick={close}><X size={16} aria-hidden /></button>}
    </span>}
    {(line || title) && <small className="pr-wf-branch">{line}{title && open && <>{line ? ' · ' : ''}<button type="button" onClick={open}>{title}</button></>}</small>}
  </div>;
}

/** The whole card: an outlined box with the heading, then its sections and footer. */
export function WorkflowCard({ branch, base, title, open, minimize, close, children }: { branch?: string | null; base?: string; title?: string; open?: (e: MouseEvent) => void; minimize?: () => void; close?: () => void; children: ReactNode }) {
  return <article className="pr-wf" aria-label="Pull request workflow"><Heading branch={branch} base={base} title={title} open={open} minimize={minimize} close={close} />{children}</article>;
}

export function WorkflowChoices({ value, change, canReview, existing }: {
  value: PRWorkflowChoices; change: (choices: PRWorkflowChoices) => void; canReview: boolean; existing?: PRWorkflowProgress['existing'];
}) {
  return <>
    <section>
      <h2>{existing ? 'How should this pull request continue?' : 'When should the pull request open?'}</h2>
      {PR_ORDERS.filter(order => !existing || order !== (existing === 'draft' ? 'review' : 'draft')).map(order => (
        <label key={order} className="pr-wf-route">
          <input type="radio" checked={value.order === order} disabled={!canReview && order !== 'skip'} onChange={() => change({ ...value, order })} />
          {existing ? order === 'draft' ? 'Adversarial review → mark as ready' : order === 'review' ? 'Adversarial review' : existing === 'draft' ? 'Skip adversarial review → mark as ready' : 'Skip adversarial review' : labels[order]}
        </label>
      ))}
    </section>
    <section className="pr-wf-choices">
      {options.map(([key, label]) => (
        <label key={key} className={key === 'merge' ? 'pr-wf-choice pr-wf-child' : 'pr-wf-choice'}>
          <span>{key === 'merge' && <CornerDownRight size={14} aria-hidden className="pr-wf-elbow" />}{label}</span>
          <input type="checkbox" checked={value[key]} disabled={key === 'merge' && !value.ci} onChange={e => {
            const checked = e.target.checked;
            change({ ...value, [key]: checked, ...(!checked && key === 'ci' ? { merge: false } : {}) });
          }} />
        </label>
      ))}
    </section>
  </>;
}

const details = { done: 'Complete', queued: 'Queued', working: 'Working', incomplete: 'Incomplete', 'needs your input': 'Needs your input', failed: 'Failed' } as const;
// `not-yet`, never `queued`: that class is the queued messages' strip above the message box, whose margins a mark in a card there would take.
const marks = { done: 'done', queued: 'not-yet', working: 'working', incomplete: 'waiting', 'needs your input': 'waiting', failed: 'failed' } as const;

function ResumeWorkflow({ sessionId, progress }: { sessionId: string; progress: PRWorkflowProgress }) {
  const [busy, setBusy] = useState(false);
  const resume = async () => {
    setBusy(true);
    try {
      await actions.resumePRWorkflow(sessionId, progress.index, progress.number);
    } finally {
      setBusy(false);
    }
  };
  return <button type="button" className="secondary-button small" disabled={busy} onClick={resume}>Resume workflow</button>;
}

export function WorkflowSteps({ sessionId, progress, compact, open }: { sessionId: string; progress: PRWorkflowProgress; compact?: boolean; open?: (e: MouseEvent) => void }) {
  const resumeAt = resumableStep(progress);
  return <ol className="pr-wf-steps">
    {workflowStepStates(progress).map(({ id, label, state, child }, index) => {
      const issue = index === progress.index && workflowIssue(progress);
      const row = <>
        <Mark state={state} />
        {issue ? <span className="pr-wf-step-issue">{compact ? label : <b>{label}</b>}<small>{issue}</small></span>
          : <>{compact ? label : <b>{label}</b>}<span className="pr-wf-detail">{details[state]}</span></>}
      </>;
      // A step waiting on the user goes to the session, where it is answered (Matt, 2026-12-06).
      const goes = open && (state === 'needs your input' || state === 'incomplete');
      const content = goes ? <button type="button" className="pr-wfs-go" title="Open the session to answer it" onClick={open}>{row}</button> : row;
      return <li key={id} className={[compact && index === progress.index ? 'pr-wfs-active' : '', child ? 'pr-wf-step-child' : ''].filter(Boolean).join(' ') || undefined}>
        {resumeAt === id ? <div className="pr-wf-resume-row">
          <Mark state={state} />
          <span className="pr-wf-step-issue">
            {goes ? <button type="button" className="pr-wf-step-link" title="Open the session" onClick={open}>{label}</button> : <b>{label}</b>}
            {issue && <small>{issue}</small>}
          </span>
          <ResumeWorkflow key={sessionId} sessionId={sessionId} progress={progress} />
        </div> : content}
      </li>;
    })}
  </ol>;
}

function Mark({ state }: { state: PRStepState }) {
  return <span aria-hidden className={`pr-wf-mark ${marks[state]}`}>{state === 'done' ? '✓' : <i className={state === 'working' ? 'working-pulse' : undefined} />}</span>;
}

/** The choices being made on a card that asks how its workflow should run, before Start. */
interface PlanDraft { choices: PRWorkflowChoices; remember: boolean }

/** `draft` is kept by the cards' pager, above this card, so turning to another workflow and back loses nothing typed. */
function ExistingPlan({ session, progress, draft, change }: { session: SessionView; progress: PRWorkflowProgress; draft: PlanDraft | undefined; change: (draft: PlanDraft) => void }) {
  const { choices, remember } = draft ?? { choices: progress.choices, remember: false };
  const setChoices = (next: PRWorkflowChoices) => change({ choices: next, remember });
  const setRemember = (next: boolean) => change({ choices, remember: next });
  const [busy, setBusy] = useState(false);
  const submit = async (skip: boolean) => {
    setBusy(true);
    if (!skip) showWorkflowCard(session.id);
    try {
      const path = `/api/sessions/${encodeURIComponent(session.id)}/pr-workflow`;
      await act(async () => {
        if (skip) {
          const { workflowId } = await call<{ workflowId: string }>(path, { method: 'POST', body: JSON.stringify({ number: progress.number, workflowId: progress.id, skip: true }) });
          toasts.show(progress.existing ? 'Skipped PR workflow' : 'Cancelled pull request creation', () => {
            void act(() => call(path, { method: 'POST', body: JSON.stringify({ number: progress.number, workflowId, skip: false }) }));
          });
        } else {
          await call(path, { method: 'POST', body: JSON.stringify({ number: progress.number, workflowId: progress.id, workflow: choices, rememberWorkflow: remember }) });
        }
      });
    } finally {
      setBusy(false);
    }
  };
  return <fieldset disabled={busy}>
    <WorkflowChoices value={choices} change={setChoices} canReview={progress.canReview === true} existing={progress.existing} />
    <footer><label><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} /> Use these choices next time and skip asking</label>
      <span className="pr-wf-actions">
        <button type="button" className="link-button" onClick={() => void submit(true)}>{progress.existing ? 'Skip PR workflow' : 'Cancel request'}</button>
        <button type="button" className="primary-button" onClick={() => void submit(false)}>Start workflow</button>
      </span>
    </footer>
  </fieldset>;
}

/** The base of the session's request, from the PR store, when the workflow did not record one. */
function baseOf(lookup: Sourced<PullRequestLookup> | undefined, number: number | undefined): string | undefined {
  if (!lookup || lookup.state !== 'ready' || number === undefined) return undefined;
  return lookup.value.pullRequests.find(pr => pr.number === number)?.baseBranch;
}

/**
 * A session's workflow cards float above the message box, never in the conversation (Matt, 2026-12-06: a card that
 * persists "needs to be a hover card just above the text input box with the ability to minimize"). One still waiting
 * for the user's choices stays whole until they are made; one under way can be minimized to a line saying where it
 * stands, and a finished one starts that way; its x closes it for good, the workflow carrying on and still read in the
 * column. Once the request is merged no card is drawn at all (`workflowCardShown`). Minimized and closed are this
 * window's view state (the store's `putAway`).
 */
export function PRWorkflowCards({ sessionId }: { sessionId: string }) {
  const workspace = useApp(s => s.workspace);
  const pullRequests = useApp(s => s.pullRequests);
  const putAway = useApp(s => s.putAway);
  // Which of several is in front: this window's view state. The session's own until another is turned to.
  const [turnedTo, setTurnedTo] = useState<string | null>(null);
  // A setup prompt's choices before Start, by workflow: an unsent draft, this window's, kept while its card is turned away from.
  const [drafts, setDrafts] = useState<Readonly<Record<string, PlanDraft>>>({});
  if (!workspace) return null;
  const present = new Set(workspace.sessions.map(session => session.id));
  const here = workspace.sessions.filter(session => session.prWorkflow && workflowCardShown(session.prWorkflow, putAway.has(workflowCardKey(session.id, session.prWorkflow))) && requestCardHome(session.id, workspace.links, workspace.workstreams, id => present.has(id)) === sessionId);
  // One card at a time (Matt, 2026-12-07): the session's own first, then those of the sessions under it, turned through below the card.
  const cards = [...here.filter(session => session.id === sessionId), ...here.filter(session => session.id !== sessionId)];
  const session = cards.find(card => card.id === turnedTo) ?? cards[0];
  if (!session) return null;
  const progress = session.prWorkflow!;
  const showInSidebar = () => setWorkflowSidebar(true, { id: session.id, front: sessionId });
  const preferences = (event: MouseEvent<HTMLButtonElement>) => openView({ kind: 'settings', section: 'workflow' }, wantsNewTab(event));
  const summary = workflowFinished(progress) && <span className="pr-wf-summary" role="status">Workflow complete</span>;
  const at = cards.indexOf(session);
  const pager = cards.length > 1 ? <nav className="pr-wf-pager" aria-label="Pull request workflows here">
    <span className="pr-wf-pager-dots">
      {cards.map(card => {
        const label = `${card.title} · ${standing(card.prWorkflow!)}`;
        return <button key={card.id} type="button" className="pr-wf-pager-dot" aria-current={card.id === session.id ? 'true' : undefined} aria-label={label} title={label} onClick={() => setTurnedTo(card.id)}><Mark state={currentState(card.prWorkflow!)} /></button>;
      })}
    </span>
    {summary}
    <div className="pr-wf-pager-controls">
      <button type="button" className="secondary-button small" disabled={at === 0} onClick={() => setTurnedTo(cards[at - 1]!.id)}><ChevronLeft aria-hidden />Previous</button>
      <button type="button" className="secondary-button small" disabled={at === cards.length - 1} onClick={() => setTurnedTo(cards[at + 1]!.id)}>Next<ChevronRight aria-hidden /></button>
      <TwoLineMenu label="Workflow options" side="above" triggerClassName="secondary-button small" triggerIcon={<Ellipsis size={16} aria-hidden />} choices={[
        { key: 'sidebar', name: 'Show in sidebar', run: showInSidebar },
        { key: 'preferences', name: 'Workflow preferences', run: preferences },
      ]} />
    </div>
  </nav> : null;
  const elsewhere = session.id !== sessionId;
  const key = minimizedKey(session.id);
  const finished = workflowFinished(progress);
  const minimized = !progress.awaitingStart && (finished ? !putAway.has(key + '.open') : putAway.has(key));
  const resize = (small: boolean) => (finished ? (small ? bringBackCard : putAwayCard)(key + '.open') : (small ? putAwayCard : bringBackCard)(key));
  const close = () => putAwayCard(workflowCardKey(session.id, progress));
  const draftKey = workflowCardKey(session.id, progress);
  if (minimized) return <div key={key} className="pr-wf-minimized-row">
    <div className="pr-wf-minimized-strip">
      <button type="button" className="review-minimized pr-wf-minimized" aria-expanded={false} aria-label="Restore pull request workflow" onClick={() => resize(false)}>
        {/* Minimized, the strip answers for every workflow here: a dot for each, then where the one in front stands. */}
        <span className="pr-wf-minimized-dots">{cards.map(card => <Mark key={card.id} state={currentState(card.prWorkflow!)} />)}</span>
        <b>{cards.length > 1 ? 'Pull request workflows' : 'Pull request workflow'}</b><span className="pr-wf-standing">{elsewhere || cards.length > 1 ? `${session.title} · ` : ''}{standing(progress)}</span><ChevronUp aria-hidden />
      </button>
      <button type="button" className="fu-close pr-wf-minimized-close" aria-label="Close this card; the workflow carries on" title="Close this card. The workflow carries on, and stays in the Pull request workflows column." onClick={close}><X size={14} aria-hidden /></button>
    </div>
  </div>;
  return <WorkflowCard key={key} branch={session.branch} base={progress.base ?? baseOf(pullRequests.get(session.id), progress.number)}
    title={elsewhere ? session.title : undefined} open={elsewhere ? e => openSession(session.id, wantsNewTab(e)) : undefined} minimize={progress.awaitingStart ? undefined : () => resize(true)} close={progress.awaitingStart ? undefined : close}>
    {progress.awaitingStart ? <ExistingPlan session={session} progress={progress} draft={drafts[draftKey]} change={draft => setDrafts(all => ({ ...all, [draftKey]: draft }))} /> : <>
      <section><WorkflowSteps sessionId={session.id} progress={progress} /></section>
      {!pager && <footer>{summary}
        <span className="pr-wf-actions">
          <button type="button" className="secondary-button" onClick={showInSidebar}>Show in sidebar</button>
          <button type="button" className="secondary-button" onClick={preferences}>Workflow preferences</button>
        </span>
      </footer>}
    </>}
    {pager}
  </WorkflowCard>;
}

/** The state of the step a workflow is on, for its dot: done once every step is. */
function currentState(workflow: PRWorkflowProgress): PRStepState {
  if (workflow.awaitingStart) return 'needs your input';
  return workflowStepStates(workflow)[workflow.index]?.state ?? 'done';
}

/** "Merged 3:42 PM", or with the date before the time when it was an earlier day; with the request's number where it is known. */
function mergedText(workflow: PRWorkflowProgress, now: number): string {
  return `${workflow.number === undefined ? 'Merged' : `#${workflow.number} merged`} ${finishedText(workflow.mergedAt!, now)}`;
}

/** Where a workflow stands, in one line: its step, then that step's state; a finished one says when its request merged. */
function standing(workflow: PRWorkflowProgress, now?: number, child = false): string {
  if (workflow.awaitingStart) return 'Choose how to run this workflow.';
  const steps = workflowStepStates(workflow);
  const step = steps[workflow.index];
  if (step) return `${step.label} · ${workflowIssue(workflow) ?? details[step.state]}`;
  if (child && workflow.mergedAt !== undefined && now !== undefined) return `Merged · ${finishedText(workflow.mergedAt, now)}`;
  return workflow.mergedAt !== undefined && now !== undefined ? `Complete · ${mergedText(workflow, now)}` : 'Workflow complete';
}

/**
 * The column, as drawn in design/right-column-sections/: a grey bar naming it, then one workflow, chosen by its
 * session's title (the project picker's finder), the session in front's until another is chosen.
 */
export function WorkflowSidebar({ activeId }: { activeId: string | null }) {
  const workspace = useApp(s => s.workspace);
  const pinned = useApp(s => s.workflowPinned);
  const chosen = useApp(s => s.workflowChosen);
  const { byId, having, listed } = useMemo(() => {
    const sessions = workspace?.sessions ?? [];
    const byId = new Map(sessions.map(s => [s.id, s]));
    const having = sessions.filter(s => s.prWorkflow);
    const listed = workflowsListed(having.map(s => ({ id: s.id, progress: s.prWorkflow!, at: activityAt(s) })));
    return { byId, having: having.map(s => s.id), listed };
  }, [workspace]);
  const now = useMinuteNow();
  const held = pinned && having.includes(pinned) ? pinned : null;
  const last = useRef<string | null>(null);
  const childrenOf = (id: string | null) => id && workspace ? childWorkflows(id, workspace.sessions, workspace.links, workspace.workstreams) : [];
  const leads = [activeId, last.current].filter((id): id is string => !!id && !having.includes(id) && childrenOf(id).length > 0);
  const shownId = workflowShown(having, { pinned, chosen, front: activeId, last: last.current }, leads, listed[0]);
  last.current = shownId;
  const shown = shownId ? byId.get(shownId) : undefined;
  const children = childrenOf(shownId);
  const choices = listed.map(id => {
    const s = byId.get(id)!;
    return { value: id, label: s.title, detail: <small>{standing(s.prWorkflow!, now)}</small>, mark: <Mark state={currentState(s.prWorkflow!)} /> };
  });
  // The title is the picker in both views: a lead with no request of its own still chooses among the workflows listed.
  const title = shown ? <h2 className="rc-title pr-wfs-title"><div className="rc-select"><ProjectChoicePicker label="Pull request workflow" dialogLabel="Choose a pull request workflow" noun="workflow" selectedLabel={shown.title} value={shown.id} choices={choices} onSelect={id => held ? setApp({ workflowPinned: id }) : setApp({ workflowChosen: { id, front: activeId } })} /></div>
          <button type="button" className={`fu-close pr-wfs-pin${held ? ' on' : ''}`} aria-pressed={!!held}
            aria-label={held ? 'Unpin: follow the session in front' : 'Pin this workflow in place'} title={held ? 'Pinned: stays while you change sessions' : 'Keep this workflow in place'}
            disabled={!shown.prWorkflow} onClick={() => setApp({ workflowPinned: held ? null : shown.id })}><Pin size={14} aria-hidden /></button>
        </h2> : null;
  return <section className="pr-wfs">
    <header className="fu-railhead pr-wfs-head"><b>Pull request workflows</b><button type="button" className="fu-close" aria-label="Close pull request workflows" onClick={() => setWorkflowSidebar(false)}><X size={16} /></button></header>
    <div className="pr-wfs-body">
      {shown?.prWorkflow ? <>
        {title}
        <div className="pr-wfs-sub">
          {shown.branch && <small className="rc-sub">{shown.prWorkflow.base ? `${shown.branch} → ${shown.prWorkflow.base}` : shown.branch}</small>}
          {shown.id !== activeId && <button type="button" className="quiet-button pr-wfs-open" onClick={e => openSession(shown.id, wantsNewTab(e))}>Open session <ArrowUpRight size={13} aria-hidden /></button>}
        </div>
        {shown.prWorkflow.mergedAt !== undefined && <p className="pr-wfs-merged"><GitMerge size={13} aria-hidden />{mergedText(shown.prWorkflow, now)}</p>}
        <div className="pr-wfs-steps"><WorkflowSteps sessionId={shown.id} progress={shown.prWorkflow} compact open={e => openSession(shown.id, wantsNewTab(e))} /></div>
      </> : shown ? <>
        {title}
        <small className="rc-sub">No pull request for this session</small>
      </> : <p className="rc-sub">No pull request workflows yet. One starts when a session opens a pull request.</p>}
      {children.length > 0 && <section className="pr-wfs-children">
        <h3>Child workflows</h3>
        <ul>{children.map(child => <li key={child.id}>
          <button type="button" {...actionClick(newTab => {
            setWorkflowSidebar(true, { id: child.id, front: child.id });
            openSession(child.id, newTab);
          })}>
            <Mark state={currentState(child.prWorkflow)} />
            <span><b>{child.title}</b><small>{standing(child.prWorkflow, now, true)}</small></span>
            <ArrowUpRight className="pr-wfs-child-arrow" size={13} aria-hidden />
          </button>
        </li>)}</ul>
      </section>}
    </div>
  </section>;
}

export function PRWorkflowSetting() {
  const loaded = useCompletionPrefs();
  if (loaded.state !== 'ready') return null;
  const defaults = loaded.value.prWorkflow;
  const save = (prWorkflow: PRWorkflowChoices | null) => void changeCompletionPrefs({ prWorkflow });
  return <SettingSection title="Pull request workflow" help={<p className="settings-help">Choose which steps to start automatically when you create a pull request.</p>}>
    <label className="tag-rule-switch"><input type="checkbox" checked={!!defaults} onChange={e => save(e.target.checked ? workflowChoicesFrom({ lastPRWorkflow: loaded.value.lastPRWorkflow }) : null)} /> Use saved choices and skip asking</label>
    {defaults && <div className="pr-wf-plain"><WorkflowChoices value={defaults} change={save} canReview /></div>}
  </SettingSection>;
}
