// What a run reported, read the same way on a workflow's Runs tab, a run's page, a scheduled job and one occurrence of
// it (design/run-review): one panel with the result, the report's first line beside it and the rest under it, and how
// to reach the session that did the work. A live session opens normally; an archived one is read here, read only, on any
// computer of the account (its conversation is the account's, account-sessions.md "Archived sessions are held"); one not
// listed here at all names the computer that ran it.
import type { ReactNode } from 'react';
import { ArrowUpRight, CircleCheck, CircleMinus, CircleX, Clock3, MessagesSquare, TriangleAlert, type LucideIcon } from 'lucide-react';
import { opener, openSession } from '../route.ts';
import { useApp } from '../store.ts';
import '../styles/run-report.css';

export type ReportTone = 'done' | 'warned' | 'failed' | 'quiet' | 'waiting' | 'live';
const TONE_ICON: Record<Exclude<ReportTone, 'live'>, LucideIcon> = { done: CircleCheck, warned: TriangleAlert, failed: CircleX, waiting: Clock3, quiet: CircleMinus };

export function ReportMark({ tone, label, size = 17 }: { tone: ReportTone; label: string; size?: number }) {
  if (tone === 'live') return <span className="report-mark live" style={{ width: size, height: size }} role="img" aria-label={label}><span className="working-pulse" /></span>;
  const Icon = TONE_ICON[tone];
  return <Icon className={`report-mark ${tone}`} size={size} role="img" aria-label={label} />;
}

/** A report's first line (its headline) and the rest, as the panel draws them. */
export function reportParts(text: string | null | undefined): { lead: string; rest: string[] } {
  const lines = (text ?? '').split('\n').map((l) => l.trim());
  const at = lines.findIndex(Boolean);
  if (at < 0) return { lead: '', rest: [] };
  const paragraphs = lines.slice(at + 1).join('\n').split(/\n\s*\n|\n/).map((p) => p.trim()).filter(Boolean);
  return { lead: lines[at]!, rest: paragraphs };
}

/** Whether a saved report reached its limit, so its end may be missing. */
export const reportIsCut = (text: string | null | undefined, max: number): boolean => (text?.length ?? 0) >= max;

/**
 * The panel: `heading` beside the mark, then the report's paragraphs (the first `brief` of them, or all), then the
 * actions (View report, the session) and, at the end of that row, `note` (how the workflow ended).
 */
export function ReportPanel({ tone, toneLabel, heading, text, brief, summary, actions, note }: {
  tone: ReportTone; toneLabel: string; heading: string; text: string | null | undefined; brief?: number;
  /** A short summary shown instead of the report's paragraphs (a workflow's Last run, factories/runSummary.ts). */
  summary?: string;
  actions?: ReactNode; note?: ReactNode;
}) {
  const { rest } = reportParts(text);
  const shown = brief === undefined ? rest : rest.slice(0, brief);
  return <div className="report-panel">
    <div className="report-lead"><ReportMark tone={tone} label={toneLabel} size={18} /><strong>{heading}</strong></div>
    {summary !== undefined ? summary && <p>{summary}</p>
      : !text?.trim() ? <p className="report-none">No report was recorded.</p> : shown.map((p, i) => <p key={i}>{p}</p>)}
    {summary === undefined && brief !== undefined && rest.length > brief && <p className="report-more">…</p>}
    {(actions || note) && <div className="report-actions">{actions}{note && <span className="report-note">{note}</span>}</div>}
  </div>;
}

/** What the panel's heading says: the run's own title or result, then the report's first line. */
export function reportHeading(title: string, text: string | null | undefined): string {
  const { lead } = reportParts(text);
  return lead && lead !== title ? `${title} · ${lead.length > 160 ? `${lead.slice(0, 159)}…` : lead}` : title;
}

export type SessionReach =
  | { kind: 'none'; words: string }
  | { kind: 'live'; id: string }
  | { kind: 'archived'; id: string };

/**
 * How the session of a run can be reached from here: live (here or on another computer, opened in the normal session
 * view, which reads it from the computer that holds it), archived (read here, whichever computer ran it: the account
 * holds its conversation), or not at all. A run on another computer whose session is not listed here yet is opened the
 * same way (Matt, 2026-12-20: one account, one view).
 */
export function useSessionReach(id: string | null, owner: { name: string | null; here: boolean }, none = 'No session was started.'): SessionReach {
  const archived = useApp((s) => (id ? s.workspace?.archived.sessions.find((x) => x.id === id) : undefined));
  const live = useApp((s) => (id ? s.sessionsById.get(id) : undefined));
  return sessionReachOf({ archived, live: Boolean(live) }, id, owner, none);
}

/** The one rule behind `useSessionReach`, for a list that reads many rows' sessions at once. */
export function sessionReachOf(found: { archived?: { runsOn?: string | null }; live: boolean },
  id: string | null, owner: { name: string | null; here: boolean }, none = 'No session was started.'): SessionReach {
  if (!id) return { kind: 'none', words: none };
  if (found.archived) return { kind: 'archived', id };
  if (found.live) return { kind: 'live', id };
  if (!owner.here) return { kind: 'live', id };
  return { kind: 'none', words: 'This run’s session is no longer kept on this computer.' };
}

/** The session part of a panel's actions. `readChat` opens the archived chat at this occurrence. */
export function SessionAccess({ reach, readChat }: { reach: SessionReach; readChat: (newTab: boolean) => void }) {
  if (reach.kind === 'none') return <span className="muted">{reach.words}</span>;
  if (reach.kind === 'archived') return <a role="link" tabIndex={0} className="report-link" {...opener(readChat)}><MessagesSquare size={15} aria-hidden />Read archived chat</a>;
  return <a role="link" tabIndex={0} className="report-link" {...opener((newTab) => openSession(reach.id, newTab))}>Open session<ArrowUpRight size={14} aria-hidden /></a>;
}

/** "10 hourly checks since then found nothing due. Latest on Dec 18 at 9:07 AM." with a link to the other side. */
export function SinceLine({ children, link }: { children: ReactNode; link?: ReactNode }) {
  return <div className="report-since"><Clock3 size={15} aria-hidden /><span>{children}</span>{link}</div>;
}
