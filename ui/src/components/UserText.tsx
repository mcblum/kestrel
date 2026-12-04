// The user's own message in the conversation: what the message box showed while it was typed
// (Matt, 2026-11-19: formatting in the box carries over to the sent message). Plain text with its
// line breaks, `inline code` and fenced blocks like the agent's (@kestrel/server/code-spans; the box
// shows a block without its fence lines and with the same language label, fence-blocks.ts), and
// a line that starts with a bullet or a number laid out as a list item, as the box lays it out
// (@kestrel/server/list-lines). Headings, bold and underline use the same markup as the draft.
import { memo, useMemo, type CSSProperties } from 'react';
import { codeBlocks } from '@kestrel/server/code-spans';
import { fenceStarts } from '@kestrel/server/code-ref';
import { linkPieces } from '@kestrel/server/links';
import { messageLine, type MessagePiece } from './messageFormatting.ts';
import { CodeFrame, type CodeSource } from './CodeBlock.tsx';

/** Plain text with the web addresses in it as links (never inside code). They open like the agent's links do. */
function Linked({ text }: { text: string }) {
  return linkPieces(text).map((piece, i) =>
    piece.kind === 'link' ? (
      <a key={i} href={piece.text} target="_blank" rel="noreferrer">
        {piece.text}
      </a>
    ) : (
      piece.text
    ),
  );
}

function Inline({ pieces }: { pieces: MessagePiece[] }) {
  return pieces.map((piece, i) => {
    if ('children' in piece) {
      const Tag = piece.kind;
      return <Tag key={i}><Inline pieces={piece.children} /></Tag>;
    }
    if (piece.kind === 'code') return <code key={i}>{piece.text.slice(piece.ticks ?? 0, piece.text.length - (piece.ticks ?? 0))}</code>;
    return <Linked key={i} text={piece.text} />;
  });
}

/** `source`: the conversation message this text is, so its code blocks can be opened in a tab. */
export const UserText = memo(function UserText({ text, source }: { text: string; source?: CodeSource }) {
  const parts = useMemo(() => {
    const starts = fenceStarts(text);
    let fences = 0;
    return codeBlocks(text).map((part) => (part.kind === 'fence' ? { ...part, at: starts[fences++] } : part));
  }, [text]);
  return (
    <div className="chat-text user-text">
      {parts.map((part, i) =>
        part.kind === 'fence' ? (
          <div key={i} className="prose user-code">
            <CodeFrame lang={part.lang} code={part.code} source={source && part.at !== undefined ? { ...source, at: part.at } : undefined} />
          </div>
        ) : (
          <div key={i} className="user-prose">
            {part.lines.map((pieces, j) => {
              const line = messageLine(pieces.map(piece => piece.text).join(''));
              const Tag = line.heading?.tag ?? 'div';
              const style = line.width ? { '--mi-marker': line.width } as CSSProperties : undefined;
              return <Tag key={j} className={line.className} style={style}>
                {line.prefix && <span className={line.markerClass}>{line.prefix}</span>}
                <Inline pieces={line.pieces} />
              </Tag>;
            })}
          </div>
        ),
      )}
    </div>
  );
});
