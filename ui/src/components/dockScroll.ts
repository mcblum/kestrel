// One scroll above the message box (app.css, `.composer-above`): the cards there never scroll on their own. The box they
// share scrolls, and each card's header (its stoplights and title) and footer stay in view while its content passes under
// them (interaction-cards.css). This adds what a stylesheet cannot know: whether the box scrolls at all, and what a short
// box has room to keep in view.

/** What a card keeps in view as it scrolls: its whole header or only the band with the stoplights, and its footer. */
export interface DockPins { header: 'whole' | 'band'; footer: boolean }

/** The kept parts take at most half of the room, so the card's own content always has the other half. */
export function dockPins(m: { room: number; band: number; header: number; footer: number }): DockPins {
  const most = m.room / 2;
  if (m.header + m.footer <= most) return { header: 'whole', footer: true };
  if (m.band + m.footer <= most) return { header: 'band', footer: true };
  return { header: m.header <= most ? 'whole' : 'band', footer: false };
}

const heightOf = (el: HTMLElement | null) => el?.offsetHeight ?? 0;

/**
 * The ref of `.composer-above`. `data-scrolls` is set while there is more than it shows: only then does the box itself
 * take the pointer, so its scroll bar can be dragged, and a click beside the cards otherwise reaches the transcript.
 */
export function watchDock(above: HTMLElement | null): (() => void) | undefined {
  if (!above) return undefined;
  const measure = () => {
    above.toggleAttribute('data-scrolls', above.scrollHeight > above.clientHeight + 1);
    for (const content of above.querySelectorAll<HTMLElement>('.interaction-card:not(.interaction-card-minimized) > .interaction-card-content')) {
      const header = content.querySelector<HTMLElement>(':scope > .interaction-card-header');
      // Its parts, not its own box: with only the band kept, the header draws none (`display: contents`).
      const parts = [...header?.children ?? []] as HTMLElement[];
      const whole = parts.reduce((sum, part) => sum + part.offsetHeight, 0);
      const footer = heightOf(content.querySelector<HTMLElement>(':scope > .interaction-card-footer'));
      const pins = dockPins({
        room: above.clientHeight,
        band: heightOf(header?.querySelector<HTMLElement>(':scope > .interaction-card-controls') ?? null),
        header: whole,
        footer,
      });
      content.style.setProperty('--dock-header', `${whole}px`);
      content.style.setProperty('--dock-foot', `${footer}px`);
      content.dataset.dockHeader = pins.header;
      content.dataset.dockFooter = pins.footer ? 'kept' : 'scrolls';
    }
  };
  // Outside the observer's own delivery, so what it changes is never a second resize of the same pass.
  let frame = 0;
  const later = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(measure);
  };
  const sizes = new ResizeObserver(later);
  const watch = () => {
    sizes.disconnect();
    sizes.observe(above);
    for (const child of above.children) sizes.observe(child);
    later();
  };
  const children = new MutationObserver(watch);
  children.observe(above, { childList: true });
  watch();
  return () => {
    cancelAnimationFrame(frame);
    sizes.disconnect();
    children.disconnect();
  };
}

/** Shows a docked card from its top again, once what it shows is replaced (another finding), when its top was scrolled past. */
export function showCardTop(card: HTMLElement): void {
  const above = card.closest<HTMLElement>('.composer-above');
  if (!above) return;
  const past = above.getBoundingClientRect().top - card.getBoundingClientRect().top;
  if (past > 0) above.scrollTop -= past;
}
