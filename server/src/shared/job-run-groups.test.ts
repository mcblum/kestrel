import { describe, expect, it } from 'vitest';
import { jobRunItems, sinceResult } from './job-run-groups.ts';
import type { JobRunStatus } from './account-jobs.ts';

const row = (occurrence: string, outcome: JobRunStatus, test = false) => ({ occurrence, at: Number(occurrence), outcome, test });

describe('reading a job’s recent runs', () => {
  it('groups contiguous skips in place and never groups an unknown finish, a missed, timed-out or failed check with them', () => {
    const rows = [row('10', 'skipped'), row('9', 'skipped'), row('8', 'checked'), row('7', 'missed'), row('6', 'skipped'), row('5', 'failed'), row('4', 'skipped'), row('3', 'skipped'), row('2', 'timed-out')];
    const items = jobRunItems(rows);
    expect(items.map((i) => i.kind === 'quiet' ? `quiet:${i.rows.map((r) => r.occurrence).join(',')}` : i.row.occurrence))
      .toEqual(['quiet:10,9', '8', '7', '6', '5', 'quiet:4,3', '2']);
  });

  it('keeps a test run out of a group', () => {
    const items = jobRunItems([row('3', 'skipped'), row('2', 'skipped', true), row('1', 'skipped')]);
    expect(items.map((i) => i.kind)).toEqual(['run', 'run', 'run']);
  });

  it('says what came after the last run that did its work, schedule decisions apart, and a run under way', () => {
    const rows = [row('6', 'running'), row('5', 'skipped'), row('4', 'missed'), row('3', 'checked'), row('2', 'failed'), row('1', 'skipped'), row('0', 'ok', true)];
    const since = sinceResult(rows);
    expect(since.result?.occurrence).toBe('2');
    expect(since.quiet.map((r) => r.occurrence)).toEqual(['5']);
    expect(since.unreported.map((r) => r.occurrence)).toEqual(['3']);
    expect(since.decisions.map((r) => r.occurrence)).toEqual(['4']);
    expect(since.running?.occurrence).toBe('6');
    expect(sinceResult([row('1', 'skipped'), row('0', 'ok', true)])).toMatchObject({ result: null, running: null });
  });
});
