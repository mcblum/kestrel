// A computer's settings, its Storage's Remove, a worker node's Restart and Update now (one account, one view; Matt,
// 2026-12-20): asked of the computer the person picked (`by: AT`), carried by the funnel (@kestrel/held). The same
// handler runs here whether the person picked this computer or asked from another.
import { Refused } from '@kestrel/agent-contract/refused';
import { notANode } from '@kestrel/agent-contract/shared/computer-settings';
import type { HeldFunnel } from '@kestrel/held';
import type { NodeSettingsOps } from './service.ts';

export interface NodeSettingsOpsDeps {
  /** This computer's name, as a refusal says it. */
  here(): string;
  /** Its settings service (service.ts), once start-server.ts made it; null before. */
  settings(): NodeSettingsOps | null;
  /** A worker node's Update now; null on a computer that is updated as an app. */
  updateNow(): (() => Promise<unknown>) | null;
}

export function registerNodeSettingsOps(held: HeldFunnel, deps: NodeSettingsOpsDeps): void {
  const settings = (): NodeSettingsOps => {
    const service = deps.settings();
    if (!service) throw new Refused(notANode(deps.here()));
    return service;
  };
  held
    .handle('computer.settings.set', (args) => settings().setComputer(args.key, args.value))
    .handle('computer.worktrees.remove', (args) => settings().removeWorktrees(args.sessionIds))
    .handle('node.settings.set', (args) => settings().set(args.key, args.value))
    .handle('node.restart', () => settings().restart())
    .handle('node.update', () => {
      const update = deps.updateNow();
      if (!update) throw new Refused(`${deps.here()} is not a worker node: it is updated as an app.`);
      return update();
    });
}
