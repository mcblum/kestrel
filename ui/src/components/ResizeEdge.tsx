import type { PointerEvent as ReactPointerEvent } from 'react';
import { steppedWidth } from './resize-step.ts';

const STEP = 24;

/** A column's edge, its left one unless `side` says otherwise: drag to resize, double-click for the usual width, arrow keys when focused. */
export function ResizeEdge({ width, limits, onResize, label, side = 'left' }: { side?: 'left' | 'right'; width: number; limits: { min: number; max: number; initial: number }; onResize: (px: number) => void; label: string }) {
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const handle = event.currentTarget;
    const { left, right } = handle.parentElement!.getBoundingClientRect();
    handle.setPointerCapture(event.pointerId);
    const move = (e: PointerEvent) => onResize(side === 'left' ? right - e.clientX : e.clientX - left);
    const stop = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  };
  return (
    <div
      className={`pane-resize${side === 'right' ? ' at-end' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={limits.min}
      aria-valuemax={limits.max}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onDoubleClick={() => onResize(limits.initial)}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        const wider = (e.key === 'ArrowLeft') === (side === 'left');
        onResize(steppedWidth(width, e.currentTarget.parentElement!.getBoundingClientRect().width, wider ? STEP : -STEP));
      }}
    />
  );
}
