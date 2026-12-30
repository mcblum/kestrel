// How a notify step writes a filled-in value into a Microsoft Teams message, so it shows as the words it is
// (Factories design, "Messages from outside work go out without asking"). Teams reads a webhook's text as Markdown:
// bold, italic, strikethrough, headings, lists, quotes, links, images and code in one kind of card or another, and its pages
// disagree on whether HTML is drawn. They say to escape Markdown's characters and not how, so this is written for
// CommonMark, which Teams' own is a subset of: a backslash before Markdown's marks, `&lt;` for a tag's `<`, and percent
// encoding inside an address. Only what could be read as markup is touched, so ordinary words stay readable.
import { fromMarkdown } from 'mdast-util-from-markdown';
import type { ValuePlace, WriteValue } from '@kestrel/agent-contract/workflows';

/** What cannot be in a plain web address: white space, and marks that end one or are Markdown's own around it. */
const WEB_ADDRESS = /https?:\/\/[^\s<>[\]`|\\"]+/gi;
/** Text that ends inside a plain web address, and what a value adds to it. */
const OPEN_WEB_ADDRESS = /https?:\/\/[^\s<>[\]`|\\"]*$/i;
const ADDRESS_REST = /^[^\s<>[\]`|\\"]+/;

/** One step of an address in a link: a mark, an escaped bracket, or a pair of brackets with such marks in it. */
const ADDRESS_MARK = String.raw`[^\s<>()\\]|\\[()]|\\(?![()])`;
const ADDRESS_STEP = String.raw`(?:${ADDRESS_MARK}|\((?:${ADDRESS_MARK})*\))`;
/** Where a link's address begins: a `](` whose `]` is not escaped. */
const ADDRESS_START = String.raw`(?:^|[^\\])(?:\\\\)*\]\(\s*`;
/** Text that ends inside a Markdown link's or image's address (`[Run](https://…`), with the address so far. */
const LINK_ADDRESS = new RegExp(String.raw`${ADDRESS_START}(?:<([^<>\n]*)|(${ADDRESS_STEP}*(?:\((?:${ADDRESS_MARK})*)?))$`);
/** The same for a link's definition (`[run]: https://…`). */
const DEFINED_ADDRESS = /(?:^|\n) {0,3}\[[^\]\n]+\]:[ \t]*<?([^\s<>]*)$/;
/** Text that ends after a link's address and before its `)`: where its title is. */
const LINK_TITLE = new RegExp(String.raw`${ADDRESS_START}(?:<[^<>\n]*>|${ADDRESS_STEP}+)\s+(?:"(?:\\.|[^"\\])*|'(?:\\.|[^'\\])*|\((?:\\.|[^()\\])*)?$`);
/** Text that ends inside a link's name, and text that closes it. */
const OPEN_NAME = /(?:^|[^\\])(?:\\\\)*\[(?:\\.|[^\]\\])*$/;
const CLOSES_NAME = /^(?:\\.|[^\]\\])*\][([]/;
/** Text that ends inside `<https://…`, a tag's `href` or `src`, or anywhere else in a tag. A filled-in `<` never opens one. */
const TAG_ADDRESS = /<([a-z][a-z0-9+.-]*:[^\s<>]*)$|<[a-z][^<>]*\s(?:href|src)\s*=\s*["']?([^\s"'<>]*)$/i;
const IN_TAG = /<[a-z/!?][^<>]*$/i;

/** Where a paragraph can end: a blank line, or one that starts with a mark that may begin something else. */
const BREAK = /\n(?=[ \t]*(?:\n|[-+*=>#~]|\d+[.)]|```))/;
/** A line on which a block can still start: nothing yet, or only the quote and list marks it is inside. */
const LINE_START = /^\s*(?:(?:>|[-+*]\s|\d+[.)]\s)\s*)*$/;

const entity = (mark: string): string => `&#${mark.codePointAt(0)};`;
const percent = (mark: string): string => (mark.charCodeAt(0) < 128 ? `%${mark.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}` : encodeURIComponent(mark));
/** An `&` that would be read as a character's name (`&lt;`), alone or with what comes after the value. Any other is itself. */
const namesNothing = (text: string, next = ''): string => text.replace(/^[#\w]*;/.test(next) ? /&(?=#?\w+;|#?\w*$)/g : /&(?=#?\w+;)/g, '&amp;');
const lastLine = (text: string): string => text.slice(text.lastIndexOf('\n') + 1);

/** Whether a line is more than words to a CommonMark reader (a heading, a list, a rule, a tag), by itself or under another line. */
const opensBlock = (text: string): boolean => [text, `x\n${text}`].some((some) => (fromMarkdown(some) as Node).children!.some((node) => node.type !== 'paragraph' && node.type !== 'definition'));

/** Whether a value between `before` and `next` makes a block's mark of what the author began, where a plain word would not: `#` and ` x`, `--` and ` -`, `<div` and ` id`. */
function completesMark(before: string, text: string, next: string): boolean {
  const begun = before.replace(/^(?:\s|>|[-+*]\s|\d+[.)]\s)*/, '');
  if (!begun || /^\p{L}/u.test(begun)) return false;
  // A tag still open, whose name or first space the value may be; one that is closed is the author's own, and done.
  if (/^<[a-z/!?][^\s`>]*$/i.test(begun)) return true;
  const rest = next.split('\n')[0]!;
  return opensBlock(`${begun}${text}${rest}`) && !opensBlock(`${begun}x${rest}`);
}

/** The code block that text ends inside: what each of its lines starts with, and whether it is still on its opening line. */
function openBlock(written: string, after: string): { indent: string; opening: boolean } | null {
  let open: { mark: string; indent: string; opening: boolean } | null = null;
  const lines = written.split('\n');
  lines.forEach((line, i) => {
    const last = i === lines.length - 1;
    if (open) {
      open.opening = false;
      const inside = line.startsWith(open.indent) || (!last && !line.trim() && !open.indent.trim());
      const rest = line.slice(open.indent.length).trim();
      const closes = !last && rest.startsWith(open.mark) && !rest.replaceAll(open.mark[0]!, '');
      if (inside && !closes) return;
      open = null;
      if (inside) return;
    }
    const m = /^((?: {0,3}(?:>|[-+*] |\d+[.)] ))* *)(`{3,}|~{3,})(.*)$/.exec(line);
    if (!m) return;
    const info = last ? m[3]! + after.split('\n')[0]! : m[3]!;
    if (m[2]!.startsWith('`') && info.includes('`')) return;
    open = { mark: m[2]!, indent: m[1]!.replace(/[^>\s]/g, ' '), opening: true };
  });
  return open;
}

interface Node { type: string; value?: string; url?: string; title?: string | null; lang?: string | null; meta?: string | null; children?: Node[] }

/** Where a CommonMark reader has what stands between two texts: in code, in a link's address (with what is before it there) or title, or elsewhere. */
function standsIn(written: string, after: string): { in: 'span' | 'block' | 'title' | 'text' } | { in: 'address'; soFar: string } {
  let mark = 'KestrelValue';
  while (written.includes(mark) || after.includes(mark)) mark += 'x';
  const open: Node[] = [fromMarkdown(`${written}${mark}${after}`) as Node];
  for (let node = open.pop(); node; node = open.pop()) {
    if (node.url?.includes(mark)) return { in: 'address', soFar: node.url.slice(0, node.url.indexOf(mark)) };
    if (node.title?.includes(mark)) return { in: 'title' };
    if (node.type === 'inlineCode' && node.value?.includes(mark)) return { in: 'span' };
    if (node.type === 'code' && [node.value, node.lang, node.meta].some((text) => text?.includes(mark))) return { in: 'block' };
    open.push(...(node.children ?? []));
  }
  return { in: 'text' };
}

/** A value in the author's code: as it is, except that a backtick which could end the code is drawn by one that cannot. */
function inBlock(value: string, { written, later: after }: ValuePlace, indent: string): string {
  const swap = (run: string): string => (run.startsWith('`') ? 'ˋ' : '˜').repeat(run.length);
  return value
    .replace(/`+|~+/g, (run, at: number) => {
      const mark = run[0]!;
      const around = (at === 0 ? written : '').match(mark === '`' ? /`*$/ : /~*$/)![0].length + (at + run.length === value.length ? after : '').match(mark === '`' ? /^`*/ : /^~*/)![0].length;
      return run.length + around >= 3 ? swap(run) : run;
    })
    .replaceAll('\n', `\n${indent}`);
}

/**
 * A value in a code span of the author's, on one line. A span may run over lines, and one that starts with a heading's, a
 * list's or another block's mark would end it there, and an escape would show in code: a space of no width goes before it.
 */
function inSpan(flat: string, written: string, after: string): string {
  const before = lastLine(written);
  const starts = /^[\s>]*[^\p{L}\p{N}\s`]*\d*$/u.test(before) && flat.trim() !== '';
  const harmless = /^(?:\p{L}|\d+(?![\d.)]|$))/u.test(flat);
  return `${(starts && !harmless) || completesMark(before, flat, after) ? '\u200b' : ''}${flat.replaceAll('`', 'ˋ')}`;
}

/** The words of a value inside an address: they complete it, and cannot end it. */
const addressWords = (value: string): string => namesNothing(value.replace(/[\s\u0000-\u001f<>()[\]"'`\\|]/g, percent));

/** A value inside an address the author wrote `soFar` of: it cannot end it, nor turn the author's own host into another. */
function inAddress(value: string, soFar: string, after: string): string {
  const words = value.trim();
  if (!soFar) return addressWords(/^(?:https?:\/\/|mailto:)/i.test(words) ? words : words.replaceAll(':', '%3A'));
  const authority = /^(?:https?:\/*|(?:[a-z][a-z0-9+.-]*:)?\/\/)([^/?#]*)$/i.exec(soFar)?.[1];
  if (authority === undefined || !words) return addressWords(words);
  // Before more of the author's host (`{{region}}.example.com`) or its `@`: nothing in it may end the host there.
  if (/^(?:[.-]*[\p{L}\p{N}]|[^/?#\s<>()]*@)/u.test(after)) return words.replace(/[^\p{L}\p{N}.-]/gu, percent);
  const host = authority.slice(authority.lastIndexOf('@') + 1);
  if (!host) return addressWords(words);
  // After a host that could stand as it is, whatever its kind (a name, one label, a number): a port or a path, never more host.
  if (/[\p{L}\p{N}\]]$/u.test(host)) return `${/^(?::\d+)?(?:[/?#]|$)/.test(words) ? '' : '/'}${addressWords(words)}`;
  // The end of a host the author left open (`ci-{{name}}`, `example.com:{{port}}`): one label, as a dot would let it name
  // another host. A browser reads `%2E` as a dot, and other scripts' full stops too, so any such mark makes it no host at all.
  return words.replace(/[^\p{L}0-9-]/gu, (mark) => percent(mark).replaceAll('%', '%25'));
}

/** Where a web address in running text ends: before the punctuation of the sentence around it. */
function trimmed(address: string): string {
  let end = address.length;
  const count = (mark: string): number => address.slice(0, end).split(mark).length;
  while (/[*~'.,;:!?]$|\)_+$/.test(address.slice(0, end)) || (address[end - 1] === ')' && count(')') > count('('))) end--;
  return address.slice(0, end);
}

/** Running words with every mark Markdown or HTML would read written as itself. `next`: what comes straight after them. */
const words = (text: string, next: string): string =>
  namesNothing(text, next)
    .replace(/[\\`*_~[\]|]/g, '\\$&')
    .replace(/<(?![\s\d=-])/g, '&lt;')
    .replace(/!$/, next.startsWith('[') ? '\\!' : '!');

/** A web address that would lose characters to Markdown, as part of an address already begun or where a link cannot be. */
const bareAddress = (address: string): string => namesNothing(address.replace(/[*~]|(?<![a-z0-9])_|_(?![a-z0-9])/gi, percent));

/** One line of a value, `before` being what its line already holds. */
function line(text: string, before: string, next: string, named: boolean): string {
  let rest = text;
  let out = '';
  if (LINE_START.test(before)) {
    // Spaces that could start a code block stay as spaces that cannot.
    out = /^[ \t]*/.exec(rest)![0].replaceAll('\t', '    ').replace(/ /g, '\u00a0');
    rest = rest.trimStart();
    const marks = /^(?:\d+(?=[.)](?:\s|$))|(?=[#=>]|[-+](?:[\s-]|$)|:-))/.exec(rest);
    if (marks) {
      out += `${marks[0]}\\`;
      rest = rest.slice(marks[0].length);
    }
  } else if (rest && completesMark(before, rest, next)) {
    const first = [...rest][0]!;
    out = entity(first);
    rest = rest.slice(first.length);
  }
  const begun = OPEN_WEB_ADDRESS.test(before) ? trimmed(ADDRESS_REST.exec(rest)?.[0] ?? '') : '';
  out += bareAddress(begun);
  rest = rest.slice(begun.length);

  const found = [...rest.matchAll(WEB_ADDRESS)].map((m) => ({ at: m.index, address: trimmed(m[0]) }));
  let at = 0;
  for (const { at: start, address } of found) {
    const end = start + address.length;
    const goesOn = end === rest.length && /^[\w/?#&=%-]/.test(next);
    const wordsBefore = rest.slice(at, start);
    const image = !wordsBefore && (out || before).endsWith('!');
    // One Markdown would take marks out of is written as a link named by itself, so it still opens and hides nothing.
    const linked = !named && !goesOn && !image && /[*_~]/.test(address);
    const written = linked ? `[${words(address, '')}](${addressWords(address)})` : named ? words(address, '') : bareAddress(address);
    out += words(wordsBefore, written) + written;
    at = end;
  }
  return out + words(rest.slice(at), next);
}

/** The bold, italic and strikethrough marks of the author's that a value stands between, outermost first. */
function emphasisAround(before: string, after: string): string[] {
  const marksOnly = (text: string): string => text.replace(/\\./g, 'aa').replace(/(`+)[^`]*\1|\]\([^)]*\)|<[^<>]*>/g, 'a');
  const open: { mark: string; at: number }[] = [];
  const around: string[] = [];
  const text = [marksOnly(before), marksOnly(after)];
  text.forEach((side, i) => {
    for (const { 0: mark, index: at } of side.matchAll(/\*+|_+|~~/g)) {
      // The value itself is what stands at the end of one side and the start of the other.
      const [left, right] = [side[at - 1] ?? (i === 0 ? ' ' : 'a'), side[at + mark.length] ?? (i === 0 ? 'a' : ' ')];
      const inWord = mark.startsWith('_') && /\w/.test(left) && /\w/.test(right);
      const opener = open.findLastIndex((o) => o.mark === mark);
      if (/\S/.test(left) && opener >= 0 && !inWord) {
        if (i === 1 && open[opener]!.at === 0) around.unshift(mark);
        open.length = opener;
      } else if (/\S/.test(right) && !inWord) open.push({ mark, at: i });
    }
  });
  return around;
}

/** A value in running text. Each of its lines is a paragraph: Teams shows a single line break as none. */
function inText(raw: string, { written, later: after }: ValuePlace, named: boolean): string {
  // A line break at its edge would start a line with the author's next words, which could make a list or a heading of them.
  let value = raw.replace(/^\s*\n\s*/, lastLine(written).trim() ? ' ' : '').replace(/\s*\n\s*$/, after.split('\n')[0]!.trim() ? ' ' : '');
  const around = /^\s|\n|\s$/.test(value) ? emphasisAround(written.split(BREAK).at(-1)!, after.split(BREAK)[0]!) : [];
  // Emphasis is none with a space just inside its marks.
  if (around.length > 0 && /[*_~]$/.test(written)) value = value.trimStart();
  if (around.length > 0 && /^[*_~]/.test(after)) value = value.trimEnd();
  if (named) return line(value.replace(/\s*\n\s*/g, ' '), lastLine(written), after, true);
  if (around.length > 0 && value.includes('\n')) {
    // Emphasis ends with its paragraph, so the author's is closed and opened again around each line's words.
    const texts = value.split('\n').filter((text) => text.trim());
    const [opens, closes] = [around.join(''), [...around].reverse().join('')];
    return texts.map((text, i) => {
      const indent = i === 0 ? '' : /^[ \t]*/.exec(text)![0];
      const body = i === texts.length - 1 ? text.slice(indent.length) : text.slice(indent.length).trimEnd();
      const next = i === texts.length - 1 ? after : closes;
      return i === 0 ? line(body, lastLine(written), next, false) : `${line(indent, '', '', false)}${opens}${line(body, opens, next, false)}`;
    }).join(`${closes}\n\n`);
  }
  const lines = value.split('\n');
  const last = lines.length - 1;
  return lines
    .map((text, i) => (text.trim() || i === 0 || i === last ? line(text, i === 0 ? lastLine(written) : '', i === last ? after : '\n', false) : null))
    .filter((text) => text !== null)
    .join('\n\n');
}

/**
 * Words as Microsoft Teams shows them, never reads them as a link, an image, a heading, a list, a tag or code. A value the
 * author put inside a link of their own completes it, and cannot name it, end it or move it to another host. In the author's
 * code a value stays as it is, and cannot end the code.
 */
export const teamsPlain: WriteValue = (raw, given) => {
  const lines = (text: string): string => text.replace(/\r\n?/g, '\n');
  const value = lines(raw);
  const place: ValuePlace = { before: lines(given.before), after: lines(given.after), later: lines(given.later), written: lines(given.written) };
  if (!value) return '';
  const { written, later: after } = place;
  const stands = standsIn(written, after);
  const block = stands.in === 'block' ? openBlock(written, after) : null;
  if (block && !block.opening) return inBlock(value, place, block.indent);
  const flat = value.replace(/\s*\n\s*/g, ' ');
  if (block) return flat.replaceAll('`', 'ˋ');
  if (stands.in === 'span') return inSpan(flat, written, after);
  const paragraph = written.split(BREAK).at(-1)!;
  const rest = after.split(BREAK)[0]!;

  // An address or a title the author left open is none to a reader yet, and is still kept from being ended by a value.
  const link = LINK_ADDRESS.exec(written);
  const address = stands.in === 'address' ? stands.soFar : link ? (link[1] ?? link[2]!) : (DEFINED_ADDRESS.exec(written)?.[1] ?? null);
  if (address !== null) return inAddress(value, address, place.after);
  // A backslash does not stop a backtick from closing one the author left open, so there it is written by its number.
  const ticked = (text: string): string => (text.includes('\\`') && standsIn(written, '`').in === 'span' ? text.replace(/\\`/g, '&#96;') : text);
  if (stands.in === 'title' || LINK_TITLE.test(written)) return ticked(line(flat, lastLine(written), after, true).replace(/["'()]/g, '\\$&'));
  const tag = TAG_ADDRESS.exec(paragraph);
  if (tag) return inAddress(value, tag[1] ?? tag[2]!, place.after);
  if (IN_TAG.test(paragraph)) {
    const starts = LINE_START.test(lastLine(written)) || completesMark(lastLine(written), flat, after);
    return namesNothing(flat).replace(starts ? /[<>"'`=[\]()*_~\\|]|^[-+#.\s\d]/g : /[<>"'`=[\]()*_~\\|]/g, entity);
  }
  if (/<\/?$/.test(written)) {
    if (/^https?:\/\/\S+$/i.test(value) && after.startsWith('>')) return addressWords(value);
    // The author's `<` stays a `<`: with its first letter written so, the value names no tag after it.
    if (/^[a-z/!?]/i.test(value)) return entity(value[0]!) + ticked(inText(value.slice(1), { ...place, written: `${written}.` }, false));
  }
  const named = OPEN_NAME.test(paragraph) && CLOSES_NAME.test(rest);
  // `[Run]` of the author's and then `(address)` or `: address` would be a link.
  return (written.endsWith(']') && /^[(:]/.test(value) ? '\\' : '') + ticked(inText(value, place, named));
};
