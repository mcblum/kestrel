// The parts of a long selection, held until the request that names them (shared/import-parts.ts). In
// memory only and bounded: a few selections at a time, each for a few minutes and at most
// `PART_ITEMS_MAX` of each list; a window that closed half-way leaves nothing behind for long.
import { randomUUID } from 'node:crypto';
import type { ClaudeProjectChoice } from '@kestrel/agent-contract/shared/claude-ai-export';
import { PART_ITEMS_MAX } from '../shared/import-parts.ts';
import type { SessionRef } from '../shared/import-runs.ts';
import { Refused } from '@kestrel/agent-contract/refused';

/** A selection's parts, joined. */
export interface HeldParts {
  sessions: SessionRef[];
  chats: string[];
  projects: ClaudeProjectChoice[];
  sessionIds: string[];
}

/** How many selections are held at once; a new one beyond that drops the oldest. */
export const PARTS_HELD = 4;
/** How long a selection's parts are held after its last part came. */
export const PARTS_TTL_MS = 10 * 60_000;

const EMPTY: HeldParts = { sessions: [], chats: [], projects: [], sessionIds: [] };

export const LOST_PARTS = 'Kestrel lost the first part of this selection (it may have restarted, or it waited too long). Try again.';

export class SelectionParts {
  private readonly held = new Map<string, { parts: HeldParts; at: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  private sweep(): void {
    const at = this.now();
    for (const [id, h] of this.held) if (at - h.at > PARTS_TTL_MS) this.held.delete(id);
  }

  /** Adds a part to the selection `id` (a new one when absent): the id the next request names. */
  add(id: string | undefined, part: HeldParts): string {
    this.sweep();
    const before = id === undefined ? EMPTY : this.held.get(id)?.parts;
    if (!before) throw new Refused(LOST_PARTS);
    const joined: HeldParts = {
      sessions: [...before.sessions, ...part.sessions],
      chats: [...before.chats, ...part.chats],
      projects: [...before.projects, ...part.projects],
      sessionIds: [...before.sessionIds, ...part.sessionIds],
    };
    if (Object.values(joined).some((list: unknown[]) => list.length > PART_ITEMS_MAX)) throw new Refused(`At most ${PART_ITEMS_MAX} can be chosen at once. Choose fewer and try again.`);
    const key = id ?? randomUUID();
    this.held.delete(key);
    this.held.set(key, { parts: joined, at: this.now() });
    while (this.held.size > PARTS_HELD) this.held.delete(this.held.keys().next().value!);
    return key;
  }

  /** The parts held under `id`, given up (a request uses them once); nothing when no id is named. */
  take(id: string | undefined): HeldParts {
    if (id === undefined) return EMPTY;
    this.sweep();
    const h = this.held.get(id);
    if (!h) throw new Refused(LOST_PARTS);
    this.held.delete(id);
    return h.parts;
  }

  /** How many selections are held: for tests. */
  size(): number {
    return this.held.size;
  }
}
