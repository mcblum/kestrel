import { ChevronDown } from 'lucide-react';
import type { MenuItem } from '@kestrel/agent-contract/shared/menu';
import { openFrom } from './controls/anchor.ts';

interface Props {
  label: string;
  disabled: boolean;
  onClick: () => void;
  menu?: {
    label: string;
    disabled: boolean;
    items: MenuItem[];
    onPick: (item: MenuItem) => void;
  };
}

export function ListingActionButton({ label, disabled, onClick, menu }: Props) {
  const primary = <button type="button" className="secondary-button small" disabled={disabled} onClick={onClick}>{label}</button>;
  if (!menu) return primary;
  return <div className="listing-action-split" role="group" aria-label={menu.label}>
    {primary}
    <button type="button" className="secondary-button small" aria-label={menu.label} aria-haspopup="menu" disabled={menu.disabled}
      onClick={event => openFrom(event.currentTarget, menu.items, menu.onPick)}><ChevronDown aria-hidden /></button>
  </div>;
}
