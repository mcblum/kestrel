// What the factory level's left list remembers, per account (remembered.ts's keys): the page the person was last on at
// the top level (Overview or All runs), which "All factories" returns to, and how far each level's list was scrolled.
// The top-level page starts from the tab the old Factories page remembered, carried over once and then forgotten.
import { accountStorageKey } from '../account-storage.ts';

export type TopPage = 'overview' | 'all';

const PREFIX = 'kestrel.factories.';
const TOP_KEY = 'home';
/** The old page's remembered tab (`section`, and before the rename `tab`): its runs tab is now All runs. */
const OLD_KEYS: readonly { key: string; runs: string }[] = [{ key: 'section', runs: 'Runs' }, { key: 'tab', runs: 'Workflows' }];

const storage = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};
const keyOf = (key: string) => accountStorageKey(PREFIX + key);
const isTopPage = (v: string | null): v is TopPage => v === 'overview' || v === 'all';

/** The top-level page to return to: the one last shown, else the old page's tab, carried over once. */
export function lastTopPage(): TopPage {
  const store = storage();
  if (!store) return 'overview';
  const saved = store.getItem(keyOf(TOP_KEY));
  if (isTopPage(saved)) return saved;
  const old = OLD_KEYS.find(({ key }) => store.getItem(keyOf(key)) !== null);
  const carried: TopPage = old && store.getItem(keyOf(old.key)) === old.runs ? 'all' : 'overview';
  rememberTopPage(carried);
  return carried;
}

/** Remember the top-level page shown, and forget the old page's tab so it is carried over only once. */
export function rememberTopPage(page: TopPage): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(keyOf(TOP_KEY), page);
    for (const { key } of OLD_KEYS) store.removeItem(keyOf(key));
  } catch { /* Not remembered; the list goes back to Overview. */ }
}

/** Which list a level draws: the top level's, or one factory's. */
export const levelOf = (factory: string | null): string => (factory ? `x.${factory}` : 'top');
const scrollKey = (level: string) => keyOf(`list.scroll.${level}`);

export function savedScroll(level: string): number {
  const n = Number(storage()?.getItem(scrollKey(level)) ?? 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function saveScroll(level: string, top: number): void {
  try {
    storage()?.setItem(scrollKey(level), String(Math.max(0, Math.round(top))));
  } catch { /* Not remembered; the list opens at its top. */ }
}
