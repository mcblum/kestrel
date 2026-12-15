// Saved stage summaries are free text. Keep the author's order and wording, including
// qualifications. Only promote parenthesized numbers when they form a real sequence.
const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });

const closingCue = /^(?:(?:next steps?|actions?(?: taken)?|follow-up|overall|summary|coverage|limitations?)\b|.{1,64}\b(?:were|was) (?:opened|created|filed|sent|updated|closed)\b)/i;

/** Emphasize the author's own labels and explicit requests, without inferring a verdict. */
export function reportLabel(text: string) {
  return text.match(/^[^:]{1,32}:(?=\s|$)/)?.[0] ?? text.match(closingCue)?.[0]
    ?? text.match(/^.{1,40}\b(?:needs? to|must|should)\b.*/i)?.[0];
}

export function resultParts(text: string) {
  const markers = [...text.matchAll(/(?<!\S)\((\d+)\)(?=\s)/g)];
  if (markers.length < 2 || markers.some((m, i) => Number(m[1]) !== i + 1)) {
    return { intro: text, items: [], closing: '' };
  }
  const intro = text.slice(0, markers[0]!.index).trim();
  const items = markers.map((m, i) => text.slice(m.index! + m[0].length, markers[i + 1]?.index).trim());
  // A trailing sentence about work done or next steps can follow the last item
  // without a paragraph break. Leave ambiguous continuations with that item.
  const last = items.at(-1)!;
  for (const { segment, index } of sentences.segment(last)) {
    if (index && closingCue.test(segment)) {
      items[items.length - 1] = last.slice(0, index).trim();
      return { intro, items, closing: last.slice(index) };
    }
  }
  return { intro, items, closing: '' };
}

export function resultSentences(text: string) {
  return Array.from(sentences.segment(text), ({ segment }) => segment.trim()).filter(Boolean);
}
