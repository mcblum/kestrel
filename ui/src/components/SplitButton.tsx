// A button with a menu attached: the main part does the usual thing at once, the attached part opens a menu of what
// else can be done there. The listings' action button (ListingActionButton) and Add file's New folder
// (artifacts/ArtifactsLibrary.tsx) and a feed post's Hide (feed/postMenu.tsx) are this one control.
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
    /** What the attached part is called: it shows only an icon. */
    label: string;
    disabled?: boolean;
    /** A chevron, unless the menu is one the app shows by another mark (… for what else an item can do). */
    icon?: ReactNode;
    /** Or read as the menu opens, where what applies can change without the button being drawn again. */
    items: MenuItem[] | (() => MenuItem[]);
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
          if (!wasOpen.current) openFrom(event.currentTarget, typeof menu.items === 'function' ? menu.items() : menu.items, menu.onPick);
          wasOpen.current = false;
        }}
      >
        {menu.icon ?? <ChevronDown aria-hidden />}
      </button>
    </div>
  );
}
