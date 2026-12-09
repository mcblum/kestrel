import { useId, useLayoutEffect, useRef, useState, type MouseEventHandler, type ReactNode, type Ref } from 'react';
import { ChevronUp } from 'lucide-react';
import { CardStoplights } from './CardStoplights.tsx';
import '../styles/interaction-cards.css';

interface MinimizedStatus {
  marker: ReactNode;
  title: string;
  preview: ReactNode;
}

function MinimizedStatusRow({ marker, title, preview }: MinimizedStatus) {
  return <>
    <span className="minimized-status-marker" aria-hidden>{marker}</span>
    <b className="minimized-status-title">{title}</b>
    <span className="minimized-status-preview">{preview}</span>
  </>;
}

interface Props {
  title: string;
  heading?: ReactNode;
  label?: ReactNode;
  headingId?: string;
  headerAction?: ReactNode;
  context?: ReactNode;
  className?: string;
  cardId?: string;
  onClick?: MouseEventHandler<HTMLDivElement>;
  cardRef?: Ref<HTMLDivElement>;
  exitLabel?: string;
  onExit?: (() => void) | null;
  busy?: boolean;
  minimized?: boolean;
  onMinimize?: (minimized: boolean) => void;
  minimizeLabel?: string;
  restoreLabel?: string;
  minimizedContent?: ReactNode;
  minimizedStatus?: MinimizedStatus;
  resize?: { label: string; onClick: () => void };
  expanded?: boolean;
  footer?: ReactNode;
  acknowledge?: boolean | (() => void);
  children?: ReactNode;
}

/** Keep the live card mounted while minimized so its drafts, selections, and request state survive. */
export function InteractionCard({
  title, heading = title, headingId, label, headerAction, context, className, cardRef, cardId, onClick, exitLabel = 'Dismiss',
  onExit, busy, minimized: held, onMinimize, minimizeLabel = `Minimize ${title}`,
  restoreLabel = `Restore ${title}`, minimizedContent = title, minimizedStatus, resize, expanded, footer, acknowledge, children,
}: Props) {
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
  const close = onExit === null ? undefined : { label: exitLabel, onClick: busy ? undefined : onExit ?? (() => setDismissed(true)) };
  return <div ref={cardRef} onClick={onClick} data-card={cardId} className={`interaction-card${minimized ? ' interaction-card-minimized' : ''}${className ? ` ${className}` : ''}`} aria-busy={busy}>
    {minimized && <div className="minimized-card-controls" ref={node => { controls.current = node; }}>
      <CardStoplights label={`${title} controls`} close={close} />
      <button type="button" className="review-minimized" aria-expanded={false} aria-controls={content}
        aria-label={restoreLabel} onClick={() => toggle(false)}>
        {minimizedStatus ? <MinimizedStatusRow {...minimizedStatus} /> : minimizedContent} <ChevronUp aria-hidden />
      </button>
    </div>}
    <div className="interaction-card-content" id={content} hidden={minimized}>
      {!minimized && <header className={context ? "interaction-card-header with-context" : "interaction-card-header"} ref={node => { controls.current = node; }}>
        <div className="interaction-card-controls">
          <CardStoplights label={`${title} controls`} close={close} expanded={expanded} resize={resize}
            minimize={{ label: minimizeLabel, onClick: () => toggle(true) }} />
          {label && <div className="interaction-card-label">{label}</div>}
          {headerAction && <div className="interaction-card-header-action">{headerAction}</div>}
        </div>
        <div className="interaction-card-title" id={headingId} role="heading" aria-level={2}>{heading}</div>
        {context && <div className="interaction-card-header-context interaction-context">{context}</div>}
      </header>}
      <div className="interaction-card-body">{children}</div>
      {(acknowledge || (footer != null && footer !== false)) && <footer className="interaction-card-footer">
        {footer}
        {acknowledge && <div className="interaction-card-actions">
          <button type="button" className="secondary-button" onClick={typeof acknowledge === 'function' ? acknowledge : () => setDismissed(true)}>Done</button>
        </div>}
      </footer>}
    </div>
  </div>;
}
