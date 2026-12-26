import { InteractionCard } from './InteractionCard.tsx';
import { useLayoutEffect, useRef, type ReactNode, type ComponentProps } from 'react';

import { showCardTop } from './dockScroll.ts';
import { ChevronLeft, ChevronRight, Eye } from 'lucide-react';

export function FindingFooter({ index, count, progress, disabled, onStep, finish, secondary }: {
  index: number; count: number; progress: ReactNode; disabled: boolean;
  onStep: (direction: number) => void; finish?: ReactNode; secondary?: ReactNode;
}) {
  return <div className="finding-navigation" aria-label="Finding navigation">
    <div className="finding-progress">{progress}</div>
    <div className="finding-navigation-buttons interaction-card-actions">
      {secondary}
      {index >= 0 && <button type="button" className="secondary-button" disabled={disabled} onClick={() => onStep(-1)}>
        <ChevronLeft aria-hidden /> {index === 0 ? 'Review summary' : 'Previous'}
      </button>}
      {index < count - 1 ? <button type="button" className="primary-button" disabled={disabled} onClick={() => onStep(1)}>
        {index < 0 ? 'View first finding' : 'Next finding'} <ChevronRight aria-hidden />
      </button> : finish}
    </div>
  </div>;
}

/**
 * `tools`: the finding's own commands and comment box, pinned under its text in the body; `controls`: the count and the
 * pager, in the footer, on the row the card's one Cancel shares at its bottom left (design/card-cancel/).
 */
export function FindingPager({ cardId, page, summary, editorial = true, onStep, tools, controls, children, shell }: {
  cardId: string; page?: string; summary: boolean; editorial?: boolean;
  onStep?: (direction: number) => void; tools?: ReactNode; controls?: ReactNode; children: ReactNode; shell: ComponentProps<typeof InteractionCard>;
}) {
  const card = useRef<HTMLDivElement>(null);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    const element = card.current;
    const pane = element?.closest('.conversation')?.querySelector('.conversation-body');
    if (!element || !pane) return;
    const dock = pane.parentElement?.querySelector('.composer-dock');
    // Docked it has no height of its own to keep to: the dock scrolls (dockScroll.ts).
    if (dock?.contains(element)) return;
    const measure = () => {
      const bounds = pane.getBoundingClientRect();
      const bottom = Math.min(bounds.bottom, dock?.getBoundingClientRect().top ?? bounds.bottom);
      const room = bottom - bounds.top - 20;
      element.style.setProperty('--finding-room', Math.max(0, room) + 'px');
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(pane);
    if (dock) observer.observe(dock);
    return () => observer.disconnect();
  }, []);
  // Another finding is read from its start: docked, the scroll is the dock's and would stay where the last one left it.
  const shown = useRef(page);
  useLayoutEffect(() => {
    if (shown.current === page) return;
    shown.current = page;
    if (card.current) showCardTop(card.current);
  }, [page]);
  return (
    <InteractionCard icon={<Eye />} {...shell} cardRef={card} cardId={cardId} className={`review-reply finding-pager${editorial ? ' finding-editorial' : ''}${shell.className ? ` ${shell.className}` : ''}`}
      footer={controls && <div className="finding-page-controls">{controls}</div>}>
      <div key={page} className="finding-page-content" tabIndex={0} role="region" aria-label={summary ? 'Review summary' : 'Finding content'}
        onTouchStart={(event) => {
          const point = event.touches[0];
          swipe.current = point && event.touches.length === 1 && !(event.target as HTMLElement).closest('input, textarea, button, a, pre') ? { x: point.clientX, y: point.clientY } : null;
        }}
        onTouchCancel={() => { swipe.current = null; }}
        onTouchEnd={(event) => {
          const start = swipe.current;
          swipe.current = null;
          const end = event.changedTouches[0];
          if (!start || !end || !onStep || event.touches.length) return;
          const dx = end.clientX - start.x;
          if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(end.clientY - start.y) * 2) return;
          onStep(dx < 0 ? 1 : -1);
        }}>
        {children}
      </div>
      {tools}
    </InteractionCard>
  );
}
