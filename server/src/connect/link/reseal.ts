// Sealing every held record again under the current account key, after a device was removed (docs/designs/
// account-history-sync.md, section 4). Every connected computer does it, any of them can stop part-way, and people go
// on working meanwhile, so:
//
// - A record is written only over the version that was read. One written, deleted or re-sealed by another computer
//   since is left: it is under the current key already, or the next listing has it as it is now.
// - That holds only where a version is never used twice. A service that starts a deleted record's versions again cannot
//   tell a new record from the one read, so there nothing is written: every record stays readable under the key it has,
//   the old keys stay, and it is tried again later. The service says which it is in its config, asked before each
//   batch.
// - The service lists what is still under an older key, so nothing is remembered: after a restart or a lost link, the
//   next pass goes on where the last one stopped, and a write whose answer was lost is simply not listed any more.
// - It goes in batches (one by one on a service from before the batch write), resting between them.
// - A record the service refuses holds up no other. Each is tried at most `TRIES_MAX` times in a pass. Once all of a
//   listing was tried, the next begins behind it, and the pass ends when nothing is behind; the caller tries again later.
//   A service from before `next` lists from the front only: there the pass ends with the first listing that was all tried.
// - A record is given up only when this computer has the very key it names and that key does not open it: then nobody
//   can read it, and it is written over with an empty one, again only over the version read. One whose body did not
//   come, or whose key is not here, is left as it is.
import { withSaidAt } from '@kestrel/agent-contract/sidebar';
import { openSealed, sealRecord, sealWith } from '../account-key.ts';
import { HELD_WRITE_BATCH, type HeldApi, type HeldRecord, type HeldWrite } from './held-api.ts';

/** How long a pass rests between two batches, so ordinary syncing gets its turn. */
export const RESEAL_REST_MS = 250;
/** How long when most of the last batch was already written by another computer: that one is ahead, doing the same. */
export const RESEAL_YIELD_MS = 1_000;
/** A record that changed under the pass is read and tried again at most this often. */
const TRIES_MAX = 3;
/** A listing this large was cut short by its size, not because there was no more. */
const LARGE_LISTING_CHARS = 16 * 1024 * 1024;

export interface ResealKey {
  generation: number;
  adk: Buffer;
}

export interface ResealDeps {
  api: HeldApi;
  /** The key to seal under, asked again for each batch; null: stop (the key was closed, the account left). */
  key(): ResealKey | null;
  keyFor(generation: number): Buffer;
  /** Asked before each batch: false stops the pass where it stands. */
  goOn(): boolean;
  rest(ms: number): Promise<void>;
  /** Whether the service says, now, that it never uses a record's version twice. Asked before each batch. */
  versionsNeverReused(): Promise<boolean>;
}

export interface ResealOutcome {
  /** How many records this pass sealed again. */
  resealed: number;
  /** `none`: nothing is left under an older key. `some`: something is, to be tried again later. `stopped`: it was told to stop. */
  left: 'none' | 'some' | 'stopped';
  /** Something is left because the service may use a version twice, so nothing can be written over safely. */
  unsafe?: true;
}

/** Its words as they were, but for what was seen: that also keeps the number of the write that said it (`withSaidAt`). */
function sameWords(plain: Buffer, seq: number | undefined): Buffer {
  if (seq === undefined || !plain.includes('"kind":"seen')) return plain;
  try {
    const noted = withSaidAt(JSON.parse(plain.toString('utf8')), seq);
    return noted ? Buffer.from(JSON.stringify(noted), 'utf8') : plain;
  } catch {
    return plain;
  }
}

/** The record sealed again as it was, in its list, over the version read; null when it is to be left as it is. */
export function resealedWrite(record: HeldRecord, key: ResealKey, keyFor: (generation: number) => Buffer): HeldWrite | null {
  const { id, generation, session, project, list, version, body } = record;
  if (!body || version === undefined) return null;
  const place = { id, generation: key.generation, session, project, ifVersion: version };
  let old: Buffer;
  try {
    old = keyFor(generation);
  } catch {
    return null; // The key it is under is not here (yet).
  }
  let plain: Buffer;
  try {
    plain = openSealed(old, body, 'record', id, generation);
  } catch {
    // Its own key does not open it: nobody can read it. Left out of its list, every reader takes it as deleted.
    return { ...place, body: sealRecord(key.adk, 'record', id, key.generation, { v: 1, kind: 'unreadable' }) };
  }
  // A write that leaves its list out takes the record out of it, which every other computer reads as a deletion.
  return { ...place, ...(list ? { list } : {}), body: sealWith(key.adk, 'record', id, key.generation, sameWords(plain, record.seq)) };
}

/** One pass over everything under an older key. Throws when the service cannot be used; what was done stands. */
export async function resealAll(deps: ResealDeps): Promise<ResealOutcome> {
  const tried = new Map<string, { version: number | undefined; times: number }>();
  let resealed = 0;
  let under: number | null = null;
  // Where the listing begins: behind what was all tried and is still there.
  let after: string | null = null;
  for (;;) {
    if (!deps.goOn()) return { resealed, left: 'stopped' };
    const before = deps.key();
    if (!before) return { resealed, left: 'stopped' };
    const safe = await deps.versionsNeverReused();
    // Where nothing may be written, one record is enough to know that something is left.
    const { records, next: behind } = await deps.api.recordsBelow(before.generation, safe ? HELD_WRITE_BATCH : 1, safe ? after : null);
    if (records.length === 0) return { resealed, left: safe && after !== null ? 'some' : 'none' };
    if (!safe) return { resealed, left: 'some', unsafe: true };
    // The key may have been closed, or changed again, while the list was on its way.
    const key = deps.key();
    if (!key) return { resealed, left: 'stopped' };
    // Under a newer key than the last batch: what was refused then is worth trying again, from the front.
    if (key.generation !== under) {
      tried.clear();
      under = key.generation;
      if (after !== null) {
        after = null;
        continue;
      }
    }
    const more = behind !== null || records.length >= HELD_WRITE_BATCH || records.reduce((sum, r) => sum + (r.body?.length ?? 0), 0) > LARGE_LISTING_CHARS;
    const next = records.filter(({ id, version }) => {
      const last = tried.get(id);
      return !last || (last.version !== version && last.times < TRIES_MAX);
    });
    if (next.length === 0) {
      if (behind === null || behind === after) return { resealed, left: 'some' };
      after = behind;
      await deps.rest(RESEAL_REST_MS);
      continue;
    }
    for (const { id, version } of next) tried.set(id, { version, times: (tried.get(id)?.times ?? 0) + 1 });
    const writes = next.flatMap((record) => resealedWrite(record, key, deps.keyFor) ?? []);
    const results = writes.length > 0 ? await deps.api.resealRecords(writes) : [];
    const refused = results.flatMap((r) => (r.error ? [r.error] : []));
    // The key changed since it was read: nothing more goes under this one.
    if (refused.some((e) => e.code === 'key-changed') && deps.key()?.generation === key.generation) return { resealed, left: 'some' };
    resealed += results.length - refused.length;
    const overtaken = refused.filter((e) => e.code === 'record-changed').length;
    const said = refused.find((e) => e.code !== 'record-changed' && e.code !== 'key-changed');
    if (said) console.error(`[kestrel] Kestrel Connect refused a held record under the new account key; it is tried again later: ${said.message}`);
    if (more) await deps.rest(overtaken * 2 > writes.length ? RESEAL_YIELD_MS : RESEAL_REST_MS);
  }
}
