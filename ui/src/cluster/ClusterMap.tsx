// Overview → Cluster's map (design/cluster): Kestrel Connect at the centre, the account's computers paired on both
// sides in the cluster order, each joined to it by a line. No shipped component draws a topology, so this is its own
// focused component on the shared tokens. Decorative: the table under it carries the same facts for assistive tech.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Bird, Monitor, Server } from 'lucide-react';
import { MAP_COMPACT_ABOVE, mapLine, toneOf, type ClusterComputer } from '@kestrel/agent-contract/computers';

/** Vertical room per computer on a side, normal and compact. */
const ROW = 82;
const COMPACT_ROW = 36;
/** Narrow, a name and its line sit under each computer, so each needs more room. */
const STACKED_ROW = 100;
const MIN_HEIGHT = 178;
/** How far each computer stands from the centre, as a share of the width, within these bounds in pixels. */
const REACH_SHARE = 0.21;
const REACH_MIN = 96;
const REACH_MAX = 260;
/** Narrower than this, each name sits under its computer rather than beside it. */
const STACK_BELOW = 560;
/** Where the lines meet, above the hub's centre so they reach its disc, not its caption. */
const HUB_RISE = 28;
/** Room a name beside its computer leaves: the gap to the computer and to the edge of the field. */
const LABEL_ROOM = 20;

function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/**
 * Each computer's report that sent a dot toward Connect: one that came after the map was first drawn. The dot keeps its
 * element (keyed by the report's time) until the next report, so a redraw never replays it; it plays once and fades.
 */
function useReportDots(computers: readonly ClusterComputer[]): ReadonlyMap<string, number> {
  const seen = useRef<Map<string, number | null> | null>(null);
  const dots = useRef(new Map<string, number>());
  if (seen.current) for (const c of computers) {
    const before = seen.current.get(c.id);
    if (c.at !== null && before !== undefined && before !== c.at && toneOf(c.state) !== 'quiet') dots.current.set(c.id, c.at);
  }
  useEffect(() => {
    seen.current = new Map(computers.map((c) => [c.id, c.at]));
  });
  return dots.current;
}

interface Placed {
  computer: ClusterComputer;
  right: boolean;
  y: number;
}

function place(computers: readonly ClusterComputer[], height: number, row: number): Placed[] {
  const left = Math.ceil(computers.length / 2);
  const right = computers.length - left;
  return computers.map((computer, i) => {
    const onRight = i % 2 === 1;
    const count = onRight ? right : left;
    return { computer, right: onRight, y: height / 2 + (Math.floor(i / 2) - (count - 1) / 2) * row };
  });
}

export function ClusterMap({ computers, now }: { computers: readonly ClusterComputer[]; now: number }) {
  const [ref, width] = useWidth();
  const dots = useReportDots(computers);
  const compact = computers.length > MAP_COMPACT_ABOVE;
  const stacked = width > 0 && width < STACK_BELOW;
  const row = compact ? COMPACT_ROW : stacked ? STACKED_ROW : ROW;
  const height = Math.max(MIN_HEIGHT, Math.ceil(computers.length / 2) * row + 28);
  const centre = width / 2;
  const reach = Math.min(REACH_MAX, Math.max(REACH_MIN, width * REACH_SHARE));
  const hubY = height / 2 - HUB_RISE;
  const placed = place(computers, height, row);
  const online = computers.filter((c) => toneOf(c.state) !== 'quiet').length;
  const classes = ['cluster-map', compact ? 'compact' : '', stacked && !compact ? 'stacked' : ''].filter(Boolean).join(' ');

  return (
    <div ref={ref} className={classes} style={{ height }} aria-hidden>
      {width > 0 && (
        <svg className="cluster-links" width={width} height={height}>
          {placed.map(({ computer, right, y }) => {
            const x = right ? centre + reach : centre - reach;
            const d = `M ${x} ${y} C ${(x + centre) / 2} ${y} ${(x + centre) / 2} ${hubY} ${centre} ${hubY}`;
            return (
              <g key={computer.id} className={`cluster-link ${toneOf(computer.state)}`}>
                <path d={d} />
                {computer.at !== null && dots.get(computer.id) === computer.at && <path key={computer.at} className="cluster-report" d={d} pathLength={1} />}
              </g>
            );
          })}
        </svg>
      )}
      <div className="cluster-hub" style={{ top: height / 2 }}>
        <span className="cluster-hub-mark"><Bird /></span>
        <strong>Kestrel Connect</strong>
        <small>{online} of {computers.length} online</small>
      </div>
      {width > 0 && placed.map(({ computer, right, y }) => {
        const Icon = computer.kind === 'node' ? Server : Monitor;
        const x = right ? centre + reach : centre - reach;
        return (
          <div key={computer.id} className={`cluster-node ${toneOf(computer.state)}${right ? ' right' : ''}`} style={{ top: y, left: x }}>
            <span className="cluster-device"><Icon /><i /></span>
            <span className="cluster-node-text" style={stacked && !compact ? undefined : { maxWidth: Math.max(0, centre - reach - (compact ? 13 : 21) - LABEL_ROOM) }}>
              <strong>{computer.name}</strong>
              {!compact && <small>{mapLine(computer, now)}</small>}
            </span>
          </div>
        );
      })}
    </div>
  );
}
