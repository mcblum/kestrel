// The end of a session's last reply, for a view that must show what a worker said without reading its conversation: the
// run of a followup's list draws the question a step ended on, whichever computer the step ran on. Kept only of sessions
// another session started. Pure.
import type { ChatMessage } from '../core/model.ts';
import { holdsKey } from '../projects/project-material-record.ts';

/** As much of a reply's end as is kept. */
export const LAST_REPLY_MAX = 600;

export interface LastReply {
  /** The message it is, to open the session at it. */
  id: string;
  /** Its last words; they start with "…" when there is more above them. */
  text: string;
}

/** The end of `text`, cut between words where there are any. */
export function endOfReply(text: string): string {
  const whole = text.trim();
  if (whole.length <= LAST_REPLY_MAX) return whole;
  const end = whole.slice(-(LAST_REPLY_MAX - 1));
  const space = end.search(/\s/);
  const cut = space >= 0 && space < LAST_REPLY_MAX / 4 ? end.slice(space) : end.replace(/^[\uDC00-\uDFFF]/, '');
  return `…${cut.trimStart()}`;
}

/** What the last turn's reply ended with; undefined when it wrote none, or when the reply holds something with a key shape. */
export function lastReplyOf(messages: readonly Pick<ChatMessage, 'id' | 'author' | 'notice' | 'text' | 'midTurn'>[]): LastReply | undefined {
  for (const m of [...messages].reverse()) {
    if (m.author === 'you' && !m.midTurn) return undefined;
    if (m.author !== 'agent' || m.notice || !m.text?.trim() || !m.id) continue;
    return holdsKey(m.text) ? undefined : { id: m.id, text: endOfReply(m.text) };
  }
  return undefined;
}

/** A last reply as another computer sent it, or null when it is not one. */
export function asLastReply(raw: unknown): LastReply | null {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
  if (!r || typeof r.id !== 'string' || !r.id || r.id.length > 200 || typeof r.text !== 'string' || !r.text.trim()) return null;
  return { id: r.id, text: endOfReply(r.text) };
}
