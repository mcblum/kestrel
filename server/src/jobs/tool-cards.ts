import { randomUUID } from 'node:crypto';
import type { ModelNamer } from '@kestrel/agent-contract';
import { AGENT_LABEL, Refused } from '@kestrel/agent-contract/core';
import { jobModeWords, type JobFields } from '@kestrel/factories';
import { scheduleWords } from '@kestrel/agent-contract/workflows';
import type { SuggestionKind } from '../suggestions/registry.ts';
import type { JobsService } from './service.ts';

import { JOB_CARD } from '@kestrel/agent-contract/core';

export function jobCard(service: () => JobsService, tell: (session: string, line: string) => void, nameOf: ModelNamer): SuggestionKind {
  return {
    kind: JOB_CARD,
    kestrelOnly: true,
    dismiss: 'deny',
    async propose(_ctx, args) {
      const jobs = service();
      const { action } = args;
      if (args.id !== undefined && (typeof args.id !== 'string' || !args.id.trim())) throw new Refused('Choose a job id from job_list.');
      const id = typeof args.id === 'string' ? args.id : undefined;
      const existing = id ? await jobs.read(id) : undefined;
      let draft;
      if (action === 'propose') {
        const { fields, privateJob, nextRuns } = await jobs.checkProposal(args, existing);
        const { def, schedule, on } = fields;
        draft = {
          title: `${existing ? 'Save change to' : 'Create job'} “${def.name}”?`,
          detail: [
            `Project: ${def.project}`,
            `Schedule: ${scheduleWords(schedule)} (${schedule.zone}, starting ${schedule.from})`,
            `${fields.paused ? 'Next runs when enabled' : 'Next runs'}: ${nextRuns.map(run => new Intl.DateTimeFormat('en', {
              timeZone: schedule.zone, dateStyle: 'medium', timeStyle: 'short',
            }).format(run.at)).join(' · ')}`,
            `Computers: ${on.map((machine) => jobs.nameOf(machine)).join(', ')}`,
            `Time limit: ${def.timeoutMinutes} min`,
            `Model: ${def.preset ?? (def.agent ? [AGENT_LABEL[def.agent], nameOf(def.agent, def.model ?? '')].join(' · ') : 'Default')}`,
            `Retry elsewhere: ${def.retryElsewhere ? 'Yes' : 'No'}`,
            `Tell when done: ${def.tellWhenDone ? 'Yes' : 'No'}`,
            jobModeWords(def),
            ...(def.skipUnless ? [`Runs only if: ${def.skipUnless}`] : []),
            ...(def.reuseSession ? ['Goes on in the last run’s session'] : []),
            `Needs: ${def.needs.join(', ') || 'None'}`,
            `Check: ${def.check ?? 'None'}`,
            ...(privateJob ? ['This job will stay on this computer.'] : []),
            '', 'Prompt', def.prompt,
          ].join('\n'),
          payload: { action, id, fields, privateJob },
          label: existing ? 'Save change' : 'Create job',
        };
      } else {
        if (!existing) throw new Refused('Choose an existing job.');
        const privateJob = await jobs.privateJob?.(existing) ?? false;
        if (action === 'run') {
          const machine = args.machine === undefined ? existing.on[0]! : jobs.resolveComputer(String(args.machine));
          jobs.requireRunComputer(existing, machine);
          if (privateJob && machine !== jobs.here()) throw new Refused('This job stays on this computer.');
          draft = { title: `Run a test of “${existing.def.name}” on ${jobs.nameOf(machine)}?`, payload: { action, id, machine, privateJob }, label: 'Run test' };
        } else if (action === 'pause' && typeof args.paused === 'boolean') {
          const label = args.paused ? 'Disable job' : 'Enable job';
          draft = { title: `${args.paused ? 'Disable' : 'Enable'} “${existing.def.name}”?`, payload: { action, id, paused: args.paused, privateJob }, label };
        } else {
          throw new Refused('Choose a scheduled job action.');
        }
      }
      const { label, ...card } = draft;
      return { type: 'show', draft: { ...card, buttons: [{ id: 'yes', label, primary: true }, { id: 'deny', label: 'Not now' }] } };
    },
    async press(ctx, suggestion, button) {
      const { action, id, machine, paused, fields } = suggestion.payload;
      if (button === 'deny') {
        const line = 'The user chose Not now for the scheduled job action.';
        if (action === 'run') tell(ctx.sessionId, line);
        return { state: 'dismissed', line };
      }
      const jobs = service();
      if (action === 'run') {
        try {
          const job = await jobs.read(String(id));
          jobs.requireRunComputer(job, String(machine));
          const result = await jobs.action(job.id, 'job.run', { machine, runId: randomUUID() }) as { sessionId: string };
          tell(ctx.sessionId, `The user approved the scheduled job test. It started as session ${result.sessionId}.`);
          return { state: 'answered', line: 'Started the scheduled job test.', opens: result.sessionId };
        } catch (error) {
          tell(ctx.sessionId, `The user approved the scheduled job test, but it could not start. ${error instanceof Error ? error.message : String(error)}`);
          throw error;
        }
      }
      if (action === 'pause') {
        await jobs.edit(String(id), { paused });
        return { state: 'answered', line: paused ? 'Disabled the scheduled job.' : 'Enabled the scheduled job.' };
      }
      const definition = fields as JobFields;
      jobs.requireKnownComputers(definition.on);
      if (typeof id === 'string') await jobs.edit(id, { def: definition.def, schedule: definition.schedule, on: definition.on });
      else await jobs.create({ ...definition });
      return { state: 'answered', line: id ? 'Saved the scheduled job change.' : 'Created the scheduled job.' };
    },
  };
}
