import type { MenuItem } from '@kestrel/agent-contract/core';
import { SplitButton } from './SplitButton.tsx';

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
  if (!menu) return <button type="button" className="secondary-button small" disabled={disabled} onClick={onClick}>{label}</button>;
  return <SplitButton className="listing-action-split" disabled={disabled} onClick={onClick} menu={menu}>{label}</SplitButton>;
}
