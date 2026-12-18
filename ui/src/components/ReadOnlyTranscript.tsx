// A transcript drawn read only (design/run-review, "Session access"): its text stays in the accessibility tree, can be
// read, found and selected, and what only reads (a fold's summary or disclosure, Copy) still works; every control that
// would act (a card's buttons, a message's actions, a field) is disabled and taken out of the tab order, and anything a
// click or key would still reach is stopped before it acts. Never `inert`, which hides the text from assistive tech and
// selection alike. The rows are virtualized, so what scrolls in is locked as it is drawn.
import { useLayoutEffect, useRef, type ReactNode } from 'react';

const ACTIONABLE = 'button, input, select, textarea, [role="button"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="option"], [contenteditable=""], [contenteditable="true"]';
const TEXT_FIELD = 'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="url"], input[type="email"], input[type="number"]';

/** A control that only changes what is shown or copies it: a fold's summary, a disclosure, Copy. Never a menu. */
export function isReadingControl(el: Element): boolean {
  if (el.matches('summary')) return true;
  if (el.hasAttribute('aria-haspopup')) return false;
  if (el.hasAttribute('aria-expanded')) return true;
  const label = (el.getAttribute('aria-label') ?? el.getAttribute('title') ?? el.textContent ?? '').trim();
  return /^copy\b/i.test(label);
}

/** Disable every acting control under `root`. Idempotent: it changes only what is not locked yet, so an observer may call it on its own writes. */
export function lockTranscriptActions(root: Element): void {
  for (const el of root.querySelectorAll(ACTIONABLE)) {
    if (isReadingControl(el)) continue;
    if (el.matches(TEXT_FIELD)) {
      // Read only rather than disabled, so a draft left in a field can still be read and selected.
      if (!el.hasAttribute('readonly')) el.setAttribute('readonly', '');
    } else if (el.matches('button, input, select') && !el.hasAttribute('disabled')) {
      el.setAttribute('disabled', '');
    }
    if (el.getAttribute('contenteditable') !== null && el.getAttribute('contenteditable') !== 'false') el.setAttribute('contenteditable', 'false');
    if (el.getAttribute('aria-disabled') !== 'true') el.setAttribute('aria-disabled', 'true');
    if (el.getAttribute('tabindex') !== '-1') el.setAttribute('tabindex', '-1');
  }
}

/** Whether an event at `target` would reach a control that acts (inside `root`). */
export function reachesAction(target: EventTarget | null, root: Element): boolean {
  const el = target && typeof (target as Element).closest === 'function' ? (target as Element).closest(ACTIONABLE) : null;
  return !!el && root.contains(el) && !isReadingControl(el);
}

const STOPPED = ['click', 'auxclick', 'dblclick', 'pointerdown', 'mousedown', 'change', 'input', 'paste', 'drop'] as const;

export function ReadOnlyTranscript({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    lockTranscriptActions(root);
    const observer = new MutationObserver(() => lockTranscriptActions(root));
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled', 'readonly', 'tabindex', 'aria-disabled', 'contenteditable'] });
    // Native listeners in the capture phase on this element run before React's own (delegated at its root, bubbling),
    // so a handler inside never sees what is stopped here.
    const stop = (event: Event) => {
      if (reachesAction(event.target, root)) { event.preventDefault(); event.stopPropagation(); }
    };
    const stopKey = (event: Event) => {
      const key = (event as globalThis.KeyboardEvent).key;
      if (key === 'Enter' || key === ' ') stop(event);
    };
    const stopSubmit = (event: Event) => { event.preventDefault(); event.stopPropagation(); };
    for (const type of STOPPED) root.addEventListener(type, stop, true);
    root.addEventListener('keydown', stopKey, true);
    root.addEventListener('submit', stopSubmit, true);
    return () => {
      observer.disconnect();
      for (const type of STOPPED) root.removeEventListener(type, stop, true);
      root.removeEventListener('keydown', stopKey, true);
      root.removeEventListener('submit', stopSubmit, true);
    };
  }, []);
  return <div ref={ref} className="read-only-transcript" role="region" aria-label={label}>{children}</div>;
}
