// The small switch at a page's head for how one listing is drawn: Table or Grid of artifacts, Table or Tree of a
// collection's records. One icon per way, the chosen one pressed.
import type { LucideIcon } from 'lucide-react';
import '../styles/view-switch.css';

export interface ViewChoice<T extends string> {
  value: T;
  label: string;
  Icon: LucideIcon;
}

export function ViewSwitch<T extends string>({ choices, value, onChange }: { choices: readonly ViewChoice<T>[]; value: T; onChange: (value: T) => void }) {
  return (
    <div className="view-switch" role="group" aria-label="View">
      {choices.map(({ value: each, label, Icon }) => (
        <button key={each} type="button" className="icon-button" aria-pressed={value === each} aria-label={label} title={label} onClick={() => onChange(each)}>
          <Icon aria-hidden />
        </button>
      ))}
    </div>
  );
}
