import { InteractionCard } from './InteractionCard.tsx';
import { ThinkingMark } from './ThinkingMark.tsx';
// The quiet line under a turn. While the agent works it says so (WorkingFoot); once the turn is
// finished the SAME line, in the same place and the same box, becomes: how long it took, when it finished, and a copy button that
// opens a small menu (Copy text, Copy markdown). Which turns are finished and what their response is
// comes from @kestrel/server/turns; the menu items from @kestrel/server/menu. Every finished turn
// also has Fork: the session menu's own item (`forkItem`) for that turn, so the two are enabled alike
// and the reason a turn cannot be forked from is the server's own (shared/fork.ts `forkRefusal`).
// Beside it, a sidebar from this point (AsideStart), on the session page.
import { memo, useId, useMemo, useState } from 'react';
import { Check, Copy, GitFork, ListChecks, ListTodo } from 'lucide-react';
import { durationText } from '@kestrel/agent-contract/shared/turns';
import { finishedText } from '@kestrel/agent-contract/shared/when';
import { markdownToText } from '@kestrel/server/markdown-text';
import { copyResponseMenu, forkItem, type MenuItem } from '@kestrel/agent-contract/shared/menu';
import type { Agent, Followup } from '@kestrel/agent-contract/model';
import type { TurnFork } from '@kestrel/agent-contract/shared/turns';
import { messageFor, useApp } from '../store.ts';
import { followupId } from '@kestrel/server/followups';
import { createFollowup } from '../followups/actions.ts';
import { FollowupActions, FollowupItems, FollowupProgress, PinButton } from '../followups/FollowupCard.tsx';
import { runMenuAction } from '../commands.ts';
import { contextMenu } from '../menuState.ts';
import { useCopied } from '../copied.ts';
import { AsideStart } from './AsideStart.tsx';

const MENU_GAP = 4;

/** What a turn foot's Fork needs of its session: one object per session while it says the same. */
export interface ForkContext {
  sessionId: string;
  agent: Agent;
  /** A turn is running or waits on the user: no turn can be forked from now. */
  busy: boolean;
  remote?: boolean;
}

interface Props {
  /** Names this footer's button for the copied tick. */
  copyKey: string;
  markdown: string;
  followup?: Followup | undefined;
  startedAt?: number;
  endedAt?: number;
  /** The session, for Fork; absent: no Fork. */
  fork?: ForkContext;
  /** This turn as Fork sees it (the footer's own, kept while it says the same). */
  turn: TurnFork;
  /** The message the turn ends at, for a sidebar started from here; absent: none. */
  pointId?: string;
}

export const TurnFoot = memo(function TurnFoot({ copyKey, markdown, startedAt, endedAt, fork, turn, pointId, followup }: Props) {
  const copied = useCopied(copyKey);
  const item = useMemo(() => (fork ? forkItem(fork.sessionId, fork.agent, fork.busy, turn) : undefined), [fork, turn]);
  const timed = startedAt !== undefined && endedAt !== undefined;
  const cardId = useId();
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const where = fork && turn.turn && !turn.imported && (markdown || followup)
    ? { sessionId: fork.sessionId, turn: turn.turn, id: followupId(fork.sessionId, turn.turn) }
    : null;
  // The one row in the store when it is listed, so a check made in Bearings, the pinned followup or on another device
  // of the account shows here at once (the followups are the account's, server/src/followups/service.ts).
  const row = useApp((s) => (where ? s.followups?.rows.find((candidate) => candidate.id === where.id) : undefined));
  const shown = row ?? followup;
  // A checklist is made from a reply on the computer the session runs on; here one it has is shown and checked.
  const canCreate = Boolean(where && !fork?.remote);
  const expanded = Boolean(shown && open);

  async function create() {
    if (!where || !canCreate || busy) return;
    setBusy(true);
    setStatus('');
    try {
      if (!(await createFollowup(where.sessionId, where.turn))) setStatus('No followup actions found in this reply.');
    } catch (error) {
      setStatus(messageFor(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="turn-foot turn-finished">
        {timed && (
          <span className="turn-time" title={new Date(endedAt).toLocaleString()}>
            {durationText(endedAt - startedAt)} · {finishedText(endedAt, Date.now())}
          </span>
        )}
        {markdown && (
          <button
            type="button"
            className="copy-button"
            aria-label="Copy the response"
            title={copied ? 'Copied' : 'Copy the response'}
            aria-haspopup="menu"
            onClick={(event) => {
              contextMenu.openFrom(event.currentTarget, copyResponseMenu({ markdown, text: markdownToText(markdown) }, copyKey), { gap: MENU_GAP });
            }}
          >
            {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          </button>
        )}
        {item && <ForkButton item={item} latest={turn.latest} />}
        {fork && pointId && <AsideStart sessionId={fork.sessionId} at={pointId} />}
        {where && (shown || canCreate) && (
          <button type="button" className="copy-button followup-button" title="followup"
            aria-label={busy ? 'Creating followup…' : shown ? (open ? 'Hide followup' : 'Show followup') : 'Create followup from this reply'}
            aria-expanded={expanded} aria-controls={expanded ? cardId : undefined} disabled={busy}
            onClick={() => shown ? setOpen(!open) : void create()}>
            <ListChecks aria-hidden />
          </button>
        )}
      </div>
      {status && <p className="followup-status" role="status">{status}</p>}
      {expanded && shown && (
        <div id={cardId}>
          <InteractionCard compact="wrap" title={shown.title} icon={<ListTodo />} label={shown.followupArchived ? 'Archived followup' : 'Followup'}
            exitLabel="Hide followup" onExit={() => setOpen(false)}
            headerAction={row && !row.followupArchived && <PinButton row={row} />}
            acknowledge={!where && (() => setOpen(false))}
            footer={<div className="fu-foot"><span>From the reply above</span>{where && <FollowupActions row={{ ...shown, ...where }} />}</div>}>
            <FollowupProgress followup={shown} row={row} />
            <FollowupItems followup={shown} where={shown.followupArchived ? null : where} />
          </InteractionCard>
        </div>
      )}
    </>
  );
});

const FORK_TIP = 'Fork: a new session that carries on from here';
const FORK_EARLIER_TIP = 'Fork: a new session whose conversation ends with this turn (the files are as they are now)';

/** Fork, as quiet as Copy. Disabled with the menu item's reason as its tooltip. */
function ForkButton({ item, latest }: { item: MenuItem; latest: boolean }) {
  const action = item.action;
  return (
    <button
      type="button"
      className="copy-button"
      aria-label={item.disabled ? `Fork (${item.hint})` : 'Fork from here'}
      title={item.disabled ? item.hint : latest ? FORK_TIP : FORK_EARLIER_TIP}
      disabled={item.disabled}
      onClick={() => action && void runMenuAction(action)}
    >
      <GitFork aria-hidden />
    </button>
  );
}

/**
 * The same line while the turn is still running. It stays for the whole turn and only its words
 * change, so nothing above or below it moves; when the turn ends TurnFoot takes its place exactly.
 */
export const WorkingFoot = memo(function WorkingFoot({ text }: { text: string }) {
  return (
    <div className="turn-foot turn-working" role="status" aria-live="polite">
      <ThinkingMark status={text} /> {text}
    </div>
  );
});
