// A computer's lists read by another device through the funnel (@kestrel/held; Matt, 2026-12-20): `pullRequests.read`
// is asked of a chosen computer by name, and reading it also has that computer push them again to the device that
// read them whenever they change (as a phone that read them is sent them). The dispatcher, which keeps who reads what,
// attaches the reader once Kestrel Connect runs.
import { Refused } from '@kestrel/agent-contract/refused';
import type { HeldFunnel } from '@kestrel/held';
import type { ListKind } from './lists.ts';

/** The dispatcher's list read for a device (marks it as reading, answers the list); null until Connect runs. */
export type ListReader = (device: string, kind: ListKind) => Promise<unknown>;

/** Registers the list reads; called once, from the SessionRuntime constructor. */
export function registerListOps(held: HeldFunnel, reader: () => ListReader | null): void {
  held.handle('pullRequests.read', async (_args, from) => {
    const read = reader();
    if (!read) throw new Refused('Kestrel Connect is not running on this computer, so its pull requests cannot be read from another device.');
    // Asked here, with no device: nothing to send them to, so only the answer.
    if (!from) throw new Refused('This computer reads its own pull requests directly.');
    return read(from, 'pull-requests');
  });
}
