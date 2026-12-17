// Centre an element inside one scroll area and nothing else. `scrollIntoView` also scrolls every box above the
// area (even an `overflow: hidden` one), which once pushed a whole session up and left a blank window below it.

interface Box { top: number; height: number }
export interface Scroller { scrollTop: number; getBoundingClientRect(): Box }
export interface Target { getBoundingClientRect(): Box }

/**
 * Scroll `scroller` alone so `el`'s middle sits at the middle of the part of it that can be seen: above `cover`
 * (the message box and its cards, laid over the bottom of the transcript) when there is one.
 */
export function centreWithin(scroller: Scroller, el: Target, cover?: Target | null): void {
  const area = scroller.getBoundingClientRect();
  const box = el.getBoundingClientRect();
  const bottom = Math.min(area.top + area.height, cover ? cover.getBoundingClientRect().top : Infinity);
  const middle = (area.top + Math.max(area.top, bottom)) / 2;
  scroller.scrollTop += box.top + box.height / 2 - middle;
}

/** What is laid over the bottom of a transcript: its session's message box and the cards above it. */
export function coverOf(scroller: Element): Element | null {
  return scroller.closest('.conversation')?.querySelector(':scope > .composer-dock') ?? null;
}

/** Frames for the list to draw and measure the rows around a jump before what was jumped to is centred. */
export const SETTLE_FRAMES = 3;
/** Frames to wait, at most, for the element jumped to to be drawn: the list measures the rows on the way. */
export const DRAW_WAIT_FRAMES = 30;

/** Runs `fn` after `frames` animation frames. */
export function afterFrames(frames: number, fn: () => void): void {
  requestAnimationFrame(() => (frames <= 1 ? fn() : afterFrames(frames - 1, fn)));
}

/** Centre `selector`'s element above the cover once it is drawn, trying each frame for `frames` more. */
export function centreWhenDrawn(scroller: HTMLElement | null, selector: string, frames: number, done: (centred: boolean) => void): void {
  const el = scroller?.querySelector(selector);
  if (el && scroller) {
    centreWithin(scroller, el, coverOf(scroller));
    return done(true);
  }
  if (frames > 0) return afterFrames(1, () => centreWhenDrawn(scroller, selector, frames - 1, done));
  done(false);
}

/**
 * A jump in a virtualized transcript: the list brings row `index` near (it knows nothing of the message box laid over
 * the transcript), then, once drawn, `selector`'s element is centred in the part that shows. Resolves whether it was.
 */
export function jumpToRow(scroller: () => HTMLElement | null, bringNear: (index: number) => void, index: number, selector: string): Promise<boolean> {
  return new Promise((resolve) => afterFrames(1, () => {
    bringNear(index);
    afterFrames(SETTLE_FRAMES, () => centreWhenDrawn(scroller(), selector, DRAW_WAIT_FRAMES, resolve));
  }));
}

/** The selector of a transcript row by its index in the list. */
export const rowSelector = (index: number): string => `.message-row[data-index="${index}"]`;
