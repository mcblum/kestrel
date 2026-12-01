import { useEffect, useId, useRef, useState } from 'react';
import { Check, CircleUserRound } from 'lucide-react';
import { connectActions, useConnect } from '../connectStore.ts';
import { useApp } from '../store.ts';

export function SidebarAccount({ rail = false }: { rail?: boolean }) {
  const view = useConnect();
  const reconnecting = useApp((state) => state.connection === 'offline');
  const accounts = view?.accounts ?? [];
  const active = accounts.find((account) => account.active);
  const label = active?.nickname ?? active?.email ?? (accounts.length ? 'Choose account' : reconnecting ? 'Reconnecting…' : 'Sign in');
  const connectOff = active && view?.enabled === false;
  const attention = accounts.some((account) => !account.active && !account.expired && account.needsAttention);
  const attentionStatus = attention ? '. Another account needs attention' : '';
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const pending = view?.accountSignIn;
  const busy = Boolean(view?.accountSwitching);
  const dismiss = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const act = async (action: () => Promise<unknown>) => {
    setError(null);
    dismiss();
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The account change failed. Try again.');
    }
  };

  useEffect(() => {
    if (reconnecting && open) dismiss();
  }, [reconnecting, open]);

  useEffect(() => {
    if (!open) return;
    const buttons = menu.current?.querySelectorAll<HTMLButtonElement>('button');
    (menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? buttons?.[0])?.focus();
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  return (
    <div className={`sidebar-account${rail ? ' sidebar-account-rail' : ''}`} ref={root}>
      <button
        ref={trigger}
        type="button"
        className={rail ? 'rail-button' : 'sidebar-account-trigger'}
        aria-label={`${active?.nickname ? `${label}, ${active.email}` : label}${connectOff ? '. Connect off' : ''}${attentionStatus}`}
        aria-haspopup={accounts.length || pending ? 'menu' : undefined}
        aria-expanded={accounts.length || pending ? open : undefined}
        aria-controls={open ? menuId : undefined}
        aria-disabled={busy || reconnecting || !view || Boolean(view.unavailable)}
        title={view?.unavailable ?? (reconnecting ? 'Reconnecting…' : active?.email ?? label)}
        onClick={() => {
          if (busy || reconnecting || !view || view.unavailable) return;
          if (!accounts.length && !pending) void act(() => connectActions.signInFromSidebar());
          else setOpen(!open);
        }}
      >
        <CircleUserRound aria-hidden />
        {!rail && <span className="sidebar-account-label">
          <span>{label}{connectOff ? ' · Connect off' : ''}</span>
          {active?.nickname && <small>{active.email}</small>}
        </span>}
        {attention && <i className="account-attention-dot" aria-hidden />}
      </button>
      <span className="account-announcement" role="status">
        {`${reconnecting ? 'Reconnecting…' : busy ? 'Switching account…' : active ? `Active account ${active.email}` : 'Signed out'}${busy ? '' : attentionStatus}`}
      </span>
      {(error || view?.accountError || pending || open) && (
        <div className="sidebar-account-popover">
          {(error || view?.accountError) && <div className="sidebar-account-note" role="alert">{error ?? view?.accountError}</div>}
          {pending && <div className="sidebar-account-note" role="status">
            Finish signing in in your browser.
            <a href={pending.url} target="_blank" rel="noreferrer">Open the sign-in page</a>
            <button type="button" disabled={busy || reconnecting} onClick={() => void act(connectActions.cancelSignIn)}>Cancel</button>
          </div>}
          {open && !pending && (
            <div id={menuId} ref={menu} role="menu" aria-label="Accounts" onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                dismiss();
                return;
              }
              if (event.key === 'Tab') {
                setOpen(false);
                return;
              }
              const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
              const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
              const target = event.key === 'ArrowDown' ? (index + 1) % buttons.length
                : event.key === 'ArrowUp' ? (index - 1 + buttons.length) % buttons.length
                : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : null;
              if (target !== null) {
                event.preventDefault();
                buttons[target]?.focus();
              }
            }}>
              {accounts.map((account) => (
                <div key={account.id} role="presentation" className="sidebar-account-row">
                  <button type="button" role="menuitemradio" aria-checked={account.active} tabIndex={-1} onClick={() => void act(() => account.expired ? connectActions.signInFromSidebar(account.email) : connectActions.selectAccount(account.id))}>
                    <span>
                      {account.nickname ?? account.email}
                      {account.nickname && <small>{account.email}</small>}
                      {account.expired && <small>Sign in again</small>}
                      {account.active && connectOff && <small>Connect off</small>}
                      {account.needsAttention && <small>Needs attention</small>}
                    </span>
                    {account.active && <Check aria-hidden />}
                    {account.needsAttention && <i className="account-attention-dot" aria-hidden />}
                  </button>
                  {!account.active && <button type="button" role="menuitem" tabIndex={-1} aria-label={`Remove ${account.email} from this computer`} title={`Remove ${account.email} from this computer`} onClick={() => {
                    if (window.confirm(`Remove ${account.email} from the saved accounts on this computer?`)) void act(() => connectActions.removeAccount(account.id));
                  }}>Remove</button>}
                </div>
              ))}
              <hr role="separator" />
              <button type="button" role="menuitem" tabIndex={-1} onClick={() => void act(() => connectActions.signInFromSidebar())}>
                Add account…
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
