// How tall a card docked above the message box may be, so it never runs past what the dock can show (app.css,
// `.composer-dock`): the dock is never taller than the conversation less its transcript reserve, and everything above
// the message box shares one box that scrolls. A card taller than its share would scroll its own stoplights and its
// actions out of sight, so it is held to its share and its body scrolls instead (design-review.css).
import { useLayoutEffect, type RefObject } from 'react';

/** The custom property the room is written to, in pixels. */
export const DOCKED_CARD_ROOM = '--docked-card-room';

/** The room a card has in the dock: the dock's most, less everything else in it (the message box, the other cards). */
export function dockedCardRoom(m: { most: number; dock: number; aboveClient: number; aboveScroll: number; card: number }): number {
  const others = m.aboveScroll - m.card + (m.dock - m.aboveClient);
  return Math.max(0, Math.floor(m.most - others));
}

/**
 * Keeps `DOCKED_CARD_ROOM` on the card while it is docked above a message box; nothing elsewhere (the conversation).
 * `shape`: changes whenever the element `card` points at may be another one (a card drawn in another layout).
 */
export function useDockedCardRoom(card: RefObject<HTMLElement | null>, shape?: unknown): void {
  useLayoutEffect(() => {
    const element = card.current;
    const dock = element?.closest<HTMLElement>('.composer-dock');
    const above = element?.closest<HTMLElement>('.composer-above');
    const conversation = dock?.closest<HTMLElement>('.conversation') ?? dock?.parentElement;
    if (!element || !dock || !above || !conversation) return;
    // The reserve is the stylesheet's (`--transcript-reserve`, which may be a percentage of the conversation): measured
    // from an empty box of that height, never a copy of the rule.
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    Object.assign(probe.style, { position: 'absolute', top: '0', left: '0', width: '0', height: 'var(--transcript-reserve, 0px)', visibility: 'hidden', pointerEvents: 'none' });
    conversation.appendChild(probe);
    const measure = () => {
      const style = getComputedStyle(element);
      const card = element.getBoundingClientRect().height + parseFloat(style.marginTop) + parseFloat(style.marginBottom);
      const room = dockedCardRoom({
        most: conversation.getBoundingClientRect().height - probe.getBoundingClientRect().height,
        dock: dock.getBoundingClientRect().height,
        aboveClient: above.clientHeight,
        aboveScroll: above.scrollHeight,
        card,
      }) - parseFloat(style.marginTop) - parseFloat(style.marginBottom);
      element.style.setProperty(DOCKED_CARD_ROOM, `${Math.max(0, room)}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(conversation);
    observer.observe(dock);
    for (const child of above.children) observer.observe(child);
    return () => {
      observer.disconnect();
      probe.remove();
      element.style.removeProperty(DOCKED_CARD_ROOM);
    };
  }, [card, shape]);
}
