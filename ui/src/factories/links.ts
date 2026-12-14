// A link on the Factories pages: a real address (copied, opened in a new tab) that opens its page the app's way, here or
// in a new tab, as every other navigation does (route.ts `opener`).
import type { MouseEvent } from 'react';
import { opener, pathFor, type View } from '../route.ts';

export function linkTo(open: (newTab: boolean) => void, view: View) {
  const handlers = opener(open);
  return {
    ...handlers,
    href: pathFor(view),
    onClick: (event: MouseEvent) => {
      event.preventDefault();
      handlers.onClick(event);
    },
  };
}
