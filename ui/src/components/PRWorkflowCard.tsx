import { useCardMinimized } from '../cardMinimized.ts';
import { InteractionCard } from './InteractionCard.tsx';
import type { ComponentProps } from 'react';
import { useCallback, useId, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { ArrowUpRight, ChevronDown, CornerDownRight, GitMerge, Pin, X } from 'lucide-react';
import type { ChatMessage, SessionView } from '@kestrel/server/model';
import type { PullRequestLookup } from '@kestrel/server/details';
import type { Sourced } from '@kestrel/server/sourced';
import { requestCardHome } from '@kestrel/server/request-cards';
import { PR_ORDERS, childWorkflows, resumableStep, workflowCardKey, workflowCardShown, workflowFinished, workflowIssue, workflowShown, workflowSteps, workflowsListed, workflowStepStates, type PRStepState, type PRWorkflowChoices, type PRWorkflowProgress } from '@kestrel/server/pr-workflow';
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
import { ReviewEndDock, WorkflowReviewActivity, WorkflowReviewResult } from './ReviewEndCard.tsx';
import { ReviewLightboxContext } from '../reviewLightbox.ts';
import { useReview } from '../review.ts';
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

/** A new workflow starts for the session: its card is shown whole again, whatever was done to the last one's. */
export function showWorkflowCard(sessionId: string): void {
  // Whichever of the session's cards was closed (`workflowCardKey`: one per request).
  const closed = JSON.stringify(['pr-workflow', sessionId, 'closed']).slice(0, -1);
  for (const key of appStore.get().putAway) if (key.startsWith(closed)) bringBackCard(key);
}

type WorkflowShell = Omit<ComponentProps<typeof InteractionCard>, 'title'> & {
  minimizeKey: string; initiallyMinimized?: boolean;
  afterCard?: ReactNode;
  branch?: string | null; base?: string; sessionTitle?: string; open?: (event: MouseEvent) => void;
};

export function WorkflowCard({ afterCard, minimizeKey, initiallyMinimized, branch, base, sessionTitle, open, children, ...shell }: WorkflowShell) {
  const [minimized, resize] = useCardMinimized(minimizeKey, initiallyMinimized);
  const line = branch ? (base ? `${branch} → ${base}` : branch) : null;
  const context = (line || sessionTitle) && <span className="pr-wf-branch">{line}{sessionTitle && <>{line ? ' · ' : ''}{open ? <button type="button" onClick={open}>{sessionTitle}</button> : sessionTitle}</>}</span>;
  return <><InteractionCard {...shell} minimized={minimized} onMinimize={resize} title="Pull request workflow" className="pr-wf" context={context}>
    {children}
  </InteractionCard>{afterCard}</>;
}

export function WorkflowChoices({ value, change, canReview, reviewReason, existing }: {
  value: PRWorkflowChoices; change: (choices: PRWorkflowChoices) => void; canReview: boolean; reviewReason?: string; existing?: PRWorkflowProgress['existing'];
}) {
  const group = useId();
  return <>
    <section>
      <h2>{existing ? 'How should this pull request continue?' : 'When should the pull request open?'}</h2>
      {PR_ORDERS.filter(order => !existing || order !== (existing === 'draft' ? 'review' : 'draft')).map(order => (
        <label key={order} className="pr-wf-route">
          <input type="radio" name={group} checked={value.order === order} disabled={!canReview && order !== 'skip'} onChange={() => change({ ...value, order, ...(order === 'skip' ? { askBeforeFixing: false } : {}) })} />
          {existing ? order === 'draft' ? 'Adversarial review → mark as ready' : order === 'review' ? 'Adversarial review' : existing === 'draft' ? 'Skip adversarial review → mark as ready' : 'Skip adversarial review' : labels[order]}
        </label>
      ))}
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
function ExistingPlan({ session, progress, draft, change, shell, switcher }: { shell: WorkflowShell; switcher: ReactNode; session: SessionView; progress: PRWorkflowProgress; draft: PlanDraft | undefined; change: (draft: PlanDraft) => void }) {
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
  return <WorkflowCard {...shell} footer={<>
    {switcher}
    <fieldset disabled={busy} className="pr-wf-footer-row">
      <label><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} /> Use these choices next time and skip asking</label>
      <span className="pr-wf-actions interaction-card-actions">
        <button type="button" className="link-button" onClick={() => void submit(true)}>{progress.existing ? 'Skip PR workflow' : 'Cancel request'}</button>
        <button type="button" className="primary-button" disabled={loading} onClick={() => void submit(false)}>Start workflow</button>
      </span>
    </fieldset>
  </>}>
    <fieldset disabled={busy}>
      <WorkflowChoices value={choices} change={setChoices} canReview={!!reviewer} reviewReason={reason} existing={progress.existing} />
    </fieldset>
  </WorkflowCard>;
}

/** The base of the session's request, from the PR store, when the workflow did not record one. */
function baseOf(lookup: Sourced<PullRequestLookup> | undefined, number: number | undefined): string | undefined {
  if (!lookup || lookup.state !== 'ready' || number === undefined) return undefined;
  return lookup.value.pullRequests.find(pr => pr.number === number)?.baseBranch;
}

function cancelWorkflow(sessionId: string, workflowId: string | undefined) {
  return act(() => call(`/api/sessions/${encodeURIComponent(sessionId)}/pr-workflow`, {
    method: 'POST', body: JSON.stringify({ action: 'cancel', workflowId }),
  }));
}

/** Above the composer, a workflow can be minimized without answering or stopping it. Exiting cancels it at its owner. */
export function PRWorkflowCards({ sessionId, messages }: { sessionId: string; messages?: readonly ChatMessage[] }) {
  const workspace = useApp(s => s.workspace);
  const pullRequests = useApp(s => s.pullRequests);
  const putAway = useApp(s => s.putAway);
  // Which of several is in front: this window's view state. The session's own until another is turned to.
  const [turnedTo, setTurnedTo] = useState<string | null>(null);
  const focusPicker = useRef(false);
  const pickerRef = useCallback((picker: HTMLSelectElement | null) => {
    if (!picker || !focusPicker.current) return;
    focusPicker.current = false;
    if (picker.getClientRects().length) picker.focus();
    else picker.closest('.interaction-card')?.querySelector<HTMLButtonElement>('.review-minimized')?.focus();
  }, []);
  // A setup prompt's choices before Start, by workflow: an unsent draft, this window's, kept while its card is turned away from.
  const [drafts, setDrafts] = useState<Readonly<Record<string, PlanDraft>>>({});
  const dock = (selectedReviewer?: string) => <ReviewEndDock sessionId={sessionId} messages={messages} selectedReviewer={selectedReviewer} />;
  if (!workspace) return dock();
  const present = new Set(workspace.sessions.map(session => session.id));
  const here = workspace.sessions.filter(session => session.prWorkflow && workflowCardShown(session.prWorkflow, putAway.has(workflowCardKey(session.id, session.prWorkflow))) && requestCardHome(session.id, workspace.links, workspace.workstreams, id => present.has(id)) === sessionId);
  // One card at a time (Matt, 2026-12-07): the session's own first, then those of the sessions under it, turned through below the card.
  const cards = [...here.filter(session => session.id === sessionId), ...here.filter(session => session.id !== sessionId)];
  const session = cards.find(card => card.id === turnedTo) ?? cards[0];
  if (!session) return dock();
  const progress = session.prWorkflow!;
  const showInSidebar = () => setWorkflowSidebar(true, { id: session.id, front: sessionId });
  const preferences = (event: MouseEvent<HTMLButtonElement>) => openView({ kind: 'settings', section: 'workflow' }, wantsNewTab(event));
  const summary = workflowFinished(progress) && <span className="pr-wf-summary interaction-outcome" role="status">Workflow complete</span>;
  const reviewStep = workflowSteps(progress.choices, progress.existing).indexOf('review');
  const showOptions = !progress.awaitingStart && progress.index >= reviewStep;
  const switcher = (cards.length > 1 || summary || showOptions) && <div className="pr-wf-switcher">
    {cards.length > 1 && <select ref={pickerRef} className="form-control pr-wf-picker" aria-label="Choose a pull request workflow" value={session.id}
      onChange={event => {
        focusPicker.current = true;
        setTurnedTo(event.target.value);
      }}>
      {cards.map((card, index) => <option key={card.id} value={card.id}>Workflow {index + 1} of {cards.length} · {card.title} · {standing(card.prWorkflow!)}</option>)}
    </select>}
    {summary}
    {showOptions && <TwoLineMenu label="Options" side="above" triggerClassName="secondary-button" triggerIcon={<>Options <ChevronDown aria-hidden /></>} choices={[
      { key: 'sidebar', name: 'Show in sidebar', run: showInSidebar },
      { key: 'preferences', name: 'Workflow preferences', run: preferences },
    ]} />}
  </div>;
  const elsewhere = session.id !== sessionId;
  const key = workflowCardKey(session.id, progress);
  const finished = workflowFinished(progress);
  const close = () => finished ? putAwayCard(workflowCardKey(session.id, progress)) : void cancelWorkflow(session.id, progress.id);
  const shell: WorkflowShell = {
    branch: session.branch, base: progress.base ?? baseOf(pullRequests.get(session.id), progress.number),
    sessionTitle: session.title,
    open: elsewhere ? e => openSession(session.id, wantsNewTab(e)) : undefined,
    minimizeKey: key + '.minimized', initiallyMinimized: finished, exitLabel: finished ? 'Dismiss finished workflow' : 'Cancel pull request workflow', onExit: close,
    minimizedStatus: {
      marker: <Mark state={currentState(progress)} />,
      title: cards.length > 1 ? 'Pull request workflows' : 'Pull request workflow',
      preview: `${elsewhere || cards.length > 1 ? `${session.title} · ` : ''}${standing(progress)}`,
    },
  };
  if (progress.awaitingStart) return <><ExistingPlan key={key} shell={shell} switcher={switcher} session={session} progress={progress}
    draft={drafts[key]} change={draft => setDrafts(all => ({ ...all, [key]: draft }))} />{dock()}</>;
  const result = progress.reviewerId &&
    <WorkflowReviewResult key={progress.reviewerId} sessionId={session.id} reviewerId={progress.reviewerId} />;
  return <><WorkflowCard key={key} {...shell} footer={switcher}
    afterCard={elsewhere ? <ReviewLightboxContext.Provider value={null}>{result}</ReviewLightboxContext.Provider> : result}>
    <section><WorkflowSteps sessionId={session.id} progress={progress} /></section>
  </WorkflowCard>{dock(elsewhere ? undefined : progress.reviewerId)}</>;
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
  return <section className="pr-wfs" aria-label="Pull request workflows">
    <header className="fu-railhead">
      <b>Pull request workflows</b>
      <button type="button" className="fu-close" aria-label="Close pull request workflows" onClick={() => setWorkflowSidebar(false)}>
        <X size={16} aria-hidden />
      </button>
    </header>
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
