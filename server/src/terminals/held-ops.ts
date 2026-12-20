// The terminal's operations on held items (@kestrel/held): `session.terminal`, a session's terminal opened from another
// desktop of the account, played here into this computer's own terminal socket when this computer holds the session
// (across/host.ts). The host is the running server's (http.ts makes it with the shells), read at each call.
import type { HeldFunnel } from '@kestrel/held';
import { Refused } from '@kestrel/agent-contract/refused';
import type { TerminalsAcross } from './across/index.ts';

export function registerTerminalOps(held: HeldFunnel, across: () => TerminalsAcross | null): void {
  held.handle('session.terminal', async (request, from) => {
    const host = across()?.host;
    if (!host) throw new Refused('This computer’s terminals are not running right now. Try again in a moment.');
    // The window here reaches its own shells directly; only another desk's request comes through the funnel to here.
    if (!from) throw new Refused('A session’s terminal on this computer opens in its own window here.');
    return host.take(from, request);
  });
}
