// Workstreams through the funnel (held/funnel.ts; Matt, 2026-12-20: "one account, one view"). A workstream is held by the
// computer whose tables hold it (the lead's); every other computer draws it from the heads it published (`heldOn`). Its
// live operations (its status, Stop all, delete, membership) are carried out there by these handlers, from whichever
// computer asked; its name, objective and archive are the account's arrangement and need none (workstreams-elsewhere.ts).
import type { Workspace } from '../workspace.ts';
import type { FindHolder, HeldFunnel } from '@kestrel/held';

export interface WorkstreamOpsDeps {
  workspace: Pick<Workspace, 'state' | 'view' | 'setWorkstreamStatus' | 'deleteWorkstream' | 'addBackToWorkstream'>;
  /** Stops every session of the workstream and what they started, here and on other computers; answers how many were reached. */
  stop(workstreamId: string): Promise<number>;
  /** Takes a session out of the workstream, with the waits it ends on other computers; answers the place it had. */
  removeSession(workstreamId: string, sessionId: string): Promise<{ index: number }>;
}

/** Where a workstream is held: here when this computer's tables hold it, else the computer the account draws it from. */
export function workstreamHolder(workspace: Pick<Workspace, 'state' | 'view'>): FindHolder {
  return async (id) => {
    const state = await workspace.state();
    if ([...state.workstreams, ...state.archivedWorkstreams].some((w) => w.id === id)) return { here: true };
    const view = await workspace.view();
    const shown = [...view.workstreams, ...view.archivedWorkstreams].find((w) => w.id === id);
    return shown?.heldOn ? { here: false, machine: shown.heldOn.id } : null;
  };
}

/** Registers how workstreams are found and what their live operations do where they are held. Called once, from the SessionRuntime constructor. */
export function registerWorkstreamOps(held: HeldFunnel, deps: WorkstreamOpsDeps): void {
  held
    .holdersOf('workstream', workstreamHolder(deps.workspace))
    .handle('workstream.setStatus', (args) => deps.workspace.setWorkstreamStatus(args.workstreamId, args.status))
    .handle('workstream.stop', async (args) => ({ stopped: await deps.stop(args.workstreamId) }))
    .handle('workstream.delete', async (args) => {
      await deps.workspace.deleteWorkstream(args.workstreamId);
      return {};
    })
    .handle('workstream.removeSession', (args) => deps.removeSession(args.workstreamId, args.sessionId))
    .handle('workstream.addSession', async (args) => {
      await deps.workspace.addBackToWorkstream(args.workstreamId, args.sessionId, args.index);
      return {};
    });
}
