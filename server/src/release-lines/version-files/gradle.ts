// A version set in a Gradle build file (Groovy or Kotlin). A build file is a program, so this reads only its outline:
// comments, strings and braces, enough to find a property set to a plain string directly in the block it was named by
// (`version`, `android.defaultConfig.versionName`). Anything worked out (a variable, a call, `$name`) is refused.
import { computed, missing, one, refuse, repeated, type Places, type Place } from './place.ts';

const ELSEWHERE = 'Choose the file that holds the version itself (often gradle.properties), or use custom commands.';
const WORD = /[A-Za-z_][A-Za-z0-9_]*/y;

interface Quoted {
  readonly end: number;
  readonly quote: string;
}

/** The string starting at `at`: where it ends and what quotes it; an unfinished one runs to the end of the text. */
function stringAt(text: string, at: number): Quoted {
  const quote = text.startsWith(text[at]!.repeat(3), at) ? text[at]!.repeat(3) : text[at]!;
  let i = at + quote.length;
  while (i < text.length && !text.startsWith(quote, i)) {
    if (quote.length === 1 && text[i] === '\n') return { end: i, quote };
    i += text[i] === '\\' && !(quote === '"""') ? 2 : 1;
  }
  return { end: Math.min(text.length, i + quote.length), quote };
}

/** The first place after spaces and comments (and line ends, unless `sameLine`). */
function skip(text: string, from: number, sameLine: boolean): number {
  let i = from;
  for (;;) {
    if (text[i] === ' ' || text[i] === '\t' || (!sameLine && (text[i] === '\n' || text[i] === '\r'))) i += 1;
    else if (text.startsWith('//', i)) i = sameLine ? i : endOfLine(text, i);
    else if (text.startsWith('/*', i)) i = afterComment(text, i);
    else return i;
    if (sameLine && text.startsWith('//', i)) return i;
  }
}

const endOfLine = (text: string, at: number): number => (text.indexOf('\n', at) === -1 ? text.length : text.indexOf('\n', at));
const afterComment = (text: string, at: number): number => (text.indexOf('*/', at + 2) === -1 ? text.length : text.indexOf('*/', at + 2) + 2);

const ENDS = /^(?:$|[\r\n;})]|\/\/)/;

/** What the property at `after` (the end of its name) is set to: a plain string's place, `computed`, or null when it is not being set. */
function setTo(text: string, after: number): Place | 'computed' | null {
  let at = skip(text, after, true);
  const assigned = text[at] === '=' && text[at + 1] !== '=';
  if (assigned) at = skip(text, at + 1, false);
  else if (text[at] === '(') at = skip(text, at + 1, false);
  else if (at === after) return null;
  if (text[at] !== '"' && text[at] !== '\'') return assigned || /[A-Za-z_$]/.test(text[at] ?? '') ? 'computed' : null;
  const { end, quote } = stringAt(text, at);
  const inner = text.slice(at + quote.length, end - quote.length);
  const interpolates = quote[0] === '"' && /(?:^|[^\\])\$/.test(inner);
  if (interpolates || quote.length !== 1 || !inner || !ENDS.test(text.slice(skip(text, end, true), skip(text, end, true) + 2))) return 'computed';
  return {
    start: at,
    end,
    value: inner.replace(/\\(.)/g, '$1'),
    write: (version) => `${quote}${version.replace(/\\/g, '\\\\').replaceAll(quote, `\\${quote}`).replace(/\$/g, quote === '"' ? '\\$' : '$$')}${quote}`,
  };
}

/** The word a block opens with: `defaultConfig {`, `named("release") {`. */
const blockName = (statement: string): string => /^\s*([A-Za-z_][A-Za-z0-9_.]*)/.exec(statement)?.[1] ?? '';

function settingsOf(text: string, keys: readonly string[]): (Place | 'computed')[] {
  const blocks: string[] = [];
  const found: (Place | 'computed')[] = [];
  const parents = keys.slice(0, -1).join('.');
  let statement = 0;
  for (let i = 0; i < text.length; ) {
    const c = text[i]!;
    if (text.startsWith('//', i)) i = endOfLine(text, i);
    else if (text.startsWith('/*', i)) i = afterComment(text, i);
    else if (c === '"' || c === '\'') i = stringAt(text, i).end;
    else if (c === '{') {
      blocks.push(blockName(text.slice(statement, i)));
      statement = i += 1;
    } else if (c === '}') {
      blocks.pop();
      statement = i += 1;
    } else if (c === '\n' || c === ';') statement = i += 1;
    else {
      WORD.lastIndex = i;
      const word = WORD.exec(text)?.[0];
      if (!word) {
        i += 1;
        continue;
      }
      const first = text.slice(statement, i).replace(/\/\*.*?\*\//gs, '').trim();
      // `project.version = …` and `this.version = …` set the same property as `version = …`.
      const own = first === '' || (keys.length === 1 && (first === 'project.' || first === 'this.'));
      if (own && word === keys.at(-1) && blocks.join('.') === parents) {
        const set = setTo(text, i + word.length);
        if (set) found.push(set);
      }
      i += word.length;
    }
  }
  return found;
}

export function gradlePlaces(text: string, path: string, field: string): Places {
  const found = settingsOf(text, field.split('.'));
  if (found.length === 0) return refuse(missing(path, field));
  if (found.length > 1) return refuse(repeated(path, field));
  const [place] = found;
  return place === 'computed' ? refuse(computed(path, field, ELSEWHERE)) : one(place!);
}
