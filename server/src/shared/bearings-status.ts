// What the Bearings page and Settings → Bearings are sent (docs/designs/bearings.md, sections 6, 7 and 9; stage 1):
// the recent moments by time, the status, and the tally of what was spent. Pushed whole on Bearings' own channel
// (`{ type: 'bearings', view }`) whenever it changes, and answered by `GET /api/bearings`. Types only.
import type { BearingsModel } from '@kestrel/agent-host/shared/bearings-settings';
import type { Agent } from '@kestrel/agent-contract/model';
import type { MomentBrief, MomentKind, MomentRef } from './bearings.ts';
import type { BearingsLimits } from '@kestrel/agent-host/shared/bearings-limits';
import type { SpendSummary } from '@kestrel/agent-host/shared/bearings-spend';

/** One moment as the page lists it, with what is needed to open its exchange. */
export interface BearingsMomentRow {
  dismissed?: boolean;
  id: string;
  sessionId: string;
  /** The session's title now. */
  title: string;
  /** The project the session is filed under on this computer, for its chip; null for none. */
  projectId: string | null;
  kind: MomentKind;
  brief?: MomentBrief;
  objective?: string;
  bearingId?: string;
  completed?: boolean;
  text: string;
  quote: string;
  at: number;
  /** "The exact exchange": open the session at `ref.at`, marked from `ref.from`. */
  ref: MomentRef;
  /** The session is archived (it still opens). */
  archived: boolean;
}

/** Why nothing is being read now, when something waits. */
export type BearingsPause =
  | { kind: 'day-limit'; used: number; limit: number; text: string }
  | { kind: 'plan'; agent: Agent; percent: number | null; holdBack: number; text: string };

/** Who reads, or why nobody can. */
export type BearingsReader = { agent: Agent; model: string; preset: string | null; note: string | null } | { agent: null; reason: string };

export interface BearingsStatus {
  on: boolean;
  /** The scope: sessions active at or after it are read. Null while never switched on. */
  since: number | null;
  includeImported: boolean;
  /** "Read earlier sessions" is under way: sessions from before Bearings was switched on still wait. */
  backfilling: boolean;
  /** Sessions in scope with something to read. */
  waiting: number;
  /** A pass is under way. */
  reading: boolean;
  regenerating?: boolean;
  /** The last pass that asked anything: when, and what it read. A later pass with nothing to read leaves it. */
  lastRead: { at: number; sessions: number; moments: number; asks: number } | null;
  /** When a pass after `lastRead` last looked and found nothing to read; null when none has since. */
  lastChecked: number | null;
  paused: BearingsPause | null;
  /** The last failed ask. A daily recap spans sessions and has no single session id. */
  lastFailure: { at: number; agent: Agent; reason: string; sessionId: string | null; title: string } | null;
  reader: BearingsReader;
  /** "Projects kept off Kestrel Connect are not considered." while any is; null otherwise. */
  keptOffNote: string | null;
  /** The computer that reads Bearings for the account (bearings-lead.ts), and whether it is this one; null with no account. */
  lead?: { id: string; name: string; here: boolean } | null;
  /** "Mac mini creates the bearings." while another computer reads; null otherwise. */
  leadNote?: string | null;
  /** Every computer that could create the bearings, this one first; one that cannot says why (bearings-lead.ts). */
  computers?: { id: string; name: string; here: boolean; cannot?: string }[];
  /** The settings as they are. */
  settings: { customModel?: BearingsModel; reading: string | null; placing: string | null; limits: BearingsLimits };
}

export interface DailySession {
  id: string;
  title: string;
  turns: string[];
}

export interface DailyFeature {
  title: string;
  summary?: string;
  next?: string;
  sessions: DailySession[];
}

export function dailyPeriod(now: Date) {
  const monday = now.getDay() === 1;
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const date = new Date(end);
  date.setDate(date.getDate() - (monday ? 3 : 1));
  return { date, end, monday };
}

export interface BearingsView {
  recapStamp?: number;
  status: BearingsStatus;
  /** All retained moments, newest first. The page filters before paginating. */
  moments: BearingsMomentRow[];
  spend: SpendSummary;
  hiddenBearings?: string[];
}

/** What "Read earlier sessions" would read, for its confirmation. */
export interface BackfillCount {
  sessions: number;
  /** About how many asks, at the characters-an-ask limit. */
  asks: number;
  /** Imported sessions in that range, read only when included. */
  imported: number;
}

export const KEPT_OFF_NOTE = 'Projects kept off Kestrel Connect are not considered.';
