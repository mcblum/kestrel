// A button with a menu attached: the main part does the usual thing at once, the attached part opens a menu of what
// else can be done there. The listings' action button (ListingActionButton) and Add file's New folder
// (artifacts/ArtifactsLibrary.tsx) are this one control.
import { useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import type { MenuItem } from '@kestrel/agent-contract/core';
import { menuOpenFrom, openFrom } from './controls/anchor.ts';
import '../styles/split-button.css';

interface SplitButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** The main part's words, with its icon. */
  children: ReactNode;
  variant?: 'primary' | 'secondary';
  menu: {
    /** What the attached part is called: it shows only a chevron. */
    label: string;
    disabled?: boolean;
    items: MenuItem[];
    onPick: (item: MenuItem) => void;
  };
}

export function SplitButton({ children, variant = 'secondary', menu, className, ...main }: SplitButtonProps) {
  // The menu closes on any press outside it, this button's own too, so the click that follows must not open it again.
  const wasOpen = useRef(false);
  const look = `${variant}-button small`;
  return (
    <div className={className ? `split-button ${className}` : 'split-button'} role="group" aria-label={menu.label}>
      <button type="button" className={look} {...main}>{children}</button>
      <button
        type="button"
        className={look}
        aria-label={menu.label}
        title={menu.label}
        aria-haspopup="menu"
        disabled={menu.disabled}
        onPointerDown={(event) => { wasOpen.current = menuOpenFrom(event.currentTarget); }}
        onClick={(event) => {
          if (!wasOpen.current) openFrom(event.currentTarget, menu.items, menu.onPick);
          wasOpen.current = false;
        }}
      >
        <ChevronDown aria-hidden />
      </button>
    </div>
  );
}
