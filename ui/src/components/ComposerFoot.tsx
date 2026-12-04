// What sits just above a session's message box, top to bottom: the work the agent left running in
// the background (BackgroundTasks.tsx), right under the conversation's live status line, then the
// card left when a review of this work ended with findings open (ReviewEndCard.tsx), then the
// open optional action the agent suggested (SuggestionCard.tsx), then the messages held for the
// agent's next turn (QueuedMessages.tsx); a message written while it works goes into its turn instead.
import { useMemo } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { ChatMessage, SessionQueue } from '@kestrel/server/model';
import { STATUS_LABEL } from '@kestrel/server/status';
import { subtreeIds } from '@kestrel/server/tree';
import { opener, openSession } from '../route.ts';
import { focusRequests, useApp } from '../store.ts';
import { BackgroundTasks } from './BackgroundTasks.tsx';
import { QueuedMessages } from './QueuedMessages.tsx';
import { SuggestionDock } from './SuggestionCard.tsx';
import { ReviewReplyDock } from './ReviewReplyCard.tsx';
import { ReviewEndDock } from './ReviewEndCard.tsx';

interface Props {
  sessionId: string;
  messages: readonly ChatMessage[] | undefined;
  queue: SessionQueue;
  running: boolean;
  waiting: boolean;
  onEdit: (text: string) => void;
  /** Open the Commands pane on one command (a row of the background strip). */
  onOpenCommand: (commandId: string) => void;
}

export function ComposerFoot({ sessionId, messages, queue, running, waiting, onEdit, onOpenCommand }: Props) {
  return (
    <>
      <BackgroundTasks sessionId={sessionId} onOpenCommand={onOpenCommand} />
      <ReviewReplyDock messages={messages} sessionId={sessionId} />
      <ReviewEndDock sessionId={sessionId} messages={messages} />
      <SuggestionDock sessionId={sessionId} messages={messages} />
      <QueuedMessages sessionId={sessionId} queue={queue} running={running} waiting={waiting} onEdit={onEdit} />
      <ChildAttentionDock sessionId={sessionId} />
    </>
  );
}

/** Keep a link to each waiting descendant above the composer while its live session needs attention. */
function ChildAttentionDock({ sessionId }: { sessionId: string }) {
  const links = useApp((state) => state.workspace?.links);
  const sessions = useApp((state) => state.sessionsById);
  const waiting = useMemo(() => subtreeIds(sessionId, links ?? []).flatMap((id) => {
    const session = sessions.get(id);
    return id !== sessionId && session?.state === 'attention' ? [session] : [];
  }), [sessionId, links, sessions]);

  return (
    <div aria-live="polite">
      {waiting.length > 0 && (
        <section className="child-attention-dock" aria-label="Delegated sessions needing attention">
          <strong>{STATUS_LABEL['needs-you']}</strong>
          <ul>
            {waiting.map((child) => (
              <li key={child.id}>
                <button type="button" className="link-button" {...opener((newTab) => {
                  focusRequests.add(child.id);
                  openSession(child.id, newTab);
                })}>
                  {child.title} <ArrowUpRight aria-hidden />
                </button>
                <span>{child.note.replace(/^Needs you\s*·\s*/, '')}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
