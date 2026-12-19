// Autopilot in the controls under the message box (docs/designs/pr-autopilot.md): drawn while the session
// has an open pull request, or Autopilot is already on for it. Text only (Matt, 2026-11-24: "leave off the
// autopilot icon and give it a gentle text color"), in the git colour while it is on, grey while off; its
// words say the state (`autopilotLabel`). A click on the words opens its menu: on or off, Merge when green,
// Watch the target branch's pipeline (named by the session's request's target branch).
import { useEffect, useRef, type MouseEvent } from 'react';
import { autopilotLabel, autopilotMenu, autopilotText, isWanted, offeredRequest } from '@kestrel/agent-contract/shared/autopilot';
import { resumableStep, sessionWorkflows } from '@kestrel/agent-contract/shared/pr-workflow';
import { primaryPullRequest } from '@kestrel/agent-contract/shared/details';
import { contextMenu, useContextMenu } from '../../menuState.ts';
import type { MenuItem } from '@kestrel/agent-contract/shared/menu';
import { opensUpward } from '../usePopupPlacement.ts';

import { useApp } from '../../store.ts';

/** Wide enough for every usual state on one line; a long reason reads in three or four. */
const AUTOPILOT_MENU_WIDTH = 300;

export function AutopilotControl({ sessionId }: { sessionId: string }) {
  const session = useApp((s) => s.sessionsById.get(sessionId));
  const hasRequest = useApp((s) => offeredRequest(s.pullRequests.get(sessionId)) !== null);
  // The target branch of the session's request, for the watch's words.
  const base = useApp((s) => {
    const lookup = s.pullRequests.get(sessionId);
    return lookup?.state === 'ready' ? (primaryPullRequest(lookup.value.pullRequests)?.baseBranch ?? null) : null;
  });
  const record = session?.autopilot;
  const on = isWanted(record);
  const review = session?.review;
  const watching = Boolean(review?.watch);
  const button = useRef<HTMLButtonElement>(null);
  const open = useContextMenu();
  // The workflow of the session's that can be resumed, of its several (newest first).
  const flow = session ? [...sessionWorkflows(session)].reverse().find(candidate => resumableStep(candidate)) : undefined;
  const menu = (): MenuItem[] => {
    if (review) {
      const autoApprove = Boolean(review.watch?.approval || review.watch?.approveNextReview);
      return [
        { id: 'review-watch', label: 'Autopilot', toggle: true, checked: watching,
          action: { type: 'set-review-autopilot', sessionId, on: !watching } },
        { id: 'review-approval', label: 'Auto-approve when all issues are fixed', toggle: true, checked: autoApprove,
          disabled: !watching,
          action: { type: 'set-review-autopilot', sessionId, on: true, autoApprove: !autoApprove } },
      ];
    }
    const items = autopilotMenu(sessionId, record, base);
    if (flow && resumableStep(flow)) {
      items.splice(0, on ? 0 : 1, { id: 'resume-pr-workflow', label: 'Resume workflow', heading: flow.line,
        action: { type: 'resume-pr-workflow', sessionId, index: flow.index, number: flow.number, workflowId: flow.id } });
    }
    return [...items, { id: 'show-pr-workflow', label: 'Show workflow sidebar', action: { type: 'show-pr-workflow' } }];
  };
  const ours = open !== null && open.returnFocus === button.current;
  // Its switches leave the menu open: as the server answers, the open menu shows the new state (and
  // Merge when green appears once Autopilot is on).
  useEffect(() => {
    if (ours) contextMenu.replace(menu());
  }, [ours, sessionId, record, base, flow, review]);
  // A guest's request is its host's; a review session reviews somebody else's.
  if (!session || session.hostId) return null;
  if (review && (session.worktreeDiscarded || !(session.worktreePath || session.runsOn))) return null;
  if (!review && !(hasRequest || on || flow)) return null;
  const press = (e: MouseEvent<HTMLButtonElement>) => {
    if (contextMenu.current()) return contextMenu.close();
    // One width in every state (Matt, 2026-11-24): a long stop reason wraps and the menu grows upward.
    contextMenu.openFrom(e.currentTarget, menu(), { returnFocus: e.currentTarget, above: opensUpward(e.currentTarget), width: AUTOPILOT_MENU_WIDTH });
  };
  const active = review ? watching : on;
  const title = review ? (watching ? 'Watching this review' : 'Review Autopilot is off') : `Autopilot: ${autopilotText(record)}`;
  return (
    <span className="ctl ctl-autopilot">
      <button ref={button} type="button" className={`ctl-button${active ? ' ctl-autopilot-on' : ''}`}
        aria-haspopup="menu" aria-expanded={ours} title={title} onClick={press}>
        {review ? 'Autopilot' : autopilotLabel(record)}
      </button>
    </span>
  );
}
