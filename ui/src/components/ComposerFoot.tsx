// What sits just above a session's message box, top to bottom: the work the agent left running in
// the background (BackgroundTasks.tsx), right under the conversation's live status line, then the
// card left when a review of this work ended with findings open (ReviewEndCard.tsx), then the
// open optional action the agent suggested (SuggestionCard.tsx), then the messages held for the
// agent's next turn (QueuedMessages.tsx); a message written while it works goes into its turn instead.
import { useEffect, useMemo } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { ChatMessage, SessionQueue, SessionView } from '@kestrel/server/model';
import { STATUS_LABEL } from '@kestrel/server/status';
import { activityAt } from '@kestrel/server/session-order';
import { subtreeIds } from '@kestrel/server/tree';
import { useCardDismissal, useCardMinimized } from '../cardMinimized.ts';
import { opener, openSession, wantsNewTab } from '../route.ts';
import { actions, focusRequests, useApp } from '../store.ts';
import { askText, excerpt, openCard } from '../waitingAsk.ts';
import { useCoveredSessions } from '../blockingCards.tsx';
import { BackgroundTasks } from './BackgroundTasks.tsx';
import { InputCardView } from './Decisions.tsx';
import { QueuedMessages } from './QueuedMessages.tsx';
import { SuggestionDock } from './SuggestionCard.tsx';
import { MirroredCardsDock, useSessionMessages } from './MirroredCards.tsx';
import { CardSourceContext } from './InteractionCard.tsx';
import { ReviewReplyDock } from './ReviewReplyCard.tsx';
import { InteractionCard } from './InteractionCard.tsx';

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
      <SuggestionDock sessionId={sessionId} messages={messages} />
      <MirroredCardsDock sessionId={sessionId} />
      <QueuedMessages sessionId={sessionId} queue={queue} running={running} waiting={waiting} onEdit={onEdit} />
      <ChildAttentionDock sessionId={sessionId} />
    </>
  );
}

/** Keep each waiting descendant above the composer, quoting what it asks, while its live session needs attention. */
function ChildAttentionDock({ sessionId }: { sessionId: string }) {
  const links = useApp((state) => state.workspace?.links);
  const sessions = useApp((state) => state.sessionsById);
  // A session whose blocking card is drawn above this message box already is not named again: that card has the trace.
  const covered = useCoveredSessions();
  const waiting = useMemo(() => subtreeIds(sessionId, links ?? []).flatMap((id) => {
    const session = sessions.get(id);
    return id !== sessionId && session?.state === 'attention' && !covered.has(id) ? [session] : [];
  }), [sessionId, links, sessions, covered]);
  const key = JSON.stringify(['child-attention', sessionId]);
  const [minimized, setMinimized] = useCardMinimized(key);
  const [dismissed, dismiss] = useCardDismissal(key, waiting.map(child => JSON.stringify([child.id, activityAt(child), child.note])));
  const only = waiting.length === 1 ? waiting[0] : null;
  const title = STATUS_LABEL['needs-you'];

  return (
    <div aria-live="polite">
      {waiting.length > 0 && !dismissed && (
        <InteractionCard className="needs-you-card" title={title} compact attention exitLabel={`Dismiss ${title}`}
          onExit={dismiss} minimized={minimized} onMinimize={setMinimized}
          minimizedStatus={{ marker: <span className="account-attention-dot" />, title, preview: only ? only.title : `${waiting.length} sessions` }}
          headerAction={only ? <ChildLink child={only} /> : <span className="needs-you-count">{waiting.length} sessions</span>}>
          {only ? <ChildAsk child={only} /> : (
            <ul className="needs-you-list" aria-label="Delegated sessions needing attention">
              {waiting.map((child) => (
                <li key={child.id}>
                  <ChildLink child={child} />
                  <ChildAsk child={child} />
                </li>
              ))}
            </ul>
          )}
        </InteractionCard>
      )}
    </div>
  );
}

/** The waiting session's title, which opens it at the card it raised. */
function ChildLink({ child }: { child: SessionView }) {
  return (
    <button type="button" className="needs-you-link" title={`Open ${child.title}`} {...opener((newTab) => {
      focusRequests.add(child.id);
      openSession(child.id, newTab);
    })}>
      <span>{child.title}</span><ArrowUpRight aria-hidden />
    </button>
  );
}

/** A short excerpt of what the waiting session asks: its open card, its plain question, else its row's note. */
function ChildAsk({ child }: { child: SessionView }) {
  const detail = useApp((s) => s.details.get(child.id));
  const live = useApp((s) => s.live.get(child.id)?.messages);
  // The cached detail is dropped whenever the session changes; fetch it again then.
  useEffect(() => actions.loadDetail(child.id), [child]);
  const messages = useSessionMessages(child, !!child.pendingInputIds?.length || !!child.runsOn);
  const cards = messages?.flatMap(({ input }) => input && !input.resolved &&
    (child.runsOn || child.pendingInputIds?.includes(input.id)) ? [input] : []) ?? [];
  if (cards.length) {
    const source = { title: child.title, open: (e: React.MouseEvent<HTMLButtonElement>) => openSession(child.id, wantsNewTab(e)) };
    return <CardSourceContext.Provider value={source}>
      {cards.map(card => <InputCardView key={card.id} card={card} sessionId={child.id} />)}
    </CardSourceContext.Provider>;
  }
  const text = excerpt(askText(openCard(detail?.messages, live), detail?.messages, child.note));
  return text
    ? <p className="needs-you-ask" title={text}>{text}</p>
    : <p className="needs-you-ask needs-you-missing">Open it to see what it is waiting for.</p>;
}
