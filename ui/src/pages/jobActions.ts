import type { JobPreflightLine } from '@kestrel/server/job-preflight';
import { act, call } from '../store.ts';
import { toasts } from '../toasts.ts';

export const jobPath = (id: string) => `/api/jobs/${encodeURIComponent(id)}`;
export const jsonBody = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export type PreflightResults = { machine: string; lines: JobPreflightLine[] }[];
export const preflightJob = (id: string) => call<PreflightResults>(`${jobPath(id)}/preflight`, { method: 'POST' });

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
