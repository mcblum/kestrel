// What a phone reads of Kestrel Artifacts (docs/designs/kestrel-artifacts.md, sections 6 and 11; step 5): the `artifacts`
// part of what `state.read` answers and a `state` push carries. One function makes it (`phoneArtifactsOf`), bounded: per
// artifact its name, kind, size, version, who made it and when, and where it belongs in words, with the ids a phone needs
// to open the version in use straight from Kestrel Connect (the record's id is `tag("artifact|<id>")`; the pieces' ids
// are in the manifest inside that record, kestrel-connect.md, "Artifacts held on Kestrel Connect"). Never bytes, a key,
// a description's words beyond its line, or anything of an artifact kept off Kestrel Connect, removed, or of a factory
// while Factories is off. A row in which any text has a key shape is withheld whole. Read only in version 1: a phone has
// no operation that saves, renames or removes one; it answers a held artifact's card as it answers every card. Pure.
import { ATTACHMENT_MAX_FILE_BYTES } from '@kestrel/agent-contract/shared/attachments';
import {
  artifactDescription,
  artifactKind,
  artifactName,
  awaitingVersion,
  currentVersion,
  isHeld,
  isRemoved,
  keptVersions,
  makerLine,
  versionNumber,
  type ArtifactKind,
  type ArtifactRecord,
} from '@kestrel/agent-contract/shared/artifacts';
import { keyShapeIn } from '@kestrel/agent-contract/shared/setup-record';
import { isShared } from '@kestrel/agent-contract/shared/artifact-links';

/** At most this many artifacts go to a phone: the most recently changed first. */
export const PHONE_ARTIFACTS_MAX = 200;

/** How a phone draws a version it opens, the kinds `file.read` opens today; null: it opens on a computer. */
export type PhoneArtifactView = 'markdown' | 'pdf' | 'image' | 'text';

export interface PhoneArtifact {
  /** The artifact's id: its held record is `tag("artifact|<id>")`. */
  id: string;
  name: string;
  kind: ArtifactKind;
  mediaType: string;
  /** The version in use. */
  versionId: string;
  /** "Version 3": its place in time among every version ever made. */
  version: number;
  /** How many versions are kept. */
  versions: number;
  size: number;
  /** Who made the version in use, in one line ("You", "Release notes (Claude)"). */
  by: string;
  /** When the version in use was made, epoch milliseconds. */
  at: number;
  /** Where it belongs, in words ("Kestrel", "Release engineering", "Account"). */
  scope: string;
  /** The one-line description, when there is one. */
  description?: string;
  /** How the phone draws it, or null when it opens on a computer only (a kind it does not draw, or larger than one attachment). */
  opens: PhoneArtifactView | null;
  /** The version in use is on Kestrel Connect, so the phone can open it with no computer awake. False: not sent yet. */
  onConnect: boolean;
  /** A held artifact's version waiting for the user's approval, by number (the row's one amber line). */
  awaiting?: number;
  /** It has a live public link (kestrel-artifacts.md, section 15). Only that: never the address, its id or its key. */
  shared?: true;
}

/** What the desk knows of one artifact besides its record. */
export interface PhoneArtifactFacts {
  record: ArtifactRecord;
  /** Where it belongs, in words. */
  scope: string;
  /** Kept off Kestrel Connect here: never shown to a phone. */
  keptOff: boolean;
  /** Whether a version's pieces are all on Kestrel Connect (the record there carries its manifest). */
  onConnect: (versionId: string) => boolean;
  /** Named by a workflow of its factory now (shared/artifacts.ts `isHeld`). */
  namedNow?: boolean;
}

/** How a phone draws a kind, the kinds it opens today (connect/card-files.ts); SVG and HTML can carry script. */
export function phoneArtifactView(kind: ArtifactKind, size: number): PhoneArtifactView | null {
  if (size > ATTACHMENT_MAX_FILE_BYTES) return null;
  if (kind === 'markdown' || kind === 'pdf' || kind === 'image') return kind;
  if (kind === 'text' || kind === 'code') return 'text';
  return null;
}

const hasKey = (...texts: (string | null | undefined)[]): boolean => texts.some((t) => !!t && keyShapeIn(t) !== null);

/** The artifacts a phone lists, bounded. `factoriesOn`: whether a factory's artifacts are shown at all. */
export function phoneArtifactsOf(entries: readonly PhoneArtifactFacts[], factoriesOn: boolean, now: number = Date.now()): PhoneArtifact[] {
  const rows: { row: PhoneArtifact; changed: number }[] = [];
  for (const { record, scope, keptOff, onConnect, namedNow } of entries) {
    if (keptOff || isRemoved(record) || (record.scope.kind === 'factory' && !factoriesOn)) continue;
    const current = currentVersion(record);
    if (!current) continue;
    const name = artifactName(record);
    const description = artifactDescription(record);
    const by = makerLine(current.by);
    // A row with a key shape anywhere in its words is withheld whole, as a scope's are (`phoneScopesOf`).
    if (hasKey(name, description, scope, by, record.id, current.id)) continue;
    const kind = artifactKind(name, current.mediaType);
    const awaiting = isHeld(record, namedNow) ? awaitingVersion(record) : null;
    const changed = Math.max(record.createdAt, ...record.versions.map((v) => v.at), ...Object.values(record.fields).map((f) => f[0]));
    rows.push({ changed, row: {
      id: record.id, name, kind, mediaType: current.mediaType, versionId: current.id, version: versionNumber(record, current.id), versions: keptVersions(record).length,
      size: current.size, by, at: current.at, scope,
      ...(description ? { description } : {}),
      opens: phoneArtifactView(kind, current.size),
      onConnect: onConnect(current.id),
      ...(awaiting ? { awaiting: versionNumber(record, awaiting.id) } : {}),
      ...(isShared(record, now) ? { shared: true as const } : {}),
    } });
  }
  return rows.sort((a, b) => b.changed - a.changed || (a.row.id < b.row.id ? -1 : 1)).slice(0, PHONE_ARTIFACTS_MAX).map((r) => r.row);
}
