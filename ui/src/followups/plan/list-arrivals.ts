// The changes of each run's list that the list held by this window lacks still: asked and not answered, or answered
// before the list with them arrived. Kept apart from the run's page, so what waits for them goes on once it is left.
import { appStore } from '../../store.ts';
import { refreshFollowups } from '../actions.ts';
import { hasArrived, type PendingChange } from './run-pending.ts';

/** A change undone before the list with it came never shows there by itself: after this long the list is read from the server and taken as it is. */
const ARRIVAL_MS = 10_000;

const underWay = new Map<string, ReadonlySet<Promise<void>>>();

/** Once the list held here has an answered change, or the run is no longer held here. */
function arrived(id: string, change: PendingChange): Promise<void> {
  const isInList = (): boolean => {
    const row = appStore.get().followups?.rows.find((r) => r.id === id);
    return !row?.plan || hasArrived(change, row);
  };
  return new Promise((done) => {
    if (isInList()) return done();
    const end = (): void => { stop(); clearTimeout(limit); done(); };
    const stop = appStore.subscribe(() => { if (isInList()) end(); });
    // One that cannot be read leaves it to the server to refuse what was pressed, with its reason.
    const limit = setTimeout(() => void refreshFollowups().catch(() => undefined).then(end), ARRIVAL_MS);
  });
}

/** Follows a change until the list has it. `answered`: what it came to, null when nothing was taken. */
export function trackChange(id: string, answered: Promise<PendingChange | null>): void {
  const change = answered.then((left) => (left ? arrived(id, left) : undefined), () => undefined);
  underWay.set(id, new Set([...(underWay.get(id) ?? []), change]));
  void change.then(() => {
    const left = new Set([...(underWay.get(id) ?? [])].filter((c) => c !== change));
    if (left.size) underWay.set(id, left);
    else underWay.delete(id);
  });
}

/** Once the list held here has every change on its way, those made meanwhile too. */
export async function listArrived(id: string): Promise<void> {
  for (let all = underWay.get(id); all; all = underWay.get(id)) await Promise.all(all);
}
