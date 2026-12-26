// What a session waiting on the user is asking, in its own words: the card it raised and has not had
// answered, or the question it asked in plain text, else the title on its row. One rule for the Needs
// you queue (pages/AttentionRow.tsx) and the Needs you card above a parent's message box
// (components/ComposerFoot.tsx), so both quote the same thing.
import type { ChatMessage, InputCard, SessionView } from '@kestrel/agent-contract/core';

const NEEDS_YOU = /^Needs you\s*·\s*/;

/**
 * The newest card still open in a session's fetched detail. The live conversation may already have
 * the answer while the detail is a cached copy, so a card answered there is not open.
 */
export function openCard(messages: readonly ChatMessage[] | undefined, live?: readonly ChatMessage[]): InputCard | undefined {
  return messages?.findLast(({ input }) => input && !input.resolved
    && !live?.some((m) => m.input?.id === input.id && m.input.resolved))?.input;
}

/** A plain approval (a command, an edit) is decided where it is shown; a plan with long markdown is reviewed in the chat. */
export const isDecidable = (card: InputCard | undefined): card is InputCard => card?.kind === 'approval' && !card.markdown;

/** The session's row says a card waits that the conversation held here does not have yet, as one on another computer can. */
export const cardIsMissing = (session: Pick<SessionView, 'pendingInputIds'>, messages: readonly ChatMessage[] | undefined): boolean =>
  !!messages && !!session.pendingInputIds?.length && !messages.some(({ input }) => input && session.pendingInputIds!.includes(input.id));

/** Why a failed session stopped, without the word its status already says. */
export const failureText = (note: string): string => note.replace(/^Failed\s*·\s*/, '');

/** What the request says: a question's text, an approval's title; the plain question it asked; else its row's note. */
export function askText(card: InputCard | undefined, messages: readonly ChatMessage[] | undefined, note: string): string {
  if (card) return card.kind === 'question' ? card.detail : card.title;
  const asked = messages?.findLast((m) => m.question)?.question;
  return asked?.text ?? note.replace(NEEDS_YOU, '');
}

/** A short, one-line excerpt of a request; empty when there is nothing to quote. */
export function excerpt(text: string, max = 160): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}
