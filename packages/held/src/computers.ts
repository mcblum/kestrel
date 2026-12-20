// The computers of the account as the funnel finds them (held/funnel.ts): an operation asked of a chosen computer (a
// start, a set-up value, an update; `by: AT`) is carried out here when the caller names this computer, else asked of
// the one it names.
import type { HeldFunnel } from './funnel.ts';

/** `me`: this computer's id in the account, or null while it has none (then only this computer is "here"). */
export function registerComputers(held: HeldFunnel, me: () => string | null): void {
  held.holdersOf('computer', async (id) => (id === me() ? { here: true } : { here: false, machine: id }));
}
