import type { FollowupRow } from '@kestrel/server/followups';
import { dailyPeriod, type DailyFeature, type BearingsMomentRow, type BearingsView } from '@kestrel/server/bearings-status';

export function briefHeadline(row: BearingsMomentRow) {
  if (row.brief) return row.brief.headline;
  return row.objective === 'Code reviews' ? row.text : row.objective || row.title;
}

const MAX_DAILY_STORIES = 5;


function family(row: BearingsMomentRow) {
  if (row.objective === 'Code reviews') return 'Code reviews';
  if (row.brief?.role === 'resolved') return 'Completed follow-ups';
  return row.kind === 'decision' ? 'Decisions' : 'Delivered work';
}

export interface DailyStory {
  id: string;
  title: string;
  outcomes: BearingsMomentRow[];
}

function groupStories(rows: BearingsMomentRow[], limit: number, progress: boolean): DailyStory[] {
  const initiatives = new Map<string, DailyStory>();
  for (const row of rows.sort((a, b) => b.at - a.at)) {
    const objective = row.objective?.normalize('NFKC').trim().replace(/\s+/g, ' ');
    const name = objective || row.brief?.topic || row.title || family(row);
    const key = name.normalize('NFKC').toLowerCase();
    const existing = initiatives.get(key);
    if (existing) existing.outcomes.push(row);
    else initiatives.set(key, { id: key, title: name, outcomes: [row] });
  }
  let groups = [...initiatives.values()];
  if (groups.length <= limit) return groups;

  // Keep the largest named initiatives. Fold smaller ones into broader activity categories.
  groups.sort((a, b) => b.outcomes.length - a.outcomes.length);
  const broader = new Map<string, DailyStory>();
  while (groups.length && groups.length + broader.size > limit) {
    const group = groups.pop()!;
    const title = progress ? 'Work in progress' : family(group.outcomes[0]!);
    const key = title.toLowerCase();
    const category = broader.get(key) ?? groups.find(candidate => candidate.id === key) ?? { id: key, title, outcomes: [] };
    if (category !== group) {
      if (!broader.has(key)) groups = groups.filter(candidate => candidate !== category);
      for (const row of group.outcomes) category.outcomes.push(row);
    }
    broader.set(key, category);
  }
  groups = [...groups, ...broader.values()];
  if (groups.length > limit) {
    groups.sort((a, b) => b.outcomes.length - a.outcomes.length);
    const rest = groups.splice(limit - 1);
    groups.push({ id: 'combined', title: limit === 1 ? 'Work outcomes' : 'Other outcomes', outcomes: rest.flatMap(group => group.outcomes) });
  }
  for (const group of groups) group.outcomes.sort((a, b) => b.at - a.at);
  return groups.sort((a, b) => b.outcomes[0]!.at - a.outcomes[0]!.at);
}

export function dailyBrief(view: BearingsView, now: Date, limit = MAX_DAILY_STORIES) {
  const { date, end, monday } = dailyPeriod(now);
  const start = date.getTime();
  // Older records have no topic or resolution link; show only recent follow-ups.
  const legacyCutoff = new Date(end);
  legacyCutoff.setDate(legacyCutoff.getDate() - 7);
  const hidden = new Set(view.hiddenBearings);
  const outcomes: BearingsMomentRow[] = [];
  const progress: BearingsMomentRow[] = [];
  const threads = new Map<string, BearingsMomentRow>();
  for (const row of view.moments) {
    if (row.bearingId && hidden.has(row.bearingId)) continue;
    const key = row.brief
      ? JSON.stringify([row.projectId, row.brief.topic.toLowerCase()])
      : JSON.stringify(['legacy', row.sessionId, row.objective]);
    const role = row.brief?.role;
    if (row.at >= start && row.at < end && role !== 'omit') {
      if (role ? role === 'outcome' || role === 'resolved' : (row.completed ?? row.kind === 'change')) outcomes.push(row);
      else progress.push(row);
    }
    // Explicit resolution is evidence about a follow-up. A later unrelated change is not.
    if (!threads.has(key) && (role === 'resolved' || role === 'open' || (!role && row.kind === 'deferred' && !row.completed && row.at >= legacyCutoff.getTime()))) threads.set(key, row);
  }
  return { date, end, heading: monday ? 'Friday through Sunday' : 'Yesterday', progressOnly: !outcomes.length, stories: groupStories(outcomes.length ? outcomes : progress, Math.max(1, Math.min(limit, MAX_DAILY_STORIES)), !outcomes.length), open: [...threads.values()].filter(row => !row.dismissed && row.brief?.role !== 'resolved') };
}

/** Only checklists from the contributing exchanges belong under a feature. */
export function recapSteps(feature: DailyFeature, rows: readonly FollowupRow[]) {
  const matched = rows.filter(row => feature.sessions.some(session =>
    session.id === row.sessionId && session.turns.some(turn => turn === row.turn || row.anchors?.includes(turn))));
  const lists = matched.filter(row => !row.followupArchived && row.items.some(item => !item.checked));
  // Use the written next step while the whole checklist is open. Once the user
  // checks off or archives work, only show what the current lists still owe.
  const unchanged = matched.every(row => !row.followupArchived && row.items.every(item => !item.checked));
  const pending = lists.flatMap(row => {
    const open = row.items.filter(item => !item.checked);
    const parents = open.filter(item => !item.depth);
    return (parents.length ? parents : open).map(item => item.text);
  });
  const next = unchanged && feature.next ? feature.next : [...new Set(pending)].slice(0, 3).join(' · ');
  return { next, lists };
}
