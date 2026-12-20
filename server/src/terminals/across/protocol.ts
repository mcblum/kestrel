// A session's terminal opened from another desktop of the account (docs/designs/kestrel.md, "A terminal of a session on
// another computer"). The window speaks the terminal socket's own messages (terminal-socket.ts) for every session; for one
// held on another computer this computer's relay (relay.ts) carries them there unchanged, in order, as requests of the
// held-operation funnel, and that computer's host (host.ts) plays them into the same terminal-socket code over its own
// shells, in the session's worktree. What the shells print comes back as frames on Connect's push path, batched and
// held to a window of unacknowledged characters (outbox.ts), so a burst cannot flood the link or either side's memory.
// Output is never stored: not in a sync record, not in a log, only in the holder's scrollback as at the desk.
export { asTerminalFrame, checkTerminalAcross, TERMINAL_MESSAGES_MAX as MAX_MESSAGES } from '@kestrel/agent-contract/shared/terminal-across';
export type { TerminalAcrossFrame, TerminalAcrossRequest, TerminalWindowMessage } from '@kestrel/agent-contract/shared/terminal-across';

/** At most this many characters of output in one frame. */
export const FRAME_CHARS = 32_000;
/** At most this many characters sent and not yet acknowledged; then the host waits for the desk. */
export const WINDOW_CHARS = 256_000;
/** At most this much output held back for a desk that is behind; past it the oldest is skipped and the terminal says so. */
export const QUEUE_CHARS = 512_000;
/** Output is gathered this long before it goes, so a busy shell sends a frame, not a frame per write. */
export const FLUSH_MS = 8;
/** A desk acknowledges at least this often (in characters), and after a short pause in output. */
export const ACK_CHARS = 64_000;
export const ACK_IDLE_MS = 50;
/** A desk with something open says it is still there this often, even with nothing typed. */
export const KEEPALIVE_MS = 20_000;
/** A channel the host has heard nothing from for this long is closed, shells and all (the desk went away). */
export const IDLE_MS = 65_000;
/** The desk's window messages gathered into one request for this long, and at most this many requests in flight. */
export const SEND_GATHER_MS = 4;
export const MAX_IN_FLIGHT = 4;
/** Requests the host holds while an earlier one is missing; past it the channel is closed. */
export const MAX_OUT_OF_ORDER = 64;
/** A request that went unanswered is sent again (same seq: the host ignores a repeat) this many times. */
export const RESENDS = 3;
