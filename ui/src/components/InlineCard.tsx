// The inline shell of a card in the conversation (design/transcript-cards): a paper surface on the reading
// column, the type and status on one line above the subject, the content at its natural height, and the
// card's commands in a footer, the owner's cancel first and the affirmative last. No stoplights: what the
// window shell's red × did is a labelled action here, and its yellow − is the fold, remembered per session
// and message. A docked or floating copy of the same card keeps the window shell (InteractionCard.tsx).
import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { useCardMinimized } from '../cardMinimized.ts';
import { CardSourceLink, type InteractionCardProps } from './InteractionCard.tsx';
import '../styles/interaction-cards.css';
import '../styles/transcript-cards.css';

interface Host {
  inline: boolean;
  page?: boolean;
  /** Where in which conversation the card is drawn (`<session>:<message or row>`): its fold is remembered by it. */
  scope?: string;
}

export const CardHost = createContext<Host>({ inline: false });

const pageHost: Host = { inline: false, page: true };

export function PageCards({ children }: { children: ReactNode }) {
  return <CardHost.Provider value={pageHost}>{children}</CardHost.Provider>;
}

/** Draw the cards under it in the transcript's inline shell, remembering their folds under `scope`. */
export function TranscriptCards({ scope, children }: { scope: string; children: ReactNode }) {
  const host = useRef<Host>({ inline: true, scope });
  if (host.current.scope !== scope) host.current = { inline: true, scope };
  return <CardHost.Provider value={host.current}>{children}</CardHost.Provider>;
}

/** Whether the cards here are drawn in the transcript's inline shell. */
export function useInlineCards(): boolean {
  return useContext(CardHost).inline;
}

/** One fold, remembered by the conversation and message it is drawn in, or kept only while drawn outside one. */
export function useTranscriptFold(key: string, initial: boolean): readonly [boolean, (folded: boolean) => void] {
  const { scope } = useContext(CardHost);
  const [saved, save] = useCardMinimized(`transcript-card:${scope ?? 'none'}:${key}`, initial);
  const [local, setLocal] = useState(initial);
  return scope ? [saved, save] : [local, setLocal];
}

/** The scope whose card had focus when it was replaced, so its result can take the focus in the same place. */
let focusHandoff: string | null = null;

/**
 * Keep focus where an action becomes a result: the pending card that had focus hands it to the card drawn
 * in its place (same session and message).
 */
function useFocusHandoff(scope: string | undefined, root: React.RefObject<HTMLElement | null>) {
  const hadFocus = useRef(false);
  useLayoutEffect(() => {
    const node = root.current;
    if (!scope || !node) return;
    if (focusHandoff === scope && (!document.activeElement || document.activeElement === document.body)) {
      focusHandoff = null;
      node.focus({ preventScroll: true });
    }
    const into = () => { hadFocus.current = true; };
    const out = (e: FocusEvent) => { if (!node.contains(e.relatedTarget as Node | null)) hadFocus.current = node.contains(document.activeElement); };
    node.addEventListener('focusin', into);
    node.addEventListener('focusout', out);
    return () => {
      node.removeEventListener('focusin', into);
      node.removeEventListener('focusout', out);
      if (hadFocus.current || node.contains(document.activeElement)) focusHandoff = scope;
    };
  }, [scope, root]);
}

/** A result's root: it takes the focus its pending card had when it was replaced. */
export function useResultFocus() {
  const { scope } = useContext(CardHost);
  const root = useRef<HTMLDivElement>(null);
  useFocusHandoff(scope, root);
  return root;
}

/** The type (with its icon) and status above a card's subject, on one baseline. */
export function CardCaption({ type, status, action }: { type?: ReactNode; status?: InteractionCardProps['status']; action?: ReactNode }) {
  if (!type && !status && !action) return null;
  return (
    <div className="card-caption">
      {type && <span className="card-caption-type">{type}</span>}
      {status && <span className={`card-caption-status${status.waiting ? ' waiting' : ''}`}>{status.waiting && <i className="card-caption-dot" aria-hidden />}{status.text}</span>}
      {action && <span className="card-caption-action">{action}</span>}
    </div>
  );
}

/** A short result as one row of the transcript, opening to its detail when it has any. */
export function CardRow({ foldKey, icon, summary, label, defaultOpen = false, className, children }: {
  foldKey: string; icon?: ReactNode; summary: ReactNode; label?: string; defaultOpen?: boolean; className?: string; children?: ReactNode;
}) {
  const [folded, setFolded] = useTranscriptFold(foldKey, !defaultOpen);
  const root = useResultFocus();
  const detail = useId();
  if (!children) return <div ref={root} tabIndex={-1} className={`interaction-card interaction-card-inline card-row-card${className ? ` ${className}` : ''}`} role="status"><div className="card-row">{icon}<span className="card-row-summary">{summary}</span></div></div>;
  return (
    <div ref={root} tabIndex={-1} className={`interaction-card interaction-card-inline card-row-card${className ? ` ${className}` : ''}`}>
      <button type="button" className="card-row" aria-expanded={!folded} aria-controls={detail} aria-label={label} onClick={() => setFolded(!folded)}>
        {icon}<span className="card-row-summary">{summary}</span><ChevronDown className="card-row-chevron" aria-hidden />
      </button>
      <div className="card-row-detail" id={detail} hidden={folded}>{children}</div>
    </div>
  );
}

/** A result with nothing more to read, kept in place as one row of the transcript (its commands at the end). */
export function ResultRow({ className, busy, children }: { className?: string; busy?: boolean; children: ReactNode }) {
  const root = useResultFocus();
  return (
    <div ref={root} tabIndex={-1} className="interaction-card interaction-card-inline card-row-card">
      <div className={`card-row${className ? ` ${className}` : ''}`} role="note" aria-busy={busy || undefined}>{children}</div>
    </div>
  );
}

/** A card in the conversation's inline shell. Kept mounted while folded so drafts and choices survive. */
export function InlineInteractionCard({
  title, heading = title, headingId, label, headerAction, source, context, className, cardRef, cardId, onClick, exitLabel = 'Dismiss',
  onExit, exitButton = true, busy, minimized: held, onMinimize, minimizable = true,
  footerLead, footer, status, defaultFolded = false, foldKey, children,
}: InteractionCardProps) {
  const { scope } = useContext(CardHost);
  const [saved, save] = useTranscriptFold(foldKey ?? title, defaultFolded);
  const folded = minimizable && (held ?? saved);
  const setFolded = onMinimize ?? save;
  const content = useId();
  const ownHeading = useId();
  const root = useRef<HTMLElement | null>(null);
  useFocusHandoff(scope, root);
  // The owner's cancel (the window shell's red ×) is a labelled command here; a card only to read has none.
  const cancel = exitButton && typeof onExit === 'function' ? <button type="button" className="secondary-button" disabled={busy} onClick={onExit}>{exitLabel}</button> : null;
  const hasLead = footerLead != null && footerLead !== false;
  const hasFooter = hasLead || cancel !== null || (footer != null && footer !== false);
  const hasBody = children != null && children !== false;
  const setRef = (node: HTMLElement | null) => {
    root.current = node;
    if (typeof cardRef === 'function') cardRef(node as HTMLDivElement | null);
    else if (cardRef) (cardRef as React.MutableRefObject<HTMLDivElement | null>).current = node as HTMLDivElement | null;
  };
  return (
    <section ref={setRef} tabIndex={-1} onClick={onClick} data-card={cardId} aria-busy={busy} aria-labelledby={headingId ?? ownHeading}
      className={`interaction-card interaction-card-inline${className ? ` ${className}` : ''}`}>
      <header className="interaction-card-header" data-foldable={minimizable || undefined} data-folded={folded || undefined}
        onClick={minimizable ? event => {
          if (!(event.target instanceof Element) ||
            event.target.closest('a, button, input, textarea, select, label, [role="button"], [role="link"], [contenteditable], .card-caption-action')) return;
          const selection = window.getSelection();
          if (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)) return;
          setFolded(!folded);
        } : undefined}>
        <div className="card-head-line">
          <CardCaption type={label} status={status} action={headerAction || source ? <>{headerAction}{source && <CardSourceLink source={source} />}</> : undefined} />
          {minimizable && (
            <button type="button" className="card-fold" aria-expanded={!folded} aria-controls={content}
              aria-label={`${folded ? 'Show' : 'Fold'} ${title}`} title={folded ? 'Show' : 'Fold'} onClick={() => setFolded(!folded)}>
              <ChevronDown aria-hidden />
            </button>
          )}
        </div>
        <div className="interaction-card-title" id={headingId ?? ownHeading} role="heading" aria-level={2}>{heading}</div>
        {context && <div className="interaction-card-header-context interaction-context">{context}</div>}
      </header>
      <div className="interaction-card-content" id={content} hidden={folded}>
        {hasBody && <div className="interaction-card-body">{children}</div>}
        {hasFooter && <footer className="interaction-card-footer">{footerLead}{cancel}{footer}</footer>}
      </div>
    </section>
  );
}
