// The inline shell of a card in the conversation (design/transcript-cards): a paper surface on the reading
// column, the type and status on one line above the subject, the content at its natural height, and the
// card's commands in a footer, the owner's cancel first and the affirmative last. No stoplights: what the
// window shell's red × did is a labelled action here, and its yellow − is the fold, remembered per session
// and message. A docked or floating copy of the same card keeps the window shell (InteractionCard.tsx).
import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode, useMemo } from 'react';
import { ChevronDown } from 'lucide-react';
import { useCardMinimized } from '../cardMinimized.ts';
import { CardCancelRow, CardSourceLink, cancelOf, type InteractionCardProps } from './InteractionCard.tsx';
import '../styles/interaction-cards.css';
import '../styles/transcript-cards.css';

/** What ends a card: its own cancel's words and handler, for a page that offers it once more (a post's menu). */
export interface CardEnd { label: string; effect?: string; busy?: boolean; run: () => void }

interface Host {
  inline: boolean;
  page?: boolean;
  /** A page's card inside a surface that already names it (a post of the feed): its content and commands, no heading. */
  bare?: boolean;
  /** Bare: where the card drawn here leaves its cancel, null while it has none. */
  end?: { current: CardEnd | null };
  /** Bare: the surface's own command, in the row of the card's commands after its cancel. */
  beside?: ReactNode;
  /** Where in which conversation the card is drawn (`<session>:<message or row>`): its fold is remembered by it. */
  scope?: string;
}

const windowHost: Host = { inline: false };
export const CardHost = createContext<Host>(windowHost);

const pageHost: Host = { inline: false, page: true };
const bareHost: Host = { inline: false, page: true, bare: true };

export function PageCards({ bare = false, end, beside, children }: { bare?: boolean; end?: Host['end']; beside?: Host['beside']; children: ReactNode }) {
  const host = useMemo<Host>(() => (!bare ? pageHost : end || beside ? { ...bareHost, end, beside } : bareHost), [bare, end, beside]);
  return <CardHost.Provider value={host}>{children}</CardHost.Provider>;
}

/** Draw the cards under it in the window shell, whatever the page that opened the window draws its own in. */
export function WindowCards({ children }: { children: ReactNode }) {
  return <CardHost.Provider value={windowHost}>{children}</CardHost.Provider>;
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

/** A caption's status: words, with the amber dot while it waits on the user or any mark of its own before them (a live session's dot). */
export interface CaptionStatus {
  text: ReactNode;
  waiting?: boolean;
  mark?: ReactNode;
}

/** The type (with its icon) and status above a card's subject, on one baseline. */
export function CardCaption({ type, status, action }: { type?: ReactNode; status?: CaptionStatus | InteractionCardProps['status']; action?: ReactNode }) {
  if (!type && !status && !action) return null;
  const mark = status && 'mark' in status ? status.mark : null;
  return (
    <div className="card-caption">
      {type && <span className="card-caption-type">{type}</span>}
      {status && <span className={`card-caption-status${status.waiting ? ' waiting' : ''}`}>{status.waiting ? <i className="card-caption-dot" aria-hidden /> : mark}{status.text}</span>}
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
export function ResultRow({ className, busy, role = 'note', children }: { className?: string; busy?: boolean; role?: 'note' | 'alert' | 'status'; children: ReactNode }) {
  const root = useResultFocus();
  return (
    <div ref={root} tabIndex={-1} className="interaction-card interaction-card-inline card-row-card">
      <div className={`card-row${className ? ` ${className}` : ''}`} role={role} aria-busy={busy || undefined}>{children}</div>
    </div>
  );
}

export type ChangeRow = readonly [label: ReactNode, value: ReactNode];

/**
 * A change list (design/card-style-guide/inline.md): one event's labels and values in source order, the values
 * aligned after a shared label column. No icon per row. A row stacks its label over its value only when the
 * value no longer fits beside the column (the value wraps under it), never before.
 */
export function ChangeList({ rows, className }: { rows: readonly ChangeRow[]; className?: string }) {
  return (
    <ul className={`card-changes${className ? ` ${className}` : ''}`}>
      {rows.map(([label, value], i) => (
        <li key={i}>
          <span className="card-changes-label">{label}</span>
          <span className="card-changes-value">{value}</span>
        </li>
      ))}
    </ul>
  );
}

export interface SummaryCardProps {
  /** The type's icon, drawn at 15px before the type. */
  icon: ReactNode;
  /** What kind of card it is: "Delegated to", "Scope of Work", "File". */
  type: ReactNode;
  status?: CaptionStatus;
  /** The one destination or result, in a medium weight at about body size. Absent: the card is one quiet line. */
  subject?: ReactNode;
  /** A quiet line under the subject: its owner, size or source. */
  meta?: ReactNode;
  /** Supporting prose under the subject (a note's words), at body size. */
  children?: ReactNode;
  /** A change list under the header. */
  rows?: readonly ChangeRow[];
  /** The card's one command (a secondary button), at the right; any icon commands after it. */
  action?: ReactNode;
  /** More to read (never a draft), behind a chevron, drawn only while open; its fold is remembered per message under `foldKey`. */
  detail?: ReactNode;
  foldKey?: string;
  /** The chevron's accessible name, e.g. "Show the full report". */
  detailLabel?: string;
  className?: string;
  role?: 'note' | 'status' | 'alert';
  /** Under the card, outside its header: what belongs to it but is its own surface (an image's thumbnail). */
  below?: ReactNode;
}

/**
 * A summary (design/card-style-guide/inline.md): one named destination or result with one command. The type and
 * status first, then the full subject, then an optional quiet line, and the command at the right, its width
 * reserved. Drawn the same wherever the same result is shown.
 */
export function SummaryCard({ icon, type, status, subject, meta, children, rows, action, detail, foldKey, detailLabel, className, role, below }: SummaryCardProps) {
  const [folded, setFolded] = useTranscriptFold(`summary:${foldKey ?? ''}`, true);
  const root = useResultFocus();
  const detailId = useId();
  const quiet = subject == null && children == null && !rows?.length;
  const hasBody = children != null && children !== false;
  return (
    <div ref={root} tabIndex={-1} role={role}
      className={`interaction-card interaction-card-inline card-summary${quiet ? ' card-summary-quiet' : ''}${className ? ` ${className}` : ''}`}>
      <div className="card-summary-head">
        <div className="card-summary-main">
          <CardCaption type={<>{icon}{type}</>} status={status} />
          {subject != null && <div className="card-summary-subject">{subject}</div>}
          {meta != null && meta !== false && <div className="card-summary-meta">{meta}</div>}
          {hasBody && <div className="card-summary-prose">{children}</div>}
          {rows && rows.length > 0 && <ChangeList rows={rows} />}
        </div>
        {(action || detail) && (
          <div className="card-summary-action">
            {action}
            {detail && (
              <button type="button" className="card-fold" aria-expanded={!folded} aria-controls={detailId}
                aria-label={detailLabel ?? (folded ? 'Show more' : 'Show less')} title={folded ? 'Show more' : 'Show less'} onClick={() => setFolded(!folded)}>
                <ChevronDown aria-hidden />
              </button>
            )}
          </div>
        )}
      </div>
      {below}
      {/* What is behind the chevron is only to read, so it is drawn only while open. */}
      {detail && <div className="card-summary-detail" id={detailId} hidden={folded}>{folded ? null : detail}</div>}
    </div>
  );
}

/** A card in the conversation's inline shell. Kept mounted while folded so drafts and choices survive. */
export function InlineInteractionCard({
  title, heading = title, headingId, label, headerAction, source, context, className, cardRef, cardId, onClick, cancel: cancelling, exitLabel = 'Dismiss',
  onExit, exitButton = true, busy, minimized: held, onMinimize, minimizable = true,
  footerLead, footer, status, defaultFolded = false, foldKey, acknowledge, children,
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
  // A card that stands for work draws it as the one quiet Cancel at the footer's bottom left instead (`cancel`).
  const link = cancelOf({ cancel: cancelling, onExit, busy });
  const cancel = !link && exitButton && typeof onExit === 'function' ? <button type="button" className="secondary-button" disabled={busy} onClick={onExit}>{exitLabel}</button> : null;
  // A card only to read is acknowledged with Done at the right: locally, it folds to its row (never the owner's exit).
  const done = acknowledge ? <div className="interaction-card-actions"><button type="button" className="secondary-button" onClick={() => {
    if (minimizable) setFolded(true);
    if (typeof acknowledge === 'function') acknowledge();
  }}>Done</button></div> : null;
  const hasLead = footerLead != null && footerLead !== false;
  const hasFooter = hasLead || cancel !== null || link !== null || done !== null || (footer != null && footer !== false);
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
        {hasFooter && <footer className={link ? 'interaction-card-footer with-cancel' : 'interaction-card-footer'}>
          {footerLead}{link ? <CardCancelRow cancel={link}>{footer}{done}</CardCancelRow> : <>{cancel}{footer}{done}</>}
        </footer>}
      </div>
    </section>
  );
}
