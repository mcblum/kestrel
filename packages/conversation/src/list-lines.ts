// Which lines of a draft are list items, for the message box (ui MessageInput): a line that starts
// with a bullet ("-", "*", "+") or a number ("1.", "2)") and a space is laid out as a list item,
// its marker in a column of its own and its wrapped lines aligned under its text. The marker is
// characters of the text; the box keeps numbers in order as it is edited (list-renumber.ts). Pure.

import { codeLines } from './code-spans.ts';

export interface ListMarker {
  /** Everything before the item's text: leading spaces, the marker and the spaces after it. */
  length: number;
  /** Leading spaces: how far the item is nested. */
  indent: number;
  /** The marker as typed: "-", "*", "+", "1.", "12)". */
  marker: string;
  ordered: boolean;
}

const LIST_LINE = /^( *)([-*+]|\d{1,4}[.)])( +)/;
/** Deeper nesting than this is laid out as this deep: a draft is not a document. */
export const MAX_LIST_INDENT = 12;

/** The list marker a line starts with, or null when it is not a list item. */
export function listMarker(line: string): ListMarker | null {
  const match = LIST_LINE.exec(line);
  if (!match) return null;
  const marker = match[2]!;
  return { length: match[0].length, indent: Math.min(match[1]!.length, MAX_LIST_INDENT), marker, ordered: /\d/.test(marker) };
}

/**
 * How wide the marker's column is, in em: room for the nesting, the marker and the gap before the
 * text. A number is wider the more digits it has, so "9." and "10." both sit right against their text.
 */
export function markerWidthEm(marker: ListMarker): number {
  const own = marker.ordered ? marker.marker.length * 0.6 + 0.5 : 1.15;
  return Math.round((marker.indent * 0.3 + own) * 100) / 100;
}

/** A change to a draft: the characters `start`..`end` replaced by `inserted`, the caret after it. */
export interface DraftEdit {
  start: number;
  end: number;
  inserted: string;
}

const LEADING_SPACES = /^ */;
/** A task item's box after its marker ("- [ ] ", "- [x] "), as GitHub writes one. */
const TASK_BOX = /^\[[ xX]\] /;
const EMPTY_TASK = '[ ] ';

/** Whether the line that starts at `lineStart` is inside a code fence: a list there is just text. */
function inFence(text: string, lineStart: number): boolean {
  return codeLines(text.slice(0, lineStart)).at(-1)?.fence === 'body';
}

/** The marker of the item after this one: the same bullet, or the next number with the same punctuation. Null when the number cannot grow. */
function nextMarker(marker: ListMarker): string | null {
  if (!marker.ordered) return marker.marker;
  const next = `${Number.parseInt(marker.marker, 10) + 1}${marker.marker.slice(-1)}`;
  return listMarker(`${next} `) ? next : null;
}

/**
 * What a line break typed at `caret` does inside a list item (Matt, 2026-11-19): it starts the next
 * item, with the same bullet or the next number and the same nesting, and the rest of the line goes
 * with it. On an item with nothing in it yet, it ends the list instead: the marker goes and the
 * line is left empty. A task item ("- [ ] ") starts an unticked task. Null anywhere else (before
 * or inside the marker, outside a list, in a code fence): an ordinary line break. Items below are
 * renumbered with the edit (list-renumber.ts, by draft-edit.ts), not here.
 */
export function breakInList(text: string, caret: number): DraftEdit | null {
  const lineStart = caret === 0 ? 0 : text.lastIndexOf('\n', caret - 1) + 1;
  const nextBreak = text.indexOf('\n', caret);
  const lineEnd = nextBreak === -1 ? text.length : nextBreak;
  const line = text.slice(lineStart, lineEnd);
  const marker = listMarker(line);
  if (!marker || caret < lineStart + marker.length || inFence(text, lineStart)) return null;
  const task = TASK_BOX.exec(line.slice(marker.length));
  if (line.slice(marker.length + (task?.[0].length ?? 0)).trim() === '') return { start: lineStart, end: lineEnd, inserted: '' };
  const below = text.slice(lineEnd + 1).split('\n', 1)[0]!;
  const child = listMarker(below);
  const nesting = LEADING_SPACES.exec(line)![0];
  const childNesting = LEADING_SPACES.exec(below)![0];
  const hasChild = Boolean(child && childNesting.length > nesting.length);
  const next = hasChild && marker.ordered ? `1${marker.marker.slice(-1)}` : nextMarker(marker);
  if (next === null) return null;
  return { start: caret, end: caret, inserted: `\n${hasChild ? childNesting : nesting}${next} ${task ? EMPTY_TASK : ''}` };
}

/** The Markdown quote prefix, including its optional separating space. */
export const quotePrefix = (line: string): string => /^ {0,3}>[ \t]?/.exec(line)?.[0] ?? '';

/** Continue a quote on a line break, or leave it when its line is empty. */
export function breakInQuote(text: string, start: number, end: number): DraftEdit | null {
  const from = start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1;
  const to = text.indexOf('\n', start);
  const line = text.slice(from, to < 0 ? text.length : to);
  const prefix = quotePrefix(line);
  if (!prefix || start < from + prefix.length || inFence(text, from)) return null;
  if (start === end && !line.slice(prefix.length).trim()) return { start: from, end: from + line.length, inserted: '' };
  return { start, end, inserted: `\n${prefix.trimEnd()} ` };
}

const QUOTE_MARKS = /^(?: {0,3}>[ \t]?)+/;
/** How deep in quotes a line is. */
const quoteLevels = (line: string): number => QUOTE_MARKS.exec(line)?.[0].match(/>/g)?.length ?? 0;
/** The line with up to `levels` of its quote markers taken off. */
function withoutQuotes(line: string, levels: number): string {
  let from = 0;
  for (let level = 0; level < levels; level++) from += quotePrefix(line.slice(from)).length;
  return line.slice(from);
}
/** The least quoted of `lines`, at most `most` deep; blank ones say nothing. 0 when all are blank. A loop: a paste may have more lines than a call takes arguments. */
function sharedQuoteLevels(lines: readonly string[], most: number): number {
  let shared: number | null = null;
  for (const line of lines) {
    if (!line.trim()) continue;
    shared = Math.min(shared ?? most, quoteLevels(line));
    if (shared === 0) break;
  }
  return shared ?? 0;
}

/**
 * Text pasted over `start`..`end` with the caret in a quote's text: every pasted line joins the
 * quote, at the caret's own level of a nested one. Text whose later lines are quoted already (copied from inside a quote) is not quoted twice.
 * Null outside a quote or for a single line: an ordinary paste.
 */
export function pasteInQuote(text: string, start: number, end: number, pasted: string): DraftEdit | null {
  if (!pasted.includes('\n')) return null;
  const from = start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1;
  const to = text.indexOf('\n', start);
  if (start < from + quotePrefix(text.slice(from, to < 0 ? text.length : to)).length) return null;
  const prefix = QUOTE_MARKS.exec(text.slice(from, start))?.[0];
  if (!prefix || inFence(text, from)) return null;
  const lines = pasted.split('\n');
  const levels = sharedQuoteLevels(lines.slice(1), quoteLevels(prefix));
  const bare = lines.map((line) => withoutQuotes(line, levels));
  return { start, end, inserted: bare.join(`\n${prefix.trimEnd()} `) };
}

/** Backspace at the start of a quote's text: the whole marker goes at once (its space is not seen), one level of a nested quote. */
export function eraseQuote(text: string, caret: number): DraftEdit | null {
  const from = caret === 0 ? 0 : text.lastIndexOf('\n', caret - 1) + 1;
  const to = text.indexOf('\n', caret);
  const marks = QUOTE_MARKS.exec(text.slice(from, to < 0 ? text.length : to))?.[0];
  if (!marks || caret !== from + marks.length || inFence(text, from)) return null;
  const last = / {0,3}>[ \t]?$/.exec(marks)!;
  // The space before a nested marker belongs to the marker outside it.
  const start = last.index > 0 && marks[last.index] === ' ' ? last.index + 1 : last.index;
  return { start: from + start, end: caret, inserted: '' };
}
