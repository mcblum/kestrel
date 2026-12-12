// The comments a person writes on a design before sending it back (the full-screen review's sidebar): each on the whole
// design or on one screen, kept as a typed draft for the card, and sent as one note with each comment's scope before it.
import { DESIGN_NOTE_MAX } from '@kestrel/server/design-review';

/** A saved comment: `screen` names the screen it is about, or is null for the whole design. */
export interface DesignComment {
  screen: string | null;
  body: string;
}

/** The comment being written: `index` is the saved comment it replaces, or -1 for a new one. */
export interface CommentEditor {
  index: number;
  screen: string | null;
  body: string;
}

export const WHOLE_DESIGN = 'Whole design';

export function commentScope(comment: Pick<DesignComment, 'screen'>): string {
  return comment.screen ?? WHOLE_DESIGN;
}

/** The note sent back: every comment, each with its scope before it, in the order they were written. */
export function composeReturnNote(comments: readonly DesignComment[]): string {
  return comments.map((c) => `${commentScope(c)}: ${c.body.trim()}`).join('\n\n');
}

/** How many characters the note these comments make is over what one send-back may carry (`DESIGN_NOTE_MAX`), or 0. */
export function noteOverBy(comments: readonly DesignComment[]): number {
  return Math.max(0, composeReturnNote(comments).length - DESIGN_NOTE_MAX);
}

/** What the card says while the comments are too long to send, or null. */
export function noteTooLongText(comments: readonly DesignComment[]): string | null {
  const over = noteOverBy(comments);
  return over ? `Your comments are ${over.toLocaleString('en-US')} ${over === 1 ? 'character' : 'characters'} over the ${DESIGN_NOTE_MAX.toLocaleString('en-US')} one send-back can carry. Shorten one to send them.` : null;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const isComment = (value: unknown): value is DesignComment =>
  isRecord(value) && typeof value.body === 'string' && (value.screen === null || typeof value.screen === 'string');

/** Saved comments read back from the card's setting; anything unreadable is no comments. */
export function readComments(raw: string): DesignComment[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isComment).filter((c) => c.body.trim()) : [];
  } catch {
    return [];
  }
}

/** The open editor read back from the card's setting; null when none is open or it is unreadable. */
export function readEditor(raw: string): CommentEditor | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) && typeof parsed.index === 'number' && typeof parsed.body === 'string' && (parsed.screen === null || typeof parsed.screen === 'string')
      ? { index: parsed.index, screen: parsed.screen, body: parsed.body }
      : null;
  } catch {
    return null;
  }
}

/** The comments once the editor is saved: a new one at the end, or the one it edits replaced. Unchanged when empty. */
export function saveComment(comments: readonly DesignComment[], editor: CommentEditor): DesignComment[] {
  const body = editor.body.trim();
  if (!body) return [...comments];
  const comment = { screen: editor.screen, body };
  return editor.index >= 0 && editor.index < comments.length
    ? comments.map((c, i) => (i === editor.index ? comment : c))
    : [...comments, comment];
}

/** The docked card's comments row: the scopes the comments are on, each once, in the order first commented on. */
export function commentSummary(comments: readonly DesignComment[]): string {
  return [...new Set(comments.map(commentScope))].join(' · ');
}

/** "1 comment", "3 comments". */
export function commentCount(comments: readonly DesignComment[]): string {
  return `${comments.length} ${comments.length === 1 ? 'comment' : 'comments'}`;
}
