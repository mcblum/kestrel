// Compact checklist data stored alongside the transcript in the same SQLite row.
import type { ChatMessage } from '../model.ts';
import type { FollowupEntry } from '../shared/followups.ts';
import { messageKey } from '../shared/transcript-page.ts';
import { replyIdOf, turnSpans } from '../shared/turns.ts';

export function indexedFollowups(sessionId: string, messages: readonly ChatMessage[]): FollowupEntry[] {
  if (!messages.some(message => message.followup)) return [];
  const imported = messages.findIndex(message => message.imported);
  const entries: FollowupEntry[] = [];
  for (const span of turnSpans(messages)) {
    const { start, end } = span;
    const starter = messages[start]!;
    if (start < imported || !starter.followup || !starter.id) continue;
    const anchors: string[] = [];
    for (let i = start + 1; i <= end; i++) {
      if (messages[i]!.author === 'you') anchors.push(messageKey(messages[i]!, i));
    }
    entries.push({ ...starter.followup, sessionId, turn: starter.id, anchors,
      replyId: replyIdOf(messages, span), at: starter.followupCreatedAt ?? starter.turnEndedAt ?? starter.sentAt ?? 0 });
  }
  return entries;
}
