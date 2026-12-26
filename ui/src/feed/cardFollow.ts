// A card drawn whole in a post answers by its own handlers, which put it away once the answer is taken and bring it back
// when it is not. This follows one press of it to its end, whether or not the post or the page is still drawn by then.
import { isCancelButton, type Suggestion } from '@kestrel/agent-contract/core';
import type { FeedPost } from '@kestrel/navigation';
import { appStore, cardSubmission } from '../store.ts';
import { cardAnswered, cardEnded, refusedBack, type Told } from './feedActions.ts';
import { leaving } from './leaving.ts';

const following = new Set<string>();

export function followCard(post: FeedPost, told: Told, card: Suggestion): void {
  const pressed = cardSubmission(card.sessionId, 'suggestion', card.id);
  if (!pressed || following.has(card.id)) return;
  following.add(card.id);
  leaving.go([post]);
  const { optionId } = pressed;
  const button = card.buttons.find((b) => b.id === optionId);
  const cancelled = optionId === undefined || (!!button && isCancelButton(card, button));
  const look = () => {
    const now = cardSubmission(card.sessionId, 'suggestion', card.id);
    if (now && !now.sent) return;
    stop();
    following.delete(card.id);
    // The card is free again just before the reason is on the window's error line.
    if (!now && !appStore.get().putAway.has(card.id)) setTimeout(() => refusedBack(post));
    else if (cancelled) cardEnded(post);
    else cardAnswered(post, told, button?.label ?? 'Answered', { sessionId: card.sessionId, id: card.id });
  };
  const stop = appStore.subscribe(look);
  look();
}
