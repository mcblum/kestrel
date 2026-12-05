import { useLayoutEffect, useRef, type ButtonHTMLAttributes } from 'react';

// Start at the design size. Only a heading that wraps beyond two lines needs a smaller font.
export function StoryHeading({ title, buttonProps }: { title: string; buttonProps?: ButtonHTMLAttributes<HTMLButtonElement> }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const heading = ref.current!;
    const text = heading.firstElementChild!;
    let lastWidth = -1;
    const fit = () => {
      const width = heading.getBoundingClientRect().width;
      if (width === lastWidth) return;
      lastWidth = width;
      heading.style.removeProperty('font-size');
      const style = getComputedStyle(heading);
      // Measure the text inside the heading's reserved two-line space.
      const fits = () => text.getBoundingClientRect().height <= Math.ceil(2 * parseFloat(style.lineHeight));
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
  }, [title]);
  return <h3 ref={ref}>{buttonProps ? <button {...buttonProps}>{title}</button> : <span>{title}</span>}</h3>;
}
