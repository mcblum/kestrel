import { filterChips, type FilterCounts, type Filters } from '@kestrel/agent-contract/shared/status';

/**
 * The status tabs of a sessions list, with their counts. Its search is in the selection bar under them
 * (SessionTable's `search`, design/session-search), as a listing with no filter toolbar has it.
 */
export function FilterBar({ counts, filters, onChange, showCompleted }: { showCompleted?: boolean; counts: FilterCounts; filters: Filters; onChange: (next: Filters) => void }) {
  return (
    <div className="inbox-controls">
      <div className="chips inbox-tabs" role="group" aria-label="Filter by status">
        {filterChips(counts, showCompleted).map((chip) => (
          <button key={chip.key} type="button" className={`chip${filters.status === chip.key ? ' selected' : ''}`} aria-pressed={filters.status === chip.key} onClick={() => onChange({ ...filters, status: chip.key })}>
            {chip.label} <span className="chip-count">{chip.count}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
