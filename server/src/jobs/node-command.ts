import { Refused } from '@kestrel/agent-contract/refused';
import type { NodeJobsArgs } from '@kestrel/agent-contract/shared/node-commands';
import type { JobsService } from './service.ts';

export async function nodeJobs(service: JobsService | undefined, args: NodeJobsArgs): Promise<string> {
  if (!service) throw new Refused('Scheduled jobs are unavailable on this node.');
  const jobs = await service.view();
  if (args.action === 'list') {
    return jobs.map((job) => {
      const next = job.nextRun ? new Date(job.nextRun.at).toISOString() : 'Disabled';
      const latest = job.runRows.find(row => row.outcome !== 'running')?.outcome ?? 'No completed runs';
      return `${job.def.name} · ${job.scheduleText} · ${next} · ${job.on.map((id) => service.nameOf(id)).join(', ')} · ${latest}`;
    }).join('\n') || 'No scheduled jobs.';
  }
  const matches = jobs.filter((job) => job.def.name.toLowerCase() === args.name.toLowerCase());
  if (matches.length !== 1) throw new Refused(matches.length ? 'More than one job has that name.' : 'No scheduled job has that name.');
  const job = matches[0]!;
  if (args.action === 'preflight') {
    if (!service.preflightHere) throw new Refused('Job pre-flight is unavailable on this node.');
    const lines = await service.preflightHere(job.id);
    return lines.map(({ check, ok, detail }) => `${ok ? 'Pass' : 'Fail'} · ${check} · ${detail}`).join('\n');
  }
  await service.edit(job.id, { paused: args.action === 'pause' });
  return `${args.action === 'pause' ? 'Disabled' : 'Enabled'} “${job.def.name}”.`;
}
