import { memo, useEffect, useMemo, useRef } from 'react';

const SEGMENT = 220;
type Knot = { y: number; center: number; spread: number; twist: number };

function ribbonGeometry(seed: number, count: number) {
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const top = SEGMENT * (1 - count);
  const knots: Knot[] = [];
  for (let y = top - 160; y < SEGMENT + 320; y += 65 + random() * 72) {
    knots.push({ y, center: 74 + 112 * random(), spread: 15 + 114 * random(), twist: 48 * (random() - 0.5) });
  }

  // Hermite interpolation keeps the strands continuous across slide boundaries.
  const sections: Knot[] = [];
  let k = 0;
  for (let y = top; y <= SEGMENT; y += 4) {
    while (y > knots[k + 1]!.y) k++;
    const a = knots[Math.max(0, k - 1)]!, b = knots[k]!, c = knots[k + 1]!, d = knots[Math.min(knots.length - 1, k + 2)]!;
    const span = c.y - b.y;
    const t = (y - b.y) / span;
    function interpolate(field: 'center' | 'spread' | 'twist') {
      const slopeB = (c[field] - a[field]) * span / (c.y - a.y);
      const slopeC = (d[field] - b[field]) * span / (d.y - b.y);
      return (1 - t) ** 2 * ((1 + 2 * t) * b[field] + t * slopeB) + t ** 2 * ((3 - 2 * t) * c[field] + (t - 1) * slopeC);
    }
    sections.push({ y, center: interpolate('center'), spread: interpolate('spread'), twist: interpolate('twist') });
  }
  function strandX(section: Knot, t: number) {
    return section.center + (t - 0.5) * section.spread + Math.sin(t * Math.PI) * section.twist;
  }
  let left = 0, right = 260;
  const paths = Array.from({ length: 25 }, (_, i) => sections.map((s, j) => {
    const x = strandX(s, i / 24);
    // Leave room for a marker on any strand, including interpolation overshoot.
    left = Math.min(left, x - 8);
    right = Math.max(right, x + 8);
    return (j ? 'L' : 'M') + x.toFixed(2) + ' ' + s.y;
  }).join(' '));
  const dots = Array.from({ length: count * 3 }, (_, n) => {
    const section = sections[Math.floor((n + 0.2 + 0.6 * random()) / (count * 3) * (sections.length - 1))]!;
    const x = strandX(section, Math.floor(random() * 25) / 24);
    return { x: (x - left) / (right - left) * 100 + '%', y: section.y / SEGMENT * 100 + '%' };
  });
  return { paths, dots, viewBox: `${left} 0 ${right - left} ${SEGMENT}` };
}

export const ThreadDrawing = memo(function ThreadDrawing({ seed, count, index }: { seed: number; count: number; index: number }) {
  const { paths, dots, viewBox } = useMemo(() => ribbonGeometry(seed, count), [seed, count]);
  const group = useRef<SVGGElement>(null);
  const offset = useRef(index * SEGMENT);
  useEffect(() => {
    const from = offset.current;
    const target = index * SEGMENT;
    const place = (value: number) => {
      offset.current = value;
      if (group.current) group.current.style.transform = `translateY(${value / SEGMENT * 100}%)`;
    };
    if (target === from) { place(target); return; }
    const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 280 : 780;
    const start = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      const t = Math.min(1, (now - start) / duration);
      place(from + (target - from) * t * t * (3 - 2 * t));
      if (t < 1) frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [index]);
  return <svg className="br-thread-drawing" aria-hidden="true">
    <g ref={group}>
      <svg width="100%" height="100%" viewBox={viewBox} preserveAspectRatio="none" overflow="visible">
        {paths.map((d, i) => <path key={i} d={d} fill="none" vectorEffect="non-scaling-stroke" stroke={i % 4 === 0 ? '#367b70' : '#6aa594'} strokeWidth={i % 4 === 0 ? 1.45 : 0.8}/>)}
      </svg>
      {dots.map(({ x, y }, i) => <svg key={i} x={x} y={y} width="100%" height="100%" viewBox="0 0 260 220" preserveAspectRatio="xMinYMin meet" overflow="visible">
        <circle r="7" fill="#c5e9de" stroke="#54897b"/>
        <circle r="2.7" fill="#225a50"/>
      </svg>)}
    </g>
  </svg>;
});
