// What of a session's conversation leaves this computer for another device of the account (a phone, or another computer
// through the funnel): one rule for the dispatcher's live pushes and for the funnel's reads and card operations. A
// project kept off Kestrel Connect, a private job run and a local job's card never leave; a Factory Card about a run kept
// off goes with nothing of its content; a Scope of Work card names only sessions that are shared.
import type { ChatMessage, WorkspaceState } from '@kestrel/agent-contract/core';
import { Refused } from '@kestrel/agent-contract/core';
import { withheldCardMessages } from '@kestrel/agent-contract/factories';
import { phoneScopesOf, scopeReceiptsTravelling, type PhoneScope, type ScopesView } from '@kestrel/agent-contract/delegation';
import { outOfScopeRev } from '../scope-of-work/phone-rev.ts';
import { localJobCard } from '@kestrel/agent-contract/core';
import type { SessionRuntime } from '../runtime.ts';
import { withoutKeyedFollowups } from '../shared/account-followups.ts';
import { parentsIn, shownOverConnect } from '../shared/connect-visibility.ts';
import type { Workspace } from '../workspace.ts';

export interface OverConnectDeps {
  workspace: Pick<Workspace, 'state' | 'detail'>;
  runtime: Pick<SessionRuntime, 'overlay' | 'imports' | 'workflows'>;
  /** Which projects are kept off Kestrel Connect; absent where there is no link (nothing is kept off). */
  keptOff?: ((project: string | null) => boolean) | null;
}

/** The sessions this computer shares over Kestrel Connect (`shownOverConnect`), archived ones included. */
export function sharedIds(state: Pick<WorkspaceState, 'sessions' | 'archived'>, keptOff?: ((project: string | null) => boolean) | null): Set<string> {
  const parentOf = parentsIn(state);
  return new Set([...state.sessions, ...state.archived.sessions].filter((s) => shownOverConnect(s, keptOff ?? undefined, parentOf)).map((s) => s.id));
}

/** Whether a run's cards stay at the desk: its project is kept off Kestrel Connect, or this computer does not hold it. */
export async function runKeptOff(deps: Pick<OverConnectDeps, 'runtime' | 'keptOff'>, runId: string): Promise<boolean> {
  if (!deps.keptOff) return false;
  const run = await deps.runtime.workflows.runs.get(runId).catch(() => null);
  return !run || deps.keptOff(run.project);
}

/** Messages as they leave this computer: a checklist with a key in it left out, Scope of Work rows only as shared, Factory Cards about a run kept off withheld. */
export async function travellingMessages(deps: OverConnectDeps, messages: readonly ChatMessage[], shared?: ReadonlySet<string>): Promise<ChatMessage[]> {
  const ids = messages.some((m) => m.scope) ? shared ?? sharedIds(await deps.workspace.state(), deps.keptOff) : new Set<string>();
  const travelling = scopeReceiptsTravelling(withoutKeyedFollowups(messages), (id) => ids.has(id));
  if (!deps.keptOff) return travelling;
  return withheldCardMessages(travelling, (runId) => runKeptOff(deps, runId));
}

/** The conversation as GET /api/sessions/:id gives it (what is stored, with the live one over it), as it leaves this computer. */
export async function conversationOverConnect(deps: OverConnectDeps, sessionId: string): Promise<{ messages: ChatMessage[]; queue: unknown }> {
  const detail = await deps.workspace.detail(sessionId);
  if (!detail) throw new Refused('That session is no longer in Kestrel.');
  deps.runtime.imports?.opened(detail.session);
  const overlay = deps.runtime.overlay(sessionId);
  const shown = (overlay?.messages ?? detail.messages).filter((message) => !localJobCard(message.suggestion));
  return { messages: await travellingMessages(deps, shown), queue: overlay?.queue ?? detail.queue };
}

/** The Scopes of Work another device draws (`phoneScopesOf`): bounded, a brief only its first part, none of a session kept off. */
export function phoneScopes(state: Pick<WorkspaceState, 'sessions' | 'archived' | 'links'>, view: ScopesView, keptOff?: ((project: string | null) => boolean) | null): PhoneScope[] {
  const shownIds = sharedIds(state, keptOff);
  return phoneScopesOf(view, { sessions: state.sessions.filter((s) => shownIds.has(s.id)), links: state.links.filter((l) => shownIds.has(l.parentId) && shownIds.has(l.childId)) }, (id) => shownIds.has(id), outOfScopeRev);
}
