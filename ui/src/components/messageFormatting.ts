// The small Markdown subset shared by the draft and the user's sent message.
// Each piece keeps its source characters so the composer can preserve selection and undo.
import { inlinePieces, type CodePiece } from '@kestrel/server/code-spans';

import { listMarker, markerWidthEm, quotePrefix } from '@kestrel/server/list-lines';

export type HeadingTag = 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
export type EmphasisTag = 'strong' | 'u';

export type MessagePiece = CodePiece | {
  kind: EmphasisTag;
  open: string;
  close: string;
  children: MessagePiece[];
};

export function messageHeading(line: string): { tag: HeadingTag; open: string; body: string; close: string } | null {
  const match = /^( {0,3}(#{1,6})(?:[ \t]+|$))/.exec(line);
  if (!match) return null;
  const open = match[0];
  const after = line.slice(open.length);
  const closing = /[ \t]+#+[ \t]*$/.exec(after)?.[0] ?? (/^#+[ \t]*$/.test(after) ? after : '');
  return { tag: `h${match[2]!.length}` as HeadingTag, open, body: after.slice(0, after.length - closing.length), close: closing };
}

const delimiter = /(?<!\*)\*\*(?!\*)|<\/?u>/g;
const space = (char: string | undefined) => char === undefined || /\s/u.test(char);
const punctuation = (char: string | undefined) => char !== undefined && /[\p{P}\p{S}]/u.test(char);

export function messagePieces(line: string): MessagePiece[] {
  const pieces: MessagePiece[] = [];
  const stack: { kind: EmphasisTag; index: number; text: string }[] = [];
  let offset = 0;
  const plain = (text: string) => { if (text) pieces.push({ kind: 'text', text }); };
  for (const piece of inlinePieces(line)) {
    const base = offset;
    offset += piece.text.length;
    if (piece.kind === 'code') { pieces.push(piece); continue; }
    let from = 0;
    for (const match of piece.text.matchAll(delimiter)) {
      const text = match[0];
      const at = match.index;
      const index = base + at;
      let slash = index;
      while (slash > 0 && line[slash - 1] === '\\') slash--;
      if ((index - slash) % 2) continue;
      const kind = text === '**' ? 'strong' : 'u';
      const before = line[index - 1];
      const after = line[index + text.length];
      const opens = kind === 'u' ? text === '<u>' : !space(after) && (!punctuation(after) || space(before) || punctuation(before));
      const closes = kind === 'u' ? text === '</u>' : !space(before) && (!punctuation(before) || space(after) || punctuation(after));
      const top = stack.at(-1);
      plain(piece.text.slice(from, at));
      if (closes && top?.kind === kind && pieces.length > top.index + 1) {
        const children = pieces.splice(top.index + 1);
        pieces.pop();
        stack.pop();
        pieces.push({ kind, open: top.text, close: text, children });
      } else {
        if (opens) stack.push({ kind, index: pieces.length, text });
        plain(text);
      }
      from = at + text.length;
    }
    plain(piece.text.slice(from));
  }
  return pieces;
}

/** The layout and inline content of a prose line, used for both editing and reading. */
export function messageLine(text: string) {
  const marker = listMarker(text);
  const quote = quotePrefix(text);
  const heading = messageHeading(text);
  const prefix = text.slice(0, marker?.length ?? quote.length);
  return {
    heading, prefix,
    className: quote ? 'mi-line mi-quote' : marker ? 'mi-line mi-list' : 'mi-line',
    markerClass: quote ? 'mi-marker mi-quote-marker' : marker?.ordered ? 'mi-marker' : 'mi-marker mi-bullet',
    width: marker ? `${markerWidthEm(marker) + 0.25 + marker.indent * 0.4}em` : undefined,
    pieces: messagePieces(heading?.body ?? text.slice(prefix.length)),
  };
}
