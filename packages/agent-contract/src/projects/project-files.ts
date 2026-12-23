// A project's files (docs/designs/import.md, section 7): reference material that is not in a repository
// (a spec, a brand guide, an export), kept by Kestrel under its data folder, one folder per project, and
// readable by every session of the project. Pure and browser-safe: what a file is, the limits, the name
// rules, and the part of the standing instruction that names them. The bytes are kept by
// project-files/store.ts; what is said about each file (`ProjectFile`) is kept apart from them, through
// the persistence facade, so a list can be shown where the bytes are not.
import { ATTACHMENT_MAX_FILE_BYTES, formatSize } from '../sessions/attachments.ts';

/** Largest one file can be: the attachment limit. */
export const PROJECT_FILE_MAX = ATTACHMENT_MAX_FILE_BYTES;
/** Most a project's files can take together (Matt, 2026-11-28, for the first beta and the free tier). */
export const PROJECT_FILES_MAX = 200 * 1024 * 1024;
/** How many file names the standing instruction lists; the rest are counted ("and 12 more"). */
export const PROJECT_FILES_LISTED = 40;
/** Longest a file's name can be. */
export const PROJECT_FILE_NAME_MAX = 120;

/** One file of a project, without its bytes. */
export interface ProjectFile {
  id: string;
  name: string;
  size: number;
  mediaType: string;
  addedAt: number;
  /** SHA-256 of the bytes, hex: the same file is known as the same wherever it is listed. */
  sha256: string;
}

/** As stored: a removed file keeps its row, marked, while its removal can still be undone. */
export interface ProjectFileRow extends ProjectFile {
  removedAt?: number;
  /**
   * The add it was made by (`project.fileAdd`'s add id, with who asked): an add sent again finds this row instead of
   * making another. Kept with the row only; never shown or sent (`shownFile`).
   */
  addKey?: string;
}

/** The refusal an agent's edit among a project's files gets, for every provider. */
export const PROJECT_FILES_READ_ONLY = "A project's files are read only: only the user adds and removes them, on the project's Files tab. Write what you made in your own folder instead, and tell the user.";

/** A file only another computer of the account has (issue 92): read-only here, opened from Kestrel Connect when it holds the bytes. */
export interface ElsewhereFile {
  id: string;
  name: string;
  size: number;
  addedAt: number;
  /** The computer that has it, and its id for the project. */
  on: { id: string; name: string };
  projectId: string;
  /** What keeps it from being opened here ("Its files are on Mac mini."), or null when it can be. */
  note: string | null;
}

/** What the Files tab shows: the files there now and what they take. */
export interface ProjectFilesView {
  /** This computer's own, each marked when a key shape keeps it from leaving this computer. */
  files: (ProjectFile & { withheld?: true })[];
  total: number;
  max: number;
  /** The files the account's other computers have of the same project that this one does not. */
  elsewhere?: ElsewhereFile[];
  /** Why nothing is added or removed here: the project is held on another computer. */
  readOnly?: string;
}

export const filesTotal = (files: readonly Pick<ProjectFile, 'size'>[]): number => files.reduce((n, f) => n + f.size, 0);

/** Why `raw` cannot be a file's name, or null. Checked where a name comes in, before anything is stored. */
/** The device names Windows keeps, whatever the extension after them: CON, PRN, AUX, NUL, COM1–9, LPT1–9. */
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i;

export function fileNameProblem(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return 'The file needs a name.';
  if (/[/\\]/.test(raw)) return `“${raw}” has a folder in its name; add the file itself.`;
  if (raw.trim() === '.' || raw.trim() === '..') return 'That is not a file name.';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(raw)) return 'A file name cannot have control characters in it.';
  if (raw.startsWith('.')) return `“${raw}” starts with a dot, which hides it; rename it first.`;
  // A project's files go to every computer of the account: a name one of them cannot hold is refused everywhere.
  if (raw.includes(':')) return `“${raw}” has a colon in it, which Windows and macOS do not allow in a file name; rename it first.`;
  if (/[. ]$/.test(raw)) return `“${raw}” ends with a dot or a space, which Windows drops; rename it first.`;
  if (WINDOWS_DEVICE.test(raw.split('.')[0]!)) return `“${raw}” is a name Windows keeps for a device; rename it first.`;
  if (raw.length > PROJECT_FILE_NAME_MAX) return `That file name is ${raw.length} characters; it can be at most ${PROJECT_FILE_NAME_MAX}.`;
  return null;
}

/** File names are told apart without regard to case: two that differ only by it are one name on a Mac or Windows. */
export const fileNameKey = (name: string): string => name.normalize('NFC').toLowerCase();
const key = fileNameKey;

/** `name`, or "name (2).ext", "name (3).ext"… when a file of the project already has it. */
export function uniqueFileName(name: string, taken: readonly string[]): string {
  const used = new Set(taken.map(key));
  if (!used.has(key(name))) return name;
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let n = 2; ; n++) {
    const next = `${stem} (${n})${ext}`;
    if (!used.has(key(next))) return next;
  }
}

/** Why a file of `size` bytes cannot be added to files that take `total`, or null. */
export function fileSizeProblem(size: number, total: number): string | null {
  if (size <= 0) return 'That file is empty. Kestrel does not keep empty files.';
  if (size > PROJECT_FILE_MAX) return `That file is ${formatSize(size)}; a file can be at most ${formatSize(PROJECT_FILE_MAX)}.`;
  if (total + size > PROJECT_FILES_MAX) return `That file is ${formatSize(size)} and the project's files already take ${formatSize(total)}; together they can be at most ${formatSize(PROJECT_FILES_MAX)}. Remove some first.`;
  return null;
}

/** "12 MB of 200 MB", for the Files tab. */
export const filesUsage = (total: number): string => `${formatSize(total)} of ${formatSize(PROJECT_FILES_MAX)}`;

/**
 * The standing instruction's part for them: the folder and the names, at most PROJECT_FILES_LISTED of
 * them, never what is in them. Nothing when the project has none.
 */
export function filesText(project: string, dir: string, names: readonly string[]): string[] {
  if (names.length === 0) return [];
  const shown = names.slice(0, PROJECT_FILES_LISTED).map((n) => `- ${n}`);
  const more = names.length - shown.length;
  return [
    '',
    `Project files (${project}): reference material the user added for every session of this project, in ${dir}. Read them when they bear on the work; they are not in the repository. Only the user adds and removes them, on the project's Files tab: never write, change or delete anything in that folder.`,
    ...shown,
    ...(more > 0 ? [`- and ${more} more (list the folder to see them)`] : []),
  ];
}

/** The standing instruction's part for another computer's files read here from Kestrel Connect: the folder and the names, never what is in them. */
export function filesThereText(project: string, machine: string, dir: string, names: readonly string[]): string[] {
  if (names.length === 0) return [];
  const shown = names.slice(0, PROJECT_FILES_LISTED).map((n) => `- ${n}`);
  const more = names.length - shown.length;
  return [
    '',
    `Project files (${project}) from ${machine}: reference material the user added on ${machine}, copied here, in ${dir}. Read them when they bear on the work. Never write, change or delete anything in that folder.`,
    ...shown,
    ...(more > 0 ? [`- and ${more} more (list the folder to see them)`] : []),
  ];
}

/** The standing instruction's part for what of the project's instructions and files this session is not given, and where it is. */
export function materialMissingText(project: string, missing: readonly string[]): string[] {
  if (missing.length === 0) return [];
  return ['', `Not on this computer (${project}): you do not have these, so do not look for them; say so if the work needs them.`, ...missing.map((m) => `- ${m}`)];
}
