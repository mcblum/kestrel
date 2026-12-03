import { useLayoutEffect, useRef, type ButtonHTMLAttributes } from 'react';
import { cardTitle } from './briefOutcomes.ts';

// Start at the design size. Only a heading that wraps beyond two lines needs a smaller font.
export function StoryHeading({ title, buttonProps }: { title: string; buttonProps?: ButtonHTMLAttributes<HTMLButtonElement> }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const text = cardTitle(title);
  useLayoutEffect(() => {
    const heading = ref.current!;
    let lastWidth = -1;
    const fit = () => {
      const width = heading.getBoundingClientRect().width;
      if (width === lastWidth) return;
      lastWidth = width;
      heading.style.removeProperty('font-size');
      const style = getComputedStyle(heading);
      const fits = () => heading.offsetHeight <= Math.ceil(2 * parseFloat(style.lineHeight));
      if (!width || fits()) return;

      // Find the largest whole-pixel size that fits. In a compressed card keep the text readable.
      let low = 28;
      let high = Math.floor(parseFloat(style.fontSize));
      while (low < high) {
        const size = Math.ceil((low + high) / 2);
        heading.style.fontSize = size + 'px';
        if (fits()) low = size;
        else high = size - 1;
      }
      heading.style.fontSize = low + 'px';
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(heading);
    return () => observer.disconnect();
  }, [text]);
  return <h3 ref={ref}>{buttonProps ? <button {...buttonProps}>{text}</button> : text}</h3>;
}
