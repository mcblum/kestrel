// The documents open inside each session (Conversation, pull request pages, the New PR form, files): one
// small store per session, independent of the app's session tabs. The rules are pure and live in
// @kestrel/server/session-documents; this file only keeps the state and tells React it changed.
import { sideOf, type WorkspaceSide } from '@kestrel/agent-contract/shared/tabs';
import { opener, openSession } from './route.ts';
import { tabsView, workspaceViews } from './tabsStore.ts';
import { WorkspaceSideContext } from './workspaceSide.ts';
import { useContext, useSyncExternalStore } from 'react';
import type { PullRequest } from '@kestrel/agent-contract/shared/details';
import {
  INITIAL_DOCUMENTS,
  chooseNewPullRequest,
  closeDocument,
  confirmCreate,
  editNewPullRequest,
  fileDocument,
  artifactDocument,
  leaveConfirmCreate,
  newPullRequestCreated,
  newPullRequestCreating,
  newPullRequestFailed,
  newPullRequestOf,
  newPullRequestPrepared,
  openDocument,
  pullRequestDocument,
  regenerateNewPullRequest,
  type NewPullRequestDocument,
  type NewPullRequestMode,
  type PullRequestDraft,
  type SessionDocuments,
} from '@kestrel/server/session-documents';

export type { SessionDocument, SessionDocuments } from '@kestrel/server/session-documents';

export const documentKey = (sessionId: string, side: WorkspaceSide = sideOf(tabsView().state)) => workspaceViews.session(tabsView().state, sessionId, side);

let views = new Map<string, SessionDocuments>();
const listeners = new Set<() => void>();
const current = (id: string) => views.get(id) ?? INITIAL_DOCUMENTS;
function update(id: string, state: SessionDocuments) {
  if (state === current(id)) return;
  views = new Map(views).set(id, state);
  listeners.forEach((l) => l());
}

export function openPullRequest(sessionId: string, pr: Pick<PullRequest, 'number'>, side?: WorkspaceSide) {
  const id = documentKey(sessionId, side);
  update(id, openDocument(current(id), pullRequestDocument(pr.number)));
}
/** Opens a Markdown or PDF file in a tab of the session (or selects the tab it is already in). */
export function openSessionFile(sessionId: string, path: string, side?: WorkspaceSide) {
  const id = documentKey(sessionId, side);
  update(id, openDocument(current(id), fileDocument(path)));
}
/** Opens an artifact in a tab of the session (or selects the tab it is already in). */
export function openSessionArtifact(sessionId: string, artifactId: string, name: string, side?: WorkspaceSide) {
  const id = documentKey(sessionId, side);
  update(id, openDocument(current(id), artifactDocument(artifactId, name)));
}
export const artifactOpener = (id: string, artifactId: string, name: string) => opener(newTab => {
  openSessionArtifact(id, artifactId, name);
  openSession(id, newTab);
});
export const fileOpener = (id: string, path: string) => opener(newTab => {
  openSessionFile(id, path);
  openSession(id, newTab);
});
export function selectSessionDocument(sessionId: string, documentId: string, side?: WorkspaceSide) {
  const id = documentKey(sessionId, side);
  const state = current(id);
  if (state.tabs.some((t) => t.id === documentId)) update(id, { ...state, activeId: documentId });
}
export function closeSessionDocument(sessionId: string, documentId: string, side?: WorkspaceSide) {
  const id = documentKey(sessionId, side);
  closeDocumentIn(id, documentId);
}
export function closeDocumentIn(key: string, documentId: string) {
  update(key, closeDocument(current(key), documentId));
}
/** Only a successful lookup may remove a no-longer-associated PR, never a transient error. */
export function reconcilePullRequests(sessionId: string, prs: readonly PullRequest[], side?: WorkspaceSide) {
  const id = documentKey(sessionId, side);
  let state = current(id);
  for (const tab of state.tabs) if (tab.kind === 'pull-request' && !prs.some((pr) => pr.number === tab.number)) state = closeDocument(state, tab.id);
  update(id, state);
}
export function useSessionDocuments(sessionId: string): SessionDocuments {
  const id = documentKey(sessionId, useContext(WorkspaceSideContext));
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current(id),
  );
}

/** Every prepare request gets its own number, so a late answer to an older one is ignored. */
let requests = 0;

/** Opens (or selects) the New PR tab. Returns the request number to prepare with, or null when nothing needs asking. */
export function chooseNewPullRequestFor(id: string, mode: NewPullRequestMode): number | null {
  requests += 1;
  const next = chooseNewPullRequest(current(id), mode, requests);
  update(id, next.state);
  return next.prepare ? requests : null;
}
/** Asks for the generated text again after a commit, where the user typed none. Returns the request number, or null when nothing needs asking. */
export function regenerateNewPullRequestFor(id: string): number | null {
  requests += 1;
  const next = regenerateNewPullRequest(current(id), requests);
  update(id, next.state);
  return next.prepare ? requests : null;
}
export function confirmCreateIn(sessionId: string) {
  const id = documentKey(sessionId);
  update(id, confirmCreate(current(id)));
}
export function leaveConfirmCreateIn(sessionId: string) {
  const id = documentKey(sessionId);
  update(id, leaveConfirmCreate(current(id)));
}
export const newPullRequestIn = (id: string): NewPullRequestDocument | undefined => newPullRequestOf(current(id));
export function editNewPullRequestIn(sessionId: string, patch: Partial<PullRequestDraft>) {
  const id = documentKey(sessionId);
  update(id, editNewPullRequest(current(id), patch));
}
export const preparedNewPullRequestIn = (id: string, request: number, answer: Parameters<typeof newPullRequestPrepared>[2]) => update(id, newPullRequestPrepared(current(id), request, answer));
export const creatingNewPullRequestIn = (id: string) => update(id, newPullRequestCreating(current(id)));
export const failedNewPullRequestIn = (id: string, error: string) => update(id, newPullRequestFailed(current(id), error));
export const createdNewPullRequestIn = (id: string, number: number) => update(id, newPullRequestCreated(current(id), number));
