// A card the user cancelled stays cancelled (design doc, "One Cancel, in the same place, on every card"): an agent that
// proposes the same thing again (the same kind, title and text) before the user has written in the session since is
// told so, and nothing is shown. A message the user types is a new word from them and lets it be proposed again.
import type { ChatMessage } from '@kestrel/agent-contract/model';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';

/** What makes two proposals the same thing as the user reads it. */
type Same = Pick<Suggestion, 'title' | 'detail'>;

/** Why `draft` is not shown again, or null when it may be. */
export function declinedBefore(messages: readonly ChatMessage[], kind: string, draft: Same): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.author === 'you') return null;
    const s = m.suggestion;
    if (!s || s.kind !== kind || s.state !== 'dismissed' || s.auto) continue;
    if (s.title === draft.title && (s.detail ?? '') === (draft.detail ?? '')) {
      return 'The user cancelled this same suggestion and has not written since. Do not propose it again unless they ask in a new message. Carry on with the work.';
    }
  }
  return null;
}
