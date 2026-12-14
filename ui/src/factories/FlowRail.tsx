// The flow rail down the left edge of the stage table (design/factory-flow), drawn from the picture the one layout gives
// (shared/workflow-flow.ts): a circle per stage, a diamond for a gate, an arrow per way, dashed where it goes back. Only
// the rows from `start` to `end` are drawn; an edge running past them is cut at the rail's edge, as the pages of a large
// workflow are drawn.
import { memo, useId } from 'react';
import type { WorkflowPicture } from '@kestrel/server/workflow-flow';

/** The rail's width, and where its stops sit across it (as drawn: 14 px in, 38 px kept for the arrows). */
export const RAIL_WIDTH = 94;
const RAIL_LEFT = 14;
const RAIL_SPAN = RAIL_WIDTH - 38;

interface Props {
  picture: WorkflowPicture;
  start: number;
  end: number;
  row: number;
}

export const FlowRail = memo(function FlowRail({ picture, start, end, row }: Props) {
  const marker = useId().replace(/:/g, '');
  const x = (n: number) => RAIL_LEFT + n * RAIL_SPAN;
  const y = (n: number) => (n - start) * row;
  return <svg className="ff-rail" style={{ width: RAIL_WIDTH, height: (end - start) * row }} aria-hidden>
    <defs><marker id={marker} markerWidth="4" markerHeight="4" refX="3.2" refY="2" orient="auto"><path d="M0 0L4 2L0 4" fill="currentColor" /></marker></defs>
    {picture.edges.map((e, i) => <polyline key={`${e.from}-${e.to}-${i}`} points={e.points.map((p) => `${x(p.x)},${y(p.y)}`).join(' ')} fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray={e.kind === 'return' ? '3 3' : undefined} markerEnd={`url(#${marker})`} />)}
    {picture.rows.slice(start, end).map((r, j) => {
      const gate = r.kind === 'gate';
      return <g key={r.id} transform={`translate(${x(r.x)} ${y(start + j + 0.5)})`}><rect x="-7" y="-7" width="14" height="14" rx={gate ? 2 : 7} transform={gate ? 'rotate(45)' : undefined} /></g>;
    })}
  </svg>;
});
