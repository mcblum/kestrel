// The quit check as it stands now (shared/quit-check.ts): every session this computer runs that quitting would cut off
// or whose card a restart would close. The one reading of whether this computer is idle:
// the shell's `GET /api/quit-check`, the desktop's restart when idle, a CLI's update and a worker node's updater
// (node-update/updater.ts; worker-nodes.md 4.2) all ask it.
import type { ChatMessage } from '@kestrel/agent-contract/core';
import { quitCheck, type Conversation, type GoingOn, type QuitCheck } from '@kestrel/settings';
import type { Workspace } from './workspace.ts';

/** What it asks of the runtime: a session's live conversation, where one runs, and what Kestrel goes on with between turns. */
export interface LiveWork {
  overlay(sessionId: string): { messages: readonly ChatMessage[] } | null | undefined;
  goingOn(): Promise<GoingOn>;
}

export async function quitCheckNow(workspace: Pick<Workspace, 'state' | 'storedDetail'>, live: LiveWork | null): Promise<QuitCheck> {
  const state = await workspace.state();
  const sessions = [...state.sessions, ...state.archived.sessions];
  // The conversation of each session waiting on the user, to tell a paused turn from a finished one: the live copy where there is one.
  // With the steps stored for Kestrel's own cards: a card whose step is stored survives a restart.
  const conversations = new Map<string, Conversation | undefined>();
  for (const s of sessions) {
    if (s.state !== 'attention') continue;
    const stored = await workspace.storedDetail(s.id);
    const messages = live?.overlay(s.id)?.messages ?? stored?.messages;
    conversations.set(s.id, messages ? { messages, steps: stored?.steps ?? [] } : undefined);
  }
  // After the rows: a turn that ended since still shows there as running, and what it set going is seen here (behind a
  // restart's closed gate, as held).
  const goingOn = await live?.goingOn();
  return quitCheck(sessions, (id) => conversations.get(id), goingOn);
}
