// What the held-conversation uploader still owes the service, and what it last sent, kept in a file
// in Kestrel's data folder so it survives a restart (design doc kestrel-connect.md, section 7). It
// holds session and project ids, record ids and content hashes, and the last context-window measurement
// sent per session (token counts and the agent's category names): no conversation text and no key.
import { existsSync, readFileSync } from 'node:fs';
import type { ContextRow, ContextUsage } from '@kestrel/agent-contract';
import type { SessionSettings } from '@kestrel/agent-contract/core';
import type { OpenCards } from '@kestrel/agent-contract/sessions';
import { asOpenCards, asSessionSettings } from '@kestrel/agent-contract/computers';
import { writeAtomically } from './vault.ts';

/** What one session's records held when they were last sent. */
export interface HeldSession {
  /** The project tag the records were sent with. */
  project: string;
  /** Per chunk, the hash of what was sent. */
  chunks: string[];
  /** Attachment and picture records sent. */
  files: string[];
  /** The session's activity time when it was last read; a different one means read it again. */
  stamp: number;
  /** How many messages the conversation had. */
  count: number;
  /**
   * Its model and mode when it was last read, for its head (issue 79); null when it has none, absent when it was held
   * before heads carried them (it is read again once).
   */
  settings?: SessionSettings | null;
  /** IDs from the shared messages only. Null for none, absent in older queues. */
  openCards?: OpenCards | null;
  /** The `HELD_CARDS` its `openCards` were read under; absent before there was one (0). */
  cards?: number;
}

export interface Delivery {
  id: string;
  ok: boolean;
  reason?: string;
  at: number;
}

/**
 * What a held chunk withholds, as a version: raised when a change means chunks sent before may carry what they no longer
 * may (1: a Factory Card of a run kept off Kestrel Connect, in any conversation; 2: a followup checklist with a key in it). A queue written under a lower one has
 * every held conversation read again once (`HeldConversations`).
 */
export const HELD_REDACTION = 2;

/** What a head says of open cards, as a version (1: the other sessions a card is, or was, about). `HeldConversations` reads a conversation that has such a card once more when it was held under a lower one. */
export const HELD_CARDS = 1;

export interface QueueState {
  v: 1;
  /** The `HELD_REDACTION` the held chunks were sent under; absent in a queue from before it (0). */
  redaction?: number;
  /** Which desk and which id key the records below were made for: a change starts over. */
  scope: string | null;
  /** Sessions to read and send again. */
  dirty: string[];
  /** Sessions and projects whose records are to be deleted. */
  deleteSessions: string[];
  deleteProjects: string[];
  /** Single records to delete (an attachment no longer held). */
  deleteRecords: string[];
  held: Record<string, HeldSession>;
  indexHash: string | null;
  /** Per session, the hash of the head last sent (one record a session, in the change feed): sent again only when it differs. */
  heads: Record<string, string>;
  /** Waiting messages taken from the service: never delivered twice. */
  taken: string[];
  deliveries: Delivery[];
  /** The last context-window measurement the index carried per session, so a desk restart does not wipe it. */
  contexts: Record<string, ContextUsage>;
  /** What the held Code reviews and Tickets records last carried, by kind: sent again only when it differs. */
  listHashes: { reviews?: string; tickets?: string; 'pull-requests'?: string };
}

export const EMPTY_QUEUE: QueueState = { v: 1, redaction: HELD_REDACTION, scope: null, dirty: [], deleteSessions: [], deleteProjects: [], deleteRecords: [], held: {}, indexHash: null, heads: {}, taken: [], deliveries: [], contexts: {}, listHashes: {} };

const ROW_KINDS: readonly ContextRow['kind'][] = ['used', 'free', 'buffer', 'deferred'];
const count = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** A stored measurement, or null when the file holds something else. */
function asContext(raw: unknown): ContextUsage | null {
  const u = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<ContextUsage>;
  if (typeof u.model !== 'string' || !count(u.usedTokens) || !count(u.windowTokens) || !count(u.at) || !Array.isArray(u.rows)) return null;
  const rows = u.rows.filter((r): r is ContextRow => typeof r?.name === 'string' && count(r.tokens) && ROW_KINDS.includes(r.kind));
  return { model: u.model, usedTokens: u.usedTokens, windowTokens: u.windowTokens, rows, at: u.at };
}

export interface QueueStore {
  read(): Promise<QueueState>;
  write(state: QueueState): Promise<void>;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

function asQueue(raw: unknown): QueueState {
  const q = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<QueueState>;
  if (q.v !== 1) return EMPTY_QUEUE;
  const contexts: Record<string, ContextUsage> = {};
  for (const [id, c] of Object.entries(q.contexts ?? {})) {
    const usage = asContext(c);
    if (usage) contexts[id] = usage;
  }
  const held: Record<string, HeldSession> = {};
  for (const [id, h] of Object.entries(q.held ?? {})) {
    if (typeof h?.project === 'string') held[id] = { project: h.project, chunks: strings(h.chunks), files: strings(h.files), stamp: typeof h.stamp === 'number' ? h.stamp : 0, count: typeof h.count === 'number' ? h.count : 0, ...(h.openCards !== undefined ? { openCards: asOpenCards(h.openCards) ?? null } : {}), ...(typeof h.cards === 'number' ? { cards: h.cards } : {}), ...(h.settings === null ? { settings: null } : asSessionSettings(h.settings) ? { settings: asSessionSettings(h.settings) } : {}) };
  }
  return {
    v: 1,
    ...(typeof q.redaction === 'number' ? { redaction: q.redaction } : {}),
    scope: typeof q.scope === 'string' ? q.scope : null,
    dirty: strings(q.dirty),
    deleteSessions: strings(q.deleteSessions),
    deleteProjects: strings(q.deleteProjects),
    deleteRecords: strings(q.deleteRecords),
    held,
    indexHash: typeof q.indexHash === 'string' ? q.indexHash : null,
    heads: Object.fromEntries(Object.entries(q.heads ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string')),
    taken: strings(q.taken),
    deliveries: Array.isArray(q.deliveries) ? q.deliveries.filter((d): d is Delivery => typeof d?.id === 'string' && typeof d.ok === 'boolean' && typeof d.at === 'number') : [],
    contexts,
    listHashes: { ...(typeof q.listHashes?.reviews === 'string' ? { reviews: q.listHashes.reviews } : {}), ...(typeof q.listHashes?.tickets === 'string' ? { tickets: q.listHashes.tickets } : {}), ...(typeof q.listHashes?.['pull-requests'] === 'string' ? { 'pull-requests': q.listHashes['pull-requests'] } : {}) },
  };
}

export function fileQueueStore(path: string): QueueStore {
  return {
    async read() {
      if (!existsSync(path)) return EMPTY_QUEUE;
      try {
        return asQueue(JSON.parse(readFileSync(path, 'utf8')));
      } catch {
        return EMPTY_QUEUE;
      }
    },
    async write(state) {
      writeAtomically(path, Buffer.from(JSON.stringify(state), 'utf8'));
    },
  };
}

export function memoryQueueStore(initial: QueueState = EMPTY_QUEUE): QueueStore & { current(): QueueState } {
  let state = initial;
  return {
    read: async () => state,
    write: async (next) => void (state = next),
    current: () => state,
  };
}
