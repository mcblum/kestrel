// A factory drafted by an agent, as the New factory and Change factory pages read and act on it (server
// factories/drafts.ts). The drafts come with the factories' view, held once in the store's `factories` slice; the
// drafting session's transcript is the store's live copy of that session, watched as the conversation view watches one.
// Nothing here keeps a copy of its own.
import { useEffect } from 'react';
import type { DraftRecord } from '@kestrel/agent-contract/shared/factory-draft';
import { draftIsOpen } from '@kestrel/agent-contract/shared/factory-draft';
import type { LiveState } from '../store.ts';
import { act, actions, call, useApp } from '../store.ts';

const NO_DRAFTS: readonly DraftRecord[] = [];

export const useDrafts = (): readonly DraftRecord[] => useApp((s) => s.factories?.drafts ?? NO_DRAFTS);
export const useDraft = (session: string): DraftRecord | undefined => useApp((s) => s.factories?.drafts.find((d) => d.session === session));
/** The newest open draft for a factory (null: a new factory), which its pages link back to. */
export const useOpenDraft = (factory: string | null): DraftRecord | undefined =>
  useApp((s) => s.factories?.drafts.find((d) => d.factory === factory && draftIsOpen(d)));

/** The drafting session's live transcript, watched while the page is open (the server answers with a snapshot). */
export function useDraftSession(session: string): LiveState | undefined {
  useEffect(() => actions.watch(session), [session]);
  return useApp((s) => s.live.get(session));
}

const json = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });
const draftPath = (session: string, what: string) => `/api/factory-drafts/${encodeURIComponent(session)}/${what}`;

export const startDraft = (request: string, factory: string | null) => act(() => call<{ session: string }>('/api/factory-drafts', json({ request, factory })));
export interface DraftApplied { factory: string; addresses: { name: string; address: string }[]; notes: string[] }
export const approveDraft = (session: string) => act(() => call<DraftApplied>(draftPath(session, 'approve'), json({})));
export const reviseDraft = (session: string, note: string) => act(() => call<{ ok: true }>(draftPath(session, 'revise'), json({ note })));
export const askAgain = (session: string) => act(() => call<{ ok: true }>(draftPath(session, 'again'), json({})));
export const discardDraft = (session: string) => act(() => call<{ ok: true }>(draftPath(session, 'discard'), json({})));
