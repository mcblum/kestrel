// A session's terminal opened from another desktop of the account (docs/designs/kestrel.md, "A terminal of a session
// on another computer"): the request the desk showing it sends the computer that holds the session, through the
// held-operation funnel (`session.terminal`), and the frame of output that comes back on Connect's push path. The
// window's own terminal messages (server/src/terminal-socket.ts) travel inside them unchanged. Pure.

/** One of the window's terminal messages (`term-…`), about the request's session. */
export interface TerminalWindowMessage {
  type: string;
  sessionId: string;
  [field: string]: unknown;
}

/** One request from the desk showing the terminal to the computer that holds the session. */
export interface TerminalAcrossRequest {
  /** The session (a bare session id: a project's or group's page has its own shells on each computer). */
  sessionId: string;
  /** One window's socket on the asking desk, for this session: its attachments, opened shells and output are its own. */
  channel: string;
  /** Rises by one per request of the channel, from 1; the holder plays them in this order and ignores a repeat. */
  seq: number;
  /** The window's terminal messages, in the order it sent them. */
  messages?: TerminalWindowMessage[];
  /** Characters of output the desk has passed to its window so far (cumulative): opens the holder's window again. */
  ack?: number;
  /** The window closed or left: the holder closes the shells this channel opened and forgets it. */
  release?: true;
}

/** One frame of what the holder's terminal socket said, pushed to the asking desk. */
export interface TerminalAcrossFrame {
  type: 'terminal';
  sessionId: string;
  channel: string;
  /** Rises by one per frame of the channel, from 1; the desk applies them in this order. */
  seq: number;
  /** The terminal socket's own messages (term-data, term-exit, term-list, term-created, …). */
  messages: Record<string, unknown>[];
  /** The term-data characters in this frame, which the desk acknowledges once its window has them. */
  chars: number;
}

/** At most this many messages in one request, and this many characters of typing in one. */
export const TERMINAL_MESSAGES_MAX = 256;
export const TERMINAL_REQUEST_CHARS_MAX = 400_000;

const isId = (v: unknown, max = 120): v is string => typeof v === 'string' && v.length > 0 && v.length <= max && !/\s/.test(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isTermType = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && v.startsWith('term-');

/** The request as the holder may take it, or why not. Each message is checked again by the terminal socket itself. */
export function checkTerminalAcross(raw: unknown): { ok: true; value: TerminalAcrossRequest } | { ok: false; reason: string } {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
  if (!r) return { ok: false, reason: 'A terminal request needs its session, channel and number.' };
  if (!isId(r.sessionId) || r.sessionId.includes(':')) return { ok: false, reason: 'Only a session’s terminal opens on another computer.' };
  if (!isId(r.channel, 80)) return { ok: false, reason: 'A terminal request needs its channel.' };
  if (!isCount(r.seq) || r.seq < 1) return { ok: false, reason: 'A terminal request needs its number.' };
  if (r.ack !== undefined && !isCount(r.ack)) return { ok: false, reason: 'A terminal acknowledgement is a count of characters.' };
  if (r.release !== undefined && r.release !== true) return { ok: false, reason: 'Release is true or absent.' };
  if (r.messages !== undefined) {
    if (!Array.isArray(r.messages) || r.messages.length > TERMINAL_MESSAGES_MAX) return { ok: false, reason: `A terminal request carries at most ${TERMINAL_MESSAGES_MAX} messages.` };
    let chars = 0;
    for (const m of r.messages) {
      const message = typeof m === 'object' && m !== null ? (m as Record<string, unknown>) : null;
      if (!message || !isTermType(message.type)) return { ok: false, reason: 'A terminal request carries only terminal messages.' };
      if (message.sessionId !== r.sessionId) return { ok: false, reason: 'Every message of a terminal request is about its own session.' };
      for (const field of ['data', 'text', 'title'] as const) if (typeof message[field] === 'string') chars += (message[field] as string).length;
    }
    if (chars > TERMINAL_REQUEST_CHARS_MAX) return { ok: false, reason: 'That is more typing than one terminal request carries.' };
  }
  return {
    ok: true,
    value: {
      sessionId: r.sessionId,
      channel: r.channel,
      seq: r.seq,
      ...(r.messages ? { messages: r.messages as TerminalWindowMessage[] } : {}),
      ...(r.ack !== undefined ? { ack: r.ack } : {}),
      ...(r.release ? { release: true as const } : {}),
    },
  };
}

/** The frame as the desk may apply it, or null (dropped: nobody can be told). */
export function asTerminalFrame(raw: unknown): TerminalAcrossFrame | null {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
  if (!r || r.type !== 'terminal' || !isId(r.sessionId) || !isId(r.channel, 80) || !isCount(r.seq) || !isCount(r.chars) || !Array.isArray(r.messages)) return null;
  if (!r.messages.every((m) => typeof m === 'object' && m !== null && isTermType((m as { type?: unknown }).type))) return null;
  return r as unknown as TerminalAcrossFrame;
}
