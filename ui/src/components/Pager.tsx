// Previous and Next with the place between them, for what is paged where it stands: a section of the Overview, the open
// questions of a pinned followup. Left and Right page while the focus is in it, and nowhere else.
import type { KeyboardEvent } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import '../styles/pager.css';

interface Props {
  /** What is paged, for the group. */
  label: string;
  /** Where it is: "2 of 8". */
  status: React.ReactNode;
  previous: string;
  next: string;
  first: boolean;
  last: boolean;
  onStep: (by: -1 | 1) => void;
}

export function Pager({ label, status, previous, next, first, last, onStep }: Props) {
  // An end stays focusable, so that reaching it does not lose the keyboard's place.
  const step = (by: -1 | 1) => {
    if (!(by === -1 ? first : last)) onStep(by);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    step(event.key === 'ArrowLeft' ? -1 : 1);
  };
  return <div className="overview-pager" role="group" aria-label={label} onKeyDown={onKeyDown}>
    <span role="status">{status}</span>
    <button type="button" className="icon-button inbox-row-menu" aria-label={previous} title={previous} aria-disabled={first} onClick={() => step(-1)}><ChevronLeft aria-hidden /></button>
    <button type="button" className="icon-button inbox-row-menu" aria-label={next} title={next} aria-disabled={last} onClick={() => step(1)}><ChevronRight aria-hidden /></button>
  </div>;
}
