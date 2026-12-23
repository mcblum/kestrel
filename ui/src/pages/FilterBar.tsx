import { filterChips, type FilterCounts, type Filters } from '@kestrel/agent-contract/core';
import { PageHeaderTab } from './PageHeader.tsx';

/**
 * The status tabs of a sessions list, with their counts: the standard view tabs (docs/designs/listings.md), as Code
 * reviews has them. Its search is in the selection bar under them (SessionTable's `search`, design/session-search),
 * as a listing with no filter toolbar has it.
 */
export function FilterBar({ counts, filters, onChange, showCompleted }: { showCompleted?: boolean; counts: FilterCounts; filters: Filters; onChange: (next: Filters) => void }) {
  return (
    <div className="inbox-controls">
      <div className="local-tabs" role="group" aria-label="Filter by status">
        {filterChips(counts, showCompleted).map(({ key, label, count }) => (
          <PageHeaderTab key={key} label={label} selected={filters.status === key} aria-pressed={filters.status === key} onClick={() => onChange({ ...filters, status: key })}>
            <span className="chip-count">{count}</span>
          </PageHeaderTab>
        ))}
      </div>
    </div>
  );
}
