// Kestrel Artifacts across computers (docs/designs/kestrel-artifacts.md, sections 5 and 6; the exact shape is in
// docs/designs/kestrel-connect.md, "Artifacts held on Kestrel Connect", because the phone reads it too). Pure.
//
// One sealed held record per artifact: the artifact's record (shared/artifacts.ts) and, for every version whose pieces
// are on Kestrel Connect, its manifest: the content key and the object ids of its sealed pieces, in order, with their
// sizes. The pieces themselves are plain objects of the service, uploaded exactly as they are sealed on disk; they are
// never re-sealed, so a rotation of the account key re-seals only this record. Every id the service sees is a tag
// (HMAC under the account's id key) of a label naming only random ids: never a name, a scope or a hash of the content.
import { asArtifactRecord, artifactSize, keptVersions, type ArtifactRecord, type ArtifactScope } from '@kestrel/agent-contract/shared/artifacts';

/** What artifacts may hold on Kestrel Connect for one account (section 3, decision 5): of the account's 2 GiB. */
export const ARTIFACTS_HELD_MAX_BYTES = 1024 * 1024 * 1024;
/** Versions smaller than this are fetched in the background, so they open at once (section 6). */
export const ARTIFACT_PREFETCH_BYTES = 1024 * 1024;
/** A sealed piece is its plain bytes and the 16-byte tag. */
export const ARTIFACT_TAG_BYTES = 16;

/** The labels tagged into the service's ids, each worded once (the phone derives the same). */
export const ARTIFACT_LABELS = {
  /** The change-feed list every artifact record is in. */
  list: 'artifacts',
  /** One artifact's record. */
  record: (artifactId: string) => `artifact|${artifactId}`,
  /**
   * One sealed piece of one version, numbered from 0, as the computer that uploads it names it: each computer's pieces
   * have ids of their own, so one never deletes a piece another computer's record points to.
   */
  object: (artifactId: string, versionId: string, device: string, index: number) => `artifact-object|${artifactId}|${versionId}|${device}|${index}`,
} as const;

/** One version's manifest: the key that opens its pieces and where they are. */
export interface VersionManifest {
  /** The version's content key, 32 bytes, base64. Only ever inside the sealed record. */
  key: string;
  /** Its sealed pieces in order: the object's id and its size in bytes (the piece's plain size plus the tag). */
  objects: { id: string; bytes: number }[];
}

/** The body of an artifact's held record, before sealing. */
export interface HeldArtifact {
  v: 1;
  /** The record, with only the versions whose pieces are all on Kestrel Connect, and the dropped ones. */
  record: ArtifactRecord;
  /** By version id: one for every version in `record.versions` that is not dropped. */
  manifests: Record<string, VersionManifest>;
}

const isManifest = (raw: unknown, chunks: number): raw is VersionManifest => {
  if (!raw || typeof raw !== 'object') return false;
  const m = raw as Partial<VersionManifest>;
  return typeof m.key === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(m.key) && Array.isArray(m.objects) && m.objects.length === chunks
    && m.objects.every((o) => !!o && typeof o.id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(o.id) && typeof o.bytes === 'number' && o.bytes >= ARTIFACT_TAG_BYTES);
};

/** A held record's body opened, checked for shape: a version without a whole manifest is left out. Null when it is not one. */
export function asHeldArtifact(raw: unknown): HeldArtifact | null {
  if (!raw || typeof raw !== 'object' || (raw as { v?: unknown }).v !== 1) return null;
  const record = asArtifactRecord((raw as { record?: unknown }).record);
  const given = (raw as { manifests?: unknown }).manifests;
  if (!record || !given || typeof given !== 'object') return null;
  const manifests: Record<string, VersionManifest> = {};
  const dropped = new Set(record.dropped);
  const versions = record.versions.filter((v) => {
    // A dropped version travels without its manifest, so "version 3" means the same everywhere.
    if (dropped.has(v.id)) return true;
    const m = (given as Record<string, unknown>)[v.id];
    if (!isManifest(m, v.chunks)) return false;
    manifests[v.id] = { key: m.key, objects: m.objects.map((o) => ({ id: o.id, bytes: o.bytes })) };
    return true;
  });
  return { v: 1, record: { ...record, versions }, manifests };
}

/** The sealed size of each piece of a version of `size` bytes cut into `chunkBytes` pieces. */
export function pieceSizes(size: number, chunks: number, chunkBytes: number): number[] {
  return Array.from({ length: chunks }, (_, n) => Math.max(0, Math.min(chunkBytes, size - n * chunkBytes)) + ARTIFACT_TAG_BYTES);
}

/** How much the kept versions of these records hold on Kestrel Connect, by their manifests. */
export function heldBytes(entries: readonly { record: ArtifactRecord; objects: Readonly<Record<string, readonly { bytes: number }[]>> }[]): number {
  let sum = 0;
  for (const { record, objects } of entries) {
    for (const v of keptVersions(record)) for (const o of objects[v.id] ?? []) sum += o.bytes;
  }
  return sum;
}

/** Settings → Storage's artifacts lines (artifacts/store.ts `ArtifactsStorage`). */
export const ARTIFACTS_STORAGE_PATH = '/api/artifacts/storage';

export interface ArtifactsStorageView {
  here: { bytes: number; versions: number };
  held: { bytes: number; limit: number } | null;
  notSynced: { count: number; reason: string | null };
  keptOff: number;
  read: boolean;
}

export function asArtifactsStorage(raw: unknown): ArtifactsStorageView | null {
  const r = raw as Partial<ArtifactsStorageView> | null;
  if (!r || typeof r !== 'object' || !r.here || typeof r.here.bytes !== 'number' || !r.notSynced || typeof r.keptOff !== 'number') return null;
  return { here: r.here, held: r.held && typeof r.held.bytes === 'number' ? r.held : null, notSynced: r.notSynced, keptOff: r.keptOff, read: r.read !== false };
}

/** One row of Storage's Artifacts section (design/storage): what it is, a detail, and its size. */
export interface ArtifactsStorageRow { label: string; detail: string; size: string }

/**
 * Storage's Artifacts section as rows and the notes after them, from the same figures `artifactsStorageLines` words:
 * local copies, Kestrel Connect when it holds any, then what is not synced or kept off.
 */
export function artifactsStorageRows(s: ArtifactsStorageView): { rows: ArtifactsStorageRow[]; notes: string[] } {
  const rows: ArtifactsStorageRow[] = [{ label: 'Local copies', detail: s.here.versions === 1 ? '1 version' : `${s.here.versions} versions`, size: artifactSize(s.here.bytes) }];
  if (s.held) rows.push(s.read
    ? { label: 'Kestrel Connect', detail: `${artifactSize(s.held.limit)} limit`, size: artifactSize(s.held.bytes) }
    : { label: 'Kestrel Connect', detail: ARTIFACT_SYNC_WORDS.notRead, size: '' });
  return { rows, notes: artifactsStorageLines(s).slice(rows.length) };
}

/** The lines Storage says about artifacts, from what this computer knows. */
export function artifactsStorageLines(s: ArtifactsStorageView): string[] {
  const versions = s.here.versions === 1 ? '1 version' : `${s.here.versions} versions`;
  const lines = [`On this computer: ${artifactSize(s.here.bytes)} (${versions}).`];
  if (s.held) lines.push(s.read ? `On Kestrel Connect: ${artifactSize(s.held.bytes)} of ${artifactSize(s.held.limit)}.` : `On Kestrel Connect: ${ARTIFACT_SYNC_WORDS.notRead}`);
  if (s.notSynced.count) lines.push(`${s.notSynced.count === 1 ? '1 artifact is' : `${s.notSynced.count} artifacts are`} not synced${s.notSynced.reason ? `: ${s.notSynced.reason}` : ''}. ${s.notSynced.count === 1 ? 'It is' : 'They are'} kept here and sent when there is room.`);
  if (s.keptOff) lines.push(`${s.keptOff === 1 ? '1 artifact stays' : `${s.keptOff} artifacts stay`} only on this computer, kept off Kestrel Connect, and cannot be fetched again if this computer's files are lost.`);
  return lines;
}

// ---- where one artifact stands with Kestrel Connect, on this computer ---------------------------------------------

/** Kept through the facade beside the record (never a key): what is owed, what is up, and what is still to delete. */
export interface ArtifactSyncState {
  /** A change here not yet on Kestrel Connect. */
  pending: boolean;
  /** The held record's version as last read or written, or null when it is not on Kestrel Connect. */
  remote: number | null;
  /** Why a version is not on Kestrel Connect (full, the budget), or null. */
  reason: string | null;
  /** By version id: its pieces on Kestrel Connect, in order (from its manifest, or uploaded from here). */
  objects: Record<string, { id: string; bytes: number }[]>;
  /** By version id: how many of its pieces are uploaded so far, so an upload goes on where it stopped. */
  sent: Record<string, number>;
  /** Objects of dropped versions still to delete from Kestrel Connect. */
  orphans: string[];
  /**
   * The public link this computer last wrote to (or found on) the service, by its id with the card's revision; absent or
   * null when none. Kept so a link ended or replaced is taken down even after its field is gone (section 15).
   */
  link?: { id: string; revision: string } | null;
  /** Why the service did not take the link's card, or absent. */
  linkReason?: string | null;
}

/** A stored sync state read back; anything else, or none, is a fresh one that is owed. */
export function asHeldArtifactState(json: string | null): ArtifactSyncState {
  const fresh: ArtifactSyncState = { pending: true, remote: null, reason: null, objects: {}, sent: {}, orphans: [] };
  if (!json) return fresh;
  try {
    const raw = JSON.parse(json) as Partial<ArtifactSyncState>;
    const objects: ArtifactSyncState['objects'] = {};
    for (const [v, list] of Object.entries(raw.objects ?? {})) {
      if (Array.isArray(list)) objects[v] = list.filter((o) => o && typeof o.id === 'string' && typeof o.bytes === 'number').map((o) => ({ id: o.id, bytes: o.bytes }));
    }
    const sent: ArtifactSyncState['sent'] = {};
    for (const [v, n] of Object.entries(raw.sent ?? {})) if (typeof n === 'number') sent[v] = n;
    return {
      pending: raw.pending !== false,
      remote: typeof raw.remote === 'number' ? raw.remote : null,
      reason: typeof raw.reason === 'string' ? raw.reason : null,
      objects,
      sent,
      orphans: Array.isArray(raw.orphans) ? raw.orphans.filter((o): o is string => typeof o === 'string') : [],
      ...(raw.link && typeof raw.link.id === 'string' && typeof raw.link.revision === 'string' ? { link: { id: raw.link.id, revision: raw.link.revision } } : {}),
      ...(typeof raw.linkReason === 'string' ? { linkReason: raw.linkReason } : {}),
    };
  } catch {
    return fresh;
  }
}

// ---- where an artifact is, in words ---------------------------------------------------------------------------------

/** Why an artifact stays on this computer, by its scope (section 6, "Kept off"). */
export function keptOffWords(scope: ArtifactScope): string {
  if (scope.kind === 'project') return 'Project kept off Kestrel Connect';
  if (scope.kind === 'factory') return 'Factory kept off Kestrel Connect';
  return 'Sessions with no project are kept off Kestrel Connect';
}

export const ARTIFACT_SYNC_WORDS = {
  /** The service refused for room. */
  full: 'Kestrel Connect is full',
  /** Artifacts already hold their share. */
  budget: `Artifacts hold ${artifactSize(ARTIFACTS_HELD_MAX_BYTES)} on Kestrel Connect, the most they may`,
  notRead: "This computer has not read the account's artifacts yet.",
  /** A service from before held objects. */
  noObjects: 'Kestrel Connect does not keep files yet',
  /** A version asked for that is not here, and cannot be fetched now. */
  notHere: (name: string, version: number, why: string) => `Version ${version} of “${name}” is not on this computer yet, and ${why}`,
  offline: 'Kestrel Connect cannot be reached now. Try again when it can.',
  noAccount: 'this computer is not signed in to Kestrel Connect.',
  notHeld: 'it is not on Kestrel Connect: the computer that saved it has not sent it yet.',
} as const;

/** Where one artifact stands on this computer, as the sync knows it. */
export interface ArtifactPlace {
  /** No account: everything is local and nothing is unusual. */
  account: boolean;
  /** Why it stays here (kept off), or null. */
  keptOff: string | null;
  /** Why a version of it is not on Kestrel Connect (full, the budget), or null. */
  notSynced: string | null;
  /** Whether the bytes of its current version are on this computer. */
  currentHere: boolean;
}

/**
 * The one quiet line a row says when something is unusual (section 10), or null: what is kept off first, then what is
 * not synced, then a current version that downloads when opened. Nothing says sealed, key or encrypted.
 */
export function artifactPlaceLine(place: ArtifactPlace): string | null {
  if (place.keptOff) return `Only here · ${place.keptOff}`;
  if (!place.account) return null;
  if (place.notSynced) return `Not synced · ${place.notSynced}`;
  if (!place.currentHere) return 'Not on this computer · Downloads when opened';
  return null;
}
