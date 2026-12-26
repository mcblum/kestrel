import * as rrule from 'rrule';

// Node loads the package's CommonJS entry, while Vite uses its ES module entry.
const RRule = rrule.RRule ?? (Reflect.get(rrule, 'default') as typeof rrule).RRule;

export interface JobSchedule {
  rule: string;
  zone: string;
  from: string;
  said?: string;
}

export interface JobOccurrence {
  id: string;
  at: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
export const JOB_MIN_INTERVAL_MINUTES = 15;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  const existing = formatters.get(zone);
  if (existing) return existing;
  const created = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  if (formatters.size >= 100) formatters.clear();
  formatters.set(zone, created);
  return created;
}

export function localMinute(at: number, zone: string): number {
  const parts = Object.fromEntries(formatter(zone).formatToParts(at).map(({ type, value }) => [type, value]));
  const date = new Date(0);
  date.setUTCFullYear(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
  date.setUTCHours(Number(parts.hour), Number(parts.minute));
  return +date;
}

/** The instant a wall-clock minute (as UTC milliseconds) is in `zone`, or null when that minute does not exist there. */
export function zonedMinute(wall: number, zone: string): number | null {
  const candidates = [wall - DAY, wall, wall + DAY].map((sample) => wall - (localMinute(sample, zone) - sample));
  const exact = candidates.filter((at) => localMinute(at, zone) === wall);
  if (exact.length) return Math.min(...exact);
  return null;
}

const weekdayNames = { MO: 'Monday', TU: 'Tuesday', WE: 'Wednesday', TH: 'Thursday', FR: 'Friday', SA: 'Saturday', SU: 'Sunday' };
const frequencies = { MINUTELY: 'minute', HOURLY: 'hour', DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month' };
const integerList = /^-?\d+(?:,-?\d+)*$/;
const keys = ['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTHDAY', 'BYHOUR', 'BYMINUTE'];
const floorReason = 'Leave at least 15 minutes between runs.';
const numbers = (value: string | undefined, fallback: number[]) => value ? value.split(',').map(Number) : fallback;
const partsOf = (rule: string) => Object.fromEntries(rule.split(';').map(part => part.split('='))) as Record<string, string>;
const floating = (schedule: JobSchedule) => new Date(`${schedule.from}:00Z`);
function recurrence(schedule: JobSchedule, near?: number) {
  const options = RRule.parseString(schedule.rule);
  const start = floating(schedule);
  const unit = options.freq === RRule.MINUTELY ? MINUTE : options.freq === RRule.HOURLY ? HOUR : 0;
  const period = unit * (options.interval ?? 1);
  // Move whole periods from the original anchor to avoid walking years of subdaily ticks.
  const shift = near !== undefined && period ? Math.max(0, Math.floor((near - +start) / period) - 1) * period : 0;
  return new RRule({ ...options, dtstart: new Date(+start + shift), bysecond: [0] }, true);
}


const gcd = (a: number, b: number): number => b ? gcd(b, a % b) : a;

const zoneJumps = new Map<string, number[]>();

function forwardJumps(zone: string, year: number): number[] {
  const key = JSON.stringify([zone, year]);
  const known = zoneJumps.get(key);
  if (known) return known;
  const jumps = new Set([0]);
  let previous: number | undefined;
  for (let month = 0; month <= 96; month++) {
    const at = Date.UTC(year, month, 1);
    const offset = (localMinute(at, zone) - at) / MINUTE;
    if (previous !== undefined && offset > previous) jumps.add(offset - previous);
    previous = offset;
  }
  const values = [...jumps];
  if (zoneJumps.size >= 100) zoneJumps.clear();
  zoneJumps.set(key, values);
  return values;
}

function intervalProblem(parts: Record<string, string>, start: Date, zone: string): string | null {
  const interval = Number(parts.INTERVAL ?? 1);
  const hours = numbers(parts.BYHOUR, Array.from({ length: 24 }, (_, i) => i));
  const jumps = forwardJumps(zone, start.getUTCFullYear());
  const minutely = parts.FREQ === 'MINUTELY';
  const minutes = numbers(parts.BYMINUTE, minutely ? Array.from({ length: 60 }, (_, i) => i) : [start.getUTCMinutes()]);
  const period = parts.FREQ === 'MINUTELY' ? interval : parts.FREQ === 'HOURLY' ? interval * 60 : 1440;
  const cycle = gcd(period, 1440);
  const anchor = start.getUTCHours() * 60 + (parts.FREQ === 'HOURLY' ? 0 : start.getUTCMinutes());
  const allowedHours = parts.BYHOUR || minutely || parts.FREQ === 'HOURLY' ? hours : [start.getUTCHours()];
  const slots = allowedHours.flatMap(hour => minutes.map(minute => hour * 60 + minute)).filter(slot =>
    parts.FREQ === 'MINUTELY' ? (slot - anchor) % cycle === 0
      : parts.FREQ !== 'HOURLY' || (slot - slot % 60 - anchor) % cycle === 0,
  );
  const sorted = [...new Set(slots)].sort((a, b) => a - b);
  if (!sorted.length) return 'The rule has no matching times.';
  const allowed = new Set(sorted);
  for (const jump of jumps) {
    for (const slot of sorted) {
      for (let gap = jump + 1; gap < jump + JOB_MIN_INTERVAL_MINUTES; gap++) {
        const next = slot + gap;
        if (!allowed.has(next % 1440)) continue;
        if (minutely && gap % interval !== 0) continue;
        if (parts.FREQ === 'HOURLY' && (Math.floor(next / 60) - Math.floor(slot / 60)) % interval !== 0) continue;
        if (next >= 1440 && (
          (parts.FREQ === 'DAILY' && interval > 1) ||
          (parts.FREQ === 'WEEKLY' && !parts.BYDAY?.includes(',')) ||
          (parts.FREQ === 'MONTHLY' && !parts.BYDAY && !parts.BYMONTHDAY?.includes(','))
        )) continue;
        return floorReason;
      }
    }
  }
  return null;
}

const problems = new Map<string, string | null>();

export function scheduleProblem(value: unknown): string | null {
  const schedule = value as JobSchedule | null;
  if (typeof schedule?.rule !== 'string' || schedule.rule.length > 1024) return 'Enter a recurrence rule.';
  if (typeof schedule.from !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(schedule.from) ||
      +schedule.from.slice(0, 4) < 100 || +schedule.from.slice(0, 4) > 9800) return 'Enter a start date and time.';
  const start = floating(schedule);
  if (!Number.isFinite(+start) || start.toISOString().slice(0, 16) !== schedule.from) return 'Enter a valid start date and time.';
  try {
    if (typeof schedule.zone !== 'string' || !schedule.zone || /^[+-]/.test(schedule.zone)) return 'Choose a named time zone.';
    formatter(schedule.zone);
  } catch {
    return 'Choose a recognized time zone.';
  }
  if (schedule.said !== undefined && (typeof schedule.said !== 'string' || schedule.said.length > 1000)) return 'Use at most 1,000 characters to describe the schedule.';
  const entries = schedule.rule.split(';');
  const parts = partsOf(schedule.rule);
  if (entries.length !== Object.keys(parts).length || entries.some(part => !/^[A-Z]+=[A-Z0-9,-]+$/.test(part)) ||
      Object.keys(parts).some(key => !keys.includes(key))) return 'Use each supported recurrence field at most once.';
  if (!Object.hasOwn(frequencies, parts.FREQ!)) return 'Choose a minute, hour, day, week, or month frequency.';
  if (parts.INTERVAL && (!/^\d+$/.test(parts.INTERVAL) || +parts.INTERVAL < 1 || +parts.INTERVAL > 1000)) {
    return 'Choose a whole interval from 1 to 1,000.';
  }
  for (const [key, min, max] of [['BYHOUR', 0, 23], ['BYMINUTE', 0, 59], ['BYMONTHDAY', -31, 31]] as const) {
    const list = parts[key];
    if (list && (!integerList.test(list) || numbers(list, []).some(n => n < min || n > max || (key === 'BYMONTHDAY' && !n)))) {
      return 'Choose valid hours, minutes, and days of the month.';
    }
  }
  if (parts.BYMONTHDAY && parts.FREQ === 'WEEKLY') return 'Days of the month cannot be used with a weekly frequency.';
  if (parts.BYDAY?.split(',').some(day => !/^(?:-?[1-5])?(?:MO|TU|WE|TH|FR|SA|SU)$/.test(day) ||
      (day.length > 2 && parts.FREQ !== 'MONTHLY'))) return 'Use valid weekdays. Numbered weekdays are for monthly rules.';
  const key = JSON.stringify([schedule.rule, schedule.from, schedule.zone]);
  if (problems.has(key)) return problems.get(key)!;
  let problem = intervalProblem(parts, start, schedule.zone);
  if (!problem) {
    const rule = recurrence(schedule);
    const first = rule.after(start, true);
    const second = first && rule.after(first);
    if (!second) problem = 'Choose a rule that repeats on matching dates.';
  }
  if (problems.size >= 100) problems.clear();
  problems.set(key, problem);
  return problem;
}

const occurrence = (at: number): JobOccurrence => ({ at, id: String(at / MINUTE) });

// A transition can move the wall clock backward. Include both offsets when looking near
// an instant, even if it lies in the second copy of a repeated time.
function wallBounds(at: number, zone: string) {
  const minute = Math.floor(at / MINUTE) * MINUTE;
  const walls = [-DAY, 0, DAY].map(delta => localMinute(minute + delta, zone) - delta);
  return { first: Math.min(...walls), last: Math.max(...walls) };
}

/** The library's UTC fields represent wall time. Skip gaps and use the first instant of a repeated minute. */
export function* occurrencesOf(schedule: JobSchedule, from: number, through: number): IterableIterator<JobOccurrence> {
  const zone = schedule.zone;
  const { first } = wallBounds(from, zone);
  const { last } = wallBounds(through, zone);
  const rule = recurrence(schedule, first);
  for (const wall of rule.between(new Date(first), new Date(last), true)) {
    const at = zonedMinute(+wall, zone);
    if (at !== null && at >= from && at <= through) yield occurrence(at);
  }
}

export function nextOccurrence(schedule: JobSchedule, now: number): JobOccurrence {
  const { first } = wallBounds(now, schedule.zone);
  const rule = recurrence(schedule, first);
  let wall = rule.after(new Date(first), true);
  while (wall) {
    const at = zonedMinute(+wall, schedule.zone);
    if (at !== null && at > now) return occurrence(at);
    wall = rule.after(wall);
  }
  throw new RangeError('The schedule has no next occurrence.');
}

export function dueOccurrence(schedule: JobSchedule, now: number): JobOccurrence | null {
  const { last } = wallBounds(now, schedule.zone);
  if (last < +floating(schedule)) return null;
  let horizon = DAY;
  for (;;) {
    const from = last - horizon;
    const rule = recurrence(schedule, from);
    let wall = rule.before(new Date(last), true);
    while (wall && +wall >= from) {
      const at = zonedMinute(+wall, schedule.zone);
      if (at !== null && at <= now) return occurrence(at);
      wall = rule.before(wall);
    }
    if (from <= +floating(schedule)) return null;
    horizon *= 4;
  }
}

export function upcoming(schedule: JobSchedule, now: number, n: number): JobOccurrence[] {
  return Array.from({ length: n }, () => {
    const next = nextOccurrence(schedule, now);
    now = next.at;
    return next;
  });
}

/** The occurrence of a run a person started, by the run's id: a test, or one that counts (`nowRunId`). */
export const testOccurrence = (id: string, at: number): JobOccurrence => ({ id: `t-${id}`, at });
/**
 * The run id of a Run now: a run the user starts that counts as the job's latest, where a test does not. The id itself
 * says so, so every computer that has the record reads it alike, and one from before Run now runs it as it runs a test.
 */
export const nowRunId = (id: string): string => `now-${id}`;
/** Whether a person started this occurrence (Run now or a test), rather than the schedule. */
export const startedByHand = (occurrence: string): boolean => occurrence.startsWith('t-');
/** Whether this occurrence is a test, which never stands for how the job is doing. */
export const isTestRun = (occurrence: string): boolean => startedByHand(occurrence) && !occurrence.startsWith('t-now-');
export const catchUpWindow = (schedule: JobSchedule, at: number): number => Math.min(DAY, (nextOccurrence(schedule, at).at - at) / 2);

const join = (values: string[]) => new Intl.ListFormat('en', { type: 'conjunction' }).format(values);
const pad = (n: number) => String(n).padStart(2, '0');
const ordinal = (n: number): string => n === -1 ? 'last' : n < 0 ? `${ordinal(-n)} to last` : `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;

export function scheduleWords(schedule: JobSchedule): string {
  const parts = partsOf(schedule.rule);
  const start = floating(schedule);
  const interval = Number(parts.INTERVAL ?? 1);
  const frequency = frequencies[parts.FREQ as keyof typeof frequencies];
  const weekdays = (parts.BYDAY ?? '').split(',').filter(Boolean);
  const days = join(weekdays.map(day => {
    const name = weekdayNames[day.slice(-2) as keyof typeof weekdayNames];
    return day.length > 2 ? `${ordinal(Number(day.slice(0, -2)))} ${name}` : name;
  }));
  const workweek = [...new Set(weekdays)].sort().join(',') === 'FR,MO,TH,TU,WE';
  const every = interval === 1 ? `every ${frequency}` : `every ${interval} ${frequency}s`;
  let words = every;
  if (parts.FREQ === 'WEEKLY' && interval <= 2 && weekdays.length === 1) words = `every ${interval === 2 ? 'other ' : ''}${days}`;
  else if (parts.FREQ === 'DAILY' && interval === 1 && workweek) words = 'every weekday';
  else if (parts.FREQ === 'WEEKLY' && interval === 1 && workweek) words = 'every weekday';
  else if (parts.FREQ === 'MONTHLY' && weekdays.length && weekdays.every(day => day.length > 2)) words = `the ${days} of ${every}`;
  else if (days) words += ` on ${days}`;
  if (parts.BYMONTHDAY || (parts.FREQ === 'MONTHLY' && !days)) {
    words += ` on the ${join(numbers(parts.BYMONTHDAY, [start.getUTCDate()]).map(ordinal))} day of the month`;
  }
  if (parts.FREQ === 'WEEKLY' && !days) words += ` on ${Object.values(weekdayNames)[(start.getUTCDay() + 6) % 7]}`;
  const hours = numbers(parts.BYHOUR, [start.getUTCHours()]);
  const minutes = numbers(parts.BYMINUTE, [start.getUTCMinutes()]);
  if (['DAILY', 'WEEKLY', 'MONTHLY'].includes(parts.FREQ ?? '')) {
    words += ` at ${join(hours.flatMap(hour => minutes.map(minute => `${pad(hour)}:${pad(minute)}`)))}`;
  } else {
    if (parts.FREQ === 'HOURLY' || parts.BYMINUTE) words += ` at ${join(minutes.map(minute => `:${pad(minute)}`))} past the hour`;
    if (parts.BYHOUR) words += ` during the hours starting at ${join(hours.map(hour => `${pad(hour)}:00`))}`;
  }
  return words[0]!.toUpperCase() + words.slice(1);
}
