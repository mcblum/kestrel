import type { ReactNode } from 'react';
import type { Followup } from '@kestrel/agent-contract/core';

/** Render outline order as nested lists, passing the original index to each item's controls. */
export function FollowupList({ items, renderItem, className, visible }: {
  items: Followup['items'];
  renderItem: (item: Followup['items'][number], index: number) => ReactNode;
  className?: string;
  visible?: ReadonlySet<number>;
}) {
  let next = 0;
  function level(depth: number): ReactNode {
    const rows = [];
    while (next < items.length && (items[next]!.depth ?? 0) >= depth) {
      const index = next++;
      const item = items[index]!;
      const childDepth = items[next]?.depth ?? 0;
      if (visible && !visible.has(index)) continue;
      rows.push(<li key={index}>
        {renderItem(item, index)}
        {childDepth > depth && level(childDepth)}
      </li>);
    }
    // A step whose own steps are all out of sight has no list under it.
    if (depth > 0 && !rows.length) return null;
    return <ul className={depth === 0 ? className : undefined}>{rows}</ul>;
  }
  return level(0);
}
