import type { HTMLAttributes } from 'react';

const layouts = {
  table: { tag: 'table', className: 'listing-table' },
  grid: { tag: 'div', className: 'stable', role: 'table' },
  list: { tag: 'ul', className: 'inbox-list' },
} as const;

/** The shared listing surface. Callers own their columns and rows, using the semantics of the chosen layout. */
export function Listing({ layout = 'table', className, ...props }: HTMLAttributes<HTMLElement> & { layout?: keyof typeof layouts }) {
  const { tag: Element, className: surface, ...semantics } = layouts[layout];
  return <Element {...props} {...semantics} className={className ? `${surface} ${className}` : surface} />;
}
