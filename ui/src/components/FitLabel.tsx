// A top-menu row's label that gives way to its counts: the full words while they fit in what the counts
// leave of the row, the short ones when they do not ("Pull requests" → "PRs"), so the sidebar's rows never
// spill however narrow it is dragged or however many bubbles a row has. The full words are measured in a
// hidden copy; the label always spans what is left of the row, so its own width does not change with the
// words it shows and the choice cannot flicker. The full words stay the label's accessible name.
import { useLayoutEffect, useRef, useState } from 'react';

export function FitLabel({ long, short }: { long: string; short: string }) {
  const label = useRef<HTMLSpanElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => {
    const el = label.current;
    const full = measure.current;
    if (!el || !full) return;
    const check = () => setFits(full.offsetWidth <= el.clientWidth);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(el);
    observer.observe(full);
    return () => observer.disconnect();
  }, [long]);
  return (
    <span ref={label} className="link-label fit-label" aria-label={long} title={fits ? undefined : long}>
      <span ref={measure} className="fit-measure" aria-hidden>{long}</span>
      {fits ? long : short}
    </span>
  );
}
