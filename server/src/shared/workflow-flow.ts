// A workflow's picture (Factories design, sections 9 and 15): the stage table with the flow rail down its left edge,
// generated from the definition and never arranged by hand. One pure function, `workflowPicture`, turns a parsed workflow
// into rows (one per stage, in the definition's canonical order), each stage's place across the rail, and the edges
// between them (forward, branch, and the dashed return to an earlier stage). The layout is dagre's (the library Design
// drew with, at the version the drawing was made with); all that is Kestrel's own here is adapting its output to the
// rail: one stage per table row, its across position scaled to the rail's width. The same definition always gives the
// same picture. Pure and browser-safe; the page and the proposal card both draw from it.
import dagre from '@dagrejs/dagre';
import { END, stageKind, type Workflow, type StageKind } from '@kestrel/agent-contract/shared/workflow';

/** dagre's settings, as Design drew with them: top to bottom, the stops 14 wide, 40 between ranks, 14 across. */
const STOP = 14;
const RANK_GAP = 40;
const NODE_GAP = 14;
/** The narrowest spread across the rail: a straight line sits at its left, not stretched across. */
export const RAIL_MIN_SPREAD = 32;

export type FlowEdgeKind = 'forward' | 'branch' | 'return';

/** A way out of a stage, as its row lists it. */
export interface FlowWay {
  /** A stage id, or 'end'. */
  to: string;
  /** The stage's name, or null for the end. */
  name: string | null;
  when: string;
  /** It goes back to this stage or an earlier one (drawn dashed, ↶). */
  back: boolean;
}

export interface FlowRow {
  id: string;
  name: string;
  kind: StageKind;
  /** Across the rail, 0 (left) to 1. */
  x: number;
  ways: FlowWay[];
}

export interface FlowPoint {
  /** Across the rail, 0 to 1. */
  x: number;
  /** Down the table in rows: the middle of row i is i + 0.5. */
  y: number;
}

export interface FlowEdge {
  from: string;
  to: string;
  /** Forward on a stage with one way on; branch where a stage has several; return where it goes back. */
  kind: FlowEdgeKind;
  points: FlowPoint[];
}

export interface WorkflowPicture {
  rows: FlowRow[];
  edges: FlowEdge[];
}

const round = (n: number): number => Math.round(n * 1000) / 1000;

interface Laid {
  node: (id: string) => { x: number; y: number };
  edge: (from: string, to: string, name: string) => { points: { x: number; y: number }[] };
}

/**
 * dagre's layout of the stages. With `inRowOrder`, every edge points down the rows (a return is laid as its reverse)
 * and each row is chained to the next, so each stage has a rank of its own in row order.
 */
function lay(ids: readonly string[], links: readonly { from: string; to: string; name: string }[], inRowOrder: boolean): Laid {
  const row = new Map(ids.map((id, i) => [id, i]));
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({ rankdir: 'TB', ranksep: RANK_GAP, nodesep: NODE_GAP });
  g.setDefaultEdgeLabel(() => ({}));
  for (const id of ids) g.setNode(id, { width: STOP, height: STOP });
  for (const l of links) {
    const flip = inRowOrder && row.get(l.to)! <= row.get(l.from)!;
    if (flip && l.to === l.from) continue;
    if (flip) g.setEdge(l.to, l.from, {}, l.name);
    else g.setEdge(l.from, l.to, {}, l.name);
  }
  if (inRowOrder) for (let i = 1; i < ids.length; i++) g.setEdge(ids[i - 1]!, ids[i]!, { minlen: 1, weight: 0 }, `~chain${i}`);
  dagre.layout(g);
  return {
    node: (id) => g.node(id) as unknown as { x: number; y: number },
    edge: (from, to, name) => {
      const flip = inRowOrder && row.get(to)! <= row.get(from)!;
      const e = (flip ? g.edge(to, from, name) : g.edge(from, to, name)) as unknown as { points: { x: number; y: number }[] } | undefined;
      const points = e?.points ?? [];
      return { points: flip ? [...points].reverse() : points };
    },
  };
}

/** Whether each row lies below the one before: then a row's height is its rank's, and the picture is dagre's as laid. */
const rowsDescend = (ids: readonly string[], laid: Laid): boolean => ids.every((id, i) => i === 0 || laid.node(id).y > laid.node(ids[i - 1]!).y);

/** A height in dagre's layout as a height in rows: between the stops above and below it, in proportion. */
function rowsOf(ys: readonly number[]): (y: number) => number {
  return (y) => {
    if (ys.length === 1) return 0.5;
    if (y <= ys[0]!) return 0.5 + (y - ys[0]!) / (ys[1]! - ys[0]!);
    for (let i = 1; i < ys.length; i++) {
      if (y <= ys[i]!) return i - 0.5 + (y - ys[i - 1]!) / (ys[i]! - ys[i - 1]!);
    }
    const n = ys.length;
    return n - 0.5 + (y - ys[n - 1]!) / (ys[n - 1]! - ys[n - 2]!);
  };
}

/** The picture of a workflow: its rows in canonical order, each stop across the rail, and every edge between stages. */
export function workflowPicture(f: Workflow): WorkflowPicture {
  const ids = Object.keys(f.stages);
  const row = new Map(ids.map((id, i) => [id, i]));
  const links = ids.flatMap((from) => f.stages[from]!.to.filter((t) => t.stage !== END).map((t) => ({ from, to: t.stage, name: `${from}>${t.stage}>${t.on ?? ''}` })));
  // dagre's own layout first, as Design drew it; when two stages share a rank, again with one rank per row.
  const plain = lay(ids, links, false);
  const laid = rowsDescend(ids, plain) ? plain : lay(ids, links, true);
  const toRows = rowsOf(ids.map((id) => laid.node(id).y));
  const paths = links.map((l) => ({ ...l, points: laid.edge(l.from, l.to, l.name).points }));
  const xs = [...ids.map((id) => laid.node(id).x), ...paths.flatMap((p) => p.points.map((pt) => pt.x))];
  const left = Math.min(...xs);
  const spread = Math.max(RAIL_MIN_SPREAD, Math.max(...xs) - left);
  const across = (x: number): number => round((x - left) / spread);
  const forwardWays = (id: string): number => f.stages[id]!.to.filter((t) => t.stage === END || row.get(t.stage)! > row.get(id)!).length;
  return {
    rows: ids.map((id) => {
      const s = f.stages[id]!;
      return {
        id,
        name: s.name,
        kind: stageKind(s.does),
        x: across(laid.node(id).x),
        ways: s.to.map((t) => ({ to: t.stage, name: t.stage === END ? null : f.stages[t.stage]!.name, when: t.when, back: t.stage !== END && row.get(t.stage)! <= row.get(id)! })),
      };
    }),
    edges: paths.map((p) => ({
      from: p.from,
      to: p.to,
      kind: row.get(p.to)! <= row.get(p.from)! ? 'return' : forwardWays(p.from) > 1 ? 'branch' : 'forward',
      points: p.points.map((pt) => ({ x: across(pt.x), y: round(toRows(pt.y)) })),
    })),
  };
}
