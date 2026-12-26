// Moving a box or an item on the plan page: by drag, by the arrow keys on its grip, or by choosing a place. All three ask
// for the same change (moves.ts), say where the work went and, from the keyboard, keep the focus on the grip that moved.
import { useCallback, useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import type { PlanLayout } from '@kestrel/factories';
import { canMove, gripId, isMoveKey, keyMove, placeWords, spotOf, type Move, type Moving } from './moves.ts';

/** Where a dragged box or item would land: the element it is marked on, and on which side of it. */
export interface DropMark {
  on: string;
  side: 'before' | 'after' | 'in';
}

export interface MovingWork {
  dragging: Moving | null;
  mark: DropMark | null;
  spoken: string;
  move: (moving: Moving, to: Move | null, keepFocus?: boolean) => void;
  /** What a grip needs; `name` is what it moves. */
  grip: (moving: Moving, name: string) => {
    'data-grip': string; draggable: boolean; disabled: boolean; title: string; 'aria-label': string;
    onKeyDown: (e: KeyboardEvent) => void; onDragStart: (e: DragEvent<HTMLElement>) => void; onDragEnd: () => void;
  };
  /** Makes an element take drops: `target` says what a drop at that point would do. */
  drop: (target: (moving: Moving, e: DragEvent<HTMLElement>) => { mark: DropMark; move: Move } | null) => { onDragOver: (e: DragEvent<HTMLElement>) => void; onDrop: (e: DragEvent<HTMLElement>) => void };
  /** Left the whole plan. */
  leave: () => void;
}

/** Whether the pointer is over the upper half of what it is on. */
export const inUpperHalf = (e: DragEvent<HTMLElement>): boolean => {
  const rect = e.currentTarget.getBoundingClientRect();
  return e.clientY < rect.top + rect.height / 2;
};

export function useMoving(layout: PlanLayout, act: (change: Move) => Promise<boolean>): MovingWork {
  const [dragging, setDragging] = useState<Moving | null>(null);
  const [mark, setMark] = useState<DropMark | null>(null);
  const [spoken, setSpoken] = useState('');
  const [landed, setLanded] = useState<{ moving: Moving; focus: boolean } | null>(null);
  const now = useRef(layout);
  now.current = layout;

  // Once the plan is drawn as it is after the move.
  useEffect(() => {
    if (!landed) return;
    setSpoken(placeWords(layout, landed.moving));
    if (landed.focus) document.querySelector<HTMLElement>(`[data-grip="${CSS.escape(gripId(landed.moving))}"]`)?.focus();
    setLanded(null);
  }, [landed, layout]);

  const move = useCallback((moving: Moving, to: Move | null, keepFocus = false) => {
    if (to) void act(to).then((done) => { if (done) setLanded({ moving, focus: keepFocus }); });
  }, [act]);
  const clear = () => { setDragging(null); setMark(null); };

  return {
    dragging, mark, spoken, move,
    leave: () => setMark(null),
    grip: (moving, name) => {
      const spot = spotOf(layout, moving);
      const label = `Move ${name}`;
      return {
        'data-grip': gripId(moving), draggable: true, disabled: !spot || !canMove(spot), title: `${label}: drag it, or use the arrow keys`, 'aria-label': `${label}. Drag it, or use the arrow keys.`,
        onKeyDown: (e) => {
          if (e.key === 'Escape' && dragging) return clear();
          if (!isMoveKey(e.key)) return;
          e.preventDefault();
          const to = keyMove(now.current, moving, e.key);
          if (to) move(moving, to, true);
          else setSpoken(`${name} cannot go further that way.`);
        },
        onDragStart: (e) => {
          e.stopPropagation();
          e.dataTransfer.setData('text/plain', name);
          e.dataTransfer.effectAllowed = 'move';
          const whole = e.currentTarget.closest('box' in moving ? '.plan-box' : '.inbox-row');
          if (whole) e.dataTransfer.setDragImage(whole, 16, 16);
          setDragging(moving);
        },
        onDragEnd: clear,
      };
    },
    drop: (target) => ({
      onDragOver: (e) => {
        if (!dragging) return;
        e.stopPropagation();
        const to = target(dragging, e);
        if (to) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
        }
        if (to?.mark.on !== mark?.on || to?.mark.side !== mark?.side) setMark(to?.mark ?? null);
      },
      onDrop: (e) => {
        if (!dragging) return;
        e.preventDefault();
        e.stopPropagation();
        // The plan may have changed during the drag: the place is judged against it as it is now.
        const to = target(dragging, e);
        const moved = dragging;
        clear();
        move(moved, to?.move ?? null);
      },
    }),
  };
}
