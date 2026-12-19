// Scope of Work and/or pull request workflows under a followup in the right column: a bar between them that is
// dragged, or moved with the arrow keys, to share the column. The height is kept with the other pane sizes
// (tabsStore `setWorkflowHeight`); the limits are sidebar.ts `workflowHeightIn`. Built as the Changes pane's split is.
import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { WORKFLOW_HEIGHT, workflowHeightIn } from '@kestrel/agent-contract/shared/sidebar';
import { tabActions, useTabs } from '../tabsStore.ts';

const STEP = 24;

export function WorkflowSplit({ children }: { children: ReactNode }) {
  const stored = useTabs((v) => v.sidebar.workflowHeight);
  const marker = useRef<HTMLDivElement>(null);
  const [column, setColumn] = useState(0);
  useLayoutEffect(() => {
    const el = marker.current?.parentElement;
    if (!el) return;
    const read = () => setColumn(el.getBoundingClientRect().height);
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const height = workflowHeightIn(stored, column);
  const set = (px: number) => tabActions.setWorkflowHeight(workflowHeightIn(px, column));

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const handle = event.currentTarget;
    const startY = event.clientY;
    const start = height;
    handle.setPointerCapture(event.pointerId);
    const move = (e: PointerEvent) => set(start - (e.clientY - startY));
    const stop = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  };

  return <>
    <div
      ref={marker}
      className="changes-split-bar fu-split-bar"
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize panes below Followups"
      aria-valuemin={WORKFLOW_HEIGHT.min}
      aria-valuemax={workflowHeightIn(WORKFLOW_HEIGHT.max, column)}
      aria-valuenow={height}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onDoubleClick={() => tabActions.setWorkflowHeight(null)}
      onKeyDown={(e) => {
        const to = e.key === 'ArrowUp' ? height + STEP : e.key === 'ArrowDown' ? height - STEP : null;
        if (to === null) return;
        e.preventDefault();
        set(to);
      }}
    />
    <div className="fu-split-lower" style={{ height }}>{children}</div>
  </>;
}
