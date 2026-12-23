// Reading and writing a version kept in a JSON file's text (`package.json`'s "version", or a dotted field such as
// `package.version`). Writing replaces only the field's value: every other character of the text, its spacing, key
// order and line ends, stays as it was. Pure: the caller reads and writes the file.

import { versionTextProblem } from './version-text.ts';
import { accept, refuse, type Result } from './result.ts';

/** Where a value is in the text. */
export interface TextSpan {
  readonly start: number;
  readonly end: number;
}

const WS = new Set([' ', '\t', '\n', '\r']);

/** The deepest nesting of objects and arrays the scanner walks; deeper files are refused, never a stack overflow. */
export const NESTING_MAX = 256;

class TooDeep extends Error {}

/** Walks JSON text the parser has already accepted, collecting the spans of values whose key path is `target`. */
class Scanner {
  private readonly found: TextSpan[] = [];
  /** The dotted keys on the target's path that an object repeats: JSON readers see only the last copy. */
  readonly repeated: string[] = [];
  private readonly text: string;
  private readonly target: readonly string[];

  constructor(text: string, target: readonly string[]) {
    this.text = text;
    this.target = target;
  }

  spans(start: number): readonly TextSpan[] {
    this.value(this.skip(start), 0);
    return this.found;
  }

  private skip(i: number): number {
    let at = i;
    while (at < this.text.length && WS.has(this.text[at]!)) at += 1;
    return at;
  }

  private stringEnd(i: number): number {
    let at = i + 1;
    while (this.text[at] !== '"') at += this.text[at] === '\\' ? 2 : 1;
    return at + 1;
  }

  /** The end of the value at `i`; `depth` is how many keys of the target lead here (-1 once off the target's path). */
  private value(i: number, depth: number, nesting = 0): number {
    const c = this.text[i];
    if (c === '"') return this.stringEnd(i);
    if ((c === '{' || c === '[') && nesting >= NESTING_MAX) throw new TooDeep();
    if (c === '{') return this.object(i, depth, nesting + 1);
    if (c === '[') return this.array(i, nesting + 1);
    let at = i;
    while (at < this.text.length && !WS.has(this.text[at]!) && !',}]'.includes(this.text[at]!)) at += 1;
    return at;
  }

  private array(i: number, nesting: number): number {
    let at = this.skip(i + 1);
    while (this.text[at] !== ']') {
      at = this.skip(this.value(at, -1, nesting));
      if (this.text[at] === ',') at = this.skip(at + 1);
    }
    return at + 1;
  }

  private object(i: number, depth: number, nesting: number): number {
    let at = this.skip(i + 1);
    let seen = 0;
    while (this.text[at] !== '}') {
      const keyEnd = this.stringEnd(at);
      const key = JSON.parse(this.text.slice(at, keyEnd)) as string;
      const onPath = depth >= 0 && depth < this.target.length && this.target[depth] === key;
      if (onPath && ++seen === 2) this.repeated.push(this.target.slice(0, depth + 1).join('.'));
      const start = this.skip(this.skip(keyEnd) + 1);
      const end = this.value(start, onPath ? depth + 1 : -1, nesting);
      if (onPath && depth + 1 === this.target.length) this.found.push({ start, end });
      at = this.skip(end);
      if (this.text[at] === ',') at = this.skip(at + 1);
    }
    return at + 1;
  }
}

/** Where the text value at the path `keys` of the JSON in `text` is, its quotes included, or why it is not one. */
export function jsonTextSpan(text: string, keys: readonly string[]): Result<TextSpan> {
  const field = keys.join('.');
  const start = text.startsWith('\uFEFF') ? 1 : 0;
  try {
    JSON.parse(text.slice(start));
  } catch {
    return refuse('The version file is not valid JSON, so Kestrel cannot read its version. Fix the file first.');
  }
  const scanner = new Scanner(text, keys);
  let spans: readonly TextSpan[];
  try {
    spans = scanner.spans(start);
  } catch (error) {
    if (error instanceof TooDeep) return refuse(`The version file is nested more than ${NESTING_MAX} levels deep, so Kestrel does not read it. Keep the version in a simpler file.`);
    throw error;
  }
  const repeated = scanner.repeated[0];
  if (repeated !== undefined) return refuse(`"${repeated}" appears more than once in the version file, so Kestrel cannot tell which one is the version.`);
  if (spans.length === 0) return refuse(`There is no "${field}" in the version file. Check the version field in the project's release-line settings.`);
  if (spans.length > 1) return refuse(`"${field}" appears more than once in the version file, so Kestrel cannot tell which one is the version.`);
  const span = spans[0]!;
  if (text[span.start] !== '"') return refuse(`"${field}" in the version file is not text, so it cannot hold a version such as "1.4.0".`);
  return accept(span);
}

/** The text of the field `field` (dot-separated keys) of the JSON in `text`, or why it cannot be read. */
export function readVersionField(text: string, field: string): Result<string> {
  const span = jsonTextSpan(text, field.split('.'));
  return span.ok ? accept(JSON.parse(text.slice(span.value.start, span.value.end)) as string) : span;
}

/** `text` with the field's value replaced by `version` and nothing else changed, or why it cannot be written. */
export function writeVersionField(text: string, field: string, version: string): Result<string> {
  const problem = versionTextProblem(version);
  if (problem) return refuse(problem);
  const span = jsonTextSpan(text, field.split('.'));
  if (!span.ok) return span;
  return accept(`${text.slice(0, span.value.start)}${JSON.stringify(version)}${text.slice(span.value.end)}`);
}
