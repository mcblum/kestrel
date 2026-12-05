import type { ReactNode } from 'react';
import { Monitor } from 'lucide-react';
import '../styles/machines.css';

export function RowMachine({ machine, held = false, children, status }: { machine: string; held?: boolean; children?: ReactNode; status?: string }) {
  const label = `${held ? 'Held' : 'Runs'} on ${machine}`;
  return <span className="row-machine" role="img" aria-label={status ? status + " · " + label : label} title={status ? status + " · " + label : label}>{children ?? <Monitor aria-hidden />}</span>;
}
