// The one draggable dividing line between two panes (the Commands pane's list and output, the design review's
// screenshot and sidebar, its screens and comments): drag it, or the arrow keys on it; a double-click puts it back.
import type { KeyboardEvent, PointerEvent as ReactPointerEvent, Ref } from 'react';
import '../styles/drag-divider.css';

/** A dividing line being dragged: `onMove` hears how far the pointer is from where it was pressed (down, or right). */
export function dragLine(event: ReactPointerEvent<HTMLElement>, onMove: (movedPx: number) => void, axis: 'x' | 'y' = 'y'): void {
  event.preventDefault();
  const handle = event.currentTarget;
  const start = axis === 'y' ? event.clientY : event.clientX;
  handle.setPointerCapture?.(event.pointerId);
  const move = (e: PointerEvent) => onMove((axis === 'y' ? e.clientY : e.clientX) - start);
  const stop = () => {
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', stop);
    handle.removeEventListener('pointercancel', stop);
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', stop);
  handle.addEventListener('pointercancel', stop);
}

/** A size kept between `least` and `most` (and never below `least` when there is no room), in whole pixels. */
export function clampSize(px: number, least: number, most: number): number {
  return Math.round(Math.max(least, Math.min(px, Math.max(least, most))));
}

interface DividerProps {
  /** `horizontal`: a line across, dragged up and down; `vertical`: a line down, dragged left and right. */
  orientation: 'horizontal' | 'vertical';
  label: string;
  value?: number | undefined;
  /** The bounds `value` moves between, for assistive technology; without them it is read against 0 to 100. */
  min?: number | undefined;
  max?: number | undefined;
  /** The drag begins: return what moving the pointer by `movedPx` should do, or null when there is nothing to size. */
  onDragStart: () => ((movedPx: number) => void) | null;
  /** The arrow keys: up/left is negative. */
  onNudge: (by: number) => void;
  onReset: () => void;
  nudge: number;
  className?: string;
  ref?: Ref<HTMLDivElement>;
}

export function DragDivider({ orientation, label, value, min, max, onDragStart, onNudge, onReset, nudge, className, ref }: DividerProps) {
  const back = orientation === 'horizontal' ? 'ArrowUp' : 'ArrowLeft';
  const on = orientation === 'horizontal' ? 'ArrowDown' : 'ArrowRight';
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === back) { e.preventDefault(); onNudge(-nudge); }
    if (e.key === on) { e.preventDefault(); onNudge(nudge); }
  };
  return (
    <div
      ref={ref}
      className={`drag-divider ${orientation}${className ? ` ${className}` : ''}`}
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={(event) => {
        const move = onDragStart();
        if (move) dragLine(event, move, orientation === 'horizontal' ? 'y' : 'x');
      }}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
    />
  );
}
