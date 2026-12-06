import { useState, type MouseEvent, type ReactNode } from 'react';
import { ArrowUpRight, CornerDownRight, Pin, X } from 'lucide-react';
import type { SessionView } from '@kestrel/server/model';
import type { PullRequestLookup } from '@kestrel/server/details';
import type { Sourced } from '@kestrel/server/sourced';
import { requestCardHome } from '@kestrel/server/request-cards';
import { PR_ORDERS, workflowStepStates, workflowSteps, type PRStepState, type PRWorkflowChoices, type PRWorkflowProgress } from '@kestrel/server/pr-workflow';
import { act, appStore, call, setApp, useApp } from '../store.ts';
import { openSession, openView, wantsNewTab } from '../route.ts';
import { changeCompletionPrefs, useCompletionPrefs } from '../completionPrefs.ts';
import { workflowChoicesFrom } from '@kestrel/server/completion-prefs';
import { SettingSection } from './SettingHelp.tsx';
import { ProjectChoicePicker } from './ProjectPicker.tsx';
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

/** The card's head, as drawn: the serif title and the branch line under it. */
function Heading({ branch, base, title, open }: { branch?: string | null; base?: string; title?: string; open?: (e: MouseEvent) => void }) {
  const line = branch ? (base ? `${branch} → ${base}` : branch) : null;
  return <div className="pr-wf-heading"><h1>Pull request workflow</h1>
    {(line || title) && <small className="pr-wf-branch">{line}{title && open && <>{line ? ' · ' : ''}<button type="button" onClick={open}>{title}</button></>}</small>}
  </div>;
}

/** The whole card: an outlined box with the heading, then its sections and footer. */
export function WorkflowCard({ branch, base, title, open, children }: { branch?: string | null; base?: string; title?: string; open?: (e: MouseEvent) => void; children: ReactNode }) {
  return <article className="pr-wf" aria-label="Pull request workflow"><Heading branch={branch} base={base} title={title} open={open} />{children}</article>;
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

const details = { done: 'Complete', queued: 'Queued', working: 'Working', 'needs your input': 'Needs your input', failed: 'Failed' } as const;
const marks = { done: 'done', queued: 'queued', working: 'working', 'needs your input': 'waiting', failed: 'failed' } as const;

export function WorkflowSteps({ progress, compact, open }: { progress: PRWorkflowProgress; compact?: boolean; open?: (e: MouseEvent) => void }) {
  return <ol className="pr-wf-steps">
    {workflowStepStates(progress).map(({ id, label, state }, index) => {
      const row = <>
        <Mark state={state} />
        {compact ? label : <b>{label}</b>}<span className="pr-wf-detail">{details[state]}</span>
      </>;
      // A step waiting on the user goes to the session, where it is answered (Matt, 2026-12-06).
      const goes = open && state === 'needs your input';
      return <li key={id} className={compact && index === progress.index ? 'pr-wfs-active' : undefined}>
        {goes ? <button type="button" className="pr-wfs-go" title="Open the session to answer it" onClick={open}>{row}</button> : row}
      </li>;
    })}
  </ol>;
}

function Mark({ state }: { state: PRStepState }) {
  return <span aria-hidden className={`pr-wf-mark ${marks[state]}`}>{state === 'done' ? '✓' : <i className={state === 'working' ? 'working-pulse' : undefined} />}</span>;
}

/** The footer's words: in progress or complete as drawn; a stop says what it is waiting on. */
export function workflowSummary(progress: PRWorkflowProgress): string {
  if (progress.status !== 'working') return progress.line;
  return progress.index >= workflowSteps(progress.choices, progress.existing).length ? 'Workflow complete' : 'Workflow in progress';
}

function ExistingPlan({ session, progress }: { session: SessionView; progress: PRWorkflowProgress }) {
  const [choices, setChoices] = useState(progress.choices);
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      await act(() => call(`/api/sessions/${encodeURIComponent(session.id)}/pr-workflow`, {
        method: 'POST', body: JSON.stringify({ number: progress.number, workflow: choices, rememberWorkflow: remember }),
      }));
    } finally {
      setBusy(false);
    }
  };
  return <fieldset disabled={busy}>
    <WorkflowChoices value={choices} change={setChoices} canReview={progress.canReview === true} existing={progress.existing} />
    <footer><label><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} /> Use these choices next time and skip asking</label>
      <button type="button" className="primary-button" onClick={() => void start()}>Start workflow</button>
    </footer>
  </fieldset>;
}

/** The base of the session's request, from the PR store, when the workflow did not record one. */
function baseOf(lookup: Sourced<PullRequestLookup> | undefined, number: number | undefined): string | undefined {
  if (!lookup || lookup.state !== 'ready' || number === undefined) return undefined;
  return lookup.value.pullRequests.find(pr => pr.number === number)?.baseBranch;
}

/**
 * `dock`: the cards still waiting for the user's choices, held above the message box until they are made (Matt,
 * 2026-12-06). `flow`: the workflows under way, in the conversation after its last message.
 */
export function PRWorkflowCards({ sessionId, where }: { sessionId: string; where: 'dock' | 'flow' }) {
  const workspace = useApp(s => s.workspace);
  const pullRequests = useApp(s => s.pullRequests);
  if (!workspace) return null;
  const present = new Set(workspace.sessions.map(session => session.id));
  return workspace.sessions.filter(session => session.prWorkflow && !!session.prWorkflow.awaitingStart === (where === 'dock') && requestCardHome(session.id, workspace.links, workspace.workstreams, id => present.has(id)) === sessionId)
    .map(session => {
      const progress = session.prWorkflow!;
      const elsewhere = session.id !== sessionId;
      return <WorkflowCard key={`${session.id}:${progress.number ?? 'new'}`} branch={session.branch} base={progress.base ?? baseOf(pullRequests.get(session.id), progress.number)}
        title={elsewhere ? session.title : undefined} open={elsewhere ? e => openSession(session.id, wantsNewTab(e)) : undefined}>
        {progress.awaitingStart ? <ExistingPlan session={session} progress={progress} /> : <>
          <section><WorkflowSteps progress={progress} /></section>
          <footer><span className="pr-wf-summary" role="status" title={progress.line}>{workflowSummary(progress)}</span>
            <span className="pr-wf-actions">
              <button type="button" className="secondary-button" onClick={() => setWorkflowSidebar(true, { id: session.id, front: sessionId })}>Show in sidebar</button>
              <button type="button" className="secondary-button" onClick={e => openView({ kind: 'settings', section: 'workflow' }, wantsNewTab(e))}>Workflow preferences</button>
            </span>
          </footer>
        </>}
      </WorkflowCard>;
    });
}

/** The state of the step a workflow is on, for its dot: done once every step is. */
function currentState(workflow: PRWorkflowProgress): PRStepState {
  if (workflow.awaitingStart) return 'needs your input';
  return workflowStepStates(workflow)[workflow.index]?.state ?? 'done';
}

/** Where a workflow stands, in one line: its step, then that step's state. */
function standing(workflow: PRWorkflowProgress): string {
  if (workflow.awaitingStart) return 'Choose workflow · Needs your input';
  const steps = workflowStepStates(workflow);
  const step = steps[workflow.index];
  return step ? `${step.label} · ${details[step.state]}` : 'Workflow complete';
}

/**
 * The column, as drawn in design/right-column-sections/: a grey bar naming it, then one workflow, chosen by its
 * session's title (the project picker's finder), the session in front's until another is chosen.
 */
export function WorkflowSidebar({ activeId }: { activeId: string | null }) {
  const sessions = useApp(s => s.workspace?.sessions);
  const pinned = useApp(s => s.workflowPinned);
  const chosen = useApp(s => s.workflowChosen);
  const flows = sessions?.filter(s => s.prWorkflow) ?? [];
  // A pinned workflow stays whatever is in front (Matt, 2026-12-06). Otherwise a choice holds while the same session
  // is in front, and bringing another forward shows its own.
  const held = pinned && flows.some(s => s.id === pinned) ? pinned : null;
  const pick = held ?? (chosen && chosen.front === activeId ? chosen.id : activeId);
  const shown = flows.find(s => s.id === pick) ?? flows[0];
  const choices = flows.map(s => ({ value: s.id, label: s.title, detail: <small>{standing(s.prWorkflow!)}</small>, mark: <Mark state={currentState(s.prWorkflow!)} /> }));
  return <section className="pr-wfs">
    <header className="fu-railhead pr-wfs-head"><b>Pull request workflows</b><button type="button" className="fu-close" aria-label="Close pull request workflows" onClick={() => setWorkflowSidebar(false)}><X size={16} /></button></header>
    <div className="pr-wfs-body">
      {shown?.prWorkflow ? <>
        <h2 className="rc-title pr-wfs-title"><div className="rc-select"><ProjectChoicePicker label="Pull request workflow" dialogLabel="Choose a pull request workflow" noun="workflow" value={shown.id} choices={choices} onSelect={id => held ? setApp({ workflowPinned: id }) : setApp({ workflowChosen: { id, front: activeId } })} /></div>
          <button type="button" className={`fu-close pr-wfs-pin${held ? ' on' : ''}`} aria-pressed={!!held}
            aria-label={held ? 'Unpin: follow the session in front' : 'Pin this workflow in place'} title={held ? 'Pinned: stays while you change sessions' : 'Keep this workflow in place'}
            onClick={() => setApp({ workflowPinned: held ? null : shown.id })}><Pin size={14} aria-hidden /></button>
        </h2>
        <div className="pr-wfs-sub">
          {shown.branch && <small className="rc-sub">{shown.prWorkflow.base ? `${shown.branch} → ${shown.prWorkflow.base}` : shown.branch}</small>}
          {shown.id !== activeId && <button type="button" className="quiet-button pr-wfs-open" onClick={e => openSession(shown.id, wantsNewTab(e))}>Open session <ArrowUpRight size={13} aria-hidden /></button>}
        </div>
        <div className="pr-wfs-steps"><WorkflowSteps progress={shown.prWorkflow} compact open={e => openSession(shown.id, wantsNewTab(e))} /></div>
      </> : <p className="rc-sub">No pull request workflows yet. One starts when a session opens a pull request.</p>}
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
