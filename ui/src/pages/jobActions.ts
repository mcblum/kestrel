import { nowRunId } from '@kestrel/agent-contract/workflows';
import type { JobPreflightLine } from '@kestrel/factories';
import { act, call } from '../store.ts';
import { toasts } from '../toasts.ts';

export const jobPath = (id: string) => `/api/jobs/${encodeURIComponent(id)}`;
export const jsonBody = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export type PreflightResults = { machine: string; lines: JobPreflightLine[] }[];
export const preflightJob = (id: string) => call<PreflightResults>(`${jobPath(id)}/preflight`, { method: 'POST' });

/** How a run is started by hand: `now` counts as the job's latest run, `test` leaves how the job is doing as it is. */
export type StartKind = 'now' | 'test';
export const newRunId = (kind: StartKind) => kind === 'now' ? nowRunId(crypto.randomUUID()) : crypto.randomUUID();
/** Starts a run on one of the job's computers; undefined when it was refused, whose reason is shown. */
export const startJob = (id: string, machine: string, runId: string) =>
  act(() => call<{ sessionId: string }>(`${jobPath(id)}/run`, jsonBody('POST', { machine, runId })));

export async function changeJobs(ids: string[], action: 'pause' | 'resume' | 'delete', announce = true) {
  const results = await Promise.all(ids.map(async (id) => {
    const result = await act(() => action === 'delete' ? call(jobPath(id), { method: 'DELETE' })
      : call(`${jobPath(id)}/${action}`, { method: 'POST' }));
    return result === undefined ? [] : [id];
  }));
  const changed = results.flat();
  if (announce && changed.length && action !== 'delete') {
    toasts.show(`${action === 'pause' ? 'Disabled' : 'Enabled'} ${changed.length} ${changed.length === 1 ? 'job' : 'jobs'}`,
      () => changeJobs(changed, action === 'pause' ? 'resume' : 'pause', false));
  }
}

export interface FailedJob { id: string; name: string; occurrence: string; computer: string | null }
/** Clears these jobs' errors: the runs stay in the history. Undo shows them again. */
export async function clearFailures(jobs: readonly FailedJob[], cleared = true) {
  const results = await Promise.all(jobs.map(async (job) =>
    await act(() => call(`${jobPath(job.id)}/clear`, jsonBody('POST', { occurrence: job.occurrence, computer: job.computer, cleared }))) === undefined ? [] : [job]));
  const done = results.flat();
  if (cleared && done.length) toasts.show(done.length === 1 ? `Cleared the error of ${done[0]!.name}` : `Cleared the errors of ${done.length} jobs`, () => clearFailures(done, false));
}
