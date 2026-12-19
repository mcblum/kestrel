// A public link to an artifact (docs/designs/kestrel-artifacts.md, section 15). Pure.
//
// The link is a stamped field of the artifact's record, `link`: `[time, { id, key, until } | null]`, merged as every
// field is, so every computer knows it, can update it and can end it. In the held record (sealed under the account
// data key) `key` is the link key itself, base64url; on this computer it is kept wrapped under the artifacts key
// (artifacts/link-seal.ts), so the database never holds it in the clear. The link card the service keeps is sealed
// under the link key and says only what the public page draws: the file's last name, the current version and every
// kept version whose pieces are on the service, each with its content key and object ids.
import { artifactName, currentVersion, isRemoved, keptVersions, versionNumber, type ArtifactRecord } from './artifacts.ts';

/** The days a link may last when the user chooses an end; none is the default (never). */
export const LINK_DAYS = [1, 7, 30] as const;
export type LinkDays = (typeof LINK_DAYS)[number];
const DAY_MS = 24 * 60 * 60 * 1000;

/** The field's value: the link's id, its key (clear in the held record, wrapped here), and when it ends (ms) or null. */
export interface ArtifactLinkField {
  id: string;
  key: string;
  until: number | null;
}

/** A link id: 16 random bytes, base64url (22 characters). */
export const LINK_ID = /^[A-Za-z0-9_-]{22}$/;
/** A link key: 32 random bytes, base64url (43 characters). */
export const LINK_KEY = /^[A-Za-z0-9_-]{43}$/;

/** The record's `link` field as it stands, checked for shape; null when there is none, it was ended or it is malformed. */
export function linkField(r: ArtifactRecord): ArtifactLinkField | null {
  const value = r.fields.link?.[1] as Partial<ArtifactLinkField> | null | undefined;
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !LINK_ID.test(value.id) || typeof value.key !== 'string' || !value.key) return null;
  const until = typeof value.until === 'number' && Number.isFinite(value.until) ? value.until : null;
  return { id: value.id, key: value.key, until };
}

/** Whether a link has passed its end. */
export const linkExpired = (link: Pick<ArtifactLinkField, 'until'>, now: number): boolean => link.until !== null && link.until <= now;

/**
 * The link the service should answer for now, or null: one made, not ended, not past its end, on an artifact that is not
 * removed. Removing takes the link down and keeps the field, so a restore brings the same address back.
 */
export function liveLink(r: ArtifactRecord, now: number): ArtifactLinkField | null {
  const link = linkField(r);
  return link && !isRemoved(r) && !linkExpired(link, now) ? link : null;
}

/** Whether an artifact is shared now: what `artifact_list` says (`shared: true`), so an agent knows a save there is public. */
export const isShared = (r: ArtifactRecord, now: number): boolean => liveLink(r, now) !== null;

/** When a link made now for `days` ends, or null for a link that never ends. */
export function linkUntil(days: number | null | undefined, now: number): number | null {
  if (days === null || days === undefined || days === 0) return null;
  if (!(LINK_DAYS as readonly number[]).includes(days)) throw new Error(LINK_WORDS.badDays);
  return now + days * DAY_MS;
}

/** The public address: the service's public host, the id in the path, the key after `#`, which a browser never sends. */
export const linkAddress = (origin: string, id: string, key: string): string => `${origin.replace(/\/+$/, '')}/a/${id}#${key}`;

/** One version as the link card lists it. */
export interface LinkCardVersion {
  n: number;
  id: string;
  artifact: string;
  at: number;
  size: number;
  mediaType: string;
  sha256: string;
  chunks: number;
  /** The version's content key, base64. Only inside the sealed card. */
  key: string;
  objects: string[];
}

/** The link card's body, before it is sealed under the link key (section 15). */
export interface LinkCard {
  v: 1;
  name: string;
  current: string | null;
  versions: LinkCardVersion[];
}

/** What a version needs to be on the card: its content key and its pieces on the service, in order. */
export interface LinkPieces {
  key: string;
  objects: readonly string[];
}

/**
 * The card for an artifact: the last part of its name (no folders, no scope, no description, nobody who made it), the
 * current version, and every kept version whose pieces are all on the service (`pieces` says which), current first and
 * then newest first. Built in one order, so the same artifact makes the same card on every computer.
 */
export function linkCardOf(r: ArtifactRecord, pieces: (versionId: string) => LinkPieces | null): LinkCard {
  const name = artifactName(r).split('/').pop() ?? '';
  const current = currentVersion(r);
  const versions: LinkCardVersion[] = [];
  for (const v of keptVersions(r).reverse()) {
    const placed = pieces(v.id);
    if (!placed || placed.objects.length !== v.chunks) continue;
    versions.push({ n: versionNumber(r, v.id), id: v.id, artifact: r.id, at: v.at, size: v.size, mediaType: v.mediaType, sha256: v.sha256, chunks: v.chunks, key: placed.key, objects: [...placed.objects] });
  }
  versions.sort((a, b) => (a.id === current?.id ? -1 : b.id === current?.id ? 1 : b.at - a.at));
  const shown = current && versions.some((v) => v.id === current.id) ? current.id : (versions[0]?.id ?? null);
  return { v: 1, name, current: shown, versions };
}

/** The card's body as the bytes sealed and tagged: one fixed order of keys. */
export const linkCardText = (card: LinkCard): string =>
  JSON.stringify({
    v: card.v,
    name: card.name,
    current: card.current,
    versions: card.versions.map((v) => ({ n: v.n, id: v.id, artifact: v.artifact, at: v.at, size: v.size, mediaType: v.mediaType, sha256: v.sha256, chunks: v.chunks, key: v.key, objects: v.objects })),
  });

/** A card opened, checked for shape (the public page and the tests read it); null when it is not one. */
export function asLinkCard(raw: unknown): LinkCard | null {
  const c = raw as Partial<LinkCard> | null;
  if (!c || typeof c !== 'object' || c.v !== 1 || typeof c.name !== 'string' || !Array.isArray(c.versions)) return null;
  const versions = c.versions.filter((v): v is LinkCardVersion => !!v && typeof v.id === 'string' && typeof v.n === 'number' && typeof v.key === 'string' && Array.isArray(v.objects) && v.objects.length === v.chunks);
  return { v: 1, name: c.name, current: typeof c.current === 'string' ? c.current : null, versions };
}

/** What the tab is told of an artifact's link: the address to copy and when it ends; or why it cannot be shared. */
export interface ArtifactShareView {
  /**
   * The live link, or null when there is none. Its address is null while the service has public links off (no page
   * origin): the link can still be ended, but there is nothing to open or copy.
   */
  link: { address: string | null; until: number | null } | null;
  /** Why this artifact cannot be shared from here, in the words its row uses; null when it can. */
  blocked: string | null;
}

export const isShareView = (raw: unknown): raw is ArtifactShareView => !!raw && typeof raw === 'object' && 'link' in raw && 'blocked' in raw;

export const LINK_WORDS = {
  noAccount: 'Sign in to share this file.',
  removed: (name: string) => `“${name}” is removed. Restore it before sharing it.`,
  keptOff: (place: string) => `Only here · ${place}`,
  offline: 'Kestrel Connect cannot be reached now, so the link was not changed. Try again when it can.',
  nothingHeld: (name: string) => `No version of “${name}” is on Kestrel Connect yet. Try again once it has synced.`,
  badDays: 'A link lasts 1, 7 or 30 days, or never ends.',
  notShared: (name: string) => `“${name}” has no public link.`,
  linksOff: 'Public links are not available on this Kestrel Connect yet.',
} as const;

/**
 * Where the service's public pages are, from its `GET /config`: `held.links.publicOrigin`. Null, or no `held.links` at
 * all, means public links are off there: no link is offered, and no other origin (the service's own included) is used.
 */
export const linkPageOrigin = (config: { links?: { publicOrigin: string | null } }): string | null => config.links?.publicOrigin ?? null;
