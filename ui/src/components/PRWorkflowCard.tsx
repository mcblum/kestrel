import { useCardMinimized } from '../cardMinimized.ts';
import { InteractionCard } from './InteractionCard.tsx';
import type { ComponentProps } from 'react';
import { useEffect, useId, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { ArrowUpRight, CornerDownRight, GitMerge, PanelRight, Pin, X } from 'lucide-react';
import type { ChatMessage, SessionView } from '@kestrel/server/model';
import type { PullRequestLookup } from '@kestrel/server/details';
import type { Sourced } from '@kestrel/server/sourced';
import { subtreeIds } from '@kestrel/server/tree';
import { requestCardHome } from '@kestrel/server/request-cards';
import { PR_ORDERS, childWorkflows, dockGroups, dockSelected, dockUnviewed, resumableStep, sessionWorkflows, workflowCardKey, workflowCardShown, workflowFinished, workflowIssue, workflowRef, workflowShown, workflowsListed, workflowStepStates, workflowViewRevision, type DockWorkflow, type PRStepState, type PRWorkflowChoices, type PRWorkflowProgress } from '@kestrel/server/pr-workflow';
import { activityAt } from '@kestrel/server/session-order';
import { finishedText } from '@kestrel/server/when';
import { useMinuteNow } from '../useNow.ts';
import { act, actions, appStore, bringBackCard, call, putAwayCard, setApp, useApp } from '../store.ts';
import { useDockChoice } from '../workflowDock.ts';
import { actionClick, openSession, wantsNewTab } from '../route.ts';
import { changeCompletionPrefs, useCompletionPrefs } from '../completionPrefs.ts';
import { workflowChoicesFrom } from '@kestrel/server/completion-prefs';
import { SettingSection } from './SettingHelp.tsx';
import { ProjectChoicePicker } from './ProjectPicker.tsx';
import { toasts } from '../toasts.ts';
import { TwoLineMenu } from './controls/TwoLineMenu.tsx';
import { ReviewEndDock, WorkflowReviewActivity } from './ReviewEndCard.tsx';
import { useReview } from '../review.ts';
import './pr-workflow.css';

/** How each order reads on the card (design/card-source/): a name, and what it does under it. */
const routes = {
  review: ['Review first', 'Review the changes before opening the pull request.'],
  draft: ['Open a draft first', 'Open the draft now and review it before marking it ready.'],
  skip: ['Skip review', 'Open the pull request immediately.'],
} as const;
/** The same for a request that is already open: as a draft, or ready. */
const continuing = {
  draft: {
    draft: ['Review, then mark ready', 'Review the changes, then mark the draft ready.'],
    review: ['Review first', 'Review the changes; the draft stays a draft.'],
    skip: ['Skip review', 'Mark the draft ready now.'],
  },
  open: {
    draft: ['Review first', 'Review the open pull request.'],
    review: ['Review first', 'Review the open pull request.'],
    skip: ['Skip review', 'Continue without a review.'],
  },
} as const;

/** The question a card asks before its workflow starts. */
export const workflowQuestion = (existing: PRWorkflowProgress['existing']): string =>
  existing ? 'How should this pull request continue?' : 'How would you like to open the pull request?';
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
export function setWorkflowSidebar(open = !appStore.get().workflowSidebar, show?: { id: string; front: string | null; workflowId?: string }): void {
  if (!show) return setApp({ workflowSidebar: open });
  const { workflowId, ...chosen } = show;
  // Which of the session's workflows: the one asked for by name (the card's green light), else as it was.
  const flows = workflowId ? new Map([...appStore.get().workflowFlows, [show.id, workflowId]]) : appStore.get().workflowFlows;
  setApp(appStore.get().workflowPinned ? { workflowSidebar: open, workflowPinned: show.id, workflowFlows: flows } : { workflowSidebar: open, workflowChosen: chosen, workflowFlows: flows });
}

/** The workflow of `session` the column shows: the one chosen for it while it is still there, else its newest. */
function sidebarFlow(session: SessionView, flows: ReadonlyMap<string, string>): PRWorkflowProgress | undefined {
  const all = sessionWorkflows(session);
  const chosen = flows.get(session.id);
  return all.find(flow => chosen !== undefined && flow.id === chosen) ?? all.at(-1);
}

/** A new workflow starts for the session: its card is shown whole again, whatever was done to the last one's. */
export function showWorkflowCard(sessionId: string): void {
  // Whichever of the session's cards was closed (`workflowCardKey`: one per request).
  const closed = JSON.stringify(['pr-workflow', sessionId, 'closed']).slice(0, -1);
  for (const key of appStore.get().putAway) if (key.startsWith(closed)) bringBackCard(key);
}

type WorkflowShell = Omit<ComponentProps<typeof InteractionCard>, 'title'> & {
  minimizeKey: string; initiallyMinimized?: boolean;
  afterCard?: ReactNode;
  title?: string;
  branch?: string | null; base?: string; sessionTitle?: string; open?: (event: MouseEvent) => void;
};

export function WorkflowCard({ afterCard, minimizeKey, initiallyMinimized, branch, base, sessionTitle, open, title = 'Pull request workflow', context: given, minimized: held, onMinimize, children, ...shell }: WorkflowShell) {
  const [stored, resize] = useCardMinimized(minimizeKey, initiallyMinimized);
  const line = branch ? (base ? `${branch} → ${base}` : branch) : null;
  const context = given ?? ((line || sessionTitle) && <span className="pr-wf-branch">{line}{sessionTitle && <>{line ? ' · ' : ''}{open ? <button type="button" onClick={open}>{sessionTitle}</button> : sessionTitle}</>}</span>);
  return <><InteractionCard {...shell} minimized={held ?? stored} onMinimize={onMinimize ?? resize} title={title} className={shell.className ? `pr-wf ${shell.className}` : 'pr-wf'} context={context}>
    {children}
  </InteractionCard>{afterCard}</>;
}

/** `headed`: the card's own heading asks the question, so the choices do not ask it again. */
export function WorkflowChoices({ value, change, canReview, reviewReason, existing, headed }: {
  value: PRWorkflowChoices; change: (choices: PRWorkflowChoices) => void; canReview: boolean; reviewReason?: string; existing?: PRWorkflowProgress['existing']; headed?: boolean;
}) {
  const group = useId();
  const named = existing ? continuing[existing] : routes;
  return <>
    <section className="pr-wf-route-section">
      {!headed && <h2 id={`${group}-q`}>{workflowQuestion(existing)}</h2>}
      <div className="choice-list pr-wf-routes" role="radiogroup" aria-labelledby={headed ? undefined : `${group}-q`} aria-label={headed ? workflowQuestion(existing) : undefined}>
        {PR_ORDERS.filter(order => !existing || order !== (existing === 'draft' ? 'review' : 'draft')).map(order => (
          <label key={order} className="choice-row pr-wf-route">
            <input type="radio" name={group} checked={value.order === order} disabled={!canReview && order !== 'skip'} onChange={() => change({ ...value, order, ...(order === 'skip' ? { askBeforeFixing: false } : {}) })} />
            <span className="choice-text"><b className="choice-label">{named[order][0]}</b><small className="choice-desc">{named[order][1]}</small></span>
          </label>
        ))}
      </div>
      {!canReview && reviewReason && <p className="form-note">{reviewReason}</p>}
      <label className="pr-wf-choice pr-wf-ask">
        <span>Ask me before fixing findings</span>
        <input type="checkbox" checked={canReview && value.order !== 'skip' && !!value.askBeforeFixing} disabled={!canReview || value.order === 'skip'}
          onChange={e => change({ ...value, askBeforeFixing: e.target.checked })} />
      </label>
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
      await actions.resumePRWorkflow(sessionId, progress.index, progress.number, progress.id);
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
      const reviewer = id === 'review' && state === 'working' ? progress.reviewerId : undefined;
      return <li key={id} className={[reviewer ? 'pr-wf-with-review' : '', compact && index === progress.index ? 'pr-wfs-active' : '', child ? 'pr-wf-step-child' : ''].filter(Boolean).join(' ') || undefined}>
        {resumeAt === id ? <div className="pr-wf-resume-row">
          <Mark state={state} />
          <span className="pr-wf-step-issue">
            {goes ? <button type="button" className="pr-wf-step-link" title="Open the session" onClick={open}>{label}</button> : <b>{label}</b>}
            {issue && <small>{issue}</small>}
          </span>
          <ResumeWorkflow key={sessionId} sessionId={sessionId} progress={progress} />
        </div> : reviewer ? <>
          <div className="pr-wf-step-row">{content}</div>
          <WorkflowReviewActivity sessionId={sessionId} reviewerId={reviewer} compact={compact} />
        </> : content}
      </li>;
    })}
  </ol>;
}

function Mark({ state }: { state: PRStepState }) {
  return <span aria-hidden className={`pr-wf-mark ${marks[state]}`}>{state === 'done' ? '✓' : <i className={state === 'working' ? 'working-pulse' : undefined} />}</span>;
}

/** The choices being made on a card that asks how its workflow should run, before Start. */
interface PlanDraft { choices: PRWorkflowChoices; remember: boolean }

/** `draft` is kept by the workflow picker, above this card, so turning to another workflow and back loses nothing typed. */
function ExistingPlan({ session, progress, draft, change, shell, layout }: { shell: WorkflowShell; layout: (detail: ReactNode, titled?: boolean) => ReactNode; session: SessionView; progress: PRWorkflowProgress; draft: PlanDraft | undefined; change: (draft: PlanDraft) => void }) {
  const { reviewer, reason, loading } = useReview(session.id);
  const { choices: selected, remember } = draft ?? { choices: progress.choices, remember: false };
  const choices = reviewer ? selected : { ...selected, order: 'skip' as const };
  const setChoices = (next: PRWorkflowChoices) => change({ choices: next, remember });
  const setRemember = (next: boolean) => change({ choices: selected, remember: next });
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
  return <WorkflowCard {...shell} label="Pull request workflow" heading={workflowQuestion(progress.existing)} footer={<>
    <fieldset disabled={busy} className="pr-wf-footer-row">
      <label><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} /> Use this choice for future pull requests</label>
      <span className="pr-wf-actions interaction-card-actions">
        <button type="button" className="link-button" onClick={() => void submit(true)}>{progress.existing ? 'Skip PR workflow' : 'Cancel request'}</button>
        <button type="button" className="primary-button" disabled={loading} onClick={() => void submit(false)}>Start workflow</button>
      </span>
    </fieldset>
  </>}>
    {layout(<fieldset disabled={busy} className="pr-wfd-plan">
      <WorkflowChoices value={choices} change={setChoices} canReview={!!reviewer} reviewReason={reason} existing={progress.existing} headed />
    </fieldset>, true)}
  </WorkflowCard>;
}

function cancelWorkflow(sessionId: string, workflowId: string | undefined) {
  return act(() => call(`/api/sessions/${encodeURIComponent(sessionId)}/pr-workflow`, {
    method: 'POST', body: JSON.stringify({ action: 'cancel', workflowId }),
  }));
}

/** The request a workflow is about, from the PR store: its title and branches, when the store has it. */
function requestOf(lookup: Sourced<PullRequestLookup> | undefined, number: number | undefined) {
  if (!lookup || lookup.state !== 'ready' || number === undefined) return undefined;
  return lookup.value.pullRequests.find(pr => pr.number === number);
}

/** "#185", or "!185" for a GitLab merge request; nothing before the request exists. */
const numberText = (flow: PRWorkflowProgress) => flow.number === undefined ? '' : `#${flow.number}`;

/**
 * Above the composer: every pull request workflow this session is the home of, its own and those of the sessions
 * under it, several per session where a session has several requests (design/workflow-dock/, approved 2026-12-10).
 * With several, a bounded list grouped by session sits beside the one in front; on a narrow window the list is a
 * step of its own (Choose request). Red cancels the workflow in front, yellow minimizes the card, green opens the
 * workflow in front in the column. A workflow the user has not seen as it stands now has a blue mark.
 */
export function PRWorkflowCards({ sessionId, messages }: { sessionId: string; messages?: readonly ChatMessage[] }) {
  const workspace = useApp(s => s.workspace);
  const pullRequests = useApp(s => s.pullRequests);
  const putAway = useApp(s => s.putAway);
  const [chosen, choose] = useDockChoice(sessionId);
  const viewed = useApp(s => s.seen);
  const [choosing, setChoosing] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  // A setup prompt's choices before Start, by workflow: an unsent draft, this window's, kept while its card is turned away from.
  const [drafts, setDrafts] = useState<Readonly<Record<string, PlanDraft>>>({});
  const entries = useMemo(() => {
    if (!workspace) return [];
    const present = new Set(workspace.sessions.map(session => session.id));
    const home = (id: string) => requestCardHome(id, workspace.links, workspace.workstreams, x => present.has(x)) === sessionId;
    const listed = (session: SessionView): DockWorkflow[] => sessionWorkflows(session)
      .filter(flow => workflowCardShown(flow, putAway.has(workflowCardKey(session.id, flow))))
      .map(flow => ({ ref: workflowRef(session.id, flow), sessionId: session.id, sessionTitle: session.title, progress: flow }));
    const family = new Set(subtreeIds(sessionId, workspace.links));
    const here = workspace.sessions.filter(session => family.has(session.id) || home(session.id));
    // The session's own first, then those of the sessions under it (Matt, 2026-12-07).
    return [...here.filter(session => session.id === sessionId), ...here.filter(session => session.id !== sessionId)].flatMap(listed);
  }, [workspace, putAway, sessionId]);
  const selected = dockSelected(entries, chosen);
  const [minimized, setMinimized] = useCardMinimized(`pr-workflows.${sessionId}.minimized`, false);
  // What is in front while the card is open is what the user sees: it is viewed as it stands now.
  const open = !minimized && !choosing;
  const visibleSession = selected?.sessionId;
  const visibleRef = selected?.ref;
  const visibleRevision = selected && workflowViewRevision(selected.progress);
  const unread = selected && viewed && dockUnviewed(selected, viewed);
  useEffect(() => {
    if (open && unread && visibleSession && visibleRef && visibleRevision) {
      void act(() => call('/api/seen', { method: 'POST', body: JSON.stringify({
        workflow: { sessionId: visibleSession, ref: visibleRef, revision: visibleRevision },
      }) }));
    }
  }, [open, unread, visibleSession, visibleRef, visibleRevision]);
  // A review under way for one of this session's workflows is drawn on its step in this card, not as a second card.
  const inWorkflow = useMemo(() => new Set(entries.flatMap(entry => entry.sessionId === sessionId && entry.progress.reviewerId ? [entry.progress.reviewerId] : [])), [entries, sessionId]);
  const dock = () => <ReviewEndDock sessionId={sessionId} messages={messages} workflowSessionId={selected?.sessionId} workflowReviewerId={selected?.progress.reviewerId} inWorkflow={inWorkflow} />;
  if (!workspace || !selected) return dock();
  const session = workspace.sessions.find(s => s.id === selected.sessionId)!;
  const progress = selected.progress;
  const several = entries.length > 1;
  const groups = dockGroups(entries);
  const unviewed = viewed ? entries.filter(entry => (!open || entry !== selected) && dockUnviewed(entry, viewed)).length : 0;
  const elsewhere = session.id !== sessionId;
  const key = workflowCardKey(session.id, progress);
  const finished = workflowFinished(progress);
  const request = requestOf(pullRequests.get(session.id), progress.number);
  const base = progress.base ?? request?.baseBranch;
  const branch = request?.headBranch ?? session.branch;
  const close = () => finished ? putAwayCard(key) : void cancelWorkflow(session.id, progress.id);
  const pick = (entry: DockWorkflow) => {
    choose(entry.ref);
    setChoosing(false);
  };
  const counts = <span className="pr-wfd-counts">
    {several && <span>{entries.length} requests</span>}
    {several && groups.length > 1 && <span className="pr-wfd-sessions">· {groups.length} sessions</span>}
    {unviewed > 0 && <span className="pr-wfd-new">{unviewed} unviewed</span>}
  </span>;
  const index = several && <nav className="pr-wfd-index" aria-label="Pull requests grouped by session">
    <div className="pr-wfd-index-head"><b>Sessions</b><span className="pr-wfd-key"><i className="pr-wfd-dot" aria-hidden /> Unviewed</span></div>
    <div className="pr-wfd-list" ref={listRef}>
      {groups.map(group => <div key={group.sessionId} role="group" aria-label={group.title}>
        <div className="pr-wfd-group">{group.title}</div>
        {group.workflows.map(entry => {
          const fresh = viewed && (!open || entry !== selected) && dockUnviewed(entry, viewed);
          const title = requestOf(pullRequests.get(entry.sessionId), entry.progress.number)?.title ?? entry.progress.title ?? entry.sessionTitle;
          return <button key={entry.ref} type="button" className="pr-wfd-item" aria-current={entry === selected}
            title={`${title} ${numberText(entry.progress)}`.trim()} aria-label={`${group.title}, ${title} ${numberText(entry.progress)}${fresh ? ', unviewed' : ''}`}
            onClick={() => pick(entry)}>
            {entry.progress.number !== undefined && <span className="pr-wfd-id">{numberText(entry.progress)}</span>}
            <span className="pr-wfd-clip">{title}</span>
            {fresh && <i className="pr-wfd-dot" aria-hidden />}
          </button>;
        })}
      </div>)}
    </div>
  </nav>;
  const requestTitle = <>{request?.title ?? progress.title ?? session.title} {progress.number !== undefined && <small>{numberText(progress)}</small>}</>;
  // The request's title is the card's heading, under the band (design/compact-card-source/); a card whose heading asks
  // something else (choosing how to run it) keeps the title here. The owning session is named in the band when it is
  // another one, so here it is said only beside several requests, where it tells them apart.
  const subject = (titled: boolean) => <header className="pr-wfd-subject">
    {several && <div className="pr-wfd-source">
      {elsewhere ? <button type="button" className="pr-wfd-session" onClick={e => openSession(session.id, wantsNewTab(e))}>{session.title}</button> : <span>{session.title}</span>}
      <span> · {entries.indexOf(selected) + 1} of {entries.length}</span>
      <button type="button" className="secondary-button small pr-wfd-choose" onClick={() => setChoosing(true)}>Choose request</button>
    </div>}
    {titled && <h3>{requestTitle}</h3>}
    {branch && <div className="pr-wf-branch pr-wfd-branch">{base ? `${branch} → ${base}` : branch}</div>}
  </header>;
  const shell: WorkflowShell = {
    source: elsewhere ? { title: session.title, open: e => openSession(session.id, wantsNewTab(e)) } : undefined,
    title: several ? 'Pull request workflows' : 'Pull request workflow',
    minimizeKey: `pr-workflows.${sessionId}.minimized`, minimized, onMinimize: setMinimized,
    exitLabel: finished ? 'Dismiss finished workflow' : `Cancel the workflow of ${request?.title ?? progress.title ?? session.title}`, onExit: close,
    resize: { label: 'Open selected workflow in sidebar', icon: PanelRight, onClick: () => setWorkflowSidebar(true, { id: session.id, front: sessionId, workflowId: progress.id }) },
    compact: true, band: true, className: 'pr-wfd-card', headerAction: counts,
    label: several ? 'Pull request workflows' : 'Pull request workflow', heading: requestTitle,
    minimizedStatus: {
      marker: <Mark state={currentState(progress)} />,
      title: several ? 'Pull request workflows' : 'Pull request workflow',
      preview: <>{`${several || elsewhere ? `${request?.title ?? progress.title ?? session.title} ${numberText(progress)} · ` : ''}${standing(progress)}`}{unviewed > 0 && <span className="pr-wfd-new">{unviewed} unviewed</span>}</>,
    },
  };
  const layout = (detail: ReactNode, titled = false) => <div className={`pr-wfd${several ? ' pr-wfd-several' : ''}${choosing ? ' pr-wfd-choosing' : ''}`}>
    {index}
    <section className="pr-wfd-detail" aria-live="polite">{subject(titled)}{detail}</section>
  </div>;
  const summary = finished && <span className="pr-wf-summary interaction-outcome" role="status">Workflow complete</span>;
  if (progress.awaitingStart) return <><ExistingPlan key={key} shell={shell} layout={layout} session={session} progress={progress}
    draft={drafts[key]} change={draft => setDrafts(all => ({ ...all, [key]: draft }))} />{dock()}</>;
  return <><WorkflowCard key={sessionId} {...shell} footer={summary}>
    {layout(<WorkflowSteps sessionId={session.id} progress={progress} compact />)}
  </WorkflowCard>{dock()}</>;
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
  const flowsChosen = useApp(s => s.workflowFlows);
  const { byId, having, listed, refs } = useMemo(() => {
    const sessions = workspace?.sessions ?? [];
    const byId = new Map(sessions.map(s => [s.id, s]));
    const having = sessions.filter(s => sessionWorkflows(s).length > 0);
    // Every workflow is listed on its own, several of one session included, by its ref.
    const refs = new Map(having.flatMap(s => sessionWorkflows(s).map(flow => [workflowRef(s.id, flow), { session: s, flow }] as const)));
    const listed = workflowsListed([...refs].map(([ref, { session, flow }]) => ({ id: ref, progress: flow, at: activityAt(session) })));
    return { byId, having: having.map(s => s.id), listed, refs };
  }, [workspace]);
  const now = useMinuteNow();
  const held = pinned && having.includes(pinned) ? pinned : null;
  const last = useRef<string | null>(null);
  const childrenOf = (id: string | null) => id && workspace ? childWorkflows(id, workspace.sessions, workspace.links, workspace.workstreams) : [];
  const leads = [activeId, last.current].filter((id): id is string => !!id && !having.includes(id) && childrenOf(id).length > 0);
  const firstSession = listed[0] ? refs.get(listed[0])?.session.id : undefined;
  const shownId = workflowShown(having, { pinned, chosen, front: activeId, last: last.current }, leads, firstSession);
  last.current = shownId;
  const shown = shownId ? byId.get(shownId) : undefined;
  const flow = shown && sidebarFlow(shown, flowsChosen);
  const children = childrenOf(shownId);
  const choices = listed.map(ref => {
    const { session: s, flow: f } = refs.get(ref)!;
    const several = sessionWorkflows(s).length > 1;
    return { value: ref, label: several && f.number !== undefined ? `${s.title} · #${f.number}` : s.title, detail: <small>{standing(f, now)}</small>, mark: <Mark state={currentState(f)} /> };
  });
  const select = (ref: string) => {
    const picked = refs.get(ref);
    if (!picked) return;
    const id = picked.session.id;
    const workflowFlows = picked.flow.id ? new Map([...flowsChosen, [id, picked.flow.id]]) : flowsChosen;
    setApp(held ? { workflowPinned: id, workflowFlows } : { workflowChosen: { id, front: activeId }, workflowFlows });
  };
  const shownRef = shown && flow ? workflowRef(shown.id, flow) : shown?.id ?? '';
  const shownLabel = shown ? choices.find(choice => choice.value === shownRef)?.label ?? shown.title : '';
  // The title is the picker in both views: a lead with no request of its own still chooses among the workflows listed.
  const title = shown ? <h2 className="rc-title pr-wfs-title"><div className="rc-select"><ProjectChoicePicker label="Pull request workflow" dialogLabel="Choose a pull request workflow" noun="workflow" selectedLabel={shownLabel} value={shownRef} choices={choices} onSelect={select} /></div>
          <button type="button" className={`fu-close pr-wfs-pin${held ? ' on' : ''}`} aria-pressed={!!held}
            aria-label={held ? 'Unpin: follow the session in front' : 'Pin this workflow in place'} title={held ? 'Pinned: stays while you change sessions' : 'Keep this workflow in place'}
            disabled={!flow} onClick={() => setApp({ workflowPinned: held ? null : shown.id })}><Pin size={14} aria-hidden /></button>
        </h2> : null;
  return <section className="pr-wfs" aria-label="Pull request workflows">
    <header className="fu-railhead">
      <b>Pull request workflows</b>
      <button type="button" className="fu-close" aria-label="Close pull request workflows" onClick={() => setWorkflowSidebar(false)}>
        <X size={16} aria-hidden />
      </button>
    </header>
    <div className="pr-wfs-body">
      {shown && flow ? <>
        {title}
        <div className="pr-wfs-sub">
          {shown.branch && <small className="rc-sub">{flow.base ? `${shown.branch} → ${flow.base}` : shown.branch}</small>}
          {shown.id !== activeId && <button type="button" className="quiet-button pr-wfs-open" onClick={e => openSession(shown.id, wantsNewTab(e))}>Open session <ArrowUpRight size={13} aria-hidden /></button>}
        </div>
        {flow.mergedAt !== undefined && <p className="pr-wfs-merged"><GitMerge size={13} aria-hidden />{mergedText(flow, now)}</p>}
        <div className="pr-wfs-steps"><WorkflowSteps sessionId={shown.id} progress={flow} compact open={e => openSession(shown.id, wantsNewTab(e))} /></div>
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
