// The Factories row of the sidebar's top menu and its button on the folded rail, with a red bubble counting the failed
// runs not looked at yet (Matt, 2026-12-17: "Can the Factories sidebar item also show a number in red if there are
// failures?"). Which runs is one rule, `unseenFailures` (shared/run-failures.ts), over the store's runs and the
// account's seen record; opening any Factories page marks them looked at (`useMarkFailuresSeen`), on every device.
import { useEffect, useMemo } from 'react';
import { Factory } from 'lucide-react';
import { unseenFailures } from '@kestrel/server/run-failures';
import { openView, opener } from '../route.ts';
import { act, call, useApp } from '../store.ts';

/** The ids of the failed runs not looked at yet, in a stable string so a push that changes nothing re-renders nothing. */
const useUnseenKey = (): string => useApp((s) => unseenFailures(s.workflows?.runs ?? [], s.seen).map((r) => r.id).join(','));
const idsOf = (key: string): string[] => (key ? key.split(',') : []);

export function FactoriesLink({ active }: { active: boolean }) {
  const failed = idsOf(useUnseenKey()).length;
  return (
    <button type="button" className={`side-link${active ? ' active' : ''}`} title="Factories" aria-label={failed ? `Factories, ${failed} failed` : 'Factories'} {...opener((newTab) => openView({ kind: 'factories' }, newTab))}>
      <Factory aria-hidden />
      <span className="link-label">Factories</span>
      {failed > 0 && (
        <span className="pr-count pr-tone-red" title={`${failed} failed ${failed === 1 ? 'run' : 'runs'} since you last looked`}>
          <span aria-hidden>{failed}</span>
        </span>
      )}
    </button>
  );
}

export function FactoriesRailButton({ active }: { active: boolean }) {
  const failed = idsOf(useUnseenKey()).length;
  return (
    <button type="button" className={`rail-button${active ? ' active' : ''}`} title={failed ? `Factories · ${failed} failed` : 'Factories'} aria-label={failed ? `Factories, ${failed} failed` : 'Factories'} {...opener((newTab) => openView({ kind: 'factories' }, newTab))}>
      <Factory aria-hidden />
      {failed > 0 && <span className="status-dot rail-dot red" aria-hidden />}
    </button>
  );
}

/** While a Factories page is open: every failed run not looked at yet is marked looked at. */
export function useMarkFailuresSeen(): void {
  const key = useUnseenKey();
  const ids = useMemo(() => idsOf(key), [key]);
  useEffect(() => {
    if (ids.length === 0) return;
    void act(() => call('/api/seen', { method: 'POST', body: JSON.stringify({ runs: ids.slice(0, 200) }) }));
  }, [ids]);
}
