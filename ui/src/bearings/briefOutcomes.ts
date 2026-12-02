import type { BearingsMomentRow, BearingsView } from '@kestrel/server/bearings-status';
import { workPeriodBounds } from './liveView.ts';

export function briefHeadline(row: BearingsMomentRow) {
  if (row.brief) return row.brief.headline;
  return row.objective === 'Code reviews' ? row.text : row.objective || row.title;
}

export function dailyBrief(view: BearingsView, now: Date) {
  const [start, end] = workPeriodBounds('yesterday', now);
  // Older records have no topic or resolution link; show only recent follow-ups.
  const legacyCutoff = new Date(end);
  legacyCutoff.setDate(legacyCutoff.getDate() - 7);
  const hidden = new Set(view.hiddenBearings);
  const stories = new Map<string, BearingsMomentRow>();
  const threads = new Map<string, BearingsMomentRow>();
  for (const row of view.moments) {
    if (row.bearingId && hidden.has(row.bearingId)) continue;
    const key = row.brief
      ? JSON.stringify([row.projectId, row.brief.topic.toLowerCase()])
      : JSON.stringify(['legacy', row.sessionId, row.objective]);
    const role = row.brief?.role;
    if (row.at >= start && row.at < end && !stories.has(key) &&
      (role ? role === 'outcome' || role === 'resolved' : (row.completed ?? row.kind === 'change'))) {
      stories.set(key, row);
    }
    // Explicit resolution is evidence about a follow-up. A later unrelated change is not.
    if (!threads.has(key) && (role === 'resolved' || role === 'open' || (!role && row.kind === 'deferred' && !row.completed && row.at >= legacyCutoff.getTime()))) threads.set(key, row);
  }
  return { date: new Date(start), stories: [...stories.values()], open: [...threads.values()].filter(row => !row.dismissed && row.brief?.role !== 'resolved') };
}
