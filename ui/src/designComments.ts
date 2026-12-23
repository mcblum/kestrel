// The comments a person writes on a design before sending it back (the full-screen review's sidebar): each on the whole
// design or on one screen, kept as a typed draft for the card, and sent as one note with each comment's scope before it.
import { DESIGN_NOTE_MAX } from '@kestrel/agent-contract/reviews';

/**
 * A saved comment: `screen` is the screen it is about, by its drawing's key (its stable identity: two designs may share a
 * screen's name), or null for the whole design; `label`, the screen's name as shown when it was written.
 */
export interface DesignComment {
  screen: string | null;
  label?: string;
  body: string;
  /** The pass of the version on show when it was written: kept when a newer version arrives mid-edit, so it says which. */
  version?: number;
}

/** The comment being written: `index` is the saved comment it replaces, or -1 for a new one. */
export interface CommentEditor {
  index: number;
  /** The screen, by its drawing's key, or null for the whole design; `label`, its name as shown. */
  screen: string | null;
  label?: string;
  body: string;
  version?: number;
}

export const WHOLE_DESIGN = 'Whole design';

export function commentScope(comment: Pick<DesignComment, 'screen' | 'label'>): string {
  return comment.screen === null ? WHOLE_DESIGN : comment.label ?? comment.screen;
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
  isRecord(value) && typeof value.body === 'string' && (value.screen === null || typeof value.screen === 'string') && (value.version === undefined || typeof value.version === 'number') && (value.label === undefined || typeof value.label === 'string');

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
      ? { index: parsed.index, screen: parsed.screen, body: parsed.body, ...(typeof parsed.version === 'number' ? { version: parsed.version } : {}), ...(typeof parsed.label === 'string' ? { label: parsed.label } : {}) }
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
  const comment: DesignComment = { screen: editor.screen, body, ...(version !== undefined && editor.screen !== null ? { version } : {}), ...(editor.label && editor.screen !== null ? { label: editor.label } : {}) };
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
  const names = [...new Set(strayComments(comments, screens).map((c) => commentScope(c)))];
  if (!names.length) return null;
  const quoted = names.map((n) => `“${n}”`).join(', ');
  return `${names.length === 1 ? 'A comment is' : 'Comments are'} on ${quoted}, which ${names.length === 1 ? 'is' : 'are'} no longer on this card. Edit ${names.length === 1 ? 'it' : 'them'} to another screen or the whole design, or remove ${names.length === 1 ? 'it' : 'them'}, to send.`;
}

// ---- comments posted screen by screen (design/review-comments/revision, signed off 2026-12-20) --------------------------
//
// A comment is posted on a screen with Enter and decides nothing. Until it goes, it is the person's draft (`DesignComment`
// with the screen's name, kept by the design's draft id). Approving the screen with comments puts them on the card (its
// drawing's `comments`), where they stay through Reopen; the draft's copy is let go once the card shows it
// (`settledDrafts`), read from the card as every window sees it.

/** A comment shown on a screen: on the card (given with its approval, or kept through Reopen), or the person's own draft. */
export interface PostedComment {
  body: string;
  /** Where it is: the card's drawing (`index` into its comments), or the draft (`index` into the draft's comments). */
  on: 'card' | 'draft';
  index: number;
}

/** A screen's comments in the order written: the card's, then the draft's not yet on the card. */
export function postedOn(name: string, onCard: readonly string[] | undefined, drafts: readonly DesignComment[]): PostedComment[] {
  const card = (onCard ?? []).map((body, index) => ({ body, on: 'card' as const, index }));
  const own = drafts.flatMap((c, index) => (c.screen === name && !(onCard ?? []).includes(c.body) ? [{ body: c.body, on: 'draft' as const, index }] : []));
  return [...card, ...own];
}

/** The draft without the comments the card now holds on their screen (approved with them, wherever that was done). */
export function settledDrafts(drafts: readonly DesignComment[], drawings: readonly { name: string; comments?: readonly string[] }[]): DesignComment[] {
  return drafts.filter((c) => !drawings.some((d) => d.name === c.screen && d.comments?.includes(c.body)));
}

/** The text typed in each screen's comment box and not posted yet, by screen name; anything unreadable is none. */
export function readTyped(raw: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(raw || '{}');
    return isRecord(parsed) ? Object.fromEntries(Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1] !== '')) : {};
  } catch {
    return {};
  }
}

/** The screens asked to be revised, by drawing key; anything unreadable is none. */
export function readMarks(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? [...new Set(parsed.filter((k): k is string => typeof k === 'string'))] : [];
  } catch {
    return [];
  }
}
