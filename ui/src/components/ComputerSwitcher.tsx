// The computer switcher at the top of Settings' list (worker-nodes.md section 18; design/computer-settings): which
// computer of the account the per-computer sections show. A menu, not a panel: it floats like every menu.
import { useRef } from 'react';
import { ChevronsUpDown, Laptop, Server } from 'lucide-react';
import type { MenuItem } from '@kestrel/agent-contract/core';
import { openFrom, menuOpenFrom } from './controls/anchor.ts';
import { computerDetail, pickSettingsComputer, type SettingsComputer, type SettingsComputers } from '../settingsComputer.ts';
import '../styles/computer-settings.css';

export function ComputerIcon({ computer }: { computer: Pick<SettingsComputer, 'kind'> }) {
  return computer.kind === 'node' ? <Server aria-hidden /> : <Laptop aria-hidden />;
}

/** `onPick`: in place of picking at once, for a page whose typed changes another computer would drop. */
export function ComputerSwitcher({ computers, onPick = pickSettingsComputer }: { computers: SettingsComputers; onPick?: (id: string) => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const { list, picked } = computers;
  if (!picked) return null;
  const open = () => {
    if (!button.current || menuOpenFrom(button.current)) return;
    const items: MenuItem[] = list.map((c) => ({ id: c.id, label: c.name, hint: computerDetail(c), checked: c.id === picked.id }));
    openFrom(button.current, items, (item) => { if (item.id !== picked.id) onPick(item.id); });
  };
  return (
    <button ref={button} type="button" className="computer-switcher" aria-haspopup="menu" aria-label={`Settings for ${picked.name}. Choose a computer`} onClick={open}>
      <span className="computer-switcher-icon"><ComputerIcon computer={picked} /></span>
      <span className="computer-switcher-text">
        <span className="computer-switcher-name" title={picked.name}>{picked.name}</span>
        <small>{computerDetail(picked)}</small>
      </span>
      <ChevronsUpDown aria-hidden className="computer-switcher-chevron" />
    </button>
  );
}
