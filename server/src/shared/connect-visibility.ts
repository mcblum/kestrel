// What another device of the account is shown of this computer's sessions, and what it may change: one rule, used by
// the dispatcher (what `state.read` lists, what a phone may act on) and by a pull request workflow a phone started or
// resumed, whose Mark session complete runs later on the desk (runtime.ts). Pure.
import type { Session, SessionView } from '@kestrel/agent-contract/model';
import { ASIDE_REFUSAL, COMPLETE_KEPT_OFF } from '@kestrel/agent-contract/shared/connect-ops';
import { projectOfSession } from '@kestrel/agent-contract/shared/project-groups';

/** Whether another device is shown a session: not a private job's run, not in a project kept off Kestrel Connect. */
export function shownOverConnect(session: Session, projectKeptOff?: (project: string | null) => boolean): boolean {
  return !session.jobRun?.private && !(projectKeptOff?.(projectOfSession(session)) ?? false);
}

/** Why a completion asked over Kestrel Connect may not touch `session`, or null: a sidebar, or one kept off. */
export function connectCompletionRefusal(session: Session, projectKeptOff?: (project: string | null) => boolean): string | null {
  if (session.aside) return ASIDE_REFUSAL;
  return shownOverConnect(session, projectKeptOff) ? null : COMPLETE_KEPT_OFF;
}

/**
 * A session's workflows as another device is shown them: a completion's ids (changed, unpinned, the followups checked
 * for them) only of sessions `shown` says it sees, whoever started the workflow. The same object when nothing is left out.
 */
export function workflowsShown<T extends Pick<SessionView, 'prWorkflow' | 'prWorkflows'>>(session: T, shown: (id: string) => boolean): T {
  type Flow = NonNullable<SessionView['prWorkflow']>;
  const hides = (flow: Flow | undefined): boolean => {
    const c = flow?.completion;
    return !!c && (c.changed.some((id) => !shown(id)) || c.unpinned.some((id) => !shown(id)) || (c.checkedFollowups ?? []).some((f) => !shown(f.launchedSessionId)));
  };
  if (!hides(session.prWorkflow) && !(session.prWorkflows ?? []).some(hides)) return session;
  const trim = (flow: Flow): Flow => {
    if (!hides(flow)) return flow;
    const c = flow.completion!;
    const checked = c.checkedFollowups?.filter((f) => shown(f.launchedSessionId));
    return { ...flow, completion: { ...c, changed: c.changed.filter(shown), unpinned: c.unpinned.filter(shown), ...(checked ? { checkedFollowups: checked } : {}) } };
  };
  return { ...session, ...(session.prWorkflow ? { prWorkflow: trim(session.prWorkflow) } : {}), ...(session.prWorkflows ? { prWorkflows: session.prWorkflows.map(trim) } : {}) };
}
