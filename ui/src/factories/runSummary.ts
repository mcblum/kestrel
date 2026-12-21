// What a workflow's Last run card and its Run history rows say a run came to (Matt, 2026-12-20: "We should show a
// summary of what happened, but that should also be short"): the last reported stage's one line, and a few plain
// sentences of its report, without the report's markdown. The whole report stays one click away (View report). Pure.
import { stepHeadline, type Run } from '@kestrel/agent-contract/shared/workflow-run';
import { stepReportText } from './runTrace.ts';

/** The most a summary under the headline runs to. */
export const RUN_SUMMARY_MAX = 240;

/** Markdown as plain words: code blocks, tables, rules and headings dropped, and lists' marks, emphasis and links' addresses. */
export function plainOfMarkdown(text: string): string {
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .split('\n')
    // Tables, rules and headings are a report's structure, not what it says.
    .filter((line) => !/^\s*\|/.test(line) && !/^\s*[-=*_]{3,}\s*$/.test(line) && !/^\s*#{1,6}\s/.test(line))
    .map((line) => line.replace(/^\s*(?:>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, ''))
    .join('\n')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|\*|_|`)(\S(?:.*?\S)?)\1/g, '$2')
    .replace(/`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Cut at the last sentence end that fits, else at a word, with an ellipsis. */
export function clipSentences(text: string, max = RUN_SUMMARY_MAX): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  if (end >= max / 3) return cut.slice(0, end + 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut.slice(0, max - 1)).replace(/[\s,;:.\-–—(]+$/u, '')}…`;
}

/**
 * A run's headline (its last reported stage's one line, else the first line of why it ended) and a short plain summary
 * of the rest of that report (at most RUN_SUMMARY_MAX characters, without repeating the headline). Both empty when it
 * reported nothing.
 */
export function runSummaryOf(run: Run): { headline: string; summary: string } {
  const step = run.history.findLast((s) => s.summary.trim() || s.report?.trim() || s.headline?.trim());
  const reason = plainOfMarkdown(run.reason?.trim() ?? '');
  if (!step) return { headline: clipSentences(reason, 80), summary: '' };
  const headline = plainOfMarkdown(stepHeadline(step));
  let body = plainOfMarkdown(stepReportText(run, step));
  // A first sentence that is the headline is not said twice. One that only starts with it stays whole: it goes on to
  // explain it, and a clipped headline (`…`) was cut from a longer sentence that says more than it does.
  const first = /^.*?(?:[.!?](?:\s+|$)|$)/.exec(body)?.[0] ?? '';
  const bare = sameWords(headline);
  if (bare && sameWords(first) === bare) body = body.slice(first.length);
  return { headline, summary: clipSentences(body) };
}

/** A sentence compared for its words: case, spacing and closing punctuation set aside. */
const sameWords = (text: string): string => text.toLowerCase().replace(/[\s.!?…:;,]+$/, '').replace(/\s+/g, ' ').trim();
