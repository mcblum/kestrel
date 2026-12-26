// Scheduled jobs in the one funnel (@kestrel/held; Matt, 2026-12-20): Pause and resume of a job, and a pre-flight,
// Run now or a test run on a computer of its list the person chooses, carried out on that computer by the same handler wherever it
// was asked. A private job (its project kept off Kestrel Connect) stays on its own computer: a security rule.
import { Refused } from '@kestrel/agent-contract/core';
import type { HeldFunnel } from '@kestrel/held';
import type { JobsService } from './service.ts';

/** What the job operations need where they are carried out. */
export interface JobOpsDeps {
  /** The jobs of this computer, null until scheduled jobs have started here. */
  jobs: () => Pick<JobsService, 'read' | 'edit' | 'privateJob' | 'preflightHere' | 'runHere' | 'exists'> | null;
  /** Refused when this computer takes no starts from other devices now (an update under way, or turned off). */
  mayStart: () => Promise<void>;
}

const PRIVATE = 'This job stays on its own computer: its project is kept off Kestrel Connect.';

export function registerJobOps(held: HeldFunnel, deps: JobOpsDeps): void {
  const jobs = () => {
    const found = deps.jobs();
    if (!found) throw new Refused('Scheduled jobs are unavailable on this computer.');
    return found;
  };
  held
    // A job is account data, so every computer that has it holds it; a private one only its own computer has.
    .holdersOf('job', async (id) => ((await deps.jobs()?.exists(id)) ? { here: true } : null))
    .handle('job.pause', async (args) => {
      const job = await jobs().read(args.jobId);
      if (await jobs().privateJob?.(job)) throw new Refused(PRIVATE);
      await jobs().edit(job.id, { paused: args.paused });
      return { paused: args.paused };
    })
    .handle('job.preflight', (args, from) => {
      const preflight = jobs().preflightHere;
      if (!preflight) throw new Refused('Job pre-flight is unavailable on this computer.');
      return preflight(args.jobId, from !== null);
    })
    .handle('job.run', async (args, from) => {
      const run = jobs().runHere;
      if (!run) throw new Refused('Scheduled job runs are unavailable on this computer.');
      if (from !== null) await deps.mayStart();
      return run(args.jobId, args.runId, from !== null);
    });
}
