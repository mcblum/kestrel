// A request's one-line title (Factories design, section 15, "A request to another factory"): what the arrival and the run
// it starts are called in a list. Given by the agent that asks (`factory_request`'s `title`) or made by a request stage
// from its run's workflow and its own name; agent-supplied, so it is cleaned (one line, no control or invisible
// characters) and capped here, wherever it is read. With none (an older record, a hook, an email), the short line of the
// text stands in: its first line, a leading "Label:" or "(...)" preamble dropped, clipped at a word. Pure and browser-safe.

/** The longest a title is, and the line that stands in for one. */
export const REQUEST_TITLE_MAX = 60;

// C0 and C1 controls, and the invisible format characters (zero-width, bidirectional overrides).
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const INVISIBLE = /[​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;

/** Clipped to `max` at a word when there is one in the second half, with an ellipsis. */
export function clipAtWord(s: string, max = REQUEST_TITLE_MAX): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  const head = space >= max / 2 ? cut.slice(0, space) : cut;
  return `${head.replace(/[\s,;:.\-–—(]+$/u, '')}…`;
}

/** One plain line of at most REQUEST_TITLE_MAX characters, or null when nothing is left. */
export function cleanRequestTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const line = raw.replace(INVISIBLE, '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  return line ? clipAtWord(line) : null;
}

// A leading label of two or more plain words (no digits, which would name something: "Jira ABC-12:"; one word is often
// what it is: "TypeError:"), with an optional aside in parentheses, ending in a colon: "Requested outcome (approved):".
const LABEL = /^\p{L}[\p{L}'’-]*(?:\s+[\p{L}'’-]+){1,5}\s*(?:\([^)]{0,80}\))?\s*:\s+/u;
// A leading aside in parentheses: "(Asked on behalf of the release stage)".
const ASIDE = /^\([^)]{1,120}\)\s+/;
// Markdown a first line often carries: a heading's hashes, bold or a quote's mark.
const MARKS = /^(?:#{1,6}\s+|>\s+|\*\*|__)+/;

const upperFirst = (s: string): string => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** The short line of a text that has no title: its first line, a preamble dropped, clipped at a word. */
export function shortLineOf(text: string): string {
  const first = (text.split('\n').find((l) => l.trim()) ?? '').replace(INVISIBLE, '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  let line = first.replace(MARKS, '').replace(/(?:\*\*|__)$/, '');
  for (const preamble of [LABEL, ASIDE]) {
    const m = preamble.exec(line);
    // Dropped only when enough is left to read on its own.
    if (m && line.length - m[0].length >= 8) line = upperFirst(line.slice(m[0].length).replace(/^(?:\*\*|__)/, ''));
  }
  return clipAtWord(line.trim());
}
