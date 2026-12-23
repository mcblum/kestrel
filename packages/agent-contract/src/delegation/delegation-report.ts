import type { ChatMessage, DelegationReport } from '../core/model.ts';

/** A structured entry has already been shown as its own conversation card. */
export type InboxNews = string | { text: string };
export const inboxText = (item: InboxNews): string => typeof item === 'string' ? item : item.text;

export const REPORT_MAX = 6000;
export const REPORT_CUT = `\n[Cut here at ${REPORT_MAX} characters. The rest is in that session's conversation; do not ask it to repeat itself, tell the user to open it.]`;
export const REPORT_BODY_PREFIX = ' Its last message: ';

/** A span in the existing wire text, so the report only travels once. */
export interface ReportBody {
  title: string;
  start: number;
  length: number;
  truncated?: boolean;
  /** A separate run outcome, independent of the worker's own turn. */
  workflow?: true;
}

export function readReportBody(value: unknown, text: string): ReportBody | undefined {
  if (!value || typeof value !== 'object') return;
  const { title, start, length, truncated, workflow } = value as ReportBody;
  if (typeof title !== 'string' || !title.trim() || title.length > 200 ||
      !Number.isSafeInteger(start) || start < REPORT_BODY_PREFIX.length ||
      !Number.isSafeInteger(length) || length < 1 || length > REPORT_MAX) return;
  const prefixAt = start - REPORT_BODY_PREFIX.length;
  const visiblePrefix = text.slice(prefixAt, start);
  if (start >= text.length && truncated !== true) return;
  if (!REPORT_BODY_PREFIX.startsWith(visiblePrefix)) return;
  return { title, start, length, ...(truncated === true ? { truncated: true } : {}), ...(workflow === true ? { workflow } : {}) };
}

export interface ReportCard {
  report: DelegationReport;
  metadata: string;
}

export function reportCard(sessionId: string, text: string, body: ReportBody): ReportCard {
  const end = body.start + body.length;
  const tail = text.slice(end);
  const cut = tail.startsWith(REPORT_CUT) || Boolean(body.truncated && tail && REPORT_CUT.startsWith(tail));
  return {
    report: { sessionId, title: body.title, markdown: text.slice(body.start, end), ...(body.truncated || cut || end > text.length ? { truncated: true } : {}) },
    metadata: [text.slice(0, body.start - REPORT_BODY_PREFIX.length), text.slice(end + (cut ? REPORT_CUT.length : 0)).trimStart()].filter(Boolean).join('\n'),
  };
}

/** Recognize older, standalone delegate completion notices by their server-generated envelope. */
export function legacyReport(message: Pick<ChatMessage, 'author' | 'notice' | 'text'>): ReportCard | undefined {
  if (message.author !== 'agent' || message.notice !== 'info' || /\n\[Kestrel\]/.test(message.text)) return;
  const header = /^\[Kestrel\] Your delegated session "([^\n]+?)" \(([\w-]+)\) in [^\n]+? finished(?:\.|, and [^\n]*?\.) Its last message: /.exec(message.text);
  if (!header || message.text.length === header[0].length) return;
  const start = header[0].length;
  const transportLine = /\n(?:Its commits are on `|It made no commits\.)/.exec(message.text.slice(start));
  const end = transportLine ? start + transportLine.index : message.text.length;
  const afterLimit = message.text.slice(start + REPORT_MAX, end);
  const truncated = afterLimit.startsWith(REPORT_CUT) || Boolean(afterLimit && REPORT_CUT.startsWith(afterLimit));
  const length = truncated ? REPORT_MAX : end - start;
  if (length < 1) return;
  return reportCard(header[2]!, message.text, { title: header[1]!, start, length, truncated });
}
