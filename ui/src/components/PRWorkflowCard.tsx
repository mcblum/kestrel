import { readCardSetting, saveCardSetting, useCardMinimized, useCardSetting } from '../cardMinimized.ts';
import { workflowMinimizedKey, workflowResized } from '../workflowFindings.ts';
import { InteractionCard } from './InteractionCard.tsx';
import type { ComponentProps } from 'react';
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { ArrowUpRight, GitMerge, PanelRight, Pin, X } from 'lucide-react';
import type { ChatMessage, SessionView } from '@kestrel/agent-contract/core';
import type { PullRequestLookup } from '@kestrel/agent-contract/core';
import type { Sourced } from '@kestrel/agent-contract/core';
import { subtreeIds } from '@kestrel/agent-contract/core';
import { requestCardHome } from '@kestrel/code-review';
import { PR_ORDERS, childWorkflows, dockAttention, dockGroups, dockSelected, dockUnviewed, noteBeside, resumableStep, sessionWorkflows, shortCommit, workflowCardKey, workflowCardShown, workflowFinished, workflowIssue, workflowRef, workflowShown, workflowsListed, workflowStepStates, workflowViewRevision, type DockWorkflow, type PROrder, type PRStep, type PRStepState, type PRWorkflowChoices, type PRWorkflowProgress } from '@kestrel/agent-contract/reviews';
import { activityAt } from '@kestrel/agent-contract/sidebar';
import { finishedText } from '@kestrel/agent-contract/core';
import { useMinuteNow } from '../useNow.ts';
import { act, actions, appStore, bringBackCard, call, putAwayCard, setApp, useApp } from '../store.ts';
import { useDockChoice, useWorkflowHeight } from '../workflowDock.ts';
import { actionClick, openSession, wantsNewTab } from '../route.ts';
import { changeCompletionPrefs, useCompletionPrefs } from '../completionPrefs.ts';
import { workflowChoicesFrom } from '@kestrel/settings';
import { draftAfterChange, draftedWorkflow, NO_WORKFLOW_DRAFT, type WorkflowDraft, PR_WORKFLOW_PARTS, PR_WORKFLOW_PART_NAMES, partsShown, type PRAfterSteps, type PRWorkflowPart, type SavedPRWorkflow, type WorkflowRemember } from '@kestrel/agent-contract/reviews';
import { SettingSection } from './SettingHelp.tsx';
import { ProjectChoicePicker } from './ProjectPicker.tsx';
import { toasts } from '../toasts.ts';
import { TwoLineMenu } from './controls/TwoLineMenu.tsx';
import { ReviewEndDock, WorkflowReviewActivity } from './ReviewEndCard.tsx';
import { useReview } from '../review.ts';
import { listTitles } from '../workflowTitles.ts';
import './pr-workflow.css';
import { LiveShipChoices, planShip, ReleaseShipChoices, useShipTargets } from '../releases/ReleaseShipChoices.tsx';
import { TARGETS_PATH } from '../releases/client.ts';
import { workflowClosedKey } from '@kestrel/agent-contract/sidebar';
import type { Seen } from '@kestrel/agent-contract/core';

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

/** The question a card asks before its workflow starts: about the route while it is asked, else how it should run. */
export const workflowQuestion = (existing: PRWorkflowProgress['existing'], routeAsked = true): string =>
  existing ? 'How should this pull request continue?' : routeAsked ? 'How would you like to open the pull request?' : 'How should this workflow run?';
const options = [
  ['ci', 'Watch CI with Autopilot'],
  ['merge', 'Let Autopilot merge when checks pass'],
  ['pipeline', 'Monitor the main pipeline after merge'],
  ['complete', 'Mark session complete after the final step'],
] as const;
/** "No reviewer is available": the route is Skip review, and is not asked. */
const NO_REVIEWER = 'No reviewer is available. This workflow skips review.';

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
  for (const key of appStore.get().putAway) if (key.startsWith(closed)) {
    bringBackCard(key);
    saveCardSetting(key, '');
  }
}

/** What Cancel workflow says it ends, as its tooltip: before Start, and while the workflow runs. */
const CANCEL_PLAN = 'Ends this workflow before it starts. Nothing is opened or reviewed; Undo brings the card back.';
const CANCEL_RUNNING = 'Stops the remaining steps, including its review and Autopilot. Completed work stays intact.';

/**
 * A finished workflow's card, put away: at once here, and for the whole account in its seen record
 * (`workflowClosedKey`), so no window, computer or phone of it raises the card again (it stays the session's last
 * workflow until its request merges). Cancelled and skipped ones are gone at their owner (`visibleWorkflows` on the
 * server) and need nothing here. A refused mark brings the card back.
 */
function putAwayFinished(key: string, sessionId: string, ref: string): void {
  putAwayCard(key);
  void act(async () => {
    try {
      await call('/api/seen', { method: 'POST', body: JSON.stringify({ workflowClosed: { sessionId, ref, closed: true } }) });
    } catch (error) {
      bringBackCard(key);
      throw error;
    }
  });
}

/**
 * Whether a workflow's card was put away: here, by the account's seen record, or (put away before the mark was the
 * account's) in this window's storage.
 */
export const workflowCardClosed = (putAway: ReadonlySet<string>, key: string, seen: Seen | null, ref: string): boolean =>
  putAway.has(key) || seen?.[workflowClosedKey(ref)] === 1 || readCardSetting(key, '') === '1';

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

/** The After opening steps: CI, merge (which needs CI), the pipeline and completing the session. */
function AfterSteps({ value, change }: { value: PRAfterSteps; change: (steps: PRAfterSteps) => void }) {
  return <div className="pr-wf-choices">
    {options.map(([key, label]) => (
      <label key={key} className={key === 'merge' ? 'pr-wf-choice pr-wf-child' : 'pr-wf-choice'}>
        <input type="checkbox" checked={value[key]} disabled={key === 'merge' && !value.ci} onChange={e => {
          const checked = e.target.checked;
          change({ ...value, [key]: checked, ...(!checked && key === 'ci' ? { merge: false } : {}) });
        }} />
        <span>{label}</span>
      </label>
    ))}
  </div>;
}

const afterOf = ({ ci, merge, pipeline, complete }: PRWorkflowChoices): PRAfterSteps => ({ ci, merge, pipeline, complete });

/** One asked part: its name, and with `setRemember` its Next time (design/pr-workflow-remember/). */
function WorkflowPart({ part, remember, setRemember, children }: { part: PRWorkflowPart; remember?: boolean; setRemember?: (remember: boolean) => void; children: ReactNode }) {
  const name = PR_WORKFLOW_PART_NAMES[part];
  return <section className="pr-wf-part" aria-label={name}>
    <div className="pr-wf-part-head">
      <h3>{name}</h3>
      {setRemember && <label className="pr-wf-next">Next time
        <select aria-label={`${name} next time`} value={remember ? 'save' : 'ask'} onChange={e => setRemember(e.target.value === 'save')}>
          <option value="ask">Ask me every time</option>
          <option value="save">Remember this selection</option>
        </select>
      </label>}
    </div>
    {children}
  </section>;
}

/**
 * The parts of a workflow still to be asked (`asked`, from `workflowPlan`), each with its Next time when `setRemember`
 * is given; the saved parts are applied without being shown. `headed`: the card's own heading asks the question.
 */
export function WorkflowChoices({ value, change, canReview, reviewReason, existing, headed, asked = PR_WORKFLOW_PARTS, remember, setRemember }: {
  value: PRWorkflowChoices; change: (choices: PRWorkflowChoices) => void; canReview: boolean; reviewReason?: string; existing?: PRWorkflowProgress['existing']; headed?: boolean;
  asked?: readonly PRWorkflowPart[]; remember?: WorkflowRemember; setRemember?: (remember: WorkflowRemember) => void;
}) {
  const group = useId();
  const named = existing ? continuing[existing] : routes;
  const shown = partsShown(asked, value, canReview);
  const next = (part: PRWorkflowPart) => setRemember && ((on: boolean) => setRemember({ ...remember, [part]: on }));
  const question = workflowQuestion(existing, shown.includes('route'));
  return <div className="pr-wf-parts">
    {!headed && <h2>{question}</h2>}
    {!canReview ? <p className="form-note">{reviewReason || NO_REVIEWER}</p>
      : !shown.includes('route') && <p className="form-note">Saved opening choice · {named[value.order][0]}</p>}
    {shown.includes('route') && <WorkflowPart part="route" remember={remember?.route} setRemember={next('route')}>
      <div className="choice-list pr-wf-routes" role="radiogroup" aria-label={question}>
        {PR_ORDERS.filter(order => !existing || order !== (existing === 'draft' ? 'review' : 'draft')).map(order => (
          <label key={order} className="choice-row pr-wf-route">
            <input type="radio" name={group} checked={value.order === order} onChange={() => change({ ...value, order })} />
            <span className="choice-text"><b className="choice-label">{named[order][0]}</b><small className="choice-desc">{named[order][1]}</small></span>
          </label>
        ))}
      </div>
    </WorkflowPart>}
    {shown.includes('findings') && <WorkflowPart part="findings" remember={remember?.findings} setRemember={next('findings')}>
      <label className="pr-wf-choice pr-wf-ask">
        <input type="checkbox" checked={!!value.askBeforeFixing} onChange={e => change({ ...value, askBeforeFixing: e.target.checked })} />
        <span>Show me the findings before fixing them</span>
      </label>
    </WorkflowPart>}
    {shown.includes('after') && <WorkflowPart part="after" remember={remember?.after} setRemember={next('after')}>
      <AfterSteps value={afterOf(value)} change={steps => change({ ...value, ...steps })} />
    </WorkflowPart>}
  </div>;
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
  const question = progress.repair?.question;
  if (!question) return <button type="button" className="secondary-button small" disabled={busy} onClick={resume}>Resume workflow</button>;
  const { check } = question;
  const skip = async () => {
    if (!check || !progress.id) return;
    setBusy(true);
    try {
      await actions.skipPRCheck(sessionId, progress.id, check.id, check.commit);
    } finally {
      setBusy(false);
    }
  };
  return <div className="pr-wf-repair-actions">
    <button type="button" className="secondary-button small" disabled={busy} onClick={resume}>Try again</button>
    {check && <button type="button" className="secondary-button small" disabled={busy} title={`Pushes commit ${shortCommit(check.commit)} past ${check.name} this one time. The next push runs it again.`} onClick={skip}>Skip this check once</button>}
  </div>;
}

/** What the workflow tried at a step: all of it where the step stands, and how it was settled once the step is done. */
function Tried({ progress, step, done }: { progress: PRWorkflowProgress; step: PRStep; done: boolean }) {
  const notes = (progress.tried ?? []).filter(note => note.step === step);
  // While it works its own line says the newest.
  const shown = done ? notes.slice(-1) : progress.status === 'working' ? notes.slice(0, -1) : notes;
  return <>{shown.map(note => <small key={note.key}>{progress.repair?.question ? noteBeside(note.text, progress.line) : note.text}</small>)}</>;
}

export function WorkflowSteps({ sessionId, progress, compact, open, measuring }: { measuring?: boolean; sessionId: string; progress: PRWorkflowProgress; compact?: boolean; open?: (e: MouseEvent) => void }) {
  const resumeAt = resumableStep(progress);
  return <ol className="pr-wf-steps">
    {workflowStepStates(progress).map(({ id, label, state, child }, index) => {
      const issue = index === progress.index && workflowIssue(progress);
      const noted = index <= progress.index && progress.tried?.some(note => note.step === id);
      const tried = noted && <Tried progress={progress} step={id} done={state === 'done'} />;
      const row = <>
        <Mark state={state} />
        {issue || noted ? <span className="pr-wf-step-issue">{compact ? label : <b>{label}</b>}{issue && <small>{issue}</small>}{tried}</span>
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
            {tried}
            {issue && <small>{issue}</small>}
          </span>
          <ResumeWorkflow key={sessionId} sessionId={sessionId} progress={progress} />
        </div> : reviewer ? <>
          <div className="pr-wf-step-row">{content}</div>
          <WorkflowReviewActivity sessionId={sessionId} reviewerId={reviewer} compact={compact} measuring={measuring} />
        </> : content}
      </li>;
    })}
  </ol>;
}

function Mark({ state }: { state: PRStepState }) {
  return <span aria-hidden className={`pr-wf-mark ${marks[state]}`}>{state === 'done' ? '✓' : <i className={state === 'working' ? 'working-pulse' : undefined} />}</span>;
}

/** How long an answered plan waits for its workflow's record to change before it is offered again. */
const ANSWER_HOLD_MS = 20_000;

/** The choices being made on a card that asks how its workflow should run, before Start, and each part's Next time. */
/** `ship`: the release lines picked under Also ship to, none until the user picks one (releases/ReleaseShipChoices.tsx). */
interface PlanDraft { edits: WorkflowDraft; remember: WorkflowRemember; ship?: readonly string[] }

/** The parts a waiting workflow asks: those `workflowPlan` named when it was offered, or all three for one stored before. */
const askedOf = (progress: PRWorkflowProgress): readonly PRWorkflowPart[] =>
  progress.asked ? PR_WORKFLOW_PARTS.filter(part => progress.asked!.includes(part)) : PR_WORKFLOW_PARTS;

/** `draft` is kept by the workflow picker, above this card, so turning to another workflow and back loses nothing typed. */
function ExistingPlan({ session, progress, draft, change, shell, layout }: { shell: WorkflowShell; layout: (detail: ReactNode) => ReactNode; session: SessionView; progress: PRWorkflowProgress; draft: PlanDraft | undefined; change: (draft: PlanDraft) => void }) {
  const { reviewer, reason, loading } = useReview(session.id);
  const { edits, remember } = draft ?? { edits: NO_WORKFLOW_DRAFT, remember: {} };
  // Also ship to: the project's release lines, for a request into its develop branch; only lines that still exist are sent.
  const targets = useShipTargets(session.filing.projectId, progress.base);
  // Ticks saved on the workflow (on any computer) until the person changes them here.
  const saved = progress.backportTargets;
  // `draft.ship` is set only by a tick the person made here; until then the saved ticks stand and nothing is sent,
  // whatever the project's lines say while they load or cannot be read.
  const { shown: ship, send: shipToSend } = planShip(draft?.ship, saved, targets);
  const lookup = useApp(s => s.pullRequests.get(session.id));
  const requestHost = lookup?.state === 'ready' ? lookup.value.host : undefined;
  const asked = askedOf(progress);
  // Offered while no reviewer could run, it has its meant route back once one can, unless the user picked a route here.
  const choices = draftedWorkflow(progress.choices, edits, { canReview: !!reviewer, route: progress.route });
  // Only what was shown is remembered: a part hidden since (Review findings under Skip review) is not.
  const shown = partsShown(asked, choices, !!reviewer);
  // A route picked here is the user's, recorded when the radio changes and kept through edits to the other choices,
  // also those made while it is shown as Skip review because no reviewer can run.
  const setChoices = (next: PRWorkflowChoices) => change({ edits: draftAfterChange(edits, choices, next), remember, ...(draft?.ship ? { ship: draft.ship } : {}) });
  const setRemember = (next: WorkflowRemember) => change({ edits, remember: next, ...(draft?.ship ? { ship: draft.ship } : {}) });
  const setShip = (lines: string[]) => change({ edits, remember, ship: lines });
  const [busy, setBusy] = useState(false);
  // Answered: held until the workflow's record changes (this card then gives way), which for a session on another
  // computer arrives when that computer shares it, so the plan is not shown open again meanwhile (Matt, 2026-12-17).
  const [answeredAt, setAnsweredAt] = useState(0);
  useEffect(() => {
    if (!answeredAt) return;
    const timer = setTimeout(() => { setBusy(false); setAnsweredAt(0); }, ANSWER_HOLD_MS);
    return () => clearTimeout(timer);
  }, [answeredAt]);
  const submit = async (skip: boolean) => {
    setBusy(true);
    if (!skip) showWorkflowCard(session.id);
    let answered = false;
    try {
      const path = `/api/sessions/${encodeURIComponent(session.id)}/pr-workflow`;
      await act(async () => {
        if (skip) {
          const { workflowId } = await call<{ workflowId: string }>(path, { method: 'POST', body: JSON.stringify({ number: progress.number, workflowId: progress.id, skip: true }) });
          toasts.show(progress.existing ? 'Skipped PR workflow' : 'Cancelled pull request creation', () => {
            void act(() => call(path, { method: 'POST', body: JSON.stringify({ number: progress.number, workflowId, skip: false }) }));
          });
        } else {
          const sent = Object.fromEntries(shown.map(part => [part, !!remember[part]]));
          // The release lines ticked under Also ship to are kept on the workflow first, so a quick merge still ships them.
          if (shipToSend && progress.id) await call(TARGETS_PATH, { method: 'POST', body: JSON.stringify({ sessionId: session.id, workflowId: progress.id, lines: shipToSend }) });
          await call(path, { method: 'POST', body: JSON.stringify({ number: progress.number, workflowId: progress.id, workflow: choices, remember: sent }) });
        }
        answered = true;
      });
    } finally {
      if (answered) setAnsweredAt(Date.now());
      else setBusy(false);
    }
  };
  // Before Start, Cancel workflow skips it (with Undo on the toast), as Skip PR workflow did: nothing was started to stop.
  return <WorkflowCard {...shell} busy={busy} onExit={() => void submit(true)} cancel={{ label: 'Cancel workflow', effect: CANCEL_PLAN }}
    footer={<PlanActions progress={progress} busy={busy} loading={loading} submit={submit} />}>
    {layout(<fieldset disabled={busy} className="pr-wfd-plan">
      <WorkflowChoices value={choices} change={setChoices} canReview={!!reviewer} reviewReason={reason} existing={progress.existing} headed
        asked={asked} remember={remember} setRemember={setRemember} />
      <ReleaseShipChoices targets={targets} saved={saved} value={ship} change={setShip} {...(requestHost ? { host: requestHost } : {})} />
    </fieldset>)}
  </WorkflowCard>;
}

function PlanActions({ busy, loading, submit }: {
  progress: PRWorkflowProgress; busy?: boolean; loading?: boolean; submit?: (skip: boolean) => void;
}) {
  return (
    <fieldset disabled={busy} className="pr-wf-footer-row">
      <span className="pr-wf-actions interaction-card-actions">
        <button type="button" className="primary-button" disabled={loading} onClick={() => submit?.(false)}>Start workflow</button>
      </span>
    </fieldset>
  );
}

function cancelWorkflow(sessionId: string, workflowId: string | undefined) {
  return act(() => call(`/api/sessions/${encodeURIComponent(sessionId)}/pr-workflow`, {
    method: 'POST', body: JSON.stringify({ action: 'cancel', workflowId }),
  }));
}

/** The request a workflow is about, from the PR store: its title and branches, when the store has it. */
/** The request host a session's lookup names, for the host's words. */
const requestHostOf = (lookup: Sourced<PullRequestLookup> | undefined) => (lookup?.state === 'ready' ? lookup.value.host : undefined);

function requestOf(lookup: Sourced<PullRequestLookup> | undefined, number: number | undefined) {
  if (!lookup || lookup.state !== 'ready' || number === undefined) return undefined;
  return lookup.value.pullRequests.find(pr => pr.number === number);
}

/** "#185", or "!185" for a GitLab merge request; nothing before the request exists. */
const numberText = (flow: PRWorkflowProgress) => flow.number === undefined ? '' : `#${flow.number}`;

const WORKFLOW_LIST_WIDTH_KEY = 'pr-workflows.listWidthPercent';
const DEFAULT_LIST_WIDTH = 39;
const MIN_LIST_WIDTH = 22;
const MAX_LIST_WIDTH = 45;
const listWidth = (percent: number) => Number.isFinite(percent)
  ? Math.max(MIN_LIST_WIDTH, Math.min(MAX_LIST_WIDTH, Math.round(percent))) : DEFAULT_LIST_WIDTH;

/** Both the split and its saved size are relative to the card, so resizing the conversation keeps both panes usable. */
function WorkflowColumns({ choosing, children }: { choosing: boolean; children: ReactNode }) {
  const saved = Number(useCardSetting(WORKFLOW_LIST_WIDTH_KEY, String(DEFAULT_LIST_WIDTH)));
  const [dragging, setDragging] = useState<number | null>(null);
  const width = dragging ?? listWidth(saved);
  const save = (percent: number) => saveCardSetting(WORKFLOW_LIST_WIDTH_KEY, String(listWidth(percent)));
  const position = (handle: HTMLDivElement, x: number) => {
    const bounds = handle.parentElement!.getBoundingClientRect();
    return listWidth(100 * (x - bounds.left) / bounds.width);
  };
  return <div className={`pr-wfd pr-wfd-several${choosing ? ' pr-wfd-choosing' : ''}`}
    style={{ '--workflow-list-width': `${width}%` } as CSSProperties}>
    {children}
    <div className="pane-resize pr-wfd-divider" role="separator" aria-label="Resize PR workflows list"
      aria-orientation="vertical" aria-valuemin={MIN_LIST_WIDTH} aria-valuemax={MAX_LIST_WIDTH}
      aria-valuenow={width} aria-valuetext={`${width}%`} tabIndex={0} title="Resize workflows list"
      onPointerDown={e => {
        if (e.button !== 0 || !e.isPrimary) return;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) setDragging(position(e.currentTarget, e.clientX));
      }}
      onPointerUp={e => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) save(position(e.currentTarget, e.clientX));
      }}
      onLostPointerCapture={() => setDragging(null)}
      onDoubleClick={() => save(DEFAULT_LIST_WIDTH)}
      onKeyDown={e => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        save(width + (e.key === 'ArrowRight' ? 2 : -2));
      }} />
  </div>;
}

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
  // The row in front (wide) and in the picker (narrow), and the picker's trigger, which focus returns to.
  const frontRow = useRef<HTMLButtonElement>(null);
  const pickerRow = useRef<HTMLButtonElement>(null);
  const chooser = useRef<HTMLButtonElement>(null);
  // A setup prompt's choices before Start, by workflow: an unsent draft, this window's, kept while its card is turned away from.
  const [drafts, setDrafts] = useState<Readonly<Record<string, PlanDraft>>>({});
  const entries = useMemo(() => {
    if (!workspace) return [];
    const present = new Set(workspace.sessions.map(session => session.id));
    const home = (id: string) => requestCardHome(id, workspace.links, workspace.workstreams, x => present.has(x)) === sessionId;
    const listed = (session: SessionView): DockWorkflow[] => sessionWorkflows(session)
      .filter(flow => workflowCardShown(flow, workflowCardClosed(putAway, workflowCardKey(session.id, flow), viewed, workflowRef(session.id, flow))))
      .map(flow => ({ ref: workflowRef(session.id, flow), sessionId: session.id, sessionTitle: session.title, progress: flow }));
    const family = new Set(subtreeIds(sessionId, workspace.links));
    const here = workspace.sessions.filter(session => family.has(session.id) || home(session.id));
    // The session's own first, then those of the sessions under it (Matt, 2026-12-07).
    return [...here.filter(session => session.id === sessionId), ...here.filter(session => session.id !== sessionId)].flatMap(listed);
  }, [workspace, putAway, viewed, sessionId]);
  // Surface a waiting request temporarily. Only a user pick changes the saved workflow.
  const attention = dockAttention(entries);
  const attentionKey = `pr-workflows.picked-at.${sessionId}`;
  const pickedAt = useCardSetting(attentionKey, '');
  const selected = dockSelected(entries, chosen, pickedAt !== attention);
  useEffect(() => {
    if (workspace && pickedAt && pickedAt !== attention) saveCardSetting(attentionKey, '');
  }, [workspace, pickedAt, attention, attentionKey]);
  const [minimized, saveMinimized] = useCardMinimized(workflowMinimizedKey(sessionId), false);
  const several = entries.length > 1;
  const { cardRef, sizesRef } = useWorkflowHeight(sessionId, minimized, selected, several, entries);
  // Resized by hand: the choice stands when the findings beside it are submitted (workflowFindings.ts).
  const setMinimized = (small: boolean) => {
    // Restore with the selected detail visible so it participates in batch sizing.
    if (small) setChoosing(false);
    workflowResized(sessionId);
    saveMinimized(small);
  };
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
  // The row in front is brought into the list's view on open, restore and selection; a live update does not move it.
  useEffect(() => { if (open) revealIn(frontRow.current); }, [open, visibleRef]);
  useEffect(() => { if (choosing) { revealIn(pickerRow.current); pickerRow.current?.focus(); } }, [choosing]);
  const dock = () => <ReviewEndDock sessionId={sessionId} messages={messages} workflowSessionId={selected?.sessionId} workflowReviewerId={selected?.progress.reviewerId} inWorkflow={inWorkflow} besideWorkflow={!!selected} />;
  if (!workspace || !selected) return dock();
  const sessions = new Map(workspace.sessions.map(s => [s.id, s]));
  const session = sessions.get(selected.sessionId)!;
  const progress = selected.progress;
  const groups = dockGroups(entries);
  const unviewed = viewed ? entries.filter(entry => (!open || entry !== selected) && dockUnviewed(entry, viewed)).length : 0;
  const elsewhere = session.id !== sessionId;
  const key = workflowCardKey(session.id, progress);
  const finished = workflowFinished(progress);
  const request = requestOf(pullRequests.get(session.id), progress.number);
  const close = () => finished ? putAwayFinished(key, session.id, selected.ref) : void cancelWorkflow(session.id, progress.id);
  const backToDetail = () => {
    setChoosing(false);
    requestAnimationFrame(() => chooser.current?.focus());
  };
  const pick = (entry: DockWorkflow) => {
    saveCardSetting(attentionKey, attention);
    choose(entry.ref);
    if (choosing) backToDetail();
  };
  const titleOf = (entry: DockWorkflow) => requestOf(pullRequests.get(entry.sessionId), entry.progress.number)?.title ?? entry.progress.title ?? entry.sessionTitle;
  const titles = entries.map(titleOf);
  const shortTitles = listTitles(titles);
  const freshOf = (entry: DockWorkflow) => !!viewed && (!open || entry !== selected) && dockUnviewed(entry, viewed);
  // The unviewed key: blue, said once in the band; the request and session counts are the narrow picker's.
  const counts = unviewed > 0 && <span className="pr-wfd-counts"><span className="pr-wfd-new">{unviewed} unviewed</span></span>;
  // Wide: one row per workflow, its owner in the row's name and tooltip (design/workflow-hover/, approved 2026-12-14).
  const rows = several && <nav className="pr-wfd-index pr-wfd-rows" aria-label="PR workflows">
    {entries.map((entry, n) => {
      const fresh = freshOf(entry);
      const number = numberText(entry.progress);
      const said = `${titles[n]}${number && ` ${number}`}, ${entry.sessionTitle}, ${standing(entry.progress)}${fresh ? ', unviewed' : ''}`;
      return <button key={entry.ref} ref={entry === selected ? frontRow : undefined} type="button" className="pr-wfd-item pr-wfd-row"
        aria-current={entry === selected} title={`${entry.sessionTitle} — ${titles[n]}${number && ` ${number}`} · ${standing(entry.progress)}`}
        aria-label={said} onClick={() => pick(entry)}>
        <Mark state={currentState(entry.progress)} />
        <span className="pr-wfd-clip">{shortTitles[n]}</span>
        {number && <span className="pr-wfd-num">{number}</span>}
        {fresh && <i className="pr-wfd-dot" aria-hidden />}
      </button>;
    })}
  </nav>;
  // Narrow: Choose request opens the list, grouped by session, in place of the workflow.
  const index = several && <nav className="pr-wfd-index pr-wfd-picker" aria-label="PR workflows grouped by session"
    onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); backToDetail(); } }}>
    <div className="pr-wfd-index-head"><b>{entries.length} requests</b>{groups.length > 1 && <span className="pr-wfd-sessions">· {groups.length} sessions</span>}{unviewed > 0 && <span className="pr-wfd-key"><i className="pr-wfd-dot" aria-hidden /> Unviewed</span>}</div>
    <div className="pr-wfd-list">
      {groups.map(group => <div key={group.sessionId} role="group" aria-label={group.title}>
        <div className="pr-wfd-group" title={group.title}>{group.title}</div>
        {group.workflows.map(entry => {
          const fresh = freshOf(entry);
          const title = titleOf(entry);
          return <button key={entry.ref} ref={entry === selected ? pickerRow : undefined} type="button" className="pr-wfd-item" aria-current={entry === selected}
            title={`${title} ${numberText(entry.progress)}`.trim()} aria-label={`${group.title}, ${title} ${numberText(entry.progress)}${fresh ? ', unviewed' : ''}`}
            onClick={() => pick(entry)}>
            <span className="pr-wfd-clip">{title}</span>
            {entry.progress.number !== undefined && <span className="pr-wfd-num">{numberText(entry.progress)}</span>}
            {fresh && <i className="pr-wfd-dot" aria-hidden />}
          </button>;
        })}
      </div>)}
    </div>
  </nav>;
  const heading = (entry: DockWorkflow) => <>{titleOf(entry)} {entry.progress.number !== undefined && <small>{numberText(entry.progress)}</small>}</>;
  const subject = (entry: DockWorkflow, n: number, measuring = false) => {
    const pr = requestOf(pullRequests.get(entry.sessionId), entry.progress.number);
    const base = entry.progress.base ?? pr?.baseBranch;
    const branch = pr?.headBranch ?? sessions.get(entry.sessionId)?.branch;
    return <header className="pr-wfd-subject">
      <div className="pr-wfd-source">
        {entry.sessionId === sessionId && <span>{entry.sessionTitle}</span>}
        {several && <span>Request {n + 1} of {entries.length}</span>}
        {several && <span className="pr-wfd-choose"><button ref={measuring ? undefined : chooser} type="button" className="secondary-button small" onClick={() => setChoosing(true)}>Choose request</button></span>}
      </div>
      {branch && <div className="pr-wf-branch pr-wfd-branch" title={base ? `${branch} → ${base}` : branch}>
        <span>{branch}</span>{base && <> → <span>{base}</span></>}
      </div>}
    </header>;
  };
  const shell: WorkflowShell = {
    source: elsewhere ? { title: session.title, open: e => openSession(session.id, wantsNewTab(e)) } : undefined,
    title: several ? 'Pull request workflows' : 'Pull request workflow',
    minimizeKey: workflowMinimizedKey(sessionId), minimized, onMinimize: setMinimized,
    // One Cancel, bottom left, the red × the same (design/card-cancel/); a finished one has nothing left to end.
    ...(finished ? { exitLabel: 'Dismiss finished workflow' } : { cancel: { label: 'Cancel workflow', effect: CANCEL_RUNNING } }), onExit: close,
    resize: { label: 'Open selected workflow in sidebar', icon: PanelRight, onClick: () => setWorkflowSidebar(true, { id: session.id, front: sessionId, workflowId: progress.id }) },
    cardRef, compact: true, className: 'pr-wfd-card', headerAction: counts,
    label: <><span className="pr-wfd-label-full">{several ? 'Pull request workflows' : 'Pull request workflow'}</span><span className="pr-wfd-label-short">{several ? 'PR workflows' : 'PR workflow'}</span></>, heading: heading(selected),
    minimizedStatus: {
      marker: <Mark state={currentState(progress)} />,
      title: several ? 'Pull request workflows' : 'Pull request workflow',
      preview: <>{`${several || elsewhere ? `${request?.title ?? progress.title ?? session.title} ${numberText(progress)} · ` : ''}${standing(progress)}`}{unviewed > 0 && <span className="pr-wfd-new">{unviewed} unviewed</span>}</>,
    },
  };
  const summary = (flow: PRWorkflowProgress) => workflowFinished(flow) && <span className="pr-wf-summary interaction-outcome" role="status">Workflow complete</span>;
  // Measure without subscribing to other reviews, polling availability or marking
  // requests viewed. Inactive plans use the offered route and any unsent edits.
  const sizes = several && !minimized && <div className="pr-wfd-measure" inert aria-hidden>
    <div className="pr-wfd-sizes" ref={sizesRef}>
      {entries.map((entry, n) => {
        const flow = entry.progress;
        // A selected review can still be waiting for its live snapshot on restore.
        // Include it here so the reserve affects only the shell, never the step list.
        if (entry === selected && !(flow.reviewerId && workflowStepStates(flow).some(
          step => step.id === 'review' && step.state === 'working',
        ))) return null;
        const draft = drafts[workflowCardKey(entry.sessionId, flow)];
        const canReview = flow.canReview ?? !flow.route;
        const footer = flow.awaitingStart ? <PlanActions progress={flow} /> : summary(flow);
        return <div key={entry.ref}>
          <div className="interaction-card-title">{heading(entry)}</div>
          <section className="pr-wfd-detail">
            {subject(entry, n, true)}
            {flow.awaitingStart ? <fieldset className="pr-wfd-plan" disabled>
              <WorkflowChoices headed value={draftedWorkflow(flow.choices, draft?.edits ?? NO_WORKFLOW_DRAFT, { canReview, route: flow.route })}
                canReview={canReview} existing={flow.existing} asked={askedOf(flow)} change={() => {}} setRemember={() => {}} />
            </fieldset> : <WorkflowSteps sessionId={entry.sessionId} progress={flow} compact measuring />}
          </section>
          {footer && <footer className="interaction-card-footer">{footer}</footer>}
        </div>;
      })}
    </div>
  </div>;
  const layout = (detail: ReactNode) => {
    const content = <section className="pr-wfd-detail" aria-live="polite">{subject(selected, entries.indexOf(selected))}{detail}</section>;
    return several ? <WorkflowColumns choosing={choosing}>{rows}{index}{content}{sizes}</WorkflowColumns> : <div className="pr-wfd">{content}</div>;
  };
  if (progress.awaitingStart) return <><ExistingPlan key={key} shell={shell} layout={layout} session={session} progress={progress}
    draft={drafts[key]} change={draft => setDrafts(all => ({ ...all, [key]: draft }))} />{dock()}</>;
  return <><WorkflowCard key={sessionId} {...shell} footer={summary(progress)}>
    {layout(<><WorkflowSteps sessionId={session.id} progress={progress} compact />
      <LiveShipChoices sessionId={session.id} projectId={session.filing.projectId} progress={progress} {...(requestHostOf(pullRequests.get(session.id)) ? { host: requestHostOf(pullRequests.get(session.id))! } : {})} /></>)}
  </WorkflowCard>{dock()}</>;
}

/** Scrolls the list holding `row` just enough to show it, and nothing else on the page. */
function revealIn(row: HTMLElement | null) {
  const list = row?.closest<HTMLElement>('.pr-wfd-rows, .pr-wfd-list');
  if (!row || !list) return;
  const top = row.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
  if (top < list.scrollTop) list.scrollTop = top;
  else if (top + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = top + row.offsetHeight - list.clientHeight;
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
        {/* Its release lines, ticked or shipped: still shown once the request merged and the card above the message box went. */}
        <LiveShipChoices sessionId={shown.id} projectId={shown.filing.projectId} progress={flow} />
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

const ASK = 'ask';
/** One part's row in Settings: its name and what it is for, and a select of "Ask me every time" and its answers. */
function SavedPartRow({ part, help, value, choices, change, children }: { part: PRWorkflowPart; help: string; value: string; choices: readonly (readonly [string, string])[]; change: (value: string) => void; children?: ReactNode }) {
  const name = PR_WORKFLOW_PART_NAMES[part];
  return <div className="pr-wf-setting">
    <div className="pr-wf-setting-row">
      <div><b>{name}</b><small>{help}</small></div>
      <select aria-label={name} className="form-control" value={value} onChange={e => change(e.target.value)}>
        <option value={ASK}>Ask me every time</option>
        {choices.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </div>
    {children}
  </div>;
}

/** Settings → Workflow → Pull request workflow: each part saved, or asked every time (design/pr-workflow-remember/). */
export function PRWorkflowSetting() {
  const loaded = useCompletionPrefs();
  if (loaded.state !== 'ready') return null;
  const saved = loaded.value.prWorkflowSaved;
  const save = (prWorkflowSaved: Partial<SavedPRWorkflow>) => void changeCompletionPrefs({ prWorkflowSaved });
  // "Use selected steps" begins from the steps last started with.
  const begun = afterOf(workflowChoicesFrom({ lastPRWorkflow: loaded.value.lastPRWorkflow }));
  return <SettingSection title="Pull request workflow" help={<p className="settings-help">Choose what Kestrel asks when you start a pull request workflow.</p>}>
    <div className="pr-wf-settings">
      <SavedPartRow part="route" help="When to review the changes." value={saved.order ?? ASK}
        choices={PR_ORDERS.map(order => [order, routes[order][0]] as const)}
        change={value => save({ order: value === ASK ? null : value as PROrder })} />
      <SavedPartRow part="findings" help="How to handle findings when a review runs." value={saved.askBeforeFixing === null ? ASK : saved.askBeforeFixing ? 'show' : 'fix'}
        choices={[['show', 'Show me before fixing'], ['fix', 'Fix automatically']]}
        change={value => save({ askBeforeFixing: value === ASK ? null : value === 'show' })} />
      <SavedPartRow part="after" help="CI, merge, and session completion." value={saved.after ? 'save' : ASK}
        choices={[['save', 'Use selected steps']]}
        change={value => save({ after: value === ASK ? null : saved.after ?? begun })}>
        {saved.after && <AfterSteps value={saved.after} change={after => save({ after })} />}
      </SavedPartRow>
      <p className="form-note">Kestrel asks only for choices set to “Ask me every time”. With all applicable choices saved, the workflow starts automatically.</p>
    </div>
  </SettingSection>;
}
