// What the New PR form does with the server: asks for its pre-fill (and how many earlier commits the
// request carries) when "Manually" or "Generated" is chosen, or again once the agent has committed
// (commitRequest.ts), and creates the pull request. Every step lands in the session's document store
// (sessionView.ts), so the form shows it wherever the user has gone meanwhile.
import { pullRequestNumberOf, type NewPullRequestMode, type PullRequestDraft } from '@kestrel/server/session-documents';
import type { WorkspaceSide } from '@kestrel/agent-contract/shared/tabs';
import { call } from './store.ts';
import { openSession } from './route.ts';
import { setWorkflowSidebar, showWorkflowCard } from './components/PRWorkflowCard.tsx';
import type { PRWorkflowChoices } from '@kestrel/agent-contract/shared/pr-workflow';
import type { WorkflowRemember } from '@kestrel/agent-contract/shared/pr-workflow-parts';
import {
  documentKey,
  chooseNewPullRequestFor,
  closeDocumentIn,
  createdNewPullRequestIn,
  creatingNewPullRequestIn,
  failedNewPullRequestIn,
  newPullRequestIn,
  preparedNewPullRequestIn,
  regenerateNewPullRequestFor,
} from './sessionView.ts';

const path = (sessionId: string, action: string) => `/api/sessions/${encodeURIComponent(sessionId)}/${action}`;
const reasonOf = (error: unknown) => (error instanceof Error && error.message ? error.message : 'Kestrel could not reach its server.');
const isText = (v: unknown): v is string => typeof v === 'string';

/** Sessions whose new pull request has no number in its address: opened from the next lookup instead. */
const awaitingLookup = new Set<string>();

/** Whether the next pull request lookup should open the new pull request's tab (once). */
export function takeAwaitingLookup(sessionId: string, side: WorkspaceSide): boolean {
  return awaitingLookup.delete(documentKey(sessionId, side));
}

/** Sessions whose New PR form was just chosen from the menu: its title field takes focus once it can. */
const focusRequests = new Set<string>();

/** Whether the form should take focus now (once per choice from the menu). */
export function takeFocusRequest(sessionId: string, side: WorkspaceSide): boolean {
  return focusRequests.delete(documentKey(sessionId, side));
}

/** "Manually" or "Generated" from the Create PR menu: opens or selects the New PR tab, and asks for its pre-fill when needed. */
export async function chooseNewPullRequest(sessionId: string, mode: NewPullRequestMode): Promise<void> {
  const key = documentKey(sessionId);
  focusRequests.add(key);
  const request = chooseNewPullRequestFor(key, mode);
  if (request !== null) await prepare(sessionId, key, mode, request);
}

/** "Commit and create", once the commit turn ended: the Generated form opens, or an open one untyped in is written again. */
export async function openGeneratedAfterCommit(sessionId: string, key: string): Promise<void> {
  focusRequests.add(key);
  const request = chooseNewPullRequestFor(key, 'generated') ?? regenerateNewPullRequestFor(key);
  if (request !== null) await prepare(sessionId, key, 'generated', request);
}

/** "Commit them" in the form, once the commit turn ended: the generated text comes again only where the user typed none. */
export async function regenerateAfterCommit(sessionId: string, key: string): Promise<void> {
  const request = regenerateNewPullRequestFor(key);
  if (request !== null) await prepare(sessionId, key, 'generated', request);
}

/** Asks the server for the form's pre-fill, as request `request`; the answer or the reason lands in the form. */
async function prepare(sessionId: string, key: string, mode: NewPullRequestMode, request: number): Promise<void> {
  try {
    const answer = await call<Partial<PullRequestDraft> & { inherited?: unknown }>(path(sessionId, 'pr-prepare'), { method: 'POST', body: JSON.stringify({ generated: mode === 'generated' }) });
    const { title, body, base, inherited } = answer ?? {};
    if (!isText(title) || !isText(body) || !isText(base)) throw new Error('Kestrel’s server gave an answer the form cannot read.');
    const carried = typeof inherited === 'number' && Number.isInteger(inherited) && inherited > 0 ? inherited : 0;
    preparedNewPullRequestIn(key, request, { prefill: { title, body, base }, inherited: carried });
  } catch (error) {
    const what = mode === 'generated' ? 'write a title and description' : 'find the default branch';
    preparedNewPullRequestIn(key, request, { error: `Could not ${what}: ${reasonOf(error)}` });
  }
}

/**
 * Sends the form. On success the pull request lookup is asked again (`refresh`), the New PR tab
 * closes. A workflow opens the conversation so the user can follow its steps. Direct creation
 * responses still open the pull request document. On failure the reason stays in the form.
 */
export async function createNewPullRequest(sessionId: string, refresh: () => void, workflow: PRWorkflowChoices, remember: WorkflowRemember): Promise<void> {
  const key = documentKey(sessionId);
  const doc = newPullRequestIn(key);
  if (!doc || doc.phase !== 'editing') return;
  creatingNewPullRequestIn(key);
  try {
    const answer = await call<{ url?: unknown; workflow?: boolean; sessionId?: unknown }>(path(sessionId, 'pr-create'), {
      method: 'POST', body: JSON.stringify({ ...doc.form, draft: workflow.order === 'draft', workflow, remember }),
    });
    if (answer?.workflow) {
      closeDocumentIn(key, doc.id);
      // A guest's workflow runs on the session that owns the worktree: bring that conversation forward, where its card
      // is, and show the workflow in the column, so what it does (or why it failed) is in sight.
      const owner = isText(answer.sessionId) ? answer.sessionId : sessionId;
      showWorkflowCard(owner);
      if (owner !== sessionId) {
        openSession(owner);
        setWorkflowSidebar(true, { id: owner, front: owner });
      }
      return;
    }
    const number = isText(answer?.url) ? pullRequestNumberOf(answer.url) : null;
    refresh();
    if (number !== null) return createdNewPullRequestIn(key, number);
    awaitingLookup.add(key);
    closeDocumentIn(key, doc.id);
  } catch (error) {
    failedNewPullRequestIn(key, reasonOf(error));
  }
}
