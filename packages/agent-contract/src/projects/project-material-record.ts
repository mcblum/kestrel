// A project's instructions and files across the computers of one account (docs/designs/import.md,
// section 7, "Across computers"; issue 92). Pure and browser-safe: what of them goes, sealed, in the
// project's record on Kestrel Connect, how another computer reads it back, which computer's instructions a
// session runs with, and the words every screen says about what is not here.
//
// - The instructions and the file list (name, size, added, SHA-256) go in the project's own record
//   (shared/account-projects.ts `projectRecordOf`). A file's bytes are a record of their own, held only while
//   Settings → Connections holds attachments (`filesHeld`), through the held pass and its limits.
// - Nothing in which a key shape is found (`KEY_SHAPES`, shared/setup-record.ts) is held at all: such
//   instructions go as a mark with their time, such a file as its name and size, never its text, its bytes or
//   their hash. When in doubt it is a secret.
// - Two computers of the account with the same project (by repository key) may hold different text: a session
//   runs with the later edit's, as the seen marks merge (`laterInstructions`); a tie goes to this computer.
import { keyShapeIn } from '../connect/setup-record.ts';
import { PROJECT_INSTRUCTIONS_MAX, type ProjectInstructions } from './project-instructions.ts';
import { fileNameKey, fileNameProblem, PROJECT_FILE_NAME_MAX, type ProjectFile } from './project-files.ts';

/** The list a project file's bytes are written in, before tagging: so the computer that wrote them can find them again after a restart. */
export const PROJECT_FILES_LIST = 'project-files';
/** What one file's bytes are filed under, before tagging. */
export const projectFileLabel = (machineId: string, projectId: string, fileId: string): string => `pfile|${machineId}|${projectId}|${fileId}`;
/** Most file entries one record carries; the rest are counted (`more`). */
export const RECORD_FILES_MAX = 500;

/** What a tab says on an item that is never sent. */
export const WITHHELD_HERE = 'Not sent to your other computers: it looks like it holds a key.';

/** Instructions as held: the text, or only the mark that there is text, never sent, because a key shape is in it. */
export type HeldInstructions = { text: string; updatedAt: number } | { withheld: true; updatedAt: number };

/** A file as held: what is said of it, and, when a key shape is in it, only its name and size, marked. */
export interface HeldFile {
  id: string;
  name: string;
  size: number;
  mediaType: string;
  addedAt: number;
  /** Absent for a withheld file: not even the hash of a secret leaves this computer. */
  sha256?: string;
  withheld?: true;
}

/** What a project's record carries of its material. */
export interface MaterialRecord {
  /** Null: the project has never had instructions. Cleared ones are text '' with the time they were cleared. */
  instructions: HeldInstructions | null;
  files: HeldFile[];
  /** Entries past RECORD_FILES_MAX, not carried. */
  more: number;
  /** Whether the bytes are held on the service (Settings → Connections → attachments, on the computer that has them). */
  filesHeld: boolean;
}

/** Whether `text` is not to leave this computer. One check for instructions and files alike. */
export const holdsKey = (text: string): boolean => keyShapeIn(text) !== null;

/** What is sealed for a project: its instructions (or their mark) and its file list, `withheld` naming the files with a key shape. */
export function materialRecordOf(instructions: ProjectInstructions | null, files: readonly ProjectFile[], withheld: ReadonlySet<string>, filesHeld: boolean): MaterialRecord {
  const shown = files.slice(0, RECORD_FILES_MAX).map((f): HeldFile => (withheld.has(f.id) ? { id: f.id, name: f.name, size: f.size, mediaType: f.mediaType, addedAt: f.addedAt, withheld: true } : { ...f }));
  return {
    instructions: instructions === null ? null : holdsKey(instructions.text) ? { withheld: true, updatedAt: instructions.updatedAt } : { text: instructions.text, updatedAt: instructions.updatedAt },
    files: shown,
    more: Math.max(0, files.length - shown.length),
    filesHeld,
  };
}

const obj = (value: unknown): Record<string, unknown> | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const time = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);
const text = (value: unknown, max: number): string | null => (typeof value === 'string' && value.length > 0 && value.length <= max ? value : null);

function asInstructions(raw: unknown): HeldInstructions | null {
  const r = obj(raw);
  const updatedAt = r && time(r.updatedAt);
  if (!r || updatedAt === null) return null;
  if (r.withheld === true) return { withheld: true, updatedAt };
  return typeof r.text === 'string' && r.text.length <= PROJECT_INSTRUCTIONS_MAX ? { text: r.text, updatedAt } : null;
}

function asFile(raw: unknown): HeldFile | null {
  const r = obj(raw);
  const id = r && text(r.id, 64);
  const name = r && text(r.name, PROJECT_FILE_NAME_MAX);
  const size = r && time(r.size);
  const addedAt = r && time(r.addedAt);
  // A name another computer sends is a plain file name or nothing: it becomes a path here.
  if (!r || !id || !/^[A-Za-z0-9-]+$/.test(id) || !name || fileNameProblem(name) !== null || size === null || addedAt === null) return null;
  const mediaType = text(r.mediaType, 200) ?? 'application/octet-stream';
  if (r.withheld === true) return { id, name, size, mediaType, addedAt, withheld: true };
  const sha256 = typeof r.sha256 === 'string' && /^[0-9a-f]{64}$/.test(r.sha256) ? r.sha256 : null;
  return sha256 ? { id, name, size, mediaType, addedAt, sha256 } : null;
}

/** The material of a project's record as opened, or null when it carries none (a computer from before step 9). */
export function asMaterialRecord(raw: unknown): MaterialRecord | null {
  const r = obj(raw);
  if (!r) return null;
  const read = Array.isArray(r.files) ? r.files.slice(0, RECORD_FILES_MAX).flatMap((f) => asFile(f) ?? []) : [];
  // Two names that differ only by case are one file on a Mac or Windows: the first is kept, so neither is written over the other here.
  const seen = new Set<string>();
  const files = read.filter((f) => !seen.has(fileNameKey(f.name)) && Boolean(seen.add(fileNameKey(f.name))));
  return { instructions: asInstructions(r.instructions), files, more: time(r.more) ?? 0, filesHeld: r.filesHeld === true };
}

/** Another computer's copy of a project's material, by the computer's name. */
export interface MaterialThere {
  machine: { id: string; name: string };
  /** That computer's id for the project. */
  projectId: string;
  material: MaterialRecord;
}

/** Which instructions a session runs with, where they were written, and the newer ones it could not have. */
export interface ChosenInstructions {
  text: string | null;
  /** Null: this computer's own. */
  from: { id: string; name: string } | null;
  updatedAt: number | null;
  /** A later edit on another computer that was never sent because a key shape is in it. */
  withheldOn: string | null;
}

/**
 * The later edit wins (Matt, 2026-11-28, as seen marks merge): of this computer's own and every other
 * computer's, the one changed last; a tie goes to this computer, then to the computer first by name. A
 * cleared one counts as an edit. When the later is withheld, the newest that was sent is used, and the
 * withheld one is named so the session and the tab can say so.
 */
export function laterInstructions(here: ProjectInstructions | null, there: readonly MaterialThere[]): ChosenInstructions {
  const others = [...there].filter((t) => t.material.instructions).sort((a, b) => a.machine.name.localeCompare(b.machine.name) || a.machine.id.localeCompare(b.machine.id));
  type Candidate = { from: MaterialThere['machine'] | null; value: HeldInstructions };
  const all: Candidate[] = [...(here ? [{ from: null, value: { text: here.text, updatedAt: here.updatedAt } }] : []), ...others.map((t) => ({ from: t.machine, value: t.material.instructions! }))];
  // Stable: an earlier candidate (this computer, then by name) wins a tie.
  const newest = [...all].sort((a, b) => b.value.updatedAt - a.value.updatedAt);
  const top = newest[0];
  const sent = newest.find((c) => 'text' in c.value);
  const withheldOn = top && 'withheld' in top.value ? (top.from?.name ?? null) : null;
  if (!sent || !('text' in sent.value)) return { text: null, from: null, updatedAt: null, withheldOn };
  return { text: sent.value.text.trim() ? sent.value.text : null, from: sent.from, updatedAt: sent.value.updatedAt, withheldOn };
}

/** "Its files are on Mac mini." */
export const filesAwayText = (machine: string): string => `Its files are on ${machine}.`;

/** What a session and the Instructions tab say when the later instructions were never sent. */
export const instructionsWithheldText = (machine: string): string => `The instructions last changed on ${machine} were not sent here: they look like they hold a key. They are on ${machine}.`;

/** What the Instructions tab says when another computer's later text is the one sessions here run with. */
export const newerThereText = (machine: string): string => `Sessions here run with the instructions last changed on ${machine}, which are newer than these. Save here to make yours the newest.`;


/** What a file not here says: withheld for a key, or its bytes not held. */
export function fileNotHereText(file: Pick<HeldFile, 'withheld'>, machine: string, filesHeld: boolean): string | null {
  if (file.withheld) return `Not sent here: it looks like it holds a key. It is on ${machine}.`;
  return filesHeld ? null : filesAwayText(machine);
}

/** A file another computer just took or put back, before its record says it is here to open: not openable yet. */
export const fileOnItsWayText = (machine: string): string => `On its way from ${machine}: it can be opened here once it arrives.`;

/** Why another computer's file cannot be opened here now. */
export const notHereFile = 'That file is not here: its computer does not hold its files on Kestrel Connect, or Kestrel Connect could not be reached. Open it there.';
