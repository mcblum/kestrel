// What a run reported, read the same way on a workflow's Runs tab, a run's page, a scheduled job and one occurrence of
// it (design/run-review): one panel with the result, the report's first line beside it and the rest under it, and how
// to reach the session that did the work. A live session opens normally; an archived one is read here, read only, on the
// computer that keeps it; anywhere else the panel names that computer and never implies its transcript is here.
import type { ReactNode } from 'react';
import { ArrowUpRight, CircleCheck, CircleMinus, CircleX, Clock3, MessagesSquare, type LucideIcon } from 'lucide-react';
import { opener, openSession } from '../route.ts';
import { useApp } from '../store.ts';
import '../styles/run-report.css';

export type ReportTone = 'done' | 'failed' | 'quiet' | 'waiting' | 'live';
const TONE_ICON: Record<Exclude<ReportTone, 'live'>, LucideIcon> = { done: CircleCheck, failed: CircleX, waiting: Clock3, quiet: CircleMinus };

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
export function ReportPanel({ tone, toneLabel, heading, text, brief, actions, note }: {
  tone: ReportTone; toneLabel: string; heading: string; text: string | null | undefined; brief?: number; actions?: ReactNode; note?: ReactNode;
}) {
  const { rest } = reportParts(text);
  const shown = brief === undefined ? rest : rest.slice(0, brief);
  return <div className="report-panel">
    <div className="report-lead"><ReportMark tone={tone} label={toneLabel} size={18} /><strong>{heading}</strong></div>
    {!text?.trim() ? <p className="report-none">No report was recorded.</p> : shown.map((p, i) => <p key={i}>{p}</p>)}
    {brief !== undefined && rest.length > brief && <p className="report-more">…</p>}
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
  | { kind: 'archived'; id: string }
  | { kind: 'elsewhere'; machine: string | null };

/**
 * How the session of a run can be reached from here: live (here or on another computer, opened normally), archived and
 * kept on this computer (read here), archived or not listed and kept on another computer (named), or not at all.
 */
export function useSessionReach(id: string | null, owner: { name: string | null; here: boolean }, none = 'No session was started.'): SessionReach {
  const archived = useApp((s) => (id ? s.workspace?.archived.sessions.find((x) => x.id === id) : undefined));
  const live = useApp((s) => (id ? s.sessionsById.get(id) : undefined));
  const computers = useApp((s) => s.jobComputers);
  return sessionReachOf({ archived, live: Boolean(live), computers }, id, owner, none);
}

/** The one rule behind `useSessionReach`, for a list that reads many rows' sessions at once. */
export function sessionReachOf(found: { archived?: { runsOn?: string | null }; live: boolean; computers: readonly { id: string; name: string }[] },
  id: string | null, owner: { name: string | null; here: boolean }, none = 'No session was started.'): SessionReach {
  const machineOf = (machine: string) => found.computers.find((c) => c.id === machine)?.name ?? null;
  if (!id) return { kind: 'none', words: none };
  if (found.archived) return found.archived.runsOn ? { kind: 'elsewhere', machine: machineOf(found.archived.runsOn) ?? owner.name } : { kind: 'archived', id };
  if (found.live) return { kind: 'live', id };
  if (!owner.here) return { kind: 'elsewhere', machine: owner.name };
  return { kind: 'none', words: 'This run’s session is no longer kept on this computer.' };
}

/** The session part of a panel's actions. `readChat` opens the archived chat at this occurrence. */
export function SessionAccess({ reach, readChat }: { reach: SessionReach; readChat: (newTab: boolean) => void }) {
  if (reach.kind === 'none') return <span className="muted">{reach.words}</span>;
  if (reach.kind === 'elsewhere') return <span className="muted">{reach.machine ? `This run’s chat is available only on ${reach.machine}.` : 'This run’s chat is not available on this computer.'}</span>;
  if (reach.kind === 'archived') return <a role="link" tabIndex={0} className="report-link" {...opener(readChat)}><MessagesSquare size={15} aria-hidden />Read archived chat</a>;
  return <a role="link" tabIndex={0} className="report-link" {...opener((newTab) => openSession(reach.id, newTab))}>Open session<ArrowUpRight size={14} aria-hidden /></a>;
}

/** "10 hourly checks since then found nothing due. Latest on Dec 18 at 9:07 AM." with a link to the other side. */
export function SinceLine({ children, link }: { children: ReactNode; link?: ReactNode }) {
  return <div className="report-since"><Clock3 size={15} aria-hidden /><span>{children}</span>{link}</div>;
}
