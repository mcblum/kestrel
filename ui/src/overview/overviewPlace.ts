// Where the user is on the Overview dashboard, so opening a session or a section's whole list and coming back finds it as
// it was: each preview's page, how far it is scrolled, the day or project picked in the activity, and the heading that
// was opened (it gets the focus back). Kept for the window, like every scroll position, and by account.
import type { OverviewPreview, OverviewSection } from '@kestrel/navigation';
import { accountStorageKey } from '../account-storage.ts';

export interface ActivityPick {
  kind: 'day' | 'project';
  key: string;
}

export interface OverviewPlace {
  pages: Partial<Record<OverviewPreview, number>>;
  scroll: number;
  picked: ActivityPick | null;
  opened: OverviewSection | null;
}

const START: OverviewPlace = { pages: {}, scroll: 0, picked: null, opened: null };
const storageKey = () => accountStorageKey('overview-place');

export function overviewPlace(): OverviewPlace {
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(storageKey()) ?? 'null');
    return typeof kept === 'object' && kept !== null ? { ...START, ...kept } : START;
  } catch {
    return START;
  }
}

export function keepOverviewPlace(change: Partial<OverviewPlace>): void {
  try {
    sessionStorage.setItem(storageKey(), JSON.stringify({ ...overviewPlace(), ...change }));
  } catch { /* Storage refused: the dashboard opens at its start. */ }
}
