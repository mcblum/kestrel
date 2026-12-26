// Which computer is least busy (worker-nodes.md section 19), from each one's last status beat. One rule for delegated
// work and for the order a scheduled job's or workflow's computers are offered a run in. Pure.
import { memoryFree, type MachineLoad, type MachineStatus } from '@kestrel/agent-contract/connect';

/** A start is not in a computer's CPU figure at once; for this long it counts as one busy core there. */
export const START_COUNTS_MS = 60_000;

/** How busy a computer is: its CPU share plus a core for each start just sent to it. Null when its load is not known now. */
export function busyness(status: MachineStatus | null | undefined, starting = 0): number | null {
  return status?.live ? status.load.cpu + starting / status.load.cores : null;
}

export interface LoadCandidate {
  id: string;
  status: MachineStatus | null | undefined;
  /** Starts sent to it within `START_COUNTS_MS`. */
  starting?: number;
}

/** Below this share of its memory available a computer is short of it: it starts to swap, and more work there stalls all of it. */
export const LOW_MEMORY_SHARE = 0.15;

const shortOfMemory = ({ load }: MachineStatus): boolean => memoryFree(load) < LOW_MEMORY_SHARE;

/** Those whose load is known, least busy first and any short of memory after the rest; equally busy ones keep the order given. */
export function leastBusyFirst<T extends LoadCandidate>(candidates: readonly T[]): T[] {
  return candidates
    .flatMap((candidate) => ((busy) => (busy === null ? [] : [{ candidate, busy, short: shortOfMemory(candidate.status!) }]))(busyness(candidate.status, candidate.starting)))
    .sort((a, b) => Number(a.short) - Number(b.short) || a.busy - b.busy)
    .map(({ candidate }) => candidate);
}

/** The place of `me` when the computers of `on` go least busy first, and those whose load is not known after them in their own order. -1 when it is not one of them. */
export function turnByLoad(on: readonly string[], me: string, statusOf: (id: string) => MachineStatus | null | undefined): number {
  const known = leastBusyFirst(on.map((id) => ({ id, status: statusOf(id) }))).map((c) => c.id);
  return [...known, ...on.filter((id) => !known.includes(id))].indexOf(me);
}

/** What a computer was chosen by, in whole percent, as the conversation says it. */
export interface RoutedLoad {
  cpu: number;
  memoryFree: number;
}

export const routedLoad = (load: MachineLoad): RoutedLoad => ({ cpu: Math.round(load.cpu * 100), memoryFree: Math.round(memoryFree(load) * 100) });
