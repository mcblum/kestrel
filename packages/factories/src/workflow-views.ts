// What every window holds of the workflows (the store's `workflows` slice) and what `workflow_list` reads.
import type { InputSwitches } from '@kestrel/agent-contract/workflows';
import type { AccountComputers } from '@kestrel/agent-contract/computers';
import type { Workflow } from '@kestrel/agent-contract/workflows';
import type { Run } from '@kestrel/agent-contract/workflows';
import type { MissedArrival } from './factory-computers.ts';
import type { WorkflowLately } from './run-live.ts';

/** What every window holds (the store's `workflows` slice) and what `workflow_list` reads. */
export interface WorkflowsView {
  /** Every workflow, newest first, with its definition now and the numbers of its kept versions. */
  workflows: WorkflowSummary[];
  /** Every run held, this computer's and the others', the most recently changed first. */
  runs: Run[];
  /** Which input kinds start workflows (Settings → Factories → Inputs), the account's. */
  inputs: InputSwitches;
  /**
   * The account's computers, which a definition's `on` names by id: how the window writes them by name and reads a name
   * typed back to its id. Absent in a view from before it.
   */
  computers?: AccountComputers;
  /** What arrived and no computer took in time (workflows/inputs/missed.ts), newest last, bounded. */
  missed: MissedArrival[];
  /** The factories something arrived at that waits because Kestrel Connect has no room for it on the account; absent: none. */
  noRoom?: string[];
}

export interface WorkflowSummary {
  id: string;
  def: Workflow;
  version: number;
  at: number;
  by: string;
  versions: number[];
  /** The factory it belongs to (The Nest for a built-in one). */
  factory: string;
  /** Where its work waited and failed over the last 30 days (shared/run-live.ts), worked out with the view. */
  lately: WorkflowLately;
  /** Built into Kestrel (the pull request workflow's): listed with the account's, and not changed or deleted. */
  builtIn?: true;
}
