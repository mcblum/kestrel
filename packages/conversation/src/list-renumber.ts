// Numbered lists in the message box that keep their own numbers (Matt, 2026-11-19): a run of
// consecutive numbered items at the same nesting counts up by one from its first item's number,
// with the first item's punctuation ("1." or "1)"). The box renumbers the runs an edit touched as
// part of that edit, so a draft restored or a message reused is never changed until it is edited.
// Tab and Shift Tab nest and un-nest list items. Pure.
import { codeLines } from './code-spans.ts';
import { listMarker, type DraftEdit } from './list-lines.ts';

/** One numbered item of a run: where its number sits in the text. */
export interface RunItem {
  /** The line it is on (0-based). */
  line: number;
  /** Offset of its number in the text. */
  at: number;
  /** The marker as typed: "3." or "12)". */
  marker: string;
}

/** How far a nested item moves on Tab, and back on Shift Tab. */
export const NEST_STEP = 2;
const MAX_NUMBER = 9999;
const LEADING = /^ */;

interface Level {
  indent: number;
  /** The run being built at this nesting, or null for a bulleted level. */
  items: RunItem[] | null;
}

const leading = (line: string): number => LEADING.exec(line)![0].length;

/** The levels still open after `line`, which is not a list item: a blank line, a fence or unindented text ends them all, indented text the deeper ones. */
function closeFor(open: readonly Level[], line: string, fence: boolean): Level[] {
  if (fence || line.trim() === '') return [];
  const indent = leading(line);
  return open.filter((level) => level.indent < indent);
}

/**
 * Every run of numbered items in `text`, in order. Items at deeper nesting (numbered or bulleted)
 * do not break the run they sit in; a bullet at the same nesting, a blank line, unindented text
 * or a code fence does. Lines in a code block are never items.
 */
export function orderedRuns(text: string): RunItem[][] {
  const runs: RunItem[][] = [];
  let open: Level[] = [];
  let at = 0;
  codeLines(text).forEach((line, i) => {
    const start = at;
    at += line.text.length + 1;
    const marker = line.fence ? null : listMarker(line.text);
    if (!marker) return void (open = closeFor(open, line.text, Boolean(line.fence)));
    const indent = leading(line.text);
    open = open.filter((level) => level.indent < indent || (level.indent === indent && marker.ordered && level.items));
    if (!marker.ordered) return void (open = [...open, { indent, items: null }]);
    const item = { line: i, at: start + indent, marker: marker.marker };
    const same = open.find((level) => level.indent === indent);
    if (same) same.items!.push(item);
    else {
      const items = [item];
      runs.push(items);
      open = [...open, { indent, items }];
    }
  });
  return runs;
}

/** The changes that make one run count up from its first number with its first punctuation. */
function runEdits(run: readonly RunItem[]): DraftEdit[] {
  const first = Number.parseInt(run[0]!.marker, 10);
  const punctuation = run[0]!.marker.slice(-1);
  return run.flatMap((item, j) => {
    const wanted = `${first + j}${punctuation}`;
    if (first + j > MAX_NUMBER || wanted === item.marker) return [];
    return [{ start: item.at, end: item.at + item.marker.length, inserted: wanted }];
  });
}

/** The line a character offset is on. */
export function lineAt(text: string, offset: number): number {
  let line = 0;
  for (let i = text.indexOf('\n'); i !== -1 && i < offset; i = text.indexOf('\n', i + 1)) line++;
  return line;
}

/**
 * The changes that renumber the runs an edit touched: those with an item on the lines from the
 * one before `from` to the one after `to` (offsets in `text`), or spanning them. In text order.
 */
export function renumberEdits(text: string, from: number, to: number): DraftEdit[] {
  const low = lineAt(text, from) - 1;
  const high = lineAt(text, to) + 1;
  return orderedRuns(text)
    .filter((run) => run[0]!.line <= high && run.at(-1)!.line >= low)
    .flatMap(runEdits)
    .sort((a, b) => a.start - b.start);
}


/** A structural list edit, with the selection following the original rows. */
export interface NestChange {
  edit: DraftEdit;
  start: number;
  end: number;
}

export function nestItems(text: string, start: number, end: number, action: boolean | 'up' | 'down' | 'remove'): NestChange | null {
  const rows = codeLines(text).map(line => {
    const marker = line.fence ? null : listMarker(line.text);
    return { text: line.text, marker, depth: !line.fence && line.text.trim() && (marker || leading(line.text)) ? leading(line.text) : -1 };
  });
  // A blank separator belongs to the deeper content following it in a loose list.
  for (let i = rows.length - 2; i >= 0; i--) {
    if (!rows[i]!.text.trim()) rows[i]!.depth = rows[i + 1]!.depth;
  }
  const original = rows.map(row => row.text);
  const startRow = lineAt(text, start);
  const endRow = lineAt(text, end);
  const offset = (lines: readonly string[], index: number) => lines.slice(0, index).reduce((sum, line) => sum + line.length + 1, 0);
  const branchEnd = (index: number) => {
    let stop = index + 1;
    while (stop < rows.length && rows[stop]!.depth > rows[index]!.depth) stop++;
    return stop;
  };
  const roots = [];
  for (let index = startRow; index <= endRow;) {
    if (!rows[index]!.marker) { index++; continue; }
    roots.push(rows[index]!);
    index = branchEnd(index);
  }
  if (!roots.length) return null;
  const endpoints = [rows[startRow]!, rows[endRow]!];
  let removedCaret: number | undefined;
  const shift = (index: number, count: number, delta: number) => {
    for (const row of rows.slice(index, index + count)) {
      if (row.text.trim()) row.text = delta > 0 ? ' '.repeat(delta) + row.text : row.text.slice(-delta);
      row.depth += delta;
    }
  };
  if (action === 'remove') {
    const row = rows[startRow]!;
    const stop = branchEnd(startRow);
    if (rows.length === 1) return null;
    if (stop > startRow + 1) shift(startRow + 1, stop - startRow - 1, row.depth - rows[startRow + 1]!.depth);
    rows.splice(startRow, 1);
    removedCaret = startRow ? offset(original, startRow) - 1 : (rows[0]!.marker?.length ?? 0);
    if (!startRow && rows[0]!.marker) removedCaret += rows[0]!.text.length - original[1]!.length;
  } else if (typeof action !== 'boolean') {
    if (roots.length !== 1 || startRow !== endRow) return null;
    const stop = branchEnd(startRow);
    let target = action === 'up' ? startRow - 1 : stop;
    if (action === 'up') while (target >= 0 && rows[target]!.depth > roots[0]!.depth) target--;
    if (rows[target]?.marker && rows[target]!.depth === roots[0]!.depth) {
      const firstSibling = Math.min(target, startRow);
      const run = orderedRuns(text).find(items => items[0]!.line === firstSibling && items.some(item => item.line === Math.max(target, startRow)));
      const destination = action === 'up' ? target : branchEnd(target) - (stop - startRow);
      rows.splice(destination, 0, ...rows.splice(startRow, stop - startRow));
      const movedFirst = rows[firstSibling]!;
      if (run && movedFirst.marker) {
        const { depth, text: line, marker } = movedFirst;
        movedFirst.text = line.slice(0, depth) + run[0]!.marker + line.slice(depth + marker.marker.length);
      }
    }
  } else if (action) {
    const runs = orderedRuns(text).map(run => ({
      first: run[0]!.marker, depth: rows[run[0]!.line]!.depth, members: run.map(item => rows[item.line]!),
    }));
    for (const row of roots.reverse()) {
      if (!row.depth) continue;
      const index = rows.indexOf(row);
      let parent = index - 1;
      while (parent >= 0 && rows[parent]!.depth >= row.depth) parent--;
      const parentDepth = Math.max(0, rows[parent]?.depth ?? 0);
      const stop = branchEnd(index);
      let boundary = stop;
      while (boundary < rows.length && rows[boundary]!.depth >= row.depth) boundary++;
      shift(index, stop - index, parentDepth - row.depth);
      rows.splice(boundary - (stop - index), 0, ...rows.splice(index, stop - index));
    }
    for (const run of runs) {
      if (run.members[0]!.depth === run.depth) continue;
      const firstRemaining = run.members.find(row => row.depth === run.depth);
      if (firstRemaining) firstRemaining.text = firstRemaining.text.replace(/^( *)\d+[.)]/, (_, indent: string) => indent + run.first);
    }
  } else {
    // Consecutive selected siblings move under the same preceding item.
    for (let r = 0; r < roots.length;) {
      const row = roots[r]!;
      const index = rows.indexOf(row);
      let stop = branchEnd(index);
      r++;
      while (roots[r] && rows[stop] === roots[r] && roots[r]!.depth === row.depth) {
        stop = branchEnd(stop);
        r++;
      }
      let previous = index - 1;
      while (previous >= 0 && !rows[previous]!.text.trim()) previous--;
      let parent = previous;
      while (parent >= 0 && (rows[parent]!.depth > row.depth || !rows[parent]!.text.trim())) parent--;
      const above = rows[parent];
      if (!above?.marker || above.depth !== row.depth) continue;
      const depth = rows[parent + 1]!.depth > row.depth
        ? rows[parent + 1]!.depth
        : row.depth + Math.max(NEST_STEP, above.marker.length - above.marker.indent);
      const opensList = parent === previous;
      shift(index, stop - index, depth - row.depth);
      if (opensList && row.marker?.ordered) {
        row.text = row.text.replace(/^( *)\d+([.)])/, (_match, indent: string, punctuation: string) => `${indent}1${punctuation}`);
      }
    }
  }
  const next = rows.map(row => row.text);
  // Compare whole lines including their separators, so removing the final row also removes its break.
  let first = 0;
  while (first < next.length && original[first] === next[first]) first++;
  let tail = 0;
  while (tail < next.length - first && original[original.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  const follow = (row: typeof rows[number], index: number, at: number) =>
    offset(next, rows.indexOf(row)) + Math.max(0, at - offset(original, index) + row.text.length - original[index]!.length);
  const a = removedCaret ?? follow(endpoints[0]!, startRow, start);
  const b = removedCaret ?? follow(endpoints[1]!, endRow, end);
  if (first === original.length) return { edit: { start, end: start, inserted: '' }, start: a, end: b };
  const hasTail = tail > 0;
  const from = Math.min(text.length, offset(original, first));
  const to = hasTail ? offset(original, original.length - tail) : text.length;
  const replacement = next.slice(first, next.length - tail);
  if (!hasTail && !replacement.length && first > 0) {
    return { edit: { start: from - 1, end: to, inserted: '' }, start: a, end: b };
  }
  return {
    edit: { start: from, end: to, inserted: replacement.join('\n') + (hasTail && replacement.length ? '\n' : '') },
    start: Math.min(a, b), end: Math.max(a, b),
  };
}
