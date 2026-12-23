// The confirmation dialog Kestrel draws for a decision that needs more than a click: an emblem, an
// eyebrow and a title, a body, and Cancel beside the dialog's own actions. Drawn like the pull
// request merge confirmation (MergeConfirmation.tsx); used by Remove worktree and the New session
// box's "Where should this session start?".
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { createPortal } from 'react-dom';

export interface DialogShellProps {
  icon: ReactNode;
  eyebrow: string;
  title: string;
  busy: boolean;
  danger?: boolean;
  className?: string;
  closeLabel?: string;
  focusClose?: boolean;
  onShown?: (() => void) | undefined;
  dismissOnBackdrop?: boolean;
  onClose: () => void;
  children: ReactNode;
  actions?: ReactNode;
}

export function DialogShell({ icon, eyebrow, title, busy, danger, className, dismissOnBackdrop, focusClose, onShown, closeLabel = 'Cancel', onClose, children, actions }: DialogShellProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  // The control that opened the dialog gets the focus back when it goes, however it goes (Escape, Cancel, an action):
  // a dialog taken off the page while open does not hand focus back by itself.
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    opener.current = document.activeElement as HTMLElement | null;
    return () => {
      const back = opener.current;
      if (back?.isConnected && typeof back.focus === 'function') back.focus();
    };
  }, []);
  useEffect(() => {
    dialog.current?.showModal();
    // An action marked data-autofocus takes the focus, so Enter does it; else the dialog's own choice.
    dialog.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    onShown?.();
  }, [onShown]);
  return createPortal(
    <dialog ref={dialog} closedby={dismissOnBackdrop && !busy ? 'any' : undefined} className={`kestrel pr-merge-dialog${danger ? ' worktree-danger' : ''}${className ? ` ${className}` : ''}`} aria-labelledby={titleId} onClick={(e) => e.stopPropagation()} onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}>
      <header className="pr-merge-header">
        <span className="pr-merge-emblem">{icon}</span>
        <div>
          <span className="pr-merge-eyebrow">{eyebrow}</span>
          <h2 id={titleId}>{title}</h2>
        </div>
        <button type="button" className="pr-merge-close" aria-label="Close dialog" disabled={busy} onClick={onClose}><X size={18} /></button>
      </header>
      <div className="pr-merge-body">{children}</div>
      {actions !== undefined && <footer className="pr-merge-actions">
        <button type="button" className="pr-merge-cancel" data-autofocus={focusClose || undefined} disabled={busy} onClick={onClose}>{closeLabel}</button>
        {actions}
      </footer>}
    </dialog>,
    document.body,
  );
}
