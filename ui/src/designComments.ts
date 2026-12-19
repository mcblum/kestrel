// The comments a person writes on a design before sending it back (the full-screen review's sidebar): each on the whole
// design or on one screen, kept as a typed draft for the card, and sent as one note with each comment's scope before it.
import { DESIGN_NOTE_MAX } from '@kestrel/agent-contract/shared/design-review';

/** A saved comment: `screen` names the screen it is about, or is null for the whole design. */
export interface DesignComment {
  screen: string | null;
  body: string;
  /** The pass of the version on show when it was written: kept when a newer version arrives mid-edit, so it says which. */
  version?: number;
}

/** The comment being written: `index` is the saved comment it replaces, or -1 for a new one. */
export interface CommentEditor {
  index: number;
  screen: string | null;
  body: string;
  version?: number;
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
  isRecord(value) && typeof value.body === 'string' && (value.screen === null || typeof value.screen === 'string') && (value.version === undefined || typeof value.version === 'number');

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
      ? { index: parsed.index, screen: parsed.screen, body: parsed.body, ...(typeof parsed.version === 'number' ? { version: parsed.version } : {}) }
      : null;
  } catch {
    return null;
  }
}

/** The comments once the editor is saved: a new one at the end, or the one it edits replaced. Unchanged when empty. */
export function saveComment(comments: readonly DesignComment[], editor: CommentEditor): DesignComment[] {
  const body = editor.body.trim();
  if (!body) return [...comments];
  const version = editor.version ?? comments[editor.index]?.version;
  const comment: DesignComment = { screen: editor.screen, body, ...(version !== undefined && editor.screen !== null ? { version } : {}) };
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

/** The comments on a screen the card no longer has (dropped past the card's limit, or renamed by the designer). */
export function strayComments(comments: readonly DesignComment[], screens: readonly string[]): DesignComment[] {
  return comments.filter((c) => c.screen !== null && !screens.includes(c.screen));
}

/** What the card says while a comment is on a screen it no longer has, or null: it cannot be sent beside its drawing. */
export function strayCommentsText(comments: readonly DesignComment[], screens: readonly string[]): string | null {
  const names = [...new Set(strayComments(comments, screens).map((c) => c.screen!))];
  if (!names.length) return null;
  const quoted = names.map((n) => `“${n}”`).join(', ');
  return `${names.length === 1 ? 'A comment is' : 'Comments are'} on ${quoted}, which ${names.length === 1 ? 'is' : 'are'} no longer on this card. Edit ${names.length === 1 ? 'it' : 'them'} to another screen or the whole design, or remove ${names.length === 1 ? 'it' : 'them'}, to send.`;
}
