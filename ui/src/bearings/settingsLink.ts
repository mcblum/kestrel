// Opening Settings → Bearings at one of its parts (the page's Read earlier sessions). The part is asked for here and
// taken once by the part when it is drawn, which scrolls itself into view. View state of this window, unsaved.
import { openView } from '../route.ts';

export type BearingsSettingsPart = 'earlier';

let asked: BearingsSettingsPart | null = null;

/** Open Settings → Bearings, at `part` when given. */
export function openBearingsSettings(part?: BearingsSettingsPart, newTab = false): void {
  asked = part ?? null;
  openView({ kind: 'settings', section: 'bearings' }, newTab);
}

/** Whether `part` was asked for; asking is forgotten once taken. */
export function takeAskedPart(part: BearingsSettingsPart): boolean {
  if (asked !== part) return false;
  asked = null;
  return true;
}
