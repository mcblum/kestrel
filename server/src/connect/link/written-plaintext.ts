// What this computer last wrote to each held record, as a digest of its plaintext (kestrel-connect.md, "Reading and writing only
// what changed"). A sealed body differs every time it is sealed (a fresh nonce), so a write cannot be compared by its
// ciphertext: it is compared here, before it is sealed, and one that would put back exactly what is there is skipped.
//
// One per connection to the service, for the life of the account on it. A record this computer deletes, or that the
// change feed says another device wrote or deleted, is forgotten, so the next write of it always goes.
import { createHash } from 'node:crypto';

/** At most this many records are remembered; past it the oldest go (a forgotten record is simply written again). */
export const WRITTEN_KEPT_MAX = 5_000;

/** Where a record goes, as `putRecord` takes it: a change to any of these is a change to the record. */
export interface RecordPlace {
  generation: number;
  session: string | null;
  project: string | null;
  list?: string | null;
}

/** The digest of what a write would put: its place and its plaintext. */
export const plaintextDigest = (place: RecordPlace, value: unknown): string =>
  createHash('sha256').update(JSON.stringify([place.generation, place.session, place.project, place.list ?? null, value])).digest('base64url');

export class WrittenPlaintext {
  private readonly byId = new Map<string, string>();
  /** Bumped by every `drop` and `clear`: a write answered after one may predate what it forgot, so is not noted. */
  private changes = 0;

  /** Taken before a write is sent; `wrote` with it notes the write only if nothing was forgotten meanwhile. */
  mark(): number {
    return this.changes;
  }

  /** Whether `digest` is what this computer last wrote to `id` (and nobody has changed it since, as far as it knows). */
  same(id: string, digest: string): boolean {
    return this.byId.get(id) === digest;
  }

  /** Whether what `id` holds is what this computer last wrote there, as far as it knows. */
  holds(id: string): boolean {
    return this.byId.has(id);
  }

  /** A write of `id` sent at `mark` was answered: remember what it put, unless something was forgotten since. */
  wrote(id: string, digest: string, mark: number): void {
    if (mark !== this.changes) return;
    this.byId.delete(id);
    this.byId.set(id, digest);
    while (this.byId.size > WRITTEN_KEPT_MAX) this.byId.delete(this.byId.keys().next().value!);
  }

  /** The record may no longer hold what was written (deleted, written elsewhere, or a write of it failed). */
  drop(id: string): void {
    this.changes++;
    this.byId.delete(id);
  }

  /** Records were deleted by session or project, or the account changed: nothing is known to be there. */
  clear(): void {
    this.changes++;
    this.byId.clear();
  }

  /**
   * A `changed` notice: a record another device wrote or deleted (or any deleted) is forgotten. `complete` false (a gap
   * in the chain, `read: ['held']` after a bulk delete, an entry it could not read, a service from before entries):
   * what changed is not all said, so everything is forgotten.
   */
  noticed(raw: Record<string, unknown>, me: string | null, complete: boolean): void {
    if (!complete || !Array.isArray(raw.held)) return this.clear();
    for (const entry of raw.held) {
      const e = typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : {};
      if (typeof e.id === 'string' && (e.deleted !== false || e.writer !== me)) this.drop(e.id);
    }
  }

  /** How many are remembered (tests). */
  size(): number {
    return this.byId.size;
  }
}
