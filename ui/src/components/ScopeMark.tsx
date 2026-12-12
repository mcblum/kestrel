// Whose a group of settings is (worker-nodes.md section 18; design/computer-settings): the computer's name and icon for
// settings of the computer picked, or a globe and "All computers" for the account's. Quiet grey, at a heading's end.
import type { ReactNode } from 'react';
import { Globe } from 'lucide-react';
import { ComputerIcon } from './ComputerSwitcher.tsx';
import type { SettingsComputer } from '../settingsComputer.ts';

export const ALL_COMPUTERS = 'All computers';

/** `computer` null: the account's. */
export function ScopeMark({ computer }: { computer: Pick<SettingsComputer, 'name' | 'kind'> | null }) {
  return computer
    ? <span className="scope-mark" title={computer.name}><ComputerIcon computer={computer} />{computer.name}</span>
    : <span className="scope-mark"><Globe aria-hidden />{ALL_COMPUTERS}</span>;
}

/** A section's heading with its scope at the right. */
export function ScopeHeading({ title, computer, children }: { title: string; computer: Pick<SettingsComputer, 'name' | 'kind'> | null; children?: ReactNode }) {
  return (
    <div className="scope-heading">
      <h2>{title}</h2>
      {children}
      <ScopeMark computer={computer} />
    </div>
  );
}
