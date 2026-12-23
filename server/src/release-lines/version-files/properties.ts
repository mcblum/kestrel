// A version in a .properties file (gradle.properties): one `name=value` line, read as Java reads it (comments, the
// three separators, escapes, lines carried on with "\").
import { missing, one, refuse, repeated, type Places } from './place.ts';

const unescape = (text: string): string => text.replace(/\\(?:u([0-9a-fA-F]{4})|(.))/gs, (_all, code: string | undefined, char: string | undefined) => (code ? String.fromCharCode(Number.parseInt(code, 16)) : { t: '\t', n: '\n', r: '\r', f: '\f' }[char!] ?? char!));
/** Java and Gradle read the file as Latin-1, so other characters are written as escapes. */
const escape = (text: string): string => text.replaceAll('\\', '\\\\').replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

interface Line {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly raw: string;
}

const continued = (line: string): boolean => (/\\*$/.exec(line)![0].length % 2) === 1;

function* linesOf(text: string): Generator<Line> {
  const lines = /[^\r\n]*(?:\r\n|\r|\n|$)/g;
  let carriedOn = false;
  for (const m of text.matchAll(lines)) {
    if (!m[0]) return;
    const line: string = m[0].replace(/[\r\n]+$/, '');
    const starts: boolean = !carriedOn && !/^[ \t\f]*(?:[#!]|$)/.test(line);
    carriedOn = (carriedOn || starts) && continued(line);
    if (!starts) continue;
    const parts = /^([ \t\f]*)((?:\\.|[^\\\s=:])+)([ \t\f]*[=:]?[ \t\f]*)(.*)$/s.exec(line);
    if (!parts) continue;
    const start = m.index + parts[1]!.length + parts[2]!.length + parts[3]!.length;
    yield { name: unescape(parts[2]!), start, end: start + parts[4]!.length, raw: parts[4]! };
  }
}

export function propertiesPlaces(text: string, path: string, field: string): Places {
  const found = [...linesOf(text)].filter((l) => l.name === field);
  if (found.length === 0) return refuse(missing(path, field));
  if (found.length > 1) return refuse(repeated(path, field));
  const { start, raw } = found[0]!;
  if (continued(raw)) return refuse(`"${field}" in ${path} carries on over several lines. Write it on one line.`);
  const kept = raw.trimEnd();
  return one({ start, end: start + kept.length, value: unescape(kept), write: escape });
}
