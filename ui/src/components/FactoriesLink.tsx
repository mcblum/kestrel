// The Factories row of the sidebar's top menu, and its button on the folded rail. What waits on the user is a yellow
// bubble, and the label takes the sweep a waiting session's title has: the same things Factory overview lists under
// "Waiting on you" (`waitingCount`). After it, in red, the failures the user has not acknowledged there.
import { Factory } from 'lucide-react';
import { unseenFailures } from '@kestrel/factories';
import { waitingCount } from '../factories/floorModel.ts';
import { openView, opener } from '../route.ts';
import { useApp } from '../store.ts';
import { waitsClass } from './useRowDot.ts';

const open = opener((newTab) => openView({ kind: 'factories' }, newTab));
const useFailureCount = () => useApp((s) => s.seen === null ? 0 : unseenFailures(s.workflows?.runs ?? [], s.seen).length);
const useWaitingCount = () => useApp((s) => waitingCount(s.factories?.arrivals ?? [], s.workflows?.runs ?? []));

/** "2 waiting on you, 1 failed"; '' when there is neither. */
const countsText = (waiting: number, failed: number): string => [waiting && `${waiting} waiting on you`, failed && `${failed} failed`].filter(Boolean).join(', ');

export function FactoriesLink({ active }: { active: boolean }) {
  const waiting = useWaitingCount();
  const failed = useFailureCount();
  const text = countsText(waiting, failed);
  return (
    <button type="button" className={`side-link${active ? ' active' : ''}`} title="Factories" aria-label={text ? `Factories, ${text}` : 'Factories'} {...open}>
      <Factory aria-hidden />
      <span className={`link-label${waitsClass(waiting > 0)}`}>Factories</span>
      {waiting > 0 && (
        <span className="pr-count pr-tone-amber" title={`${waiting} waiting on you`}>
          <span aria-hidden>{waiting}</span>
        </span>
      )}
      {failed > 0 && (
        <span className="pr-count pr-tone-red" title={`${failed} failed ${failed === 1 ? 'run' : 'runs'} to acknowledge`}>
          <span aria-hidden>{failed}</span>
        </span>
      )}
    </button>
  );
}

/** The rail has room for one dot: yellow while something waits on the user, else red for a failure. */
export function FactoriesRailButton({ active }: { active: boolean }) {
  const waiting = useWaitingCount();
  const failed = useFailureCount();
  const text = countsText(waiting, failed);
  return (
    <button type="button" className={`rail-button${active ? ' active' : ''}`} title={text ? `Factories · ${text}` : 'Factories'} aria-label={text ? `Factories, ${text}` : 'Factories'} {...open}>
      <Factory aria-hidden />
      {text && <span className={`status-dot rail-dot ${waiting > 0 ? 'amber' : 'red'}`} aria-hidden />}
    </button>
  );
}
