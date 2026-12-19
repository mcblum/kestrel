// Whether a workflow's stage waits on the user when its turn ends (Factories design, section 15, "A stage that asks"),
// read from what already says a session waits on the user, never a rule of its own: the session needs the user by the
// status rule (`statusOf`: a permission or question card waiting), one of Kestrel's own cards is still open after the
// turn (what `awaitOwnCards` marks yellow, runtime/events.ts `openOwnCard`), or it left a next step that is the user's
// move (`isOpenNextStep`, or one with only an `ask` to answer in words). Its design and verify cards are the runner's
// own (`WorkflowHost.showDesign`, `showClaims`). A question written in prose with none of these is not read: the stage's
// opening tells it to ask with next_step. Pure.
import type { ChatMessage } from '@kestrel/agent-contract/model';
import { isOpenNextStep } from '@kestrel/agent-contract/shared/conversation-ends';
import { statusOf, type Statused } from '@kestrel/agent-contract/shared/status';

const NEEDS_YOU = /^Needs you · /;

/** A next step the user has not answered that asks them something: reply buttons, or an ask to answer in words. */
export const asksInNextStep = (m: Pick<ChatMessage, 'next'>): boolean => isOpenNextStep(m) || Boolean(m.next && !m.next.done && m.next.ask?.trim());

/** What a stage's session waits on the user for, in words, or null when it does not. */
export function stageAsk(s: Statused & { ownCard: string | null; messages: readonly Pick<ChatMessage, 'next'>[] }): string | null {
  if (s.ownCard) return s.ownCard;
  if (statusOf(s) === 'needs-you') return s.note.replace(NEEDS_YOU, '').trim() || 'It waits on your answer.';
  const next = s.messages.findLast(asksInNextStep)?.next;
  if (next) return (next.ask?.trim() || next.recap.trim()) || 'It asks you what to do next.';
  return null;
}
