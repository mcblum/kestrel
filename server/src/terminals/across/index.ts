// A session's terminal across the account's computers (protocol.ts): both sides, made once per server.
import type { TerminalHost } from './host.ts';
import type { TerminalRelay } from './relay.ts';

export { TerminalHost } from './host.ts';
export { TerminalRelay } from './relay.ts';
export { checkTerminalAcross, asTerminalFrame } from './protocol.ts';
export type { TerminalAcrossFrame, TerminalAcrossRequest } from './protocol.ts';

/** The two sides on one server: `host.take` answers a desk's request, `relay.receive` takes a pushed frame. */
export interface TerminalsAcross {
  host: TerminalHost;
  relay: TerminalRelay;
}
