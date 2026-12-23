// Which of a project's tags names the current version, as far as their names say (release-lines-plan.md, B.13). One rule
// for both sides: a line is read by it, and a cut is refused when the tag it would make would not be the one read.

import { matchTag, newestTagFor, versionTextOfTag } from './pattern.ts';
import { compareVersions, formatVersion, parseVersion, type LineNumbers } from './semver.ts';
import { compareVersionText, numbersOfLine, versionFormatOf } from './version-text.ts';

export interface TagVersion {
  readonly tag: string;
  readonly version: string;
}

function newestOfAll(pattern: string, tags: readonly string[]): TagVersion | null {
  let best: { tag: string; version: NonNullable<ReturnType<typeof matchTag>> } | null = null;
  for (const tag of tags) {
    const version = matchTag(pattern, tag);
    if (version && (!best || compareVersions(version, best.version) > 0)) best = { tag, version };
  }
  return best && { tag: best.tag, version: formatVersion(best.version) };
}

/** The newest of versions that can all be ordered, or null when two of them cannot. */
function newestOrdered(tagged: readonly TagVersion[]): TagVersion | null {
  let best: TagVersion | null = null;
  for (const t of tagged) {
    const order = best ? compareVersionText(t.version, best.version) : 1;
    if (order === null) return null;
    if (order > 0) best = t;
  }
  return best;
}

/**
 * The newest version among `tags`, or null when their names do not say. A version with an order always goes before a
 * name without one. Dates that are not semver (leading zeros, a year and month) go by date, though their neighbours can
 * be semver; otherwise semver goes first, and numbers of other lengths (`1.5` beside `1.4.1`) count unless they only
 * name a run of semver tags (`v1` moved along `v1.4.2`).
 */
export function newestTagByName(pattern: string, tags: readonly string[], line: LineNumbers | null): TagVersion | null {
  const all = tags.flatMap((tag) => {
    const version = versionTextOfTag(pattern, tag);
    return version !== null && versionFormatOf(version) !== null && (!line || parseVersion(version).ok || numbersOfLine(version, line) !== false) ? [{ tag, version }] : [];
  });
  const dotted = all.filter((t) => versionFormatOf(t.version) === 'dotted' && !all.some((o) => o !== t && parseVersion(o.version).ok && o.version.startsWith(`${t.version}.`)));
  const dates = all.filter((t) => versionFormatOf(t.version) === 'calendar');
  if (dates.some((t) => !parseVersion(t.version).ok)) {
    const newest = newestOrdered(dates);
    // 24.12 reads as a date and 24.13 does not: a project that only counts goes on past it.
    return newest && (newestOrdered([newest, ...dotted]) ?? newest);
  }
  const semver = line ? newestTagFor(pattern, tags, line) : newestOfAll(pattern, tags);
  if (semver) return newestOrdered([semver, ...dotted]) ?? semver;
  if (all.some((t) => parseVersion(t.version).ok)) return newestOrdered(dotted);
  return newestOrdered(all);
}
