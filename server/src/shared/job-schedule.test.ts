import { expect, it } from 'vitest';
import { catchUpWindow, dueOccurrence, nextOccurrence, occurrencesOf, scheduleProblem, scheduleWords, upcoming } from '@kestrel/agent-contract/shared/job-schedule';

const base = { from: '2026-01-06T02:00', zone: 'UTC' };
const start = Date.parse('2026-01-06T02:00Z');

it.each([
  ['FREQ=MINUTELY;INTERVAL=15', 'Every 15 minutes', '2026-01-06T02:15Z'],
  ['FREQ=HOURLY;INTERVAL=2', 'Every 2 hours at :00 past the hour', '2026-01-06T04:00Z'],
  ['FREQ=DAILY;INTERVAL=2', 'Every 2 days at 02:00', '2026-01-08T02:00Z'],
  ['FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;BYHOUR=2;BYMINUTE=0', 'Every other Tuesday at 02:00', '2026-01-20T02:00Z'],
  ['FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=6,18;BYMINUTE=0', 'Every weekday at 06:00 and 18:00', '2026-01-06T06:00Z'],
  ['FREQ=MONTHLY;BYDAY=-1FR;BYHOUR=9;BYMINUTE=0', 'The last Friday of every month at 09:00', '2026-01-30T09:00Z'],
  ['FREQ=MONTHLY;BYMONTHDAY=-1', 'Every month on the last day of the month at 02:00', '2026-01-31T02:00Z'],
])('evaluates and describes %s', (rule, words, following) => {
  const schedule = { ...base, rule };
  const at = Date.parse(following);
  const next = { at, id: String(at / 60_000) };
  expect(scheduleProblem(schedule)).toBeNull();
  expect(nextOccurrence(schedule, start)).toEqual(next);
  expect([...occurrencesOf(schedule, start + 1, at)]).toEqual([next]);
  expect(dueOccurrence(schedule, at)).toEqual(next);
  expect(upcoming(schedule, start, 3)).toHaveLength(3);
  expect(scheduleWords(schedule)).toBe(words);
});

it.each([
  ['2026-03-07T02:30', '2', '2026-03-09T07:30Z', '2026-03-10T07:30Z'],
  ['2026-10-31T01:30', '1', '2026-11-01T06:30Z', '2026-11-02T07:30Z'],
])('uses the first repeated time and skips nonexistent wall time around %s', (from, hour, next, following) => {
  const schedule = { from, zone: 'America/Chicago', rule: `FREQ=DAILY;BYHOUR=${hour};BYMINUTE=30` };
  const at = Date.parse(next);
  expect(upcoming(schedule, Date.parse(from + 'Z') + 7 * 3_600_000, 2).map(item => item.at))
    .toEqual([at, Date.parse(following)]);
  expect(catchUpWindow(schedule, at)).toBe((Date.parse(following) - at) / 2);
});

it.each([
  [{ rule: 'FREQ=MINUTELY;INTERVAL=14' }, /15 minutes/],
  [{ rule: 'FREQ=HOURLY;BYMINUTE=0,10' }, /15 minutes/],
  [{ rule: 'FREQ=MINUTELY;INTERVAL=17', zone: 'America/Chicago' }, /15 minutes/],
  [{ rule: 'FREQ=DAILY;BYHOUR=0,23;BYMINUTE=0,55' }, /15 minutes/],
  [{ rule: 'FREQ=DAILY;COUNT=4' }, /supported/],
  [{ rule: 'FREQ=WEEKLY;BYDAY=-1FR' }, /monthly/],
  [{ rule: 'FREQ=MONTHLY;BYDAY=5FR;BYMONTHDAY=1' }, /matching dates/],
  [{ from: '2026-02-30T00:00' }, /valid start date/],
  [{ zone: '+01:00' }, /named time zone/],
  [{ zone: 'Unknown/Zone' }, /recognized time zone/],
])('refuses %j', (patch, reason) => {
  expect(scheduleProblem({ ...base, rule: 'FREQ=DAILY', ...patch })).toMatch(reason);
});

it('preserves the subdaily phase when searching far from the start', () => {
  const schedule = { ...base, rule: 'FREQ=MINUTELY;INTERVAL=19' };
  const at = start + 100_000 * 19 * 60_000;
  expect(nextOccurrence(schedule, at - 1).at).toBe(at);
  expect(dueOccurrence(schedule, at)?.at).toBe(at);
});
