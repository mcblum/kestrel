import { useApp } from '../store.ts';

export function FollowupCount() {
  const count = useApp(s => s.followups?.rows.filter(row => !row.followupArchived).length ?? 0);
  if (!count) return null;
  const label = `${count} saved followup${count === 1 ? '' : 's'}`;
  return <span className="link-count fu-nav-count" aria-label={label} title={label}>{count}</span>;
}
