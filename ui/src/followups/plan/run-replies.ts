// What the user wrote back to a session of a run from the run's page, until that session's own state says it goes on. The
// words go as any message of theirs (`actions.reply`), whichever computer the session is on. Until then it counts as
// working, so what it needed is gone at once everywhere the run is summed up, and comes back when the reply is refused.
import { useSyncExternalStore } from 'react';
import type { SessionView } from '@kestrel/agent-contract/core';
import { activityAt } from '@kestrel/agent-contract/sidebar';
import { readCardSetting, saveCardSetting } from '../../cardMinimized.ts';
import { actions, appStore } from '../../store.ts';
import { isUnheard, type RunReply } from './run-words.ts';

export type RunReplies = ReadonlyMap<string, RunReply>;

let replies: RunReplies = new Map();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => void listeners.delete(listener); };
function put(session: string, reply: RunReply | null): void {
  const next = new Map(replies);
  if (reply) next.set(session, reply); else next.delete(session);
  replies = next;
  for (const listener of listeners) listener();
}
export const useRunReplies = (): RunReplies => useSyncExternalStore(subscribe, () => replies);

/** The words not sent yet are kept under this, through a refusal, leaving the page and a restart. */
export const replyDraftKey = (session: string): string => `run-reply.${session}`;

/** Lets go of the replies whose sessions took them up and are done with them. */
export function settleReplies(sessions: readonly (SessionView | undefined)[]): void {
  for (const s of sessions) {
    const reply = s && replies.get(s.id);
    if (s && reply && reply.stage !== 'sending' && !isUnheard(s, reply) && s.state !== 'running') put(s.id, null);
  }
}

export async function replyInRun(session: string, words: string, from: RunReply['from']): Promise<void> {
  const text = words.trim();
  const known = appStore.get().sessionsById.get(session);
  if (!text || !known || replies.get(session)?.stage === 'sending') return;
  const reply: RunReply = { text, from, stage: 'sending', since: activityAt(known) };
  put(session, reply);
  // A refusal is reported by the action, and what was written stays in the field.
  const outcome = await actions.reply(session, text);
  if (!outcome) return put(session, null);
  if (readCardSetting(replyDraftKey(session), '') === words) saveCardSetting(replyDraftKey(session), '');
  put(session, { ...reply, stage: outcome === 'queued' ? 'queued' : 'sent' });
}
