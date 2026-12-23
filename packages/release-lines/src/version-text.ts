// Versions as the exact text a project uses. Kestrel suggests a next version, and says which of two is newer, only for
// text it understands: semver, numbers separated by dots (any length, `1.4` or `1.4.2.7`), dates (`2026.04.09`,
// `2026-04-09`, `20260409`, `24.04`) and plain counters (`57`). For any other text a person types the version and
// nothing here claims an order. Numbers are compared as text, so none is too large. Pure: today's date is passed in.

import { compareVersions, parseVersion, VERSION_MAX, type LineNumbers } from './semver.ts';

/** A day as the caller's clock says it. */
export interface Today {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

export const todayOf = (date: Date): Today => ({ year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() });

export type VersionFormat = 'semver' | 'calendar' | 'dotted' | 'counter';

const NUMBERS = /^\d+(?:\.\d+)*$/;
const DASHED_DATE = /^\d{4}-\d{2}(?:-\d{2})?$/;

/** Why `text` cannot be a version at all, in any project, or null: it is one line of text, kept exactly as typed. */
export function versionTextProblem(text: string): string | null {
  if (typeof text !== 'string') return 'A version must be text, such as 1.4.0.';
  if (text === '') return 'Enter a version, such as 1.4.0.';
  if (text.length > VERSION_MAX) return `A version can be at most ${VERSION_MAX} characters.`;
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(text)) return 'A version is one line of text, with no line breaks or control characters.';
  if (text.trim() !== text) return 'A version cannot start or end with a space.';
  return null;
}

/** The numbers of a version made only of numbers, as written (leading zeros kept); null for any other text. */
export function numbersOf(text: string): readonly string[] | null {
  if (NUMBERS.test(text)) return text.split('.');
  return DASHED_DATE.test(text) ? text.split('-') : null;
}

const strip = (digits: string): string => digits.replace(/^0+(?=\d)/, '');

function compareNumbers(a: string, b: string): -1 | 0 | 1 {
  const [x, y] = [strip(a), strip(b)];
  if (x.length !== y.length) return x.length < y.length ? -1 : 1;
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Orders two lists of numbers part by part; a part one of them lacks counts as 0, so 1.4 and 1.4.0 are the same. */
function compareParts(a: readonly string[], b: readonly string[]): -1 | 0 | 1 {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const c = compareNumbers(a[i] ?? '0', b[i] ?? '0');
    if (c) return c;
  }
  return 0;
}

/** Whether both versions count the same way: `2026-04-09` or `20260409` says nothing about `2026.4`. */
function sameKind(a: string, b: string): boolean {
  if (a.includes('-') !== b.includes('-')) return false;
  return (numbersOf(a)!.length === 1) === (numbersOf(b)!.length === 1);
}

/** Which of two versions is newer (1: `a`), or null when Kestrel cannot tell. */
export function compareVersionText(a: string, b: string): -1 | 0 | 1 | null {
  const [x, y] = [parseVersion(a), parseVersion(b)];
  if (x.ok && y.ok) return compareVersions(x.value, y.value);
  const [m, n] = [numbersOf(a), numbersOf(b)];
  return m && n && sameKind(a, b) ? compareParts(m, n) : null;
}

const between = (digits: string, low: number, high: number): boolean => digits.length <= 2 && Number(digits) >= low && Number(digits) <= high;
const isYear = (digits: string): boolean => /^20\d\d$/.test(digits);

interface CalendarShape {
  readonly separator: '.' | '-' | '';
  readonly parts: readonly string[];
  /** A number after a full date, counting that day's releases. */
  readonly micro: string | null;
}

function calendarShape(text: string): CalendarShape | null {
  const compact = /^(20\d\d)(\d\d)(\d\d)$/.exec(text);
  if (compact) {
    const parts = compact.slice(1);
    return between(parts[1]!, 1, 12) && between(parts[2]!, 1, 31) ? { separator: '', parts, micro: null } : null;
  }
  const parts = numbersOf(text);
  if (!parts || parts.length < 2 || parts.length > 4 || !between(parts[1]!, 1, 12)) return null;
  const separator = text.includes('-') ? '-' : '.';
  // A year and month alone looks like an ordinary 2026.2 unless the month has its two digits. A short year's months are
  // one rule from 01 to 12: 24.04 is followed by 24.12, which must not then count on to 24.13.
  if (parts.length === 2) {
    const calendar = isYear(parts[0]!) ? parts[1]!.length === 2 : /^[2-9]\d$/.test(parts[0]!) && parts[1]!.length === 2;
    return calendar ? { separator, parts, micro: null } : null;
  }
  if (!isYear(parts[0]!) || !between(parts[2]!, 1, 31)) return null;
  return { separator, parts: parts.slice(0, 3), micro: parts[3] ?? null };
}

/** The format Kestrel reads `text` as, or null when it understands none. A date wins over semver: 2026.12.9 is one. */
export function versionFormatOf(text: string): VersionFormat | null {
  if (calendarShape(text)) return 'calendar';
  if (parseVersion(text).ok) return 'semver';
  const numbers = numbersOf(text);
  return numbers ? (numbers.length === 1 ? 'counter' : 'dotted') : null;
}

const plusOne = (digits: string): string => {
  const next = String(BigInt(digits) + 1n);
  return digits.length > 1 && digits.startsWith('0') ? next.padStart(digits.length, '0') : next;
};

/** Today's date written the way `shape` writes its own: with or without leading zeros, as far as it shows. */
function datedLike(shape: CalendarShape, today: Today): string {
  const [year, month, day] = shape.parts;
  const padded = (part: string | undefined, other: string | undefined): boolean => shape.separator !== '.' || (part!.startsWith('0') || (part!.length === 2 && (other?.startsWith('0') ?? false)));
  const write = (n: number, pad: boolean): string => (pad ? String(n).padStart(2, '0') : String(n));
  const written = [year!.length === 2 ? String(today.year % 100).padStart(2, '0') : String(today.year)];
  // A month alone is read as one only when it shows its two digits.
  written.push(write(today.month, day === undefined || padded(month, day)));
  if (day !== undefined) written.push(write(today.day, padded(day, month)));
  return written.join(shape.separator);
}

function nextCalendar(current: string, shape: CalendarShape, today: Today): string | null {
  const dated = datedLike(shape, today);
  if (shape.micro === null) return compareVersionText(dated, current) === 1 ? dated : null;
  const days = compareParts(numbersOf(dated)!, shape.parts);
  if (days > 0) return `${dated}.${shape.micro.startsWith('0') ? '0'.repeat(shape.micro.length) : '1'}`;
  return days === 0 ? `${dated}.${plusOne(shape.micro)}` : null;
}

/**
 * The version after `current` for text made of numbers: today's date for a date (none when today has one already), the
 * last number plus one otherwise. Null when Kestrel cannot tell, and for semver, which next.ts counts by its own rules.
 */
export function nextNumbered(current: string, today: Today): string | null {
  const shape = calendarShape(current);
  if (shape) return nextCalendar(current, shape, today);
  const parts = numbersOf(current);
  return parts && !current.includes('-') ? [...parts.slice(0, -1), plusOne(parts.at(-1)!)].join('.') : null;
}

/** The first two numbers of a version, semver or numbers alone; null when it has none that can be counted. */
export function numbersOfVersion(text: string): LineNumbers | null {
  const parsed = parseVersion(text);
  if (parsed.ok) return { major: parsed.value.major, minor: parsed.value.minor };
  const parts = numbersOf(text);
  const [major, minor] = [Number(parts?.[0]), Number(parts?.[1] ?? 0)];
  return parts && Number.isSafeInteger(major) && Number.isSafeInteger(minor) ? { major, minor } : null;
}

/** Whether a version made of numbers is one of the line: its first two numbers are the line's. A plain counter names no line, so null. */
export function numbersOfLine(text: string, line: LineNumbers): boolean | null {
  const parts = numbersOf(text);
  if (!parts || parts.length < 2) return null;
  return compareNumbers(parts[0]!, String(line.major)) === 0 && compareNumbers(parts[1]!, String(line.minor)) === 0;
}
