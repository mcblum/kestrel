// "The exact exchange" (docs/designs/bearings.md, section 8): a moment opens its session at `ref.at`, as a link to a
// review opens the reviewer's message (reviewLinks.ts `openReview`). A window's transcript is whole, so nothing more
// is needed. The return row and the guide line from `ref.from` are stage 4.
import type { BearingsMomentRow } from '@kestrel/server/bearings-status';
import { openSession } from '../route.ts';
import { messageFocus } from '../store.ts';

/** Open the moment's session, scrolled to the message it is in. */
export function openExchange(moment: Pick<BearingsMomentRow, 'sessionId' | 'ref'>, newTab = false): void {
  messageFocus.set(moment.sessionId, moment.ref.at);
  openSession(moment.sessionId, newTab);
}
