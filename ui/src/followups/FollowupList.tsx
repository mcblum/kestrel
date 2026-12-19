import type { ReactNode } from 'react';
import type { Followup } from '@kestrel/agent-contract/model';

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
    return <ul className={depth === 0 ? className : undefined}>{rows}</ul>;
  }
  return level(0);
}
