// One option of a choice field whose action and consequence are each cut to two lines until it is opened. The cut is only
// drawn: the label keeps every word for a screen reader. Show more stands outside the label, so it never chooses.
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';

const LINES = 2;

export function ChoiceOption({ input, label, help, open, onToggle }: { input: ReactNode; label: string; help?: string; open: boolean; onToggle: () => void }) {
  const words = useRef<HTMLSpanElement>(null);
  const [overflows, setOverflows] = useState(false);
  const id = useId();
  useLayoutEffect(() => {
    const node = words.current!;
    // The whole height, cut or not, so an open option that fits again after a resize loses its toggle too.
    const measure = () => setOverflows([...node.children].some((part) => part.scrollHeight > LINES * parseFloat(getComputedStyle(part).lineHeight) + 1));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [label, help]);
  const said = open ? 'Show less' : 'Show more';
  const Arrow = open ? ChevronUp : ChevronDown;
  return <div className="wa-option wa-option-folds">
    <label>{input}<span id={id} ref={words} data-whole={open || undefined}><b>{label}</b>{help && <small>{help}</small>}</span></label>
    {overflows && <button type="button" className="link-button wa-option-more" aria-expanded={open} aria-controls={id} aria-label={`${said} for ${label}`} onClick={onToggle}>
      {said}<Arrow size={12} aria-hidden />
    </button>}
  </div>;
}
