import { useApp } from '../store.ts';

export const useFollowupCount = () => useApp(s => s.followups?.rows.filter(row => !row.followupArchived).length ?? 0);

export function FollowupCount() {
  const count = useFollowupCount();
  if (!count) return null;
  const label = `${count} saved followup${count === 1 ? '' : 's'}`;
  return <span className="link-count fu-nav-count" aria-label={label} title={label}>{count}</span>;
}
