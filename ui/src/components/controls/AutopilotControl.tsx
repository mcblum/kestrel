// Autopilot in the controls under the message box (docs/designs/pr-autopilot.md): drawn while the session
// has an open pull request, or Autopilot is already on for it. Text only (Matt, 2026-11-24: "leave off the
// autopilot icon and give it a gentle text color"), in the git colour while it is on, grey while off; its
// words say the state (`autopilotLabel`). A click on the words opens its menu: on or off, Merge when green,
// Watch the target branch's pipeline (named by the session's request's target branch).
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { autopilotLabel, autopilotMenu, autopilotText, isWanted, offeredRequest } from '@kestrel/server/autopilot';
import { resumableStep } from '@kestrel/server/pr-workflow';
import { primaryPullRequest } from '@kestrel/server/details';
import { contextMenu, useContextMenu } from '../../menuState.ts';
import type { MenuItem } from '@kestrel/server/menu';
import { opensUpward } from '../usePopupPlacement.ts';

/** Wide enough for every usual state on one line; a long reason reads in three or four. */
const AUTOPILOT_MENU_WIDTH = 300;
import { act, call, useApp } from '../../store.ts';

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
  const [changingWatch, setChangingWatch] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const open = useContextMenu();
  const flow = session?.prWorkflow;
  const menu = (): MenuItem[] => {
    const items = autopilotMenu(sessionId, record, base);
    if (flow && resumableStep(flow)) {
      items.splice(0, on ? 0 : 1, { id: 'resume-pr-workflow', label: 'Resume workflow', heading: flow.line,
        action: { type: 'resume-pr-workflow', sessionId, index: flow.index, number: flow.number } });
    }
    return [...items, { id: 'show-pr-workflow', label: 'Show workflow sidebar', action: { type: 'show-pr-workflow' } }];
  };
  const ours = open !== null && open.returnFocus === button.current;
  // Its switches leave the menu open: as the server answers, the open menu shows the new state (and
  // Merge when green appears once Autopilot is on).
  useEffect(() => {
    if (ours) contextMenu.replace(menu());
  }, [ours, sessionId, record, base, flow]);
  // A guest's request is its host's; a review session reviews somebody else's.
  if (!session || session.hostId) return null;
  if (session.review && !session.worktreeDiscarded && (session.worktreePath || session.runsOn)) {
    const watching = Boolean(session.review.watch);
    const autoApprove = Boolean(session.review.watch?.approval);
    const toggleWatch = async () => {
      setChangingWatch(true);
      try {
        await act(() => call(`/api/sessions/${encodeURIComponent(sessionId)}/review-autopilot`, {
          method: 'POST', body: JSON.stringify({ on: !watching }),
        }));
      } finally {
        setChangingWatch(false);
      }
    };
    return (
      <span className="ctl ctl-autopilot">
        <button type="button" className={`ctl-button${watching ? ' ctl-autopilot-on' : ''}`} disabled={changingWatch}
          aria-pressed={watching} title={autoApprove
            ? 'Review Autopilot may approve after verifying the requested fixes'
            : 'Review Autopilot checks for new comments and commits and updates its recommendation'} onClick={toggleWatch}>
          {autoApprove ? 'Watching · Auto-approval allowed' : watching ? 'Watching this review' : 'Watch this review'}
        </button>
      </span>
    );
  }
  if (session.review || !(hasRequest || on || session.prWorkflow)) return null;
  const press = (e: MouseEvent<HTMLButtonElement>) => {
    if (contextMenu.current()) return contextMenu.close();
    // One width in every state (Matt, 2026-11-24): a long stop reason wraps and the menu grows upward.
    contextMenu.openFrom(e.currentTarget, menu(), { returnFocus: e.currentTarget, above: opensUpward(e.currentTarget), width: AUTOPILOT_MENU_WIDTH });
  };
  return (
    <span className="ctl ctl-autopilot">
      <button ref={button} type="button" className={`ctl-button${on ? ' ctl-autopilot-on' : ''}`} aria-haspopup="menu" title={`Autopilot: ${autopilotText(record)}`} onClick={press}>
        {autopilotLabel(record)}
      </button>
    </span>
  );
}
