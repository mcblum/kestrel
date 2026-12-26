import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type MouseEventHandler, type ReactNode, type Ref } from 'react';
import { ArrowUpRight, ChevronUp, PanelTop } from 'lucide-react';
import { PageSection } from './PageSection.tsx';
import { CardStoplights } from './CardStoplights.tsx';
import { CardHost, InlineInteractionCard } from './InlineCard.tsx';
import '../styles/dock-row.css';
import '../styles/interaction-cards.css';
import '../styles/working-trace.css';

export interface MinimizedStatus {
  /** Left out, the card's status dot or icon stands there (`minimizedMarker`), so a minimized row never starts bare. */
  marker?: ReactNode;
  title: ReactNode;
  preview?: ReactNode;
}

/**
 * A compact dock row's three columns (styles/dock-row.css): the marker, the title with its preview on the same
 * line, and what sits at the trailing edge. The minimized card's row and the dock's own rows share it.
 */
export function MinimizedStatusRow({ marker, title, preview, end }: MinimizedStatus & { end?: ReactNode }) {
  return <>
    <span className="dock-row-marker minimized-status-marker" aria-hidden>{marker}</span>
    <span className="dock-row-main dock-row-summary">
      <b className="dock-row-title minimized-status-title">{title}</b>
      {preview != null && preview !== false && <span className="dock-row-meta dock-row-clip minimized-status-preview">{preview}</span>}
    </span>
    {end != null && end !== false && <span className="dock-row-end">{end}</span>}
  </>;
}

/**
 * What stands before a minimized card's title (Matt, 2026-12-11: "it should always have something before the text"):
 * the card's own marker, else its status dot when it waits on the user, else its icon, else the window icon.
 */
export function minimizedMarker(status: MinimizedStatus | undefined, attention: boolean | undefined, icon: ReactNode): ReactNode {
  if (status?.marker != null && status.marker !== false) return status.marker;
  if (attention) return <span className="account-attention-dot" />;
  return icon ?? <PanelTop />;
}

/** Where a card stands, shown beside its type in the transcript's inline shell: `waiting` adds the amber dot. */
export interface CardStatus {
  text: string;
  waiting?: boolean;
}

/** The session a card belongs to, when it is shown in another session's view (an orchestrator's). */
export interface CardSource {
  title: string;
  open: MouseEventHandler<HTMLButtonElement>;
}

/**
 * Cards drawn for another session (an orchestrator showing its child's card) are wrapped in this, so every card
 * inside names its owner without each card kind taking a prop of its own.
 */
export const CardSourceContext = createContext<CardSource | null>(null);

/** A dock whose card is what a session waits on wraps it in this: the card inside draws the amber trace (blockingCards.tsx). */
export const CardAttentionContext = createContext(false);

/** "From <session> ↗": opens the session that owns the card. The same link on the expanded and the minimized card. */
export function CardSourceLink({ source }: { source: CardSource }) {
  return <button type="button" className="interaction-card-source" aria-label={`Open session: ${source.title}`} onClick={source.open}>
    From <b>{source.title}</b> <ArrowUpRight aria-hidden />
  </button>;
}

export interface InteractionCardProps {
  title: string;
  heading?: ReactNode;
  label?: ReactNode;
  headingId?: string;
  headerAction?: ReactNode;
  /** Shown in a view other than its owner's: the owning session, linked, beside the window controls and on the minimized row. */
  source?: CardSource;
  context?: ReactNode;
  className?: string;
  cardId?: string;
  onClick?: MouseEventHandler<HTMLDivElement>;
  cardRef?: Ref<HTMLDivElement>;
  exitLabel?: string;
  onExit?: (() => void) | null;
  /**
   * Inline: whether the owner's cancel is also drawn as a labelled footer command (the default). False when one of the
   * card's own options already says the same (a start_review card's Decline), so the footer does not offer it twice.
   */
  exitButton?: boolean;
  /**
   * The card stands for work that can be ended at its owner (design/card-cancel/, Matt 2026-12-18: "one cancel, same
   * place, on every card"). `onExit` is then drawn once more as one quiet underlined text button at the footer's bottom
   * left, worded `label` ("Cancel workflow"), with the card's other actions on the right of the same row; the red ×
   * takes the same label and handler, and both are disabled while `busy`. `effect`: what it ends, in one line, its tooltip.
   */
  cancel?: CardCancelProps;
  busy?: boolean;
  minimized?: boolean;
  onMinimize?: (minimized: boolean) => void;
  minimizeLabel?: string;
  minimizable?: boolean;
  restoreLabel?: string;
  minimizedContent?: ReactNode;
  minimizedStatus?: MinimizedStatus;
  /** The card's kind as an icon: before its title when it is minimized and has no status dot. */
  icon?: ReactNode;
  resize?: { label: string; onClick: () => void; icon?: import('lucide-react').LucideIcon };
  expanded?: boolean;
  attention?: boolean;
  /** Use compact spacing for a docked window. */
  compact?: boolean | 'wrap';
  /** A transient preview beside a sidebar row. */
  preview?: boolean;
  footer?: ReactNode;
  /**
   * What goes in the footer before the owner's cancel (a question's typed answer): the inline shell draws it, then
   * its labelled cancel, then `footer`, so the affirmative stays last in reading, tab and wrapping order.
   */
  footerLead?: ReactNode;
  acknowledge?: boolean | (() => void);
  /** The inline shell's status, beside the type (`label`). The window shell does not show it. */
  status?: CardStatus;
  /** Inline: the card opens folded to its one summary row until the user unfolds it. */
  defaultFolded?: boolean;
  /** Inline: what keeps this card's fold apart from other cards of the same message (defaults to `title`). */
  foldKey?: string;
  children?: ReactNode;
}

export interface CardCancelProps {
  label: string;
  effect: string;
}

/**
 * The one Cancel of a card that stands for work: a link-styled button (`link-button`, app.css), never a bordered or
 * filled one, so it does not compete with the card's real actions (Matt, 2026-12-18: "We want the underline link so the
 * cancel doesn't compete with the actions"). Each shell places it; a card only says what it is and what it ends.
 */
export function CardCancel({ label, effect, busy, onClick }: CardCancelProps & { busy?: boolean; onClick: () => void }) {
  return <button type="button" className="link-button card-cancel" title={effect} disabled={busy} onClick={onClick}>{label}</button>;
}

/** The footer row a card's Cancel shares with its other actions: Cancel at the bottom left, the rest on the right. */
export function CardCancelRow({ cancel, children }: { cancel: ReactNode; children?: ReactNode }) {
  return <div className="card-cancel-row">
    {cancel}
    <div className="card-cancel-actions">{children}</div>
  </div>;
}

/** The labelled Cancel a card draws for its `onExit`, or null when it stands for no work to end. */
export function cancelOf(props: Pick<InteractionCardProps, 'cancel' | 'onExit' | 'busy'>): ReactNode {
  const { cancel, onExit, busy } = props;
  return cancel && typeof onExit === 'function' ? <CardCancel {...cancel} busy={busy} onClick={onExit} /> : null;
}

/**
 * A card in the conversation draws the inline shell. A page can reuse its actions with a page heading.
 * Docked and floating windows share the control band.
 */
export function InteractionCard(props: InteractionCardProps) {
  const inherited = useContext(CardSourceContext);
  const waitedOn = useContext(CardAttentionContext);
  const source = props.source ?? inherited ?? undefined;
  const host = useContext(CardHost);
  if (host.page) return <PageInteraction {...props} />;
  return host.inline ? <InlineInteractionCard {...props} source={source} /> : <WindowCard {...props} attention={props.attention ?? waitedOn} source={source} />;
}

function PageInteraction({
  title, heading, headingId, headerAction, className, context, children, footerLead, footer,
  onExit, exitButton, exitLabel, busy, acknowledge, status, cancel: cancelling,
}: InteractionCardProps) {
  const { bare, end, beside } = useContext(CardHost);
  const [dismissed, setDismissed] = useState(false);
  // Left for the page while it is drawn, so its menu ends the card by this same handler (postMenu.tsx).
  useEffect(() => {
    if (!end || !onExit || (!cancelling && exitButton === false)) return;
    const mine = { label: cancelling?.label ?? exitLabel ?? 'Cancel', ...(cancelling ? { effect: cancelling.effect } : {}), ...(busy ? { busy } : {}), run: onExit };
    end.current = mine;
    return () => { if (end.current === mine) end.current = null; };
  });
  if (dismissed) return null;
  const link = cancelOf({ cancel: cancelling, onExit, busy });
  const cancel = !link && onExit && exitButton !== false && (
    <button type="button" className="secondary-button" disabled={busy} onClick={onExit}>{exitLabel ?? 'Cancel'}</button>
  );
  const body = <>
    {context}
    {children}
    {link && <>{footerLead}<CardCancelRow cancel={<>{link}{beside}</>}>{footer}</CardCancelRow></>}
    {!link && (footerLead || footer || cancel || acknowledge || beside) && <div className="interaction-card-actions">
      {beside}{footerLead}{cancel}{footer}
      {acknowledge && <button type="button" className="secondary-button" onClick={() => {
        setDismissed(true);
        if (typeof acknowledge === 'function') acknowledge();
      }}>Done</button>}
    </div>}
  </>;
  // Its surface says what waits; the card's own mark is only news while an answer is on its way.
  if (bare) return <div className={['card-bare', className].filter(Boolean).join(' ')} role="group" aria-label={title}>{busy && headerAction}{body}</div>;
  return <PageSection title={heading ?? title} titleId={headingId} className={className} headingAction={<>
    {status && <span className="settings-status" role="status">{status.text}</span>}
    {headerAction}
  </>}>
    {body}
  </PageSection>;
}

/** Keep the live card mounted while minimized so its drafts, selections, and request state survive. */
function WindowCard({
  title, heading = title, headingId, label, headerAction, source: from, context, className, cardRef, cardId, onClick, cancel, exitLabel: given = 'Dismiss',
  onExit, busy, minimized: held, onMinimize, minimizeLabel = `Minimize ${title}`, minimizable = true,
  restoreLabel = `Restore ${title}`, minimizedContent = title, minimizedStatus, icon, resize, expanded, attention, compact, preview, footerLead, footer, acknowledge, children,
}: InteractionCardProps) {
  const [local, setLocal] = useState(false);
  const minimized = held ?? local;
  const setMinimized = onMinimize ?? setLocal;
  const [dismissed, setDismissed] = useState(false);
  const content = useId();
  const controls = useRef<HTMLElement>(null);
  const moveFocus = useRef(false);
  const toggle = (small: boolean) => {
    moveFocus.current = true;
    setMinimized(small);
  };
  useLayoutEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    controls.current?.querySelector<HTMLButtonElement>(minimized ? '.review-minimized' : 'button:has([data-color="yellow"])')?.focus();
  }, [minimized]);
  if (dismissed) return null;
  const band = !preview;
  const link = cancelOf({ cancel, onExit, busy });
  // Red × and Cancel are one action: one name, one handler, one busy state.
  const exitLabel = link ? cancel!.label : given;
  const done = acknowledge && <div className="interaction-card-actions">
    <button type="button" className="secondary-button" onClick={typeof acknowledge === 'function' ? acknowledge : () => setDismissed(true)}>Done</button>
  </div>;
  const close = onExit === null ? undefined : { label: exitLabel, onClick: busy ? undefined : onExit ?? (() => setDismissed(true)) };
  return <div ref={cardRef} onClick={onClick} data-card={cardId} className={`interaction-card${minimized ? ' interaction-card-minimized' : ''}${compact ? ' interaction-card-compact' : ''}${compact === 'wrap' ? ' interaction-card-compact-wrap' : ''}${band ? ' interaction-card-banded' : ''}${className ? ` ${className}` : ''}`} aria-busy={busy}>
    {attention && !minimized && <span className="working-trace attention-trace" aria-hidden />}
    {minimized && <div className="minimized-card-controls dock-surface" ref={node => { controls.current = node; }}>
      <button type="button" className="review-minimized dock-row" aria-expanded={false} aria-controls={content}
        aria-label={restoreLabel} onClick={() => toggle(false)}>
        <MinimizedStatusRow {...(minimizedStatus ?? { title: minimizedContent })} marker={minimizedMarker(minimizedStatus, attention, icon)} end={<ChevronUp aria-hidden />} />
      </button>
      {from && <CardSourceLink source={from} />}
    </div>}
    <div className="interaction-card-content" id={content} hidden={minimized}>
      {!minimized && <header className={context ? "interaction-card-header with-context" : "interaction-card-header"} ref={node => { controls.current = node; }}>
        {(!preview || label || headerAction || from) && <div className="interaction-card-controls">
          {!preview && <CardStoplights label={`${title} controls`} close={close} expanded={expanded} resize={resize}
            minimize={minimizable ? { label: minimizeLabel, onClick: () => toggle(true) } : undefined} />}
          {/* In the band the source sits beside the stoplights, so reading and tab order follow what is drawn. */}
          {from && <CardSourceLink source={from} />}
          {label && <div className="interaction-card-label">{label}</div>}
          {headerAction && <div className="interaction-card-header-action">{headerAction}</div>}
        </div>}
        <div className="interaction-card-title" id={headingId} role="heading" aria-level={2} title={compact === true && !band ? title : undefined}>{heading}</div>
        {context && <div className="interaction-card-header-context interaction-context">{context}</div>}
      </header>}
      <div className="interaction-card-body">{children}</div>
      {(link || acknowledge || (footer != null && footer !== false) || (footerLead != null && footerLead !== false)) && <footer className={link ? 'interaction-card-footer with-cancel' : 'interaction-card-footer'}>
        {footerLead}
        {link ? <CardCancelRow cancel={link}>{footer}{done}</CardCancelRow> : <>{footer}{done}</>}
      </footer>}
    </div>
  </div>;
}
