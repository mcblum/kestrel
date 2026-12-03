import { DAILY_STORY_TITLE_LIMIT } from '@kestrel/server/bearings-limits';
import type { BearingsMomentRow, BearingsView } from '@kestrel/server/bearings-status';
import { workPeriodBounds } from './liveView.ts';

export function briefHeadline(row: BearingsMomentRow) {
  if (row.brief) return row.brief.headline;
  return row.objective === 'Code reviews' ? row.text : row.objective || row.title;
}

/** Older stories can have longer titles. Keep the abbreviation on the card alone. */
export function cardTitle(title: string): string {
  const characters = [...title];
  return characters.length <= DAILY_STORY_TITLE_LIMIT ? title
    : characters.slice(0, DAILY_STORY_TITLE_LIMIT - 1).join('').trimEnd() + '…';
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

function groupStories(rows: BearingsMomentRow[], limit: number): DailyStory[] {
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
    const title = family(group.outcomes[0]!);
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
  const [start, end] = workPeriodBounds('yesterday', now);
  // Older records have no topic or resolution link; show only recent follow-ups.
  const legacyCutoff = new Date(end);
  legacyCutoff.setDate(legacyCutoff.getDate() - 7);
  const hidden = new Set(view.hiddenBearings);
  const outcomes: BearingsMomentRow[] = [];
  const threads = new Map<string, BearingsMomentRow>();
  for (const row of view.moments) {
    if (row.bearingId && hidden.has(row.bearingId)) continue;
    const key = row.brief
      ? JSON.stringify([row.projectId, row.brief.topic.toLowerCase()])
      : JSON.stringify(['legacy', row.sessionId, row.objective]);
    const role = row.brief?.role;
    if (row.at >= start && row.at < end &&
      (role ? role === 'outcome' || role === 'resolved' : (row.completed ?? row.kind === 'change'))) {
      outcomes.push(row);
    }
    // Explicit resolution is evidence about a follow-up. A later unrelated change is not.
    if (!threads.has(key) && (role === 'resolved' || role === 'open' || (!role && row.kind === 'deferred' && !row.completed && row.at >= legacyCutoff.getTime()))) threads.set(key, row);
  }
  return { date: new Date(start), stories: groupStories(outcomes, Math.max(1, Math.min(limit, MAX_DAILY_STORIES))), open: [...threads.values()].filter(row => !row.dismissed && row.brief?.role !== 'resolved') };
}
