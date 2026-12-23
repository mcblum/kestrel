// The cards another session holds open, drawn in this one (2026-12-10; design/card-source/). An orchestrator sees the
// suggestions, design sign-offs, next steps and task lists of the sessions under it; the owning session sees a card
// about it that was placed on the top of its tree. Each is the owner's own record, answered at the session whose
// conversation holds it (`holder`), so it settles once wherever it is answered. One card at a time: a picker above it
// turns between them when there are several, and the choice is kept per session. Only the chosen card's conversation
// is read. Which cards there are comes from each session's row (shared/open-cards.ts).
import { memo, useEffect, useMemo, useRef, useSyncExternalStore, type MouseEvent } from 'react';
import { ListChecks } from 'lucide-react';
import type { ChatMessage, SessionView } from '@kestrel/agent-contract/core';
import { nextStepAtEnd } from '@kestrel/agent-contract/sessions';
import { mergeMessages } from '@kestrel/conversation';
import { mirroredCards, mirroredCardKey, shownMirroredCards, withAcknowledged, type MirroredCard } from '@kestrel/agent-contract/sessions';
import { subtreeIds } from '@kestrel/agent-contract/core';
import { DESIGN_KIND } from '@kestrel/agent-contract/reviews';
import { accountStorageKey } from '../account-storage.ts';
import { readCardSetting, saveCardSetting, useCardSetting } from '../cardMinimized.ts';
import { openSession, wantsNewTab } from '../route.ts';
import { actions, useApp } from '../store.ts';
import { NextStepBox, TodoCard } from './Cards.tsx';
import { DesignReview } from './DesignReview.tsx';
import { CardAttentionContext, CardSourceContext, InteractionCard } from './InteractionCard.tsx';
import { useBlockingCard, waitsOnCard } from '../blockingCards.tsx';
import { SuggestionCard } from './SuggestionCard.tsx';

const KIND_NAME: Record<MirroredCard['kind'], string> = { suggestion: 'Suggestion', next: 'Next step', todos: 'Task list' };

/** A session's conversation as this window holds it: the stored copy, with live output laid over it while it runs. */
export function useSessionMessages(session: Pick<SessionView, 'id' | 'runsOn'>, enabled = true): readonly ChatMessage[] | undefined {
  const detail = useApp((state) => (enabled ? state.details.get(session.id) : undefined));
  const live = useApp((state) => (enabled ? state.live.get(session.id) : undefined));
  useEffect(() => (enabled ? actions.watch(session.id) : undefined), [session.id, enabled]);
  // The row changes identity whenever the session changes, which makes the cached detail stale.
  const row = useApp((state) => state.sessionsById.get(session.id));
  useEffect(() => {
    if (enabled) actions.loadDetail(session.id);
  }, [session.id, enabled, row, detail]);
  // Keep the same owner's last copy under the live patches while it is not held here.
  const previous = useRef<{ id: string; messages: readonly ChatMessage[] } | null>(null);
  if (detail) previous.current = { id: session.id, messages: detail.messages };
  const stored = enabled && previous.current?.id === session.id ? previous.current.messages : undefined;
  return useMemo(() => (stored && session.runsOn && live ? mergeMessages(stored, live.messages) : live?.messages ?? stored), [stored, live, session.runsOn]);
}

// The card chosen in each session's view: this window's choice, kept across reloads (by account, as the other card state is).
const chosenListeners = new Set<() => void>();
const chosenKey = (sessionId: string) => accountStorageKey(`mirrored-card.${sessionId}`);
function readChosen(sessionId: string): string | null {
  try { return localStorage.getItem(chosenKey(sessionId)); } catch { return null; }
}
function saveChosen(sessionId: string, key: string): void {
  try { localStorage.setItem(chosenKey(sessionId), key); } catch { /* storage refused: the choice lasts this page only */ }
  for (const listener of chosenListeners) listener();
}
function subscribeChosen(listener: () => void) {
  chosenListeners.add(listener);
  return () => void chosenListeners.delete(listener);
}

// The task lists acknowledged from another session's view (Done or the x): kept for the account, so one put away stays
// away across navigation and reloads until its owner writes a new list.
const ACKNOWLEDGED = 'mirrored-cards.acknowledged';
const acknowledge = (key: string) => saveCardSetting(ACKNOWLEDGED, withAcknowledged(readCardSetting(ACKNOWLEDGED, ''), key));

/** The open cards of other sessions that this one draws above its message box; nothing when there are none. */
export const MirroredCardsDock = memo(function MirroredCardsDock({ sessionId }: { sessionId: string }) {
  const sessions = useApp((state) => state.workspace?.sessions);
  const links = useApp((state) => state.workspace?.links);
  const putAway = useApp((state) => state.putAway);
  const chosen = useSyncExternalStore(subscribeChosen, () => readChosen(sessionId));
  const cards = useMemo(() => {
    if (!sessions || !links) return [];
    const under = new Set(subtreeIds(sessionId, links).filter((id) => id !== sessionId));
    // A suggestion put away by its x in any view is gone from every view of this window, as in the owner's.
    return mirroredCards(sessionId, sessions, under);
  }, [sessionId, sessions, links]);
  const byId = useApp((state) => state.sessionsById);
  const titleOf = (id: string) => byId.get(id)?.title ?? 'Session';
  const stored = useCardSetting(ACKNOWLEDGED, '');
  const acknowledged = useMemo(() => new Set(stored.split('\n')), [stored]);
  const { visible, selected: card } = shownMirroredCards(cards, putAway, chosen, acknowledged);
  if (!card) return null;
  return <div className="mirrored-cards">
    {visible.length > 1 && <select className="form-control mirrored-cards-picker" aria-label="Choose a card from another session" value={mirroredCardKey(card)}
      onChange={(event) => saveChosen(sessionId, event.target.value)}>
      {visible.map((c, i) => <option key={mirroredCardKey(c)} value={mirroredCardKey(c)}>Card {i + 1} of {visible.length} · {titleOf(c.owner)} · {KIND_NAME[c.kind]}</option>)}
    </select>}
    <MirroredCardView key={mirroredCardKey(card)} card={card} viewing={sessionId} ownerTitle={titleOf(card.owner)} />
  </div>;
});

function MirroredCardView({ card, viewing, ownerTitle }: { card: MirroredCard; viewing: string; ownerTitle: string }) {
  const holder = useApp((state) => state.sessionsById.get(card.holder));
  const messages = useSessionMessages(holder ?? { id: card.holder }, !!holder);
  const message = messages?.find((m) => (card.kind === 'suggestion' ? m.suggestion?.id === card.id : m.id === card.id));
  // The remote head can arrive before the chunk it refers to. Retry once after the first read.
  const missing = !!holder?.runsOn && !!messages && !message;
  useEffect(() => {
    if (missing) actions.loadDetail(card.holder, true, true);
  }, [missing, card.holder, card.id]);
  // In the owner's own view the card names nobody; elsewhere it names the owner and opens it.
  const source = card.owner === viewing ? null : { title: ownerTitle, open: (e: MouseEvent<HTMLButtonElement>) => openSession(card.owner, wantsNewTab(e)) };
  const drawn = (() => {
    if (!message) return null;
    if (card.kind === 'suggestion') {
      const suggestion = message.suggestion;
      if (!suggestion || suggestion.state !== 'open') return null;
      return suggestion.kind === DESIGN_KIND
        ? <DesignReview sessionId={card.holder} suggestion={suggestion} />
        : <SuggestionCard sessionId={card.holder} suggestion={suggestion} waiting={0} />;
    }
    // A reply picked here is the owner's next message, as it would be in the owner's own conversation.
    if (card.kind === 'next' && message.next && messages) {
      const at = nextStepAtEnd(messages, false);
      if (at === null || messages[at] !== message) return null;
      return <NextStepBox next={message.next} messageId={card.id} sessionId={card.holder} onReply={(text) => actions.reply(card.holder, text)} />;
    }
    if (card.kind === 'todos' && message.todos?.length) return <InteractionCard compact title="Task list" icon={<ListChecks />} acknowledge={() => acknowledge(mirroredCardKey(card))} onExit={() => acknowledge(mirroredCardKey(card))}><TodoCard todos={message.todos} /></InteractionCard>;
    return null;
  })();
  // A next step or a design sign-off is what its owner waits on; a suggestion or a task list never holds a session.
  const owner = useApp((state) => state.sessionsById.get(card.owner));
  const asks = !!drawn && (card.kind === 'next' ? !message?.next?.done : card.kind === 'suggestion' && message?.suggestion?.kind === DESIGN_KIND);
  const attention = useBlockingCard('mirrored', owner, asks && waitsOnCard(owner));
  if (!drawn) return null;
  return <CardAttentionContext.Provider value={attention}><CardSourceContext.Provider value={source}>{drawn}</CardSourceContext.Provider></CardAttentionContext.Provider>;
}
