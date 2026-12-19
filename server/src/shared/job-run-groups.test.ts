import { describe, expect, it } from 'vitest';
import { jobRunsShown, sinceResult } from './job-run-groups.ts';
import { jobOutcomeWords, type JobRunStatus } from './account-jobs.ts';

const row = (occurrence: string, outcome: JobRunStatus, test = false) => ({ occurrence, at: Number(occurrence), outcome, test });

describe('reading a job’s recent runs', () => {
  it('hides only the job’s own nothing-to-do checks until they are asked for', () => {
    const rows = [row('10', 'skipped'), row('9', 'skipped'), row('8', 'checked'), row('7', 'missed'), row('6', 'skipped'), row('5', 'failed'), row('4', 'skipped', true), row('2', 'timed-out')];
    const hidden = jobRunsShown(rows, false);
    expect(hidden.shown.map((r) => r.occurrence)).toEqual(['8', '7', '5', '4', '2']);
    expect(hidden.skipped).toBe(3);
    expect(jobRunsShown(rows, true).shown.map((r) => r.occurrence)).toEqual(['10', '9', '8', '7', '6', '5', '4', '2']);
  });

  it('keeps the latest skip in sight when nothing else ran, and lists nothing when there were no runs', () => {
    expect(jobRunsShown([row('3', 'skipped'), row('2', 'skipped')], false)).toEqual({ shown: [row('3', 'skipped')], skipped: 2 });
    expect(jobRunsShown([], false)).toEqual({ shown: [], skipped: 0 });
  });

  it('names every result from its recorded outcome alone', () => {
    const outcomes: JobRunStatus[] = ['ok', 'failed', 'no-report', 'timed-out', 'preflight', 'missed', 'skipped', 'checked', 'running'];
    expect(outcomes.map(jobOutcomeWords)).toEqual(['Succeeded', 'Failed', 'No report', 'Timed out', 'Pre-flight failed', 'Missed', 'Skipped', 'Finished · report unavailable', 'Running']);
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
