// The line under a job's last run (design/run-review): what it did since, schedule decisions apart. Pure.
import type { JobRunRow } from '@kestrel/server/jobs';
import type { SinceResult } from '@kestrel/server/job-run-groups';
import { formatJobTime } from './JobScheduleFields.tsx';

/** "6 checks since then found nothing to do. Latest …" and, apart, the schedule's decisions since: missed or stopped by pre-flight. */
export function sinceWords(since: SinceResult<JobRunRow>, zone: string): string {
  const parts: string[] = [];
  const latest = since.quiet[0];
  if (latest) parts.push(`${since.quiet.length} ${since.quiet.length === 1 ? 'check' : 'checks'} since then found nothing to do. Latest ${formatJobTime(latest.at, zone)}.`);
  for (const outcome of ['missed', 'preflight'] as const) {
    const these = since.decisions.filter((row) => row.outcome === outcome);
    if (these.length) parts.push(`${these.length} ${outcome === 'missed' ? (these.length === 1 ? 'check was missed' : 'checks were missed') : (these.length === 1 ? 'check stopped at pre-flight' : 'checks stopped at pre-flight')}, latest ${formatJobTime(these[0]!.at, zone)}.`);
  }
  const unreported = since.unreported[0];
  if (unreported) parts.push(`${since.unreported.length} ${since.unreported.length === 1 ? 'run' : 'runs'} finished without a report here, latest ${formatJobTime(unreported.at, zone)}.`);
  return parts.join(' ') || 'Nothing has run since.';
}

