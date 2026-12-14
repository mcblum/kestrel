import { Listing } from '../components/Listing.tsx';
import { ArrowUpRight } from 'lucide-react';
import type { JobRunRow } from '@kestrel/server/jobs';
import { opener, openSession } from '../route.ts';
import { formatJobTime } from './JobScheduleFields.tsx';

const outcomes: Record<JobRunRow['outcome'], string> = {
  running: 'Running', ok: 'Completed', failed: 'Failed', 'no-report': 'No report',
  'timed-out': 'Timed out', preflight: 'Pre-flight failed', missed: 'Missed', skipped: 'Skipped',
};
export function RunStatus({ run }: { run: JobRunRow }) {
  return <><span aria-hidden className={run.outcome === 'ok' ? 'job-ok' : run.outcome === 'running' || run.outcome === 'skipped' ? 'job-running' : 'job-error'}>● </span>{outcomes[run.outcome]}{run.test && <small>Test</small>}</>;
}

export function JobRecentRuns({ runs, zone, name }: { runs: JobRunRow[]; zone: string; name: (id: string) => string }) {
  return <section className="job-recent-runs">
    <h2>Recent runs</h2>
    {runs.length === 0 ? <div className="empty job-empty">No runs yet.</div> :
    <Listing><thead><tr><th>Started · {zone}</th><th>Outcome</th><th>Computer</th><th>Session</th></tr></thead>
      <tbody>{runs.map(run => <tr key={run.occurrence}>
        <td>{formatJobTime(run.at, zone)}</td><td><RunStatus run={run} /></td><td>{run.computer ? name(run.computer) : '—'}</td>
        <td>{run.sessionId ? <button className="link-button" {...opener(newTab => openSession(run.sessionId!, newTab))}>Open session <ArrowUpRight aria-hidden /></button> : '—'}</td>
      </tr>)}</tbody></Listing>}
  </section>;
}
