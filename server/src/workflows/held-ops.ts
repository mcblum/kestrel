// Runs in the one funnel (@kestrel/held; Matt, 2026-12-20): where a run is held, and what Stop, every other control
// and a note do on the computer that runs it. Each domain registers its held operations in its own held-ops.ts.
import { Refused } from '@kestrel/agent-contract/core';
import type { RunNoteRequest } from '@kestrel/agent-contract/sessions';
import type { Run } from '@kestrel/agent-contract/workflows';
import type { HeldFunnel } from '@kestrel/held';
import { runIsMine } from '../shared/account-runs.ts';
import { controlOf } from './run-controls.ts';
import type { WorkflowRunner } from './runner.ts';
import type { RunLeads } from './run-lead.ts';

/** What the run operations need on the computer that holds a run. */
export interface RunOpsDeps {
  workspace: { runs: { get(id: string): Promise<Pick<Run, 'machine'> | null> } };
  /** This computer, as runs name the one that runs them. */
  machine: () => string;
  runner: Pick<WorkflowRunner, 'control'>;
  /** A note to a run under way (SessionRuntime.takeRunNote). */
  takeNote: (request: RunNoteRequest) => Promise<unknown>;
  /** What a run on another computer gives its lead session here (workflows/run-lead.ts). */
  leads: Pick<RunLeads, 'apply' | 'takeTicketAnswer'>;
}

/** The only definition: a run's route, tool, card or another computer's request all reach these. */
export function registerRunOps(held: HeldFunnel, deps: RunOpsDeps): void {
  held
    .holdersOf('run', async (id) => {
      const run = await deps.workspace.runs.get(id);
      if (!run) return null;
      return runIsMine(run, deps.machine()) ? { here: true } : { here: false, machine: run.machine };
    })
    .handle('run.stop', (args) => deps.runner.control(args.run, { type: 'stop', reason: args.reason?.trim().slice(0, 500) || 'Stopped by you.', ...(args.now ? { now: true as const } : {}) }))
    .handle('run.control', (args) => {
      const event = controlOf(args.control, { ...args });
      if (!event || event.type === 'stop') throw new Refused('That is not a control of a run.');
      return deps.runner.control(args.run, event);
    })
    .handle('run.note', (args) => deps.takeNote(args))
    // Asked of this computer by the run's, for a lead session here: carried out as for a local lead, once per key.
    .handle('run.lead', (args, from) => deps.leads.apply(args, from))
    // Asked of this computer by the lead's, for a run here: a ticket step card's answer, read by the step as its card.
    .handle('run.ticket', (args) => deps.leads.takeTicketAnswer(args));
}
