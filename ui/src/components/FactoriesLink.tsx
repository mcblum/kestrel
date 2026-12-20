// Both sidebar modes count failures until the user acknowledges them on Factory overview.
import { Factory } from 'lucide-react';
import { unseenFailures } from '@kestrel/server/run-failures';
import { openView, opener } from '../route.ts';
import { useApp } from '../store.ts';

const useFailureCount = () => useApp((s) => s.seen === null ? 0 : unseenFailures(s.workflows?.runs ?? [], s.seen).length);

export function FactoriesLink({ active }: { active: boolean }) {
  const failed = useFailureCount();
  return (
    <button type="button" className={`side-link${active ? ' active' : ''}`} title="Factories" aria-label={failed ? `Factories, ${failed} failed` : 'Factories'} {...opener((newTab) => openView({ kind: 'factories' }, newTab))}>
      <Factory aria-hidden />
      <span className="link-label">Factories</span>
      {failed > 0 && (
        <span className="pr-count pr-tone-red" title={`${failed} failed ${failed === 1 ? 'run' : 'runs'} to acknowledge`}>
          <span aria-hidden>{failed}</span>
        </span>
      )}
    </button>
  );
}

export function FactoriesRailButton({ active }: { active: boolean }) {
  const failed = useFailureCount();
  return (
    <button type="button" className={`rail-button${active ? ' active' : ''}`} title={failed ? `Factories · ${failed} failed` : 'Factories'} aria-label={failed ? `Factories, ${failed} failed` : 'Factories'} {...opener((newTab) => openView({ kind: 'factories' }, newTab))}>
      <Factory aria-hidden />
      {failed > 0 && <span className="status-dot rail-dot red" aria-hidden />}
    </button>
  );
}
