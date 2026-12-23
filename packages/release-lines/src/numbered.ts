// Cuts of versions that are numbers but not semver (`1.4`, `1.4.2.7`, `2026.04.09`, `57`), beside next.ts's semver
// rules: what comes next on a line, and whether a version belongs to it. Pure.

import type { CutLine, Proposal } from './next.ts';
import type { LineNumbers } from './semver.ts';
import { compareVersionText, nextNumbered, numbersOf, numbersOfLine, versionFormatOf, type Today } from './version-text.ts';

const next = (version: string | null): readonly Proposal[] => (version === null ? [] : [{ kind: 'next', version }]);

/** The first version of `line`, written with as many numbers as `current`. */
const firstOfLine = (current: string, line: LineNumbers): string => [line.major, line.minor, ...numbersOf(current)!.slice(2).map(() => 0)].join('.');

/** Whether a line still says an older version than its own first: the one it was branched with. */
export const awaitsFirstNumbered = (current: string, line: LineNumbers): boolean =>
  numbersOfLine(current, line) === false && compareVersionText(current, firstOfLine(current, line)) === -1;

/** The next version of a numbered line, or null when `current` is a newer version of another line. */
function onNumberedLine(current: string, line: LineNumbers, today: Today): readonly Proposal[] | null {
  const own = numbersOfLine(current, line);
  if (own === null) return next(nextNumbered(current, today));
  if (!own) return awaitsFirstNumbered(current, line) ? [{ kind: 'first-release', version: firstOfLine(current, line) }] : null;
  if (numbersOf(current)!.length === 2) return next(`${current}.1`);
  const candidate = nextNumbered(current, today);
  return next(candidate !== null && numbersOfLine(candidate, line) ? candidate : null);
}

/** The first version of the next line after develop's: this month's for a date, else the next free second number. */
function nextLine(current: string, existing: readonly LineNumbers[], today: Today): LineNumbers | null {
  const parts = numbersOf(current)!;
  if (parts.length < 2 || current.includes('-')) return null;
  const calendar = versionFormatOf(current) === 'calendar';
  const major = calendar ? (parts[0]!.length === 2 ? today.year % 100 : today.year) : Number(parts[0]);
  const taken = (minor: number): boolean => existing.some(l => l.major === major && l.minor === minor);
  let minor = calendar ? today.month : Number(parts[1]) + 1;
  while (!calendar && taken(minor)) minor += 1;
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || taken(minor)) return null;
  return compareVersionText(firstOfLine(current, { major, minor }), current) === 1 ? { major, minor } : null;
}

/**
 * What a cut on `line` proposes after `current`, a version made of numbers. `branchOf` names the branch of a line a
 * new one could start (null when the project has one fixed release branch). Null when the line says a newer version of
 * another line.
 */
export function numberedProposals(current: string, line: CutLine, existing: readonly LineNumbers[], today: Today, branchOf: ((line: LineNumbers) => string) | null): readonly Proposal[] | null {
  if (line.kind === 'release') return onNumberedLine(current, line, today);
  const start = line.kind === 'develop' && branchOf ? nextLine(current, existing, today) : null;
  return [...next(nextNumbered(current, today)), ...(start && branchOf ? [{ kind: 'start-line' as const, version: firstOfLine(current, start), line: { ...start, branch: branchOf(start) } }] : [])];
}
