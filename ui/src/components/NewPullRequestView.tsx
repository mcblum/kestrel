// The New PR tab: a form in the session's main canvas (never a modal or a side panel) for the pull
// request this session's branch would open. Its text lives in the session's document store
// (sessionView.ts), so it survives going to Conversation and to other sessions and back. Cmd+Enter
// sends it. What it asks the server is in newPullRequest.ts. Its words follow the host (`terms`). A
// note says when the request also carries earlier commits from the branch the session started on.
// With uncommitted changes a notice at the top offers to have the agent commit them, and Create
// asks first in the button row's place (UncommittedChanges.tsx).
import { WorkspaceSideContext } from '../workspaceSide.ts';
import { useContext, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { offersReview, startsReviewAlone } from '@kestrel/server/who-does-what';
import { useReview, reviewSkippedFor } from '../review.ts';
import { useWhoDoesWhat } from '../whoDoesWhat.ts';
import type { HostTerms } from '@kestrel/server/host-terms';
import { canCreate, inheritedNote, pressCreate, type NewPullRequestDocument } from '@kestrel/server/session-documents';
import { closeSessionDocument, confirmCreateIn, editNewPullRequestIn, leaveConfirmCreateIn } from '../sessionView.ts';
import { createNewPullRequest, takeFocusRequest } from '../newPullRequest.ts';
import { useCommitRequest } from '../commitRequest.ts';
import { ConfirmCreateRow, UncommittedNotice } from './UncommittedChanges.tsx';
import { workflowChoicesFrom } from '@kestrel/server/completion-prefs';
import type { PRWorkflowChoices } from '@kestrel/server/pr-workflow';
import { WorkflowCard, WorkflowChoices } from './PRWorkflowCard.tsx';
import { useCompletionPrefs } from '../completionPrefs.ts';
import '../styles/pull-request.css';

interface Props {
  sessionId: string;
  doc: NewPullRequestDocument;
  /** The host's words: pull request or merge request. */
  terms: HostTerms;
  /** The branch the pull request is opened from. */
  branch: string;
  /** True only when the worktree certainly has changes that are not committed. */
  uncommitted: boolean;
  /** Asks the pull request lookup again, once it is created. */
  onCreated: () => void;
}

export function NewPullRequestView({ sessionId, doc, terms, branch, uncommitted, onCreated }: Props) {
  const who = useWhoDoesWhat();
  const { reviewer, reason, loading } = useReview(sessionId);
  const prefs = useCompletionPrefs();
  const saved = prefs.state === 'ready' ? prefs.value.prWorkflow : null;
  const defaultReview = saved || ((offersReview(who) || startsReviewAlone(who)) && !reviewSkippedFor(sessionId));
  const [picked, setPicked] = useState<PRWorkflowChoices | null>(null);
  const [remember, setRemember] = useState(false);
  const selected = picked ?? workflowChoicesFrom(prefs.state === 'ready' ? prefs.value : null);
  const choices: PRWorkflowChoices = (reviewer && (picked || defaultReview)) ? selected : { ...selected, order: 'skip' };
  const titleField = useRef<HTMLInputElement>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const commit = useCommitRequest(sessionId);
  const confirming = doc.confirming === true && uncommitted;
  const { form, phase, mode, error } = doc;
  const carried = inheritedNote(doc.inherited);
  const writing = phase === 'preparing' && mode === 'generated';
  const locked = writing || phase === 'creating';
  const side = useContext(WorkspaceSideContext);
  const ids = (name: string) => `${side}-${sessionId}-new-pr-${name}`;
  // Chosen from the menu just now: the title is where typing starts, once the form can be typed in.
  useEffect(() => {
    if (!locked && takeFocusRequest(sessionId, side)) titleField.current?.focus();
  }, [locked, sessionId, side, doc.request]);
  const create = () => void createNewPullRequest(sessionId, onCreated, choices, remember);
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const press = pressCreate(doc, uncommitted);
    if (loading) return;
    if (press === 'create') create();
    else if (press === 'confirm') confirmCreateIn(sessionId);
  };
  // Back to the normal row: focus returns to Create, where the question was asked from.
  const leaveConfirm = () => {
    leaveConfirmCreateIn(sessionId);
    requestAnimationFrame(() => createButton.current?.focus());
  };
  const onKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(e);
    else if (e.key === 'Escape' && confirming) {
      e.preventDefault();
      leaveConfirm();
    }
  };
  const cancelButton = <button type="button" className="quiet-button" disabled={phase === 'creating'} onClick={() => closeSessionDocument(sessionId, doc.id)}>
    Cancel
  </button>;
  const startButton = <button ref={createButton} type="submit" className="primary-button" disabled={!canCreate(doc) || loading || prefs.state === 'loading'} aria-busy={phase === 'creating'}>
    {phase === 'creating' ? 'Starting…' : 'Start workflow'}
  </button>;
  return (
    <div className="pr-page">
      <form className="pr-page-inner form-page pr-form" aria-labelledby={ids('heading')} onSubmit={submit} onKeyDown={onKeyDown} noValidate>
        <div className="form-head">
          <h1 id={ids('heading')}>New {terms.long}</h1>
          <p className="form-lede">
            From <code>{branch}</code> into <code>{form.base.trim() || 'the base branch'}</code>.
          </p>
        </div>
        {uncommitted && <UncommittedNotice terms={terms} commit={commit} />}
        {writing && (
          <p className="pr-form-status" role="status">
            <span className="working-pulse" aria-hidden /> Writing a title and description…
          </p>
        )}
        {error && <p className="pr-form-error" role="alert">{error}</p>}
        <fieldset className="pr-form-fields" disabled={locked}>
          <div className="form-field">
            <label htmlFor={ids('title')}>Title</label>
            <input id={ids('title')} ref={titleField} className="form-control" value={form.title} autoComplete="off" onChange={(e) => editNewPullRequestIn(sessionId, { title: e.target.value })} />
          </div>
          <div className="form-field">
            <label htmlFor={ids('body')}>Description</label>
            <textarea id={ids('body')} className="form-control pr-form-body" value={form.body} aria-describedby={ids('body-note')} onChange={(e) => editNewPullRequestIn(sessionId, { body: e.target.value })} />
            <p id={ids('body-note')} className="form-note">Markdown.</p>
          </div>
          <div className="pr-form-branches">
            <div className="form-field">
              <label htmlFor={ids('base')}>Base branch</label>
              <input id={ids('base')} className="form-control" value={form.base} autoComplete="off" spellCheck={false} placeholder={phase === 'preparing' ? 'Looking up the default branch…' : 'main'} onChange={(e) => editNewPullRequestIn(sessionId, { base: e.target.value })} />
            </div>
            <div className="form-field">
              <label htmlFor={ids('head')}>Head branch</label>
              <input id={ids('head')} className="form-control" value={branch} readOnly />
            </div>
          </div>
        </fieldset>
        {!saved && <WorkflowCard compact minimizeKey={JSON.stringify(['new-pr', sessionId, doc.id])} branch={branch} base={form.base} exitLabel="Cancel pull request creation" busy={locked}
          onExit={() => closeSessionDocument(sessionId, doc.id)}
          footer={<fieldset disabled={locked} className="pr-wf-footer-row">
            <label><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} /> Use these choices next time and skip asking</label>
            {!confirming && <span className="pr-wf-actions interaction-card-actions">{cancelButton}{startButton}</span>}
          </fieldset>}>
          <fieldset disabled={locked}><WorkflowChoices value={choices} change={setPicked} canReview={!!reviewer} reviewReason={reason} /></fieldset>
        </WorkflowCard>}
        <div className="pr-form-notes">
          <p className="form-note">
            Creating pushes <code>{branch}</code> to origin.
          </p>
          {carried && <p className="form-note">{carried}</p>}
        </div>
        {confirming ? (
          <ConfirmCreateRow terms={terms} commit={commit} onCreate={create} onCancel={leaveConfirm} />
        ) : saved && (
          <div className="form-actions interaction-card-actions">
            {cancelButton}{startButton}
          </div>
        )}
      </form>
    </div>
  );
}
