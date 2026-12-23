import type { AgentEvent } from '../agents/types.ts';
import type { Attachment, CompactedCard, DelegationReport, FileCard, ImportedCard, NextStep, StartedSession, WidgetCard } from './model.ts';
import type { ArtifactCard, ArtifactReceipt } from '../artifacts/artifacts.ts';
import type { ScopeReceipt } from '../delegation/scope-of-work.ts';
import type { Suggestion } from './suggestions.ts';
import type { ReviewReply } from '../reviews/review-reply.ts';
import type { ReviewEnd, RoundFindings } from '../reviews/round-findings.ts';
import type { MessageFrom } from '../sessions/notes.ts';

export type TranscriptAction =
  | AgentEvent
  /** The user's message. `midTurn`: sent into the running turn, not starting one (shared/mid-turn.ts). */
  | { type: 'user'; id: string; text: string; attachments?: readonly Attachment[]; midTurn?: boolean; byAgent?: true; composed?: true }
  /** Messages taken back out: sent into a turn that ended before the agent read them, and held again. */
  | { type: 'withdrawn'; ids: readonly string[] }
  /** The user answered (or the request was abandoned); `label` says how. */
  | { type: 'resolved'; requestId: string; label: string; answers?: Record<string, string> }
  /** A restart or stop ended the turn: nothing is streaming any more. */
  | { type: 'settled' }
  /** Something to show as its own card: a widget, a file, a next step, pictures, an optional action. */
  | { type: 'card'; id: string; widget?: WidgetCard; file?: FileCard; artifact?: ArtifactCard; artifactReceipt?: ArtifactReceipt; next?: NextStep; review?: ReviewReply; roundFindings?: RoundFindings; reviewEnd?: ReviewEnd; started?: StartedSession; scope?: ScopeReceipt; imported?: ImportedCard; compacted?: CompactedCard; images?: string[]; suggestion?: Suggestion; at?: number; summaryText?: string }
  /* `summaryText`: a compaction's summary as an agent's interface gave it, which the import keeps as a file of the session (import/compaction-summaries.ts) and takes off the action; never stored. */
  /** A line from Kestrel itself (a refusal, a message from another session). `startsTurn`: the agent was woken with it. */
  | { type: 'notice'; id: string; text: string; level: 'info' | 'warning' | 'error'; startsTurn?: boolean; delegationReport?: DelegationReport }
  /**
   * A note from another session (shared/notes.ts), shown as a quiet line "From <title>: …". `midTurn`:
   * it went into the running turn; otherwise it went with the turn that is starting.
   */
  | { type: 'note'; id: string; from: MessageFrom; midTurn?: boolean };
