// What importing a Claude Project does to the Kestrel project it goes into (docs/designs/import.md,
// section 7, "A Claude Project, imported"): one pure function that returns the plan, which the Import
// page's step shows before Import and the import then carries out, so what is shown is what is done.
// A new project is the same merge into a project with nothing yet. Replacing nothing:
// - instructions are set when the project has none; otherwise added after the project's own, under a line
//   naming the Claude Project; when the two together would pass PROJECT_INSTRUCTIONS_MAX, the Claude
//   Project's go in as a file instead, "Claude Project instructions.md";
// - each document is added; the same name with the same content (SHA-256) is skipped; the same name with
//   other content is added with " (Claude)" before its extension (and skipped when that one has the same
//   content: imported before); the 200 MB total still applies, and what does not fit is named.
// Also the one rule for which registered project has the Claude Project's name, and the name a new one gets.
// Pure and browser-safe.
import { PROJECT_INSTRUCTIONS_MAX } from '@kestrel/agent-contract/shared/project-instructions';
import { fileNameProblem, PROJECT_FILE_MAX, PROJECT_FILE_NAME_MAX, PROJECT_FILES_MAX, uniqueFileName } from '@kestrel/agent-contract/shared/project-files';
import { formatSize } from '@kestrel/agent-contract/shared/attachments';

/** The file the Claude Project's instructions become when they do not fit beside the project's own. */
export const INSTRUCTIONS_FILE = 'Claude Project instructions.md';

/** A file by what the merge compares: its name, size and SHA-256. */
export interface MergeFile {
  name: string;
  size: number;
  sha256: string;
}

export interface MergeSource {
  /** The Claude Project's name. */
  name: string;
  /** Its `prompt_template`. */
  instructions: string;
  docs: readonly MergeFile[];
}

/** The project it goes into: its instructions (null: none) and its files there now. A new project has neither. */
export interface MergeTarget {
  /** The project's name, for the step's words; absent for a new project. */
  name?: string;
  instructions: string | null;
  files: readonly MergeFile[];
}

export type InstructionsStep =
  | { kind: 'none' }
  | { kind: 'set'; text: string }
  /** `text` is the whole of the instructions after; `added` what was put after the project's own. */
  | { kind: 'append'; text: string; added: string }
  /** Added as this file instead (`INSTRUCTIONS_FILE`, renamed if the project has one). */
  | { kind: 'file'; name: string; text: string };

export interface FileStep {
  /** The document's name in the Claude Project. */
  from: string;
  /** The name it is added under. */
  name: string;
  size: number;
  action: 'add' | 'renamed' | 'skip' | 'no-room' | 'refused';
  /** Why it is not added (`refused`, `no-room`). */
  reason?: string;
}

export interface MergePlan {
  instructions: InstructionsStep;
  files: FileStep[];
  /** What the step shows, in order, each only when true. */
  lines: string[];
}

/** A file name compared as the project's files compare them: case does not count. */
const fileKey = (name: string): string => name.normalize('NFC').toLowerCase();

/** A document's name as a project file may have it: no folders, no leading dot, no control characters, not too long. */
export function safeFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  let safe = name.replace(/[\u0000-\u001f\u007f]/g, '').replace(/[/\\]/g, '-').trim().replace(/^\.+/, '');
  if (safe.length > PROJECT_FILE_NAME_MAX) {
    const dot = safe.lastIndexOf('.');
    const ext = dot > 0 && safe.length - dot <= 12 ? safe.slice(dot) : '';
    safe = safe.slice(0, PROJECT_FILE_NAME_MAX - ext.length) + ext;
  }
  return safe && safe !== '.' && safe !== '..' ? safe : 'document';
}

/** `name` with " (Claude)" before its extension. */
export function claudeVariant(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)} (Claude)${name.slice(dot)}` : `${name} (Claude)`;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const quoted = (names: readonly string[]): string => names.map((n) => `“${n}”`).join(', ');

/** The instructions' step. */
function instructionsStep(source: MergeSource, target: MergeTarget): InstructionsStep {
  const theirs = source.instructions.trim();
  if (!theirs) return { kind: 'none' };
  const own = target.instructions?.trim() ? target.instructions : null;
  if (own === null) return theirs.length <= PROJECT_INSTRUCTIONS_MAX ? { kind: 'set', text: theirs } : { kind: 'file', name: INSTRUCTIONS_FILE, text: theirs };
  const added = `\n\nFrom the Claude Project “${source.name}”:\n\n${theirs}`;
  const text = `${own.trimEnd()}${added}`;
  return text.length <= PROJECT_INSTRUCTIONS_MAX ? { kind: 'append', text, added } : { kind: 'file', name: INSTRUCTIONS_FILE, text: theirs };
}

/**
 * The plan for merging `source` into `target`. `instructionsFile` is the size and SHA-256 of the instructions
 * file when the plan makes one (the caller hashes; this file stays pure): it is then added like a document.
 */
export function claudeProjectMerge(source: MergeSource, target: MergeTarget, instructionsFile?: (text: string) => MergeFile): MergePlan {
  const instructions = instructionsStep(source, target);
  const byName = new Map(target.files.map((f) => [fileKey(f.name), f]));
  const taken = target.files.map((f) => f.name);
  let total = target.files.reduce((n, f) => n + f.size, 0);
  const extra: MergeFile[] = instructions.kind === 'file' ? [instructionsFile?.(instructions.text) ?? { name: INSTRUCTIONS_FILE, size: new TextEncoder().encode(instructions.text).length, sha256: '' }] : [];
  const files: FileStep[] = [...source.docs, ...extra].map((doc): FileStep => {
    const from = doc.name;
    const name = safeFileName(from);
    const problem = fileNameProblem(name);
    if (problem) return { from, name, size: doc.size, action: 'refused', reason: problem };
    if (doc.size <= 0) return { from, name, size: doc.size, action: 'refused', reason: 'It is empty.' };
    if (doc.size > PROJECT_FILE_MAX) return { from, name, size: doc.size, action: 'refused', reason: `It is ${formatSize(doc.size)}; a file can be at most ${formatSize(PROJECT_FILE_MAX)}.` };
    const same = byName.get(fileKey(name));
    // The same content under its name, or under the name an earlier import of it gave it, is there already.
    const there = [same, byName.get(fileKey(claudeVariant(name)))].find((f) => f && doc.sha256 && f.sha256 === doc.sha256);
    if (there) return { from, name: there.name, size: doc.size, action: 'skip' };
    const as = same ? uniqueFileName(claudeVariant(name), taken) : uniqueFileName(name, taken);
    if (total + doc.size > PROJECT_FILES_MAX) return { from, name: as, size: doc.size, action: 'no-room' };
    total += doc.size;
    taken.push(as);
    byName.set(fileKey(as), { name: as, size: doc.size, sha256: doc.sha256 });
    return { from, name: as, size: doc.size, action: as === name ? 'add' : 'renamed' };
  });
  return { instructions, files, lines: planLines(source, target, instructions, files) };
}

/** What the step says of a plan. */
function planLines(source: MergeSource, target: MergeTarget, instructions: InstructionsStep, files: readonly FileStep[]): string[] {
  const own = target.name ? `${target.name}’s own` : 'the project’s own';
  const lines: string[] = [];
  if (instructions.kind === 'set') lines.push('Its instructions become the project’s instructions.');
  if (instructions.kind === 'append') lines.push(`Its instructions are added after ${own}, under a line naming “${source.name}”.`);
  if (instructions.kind === 'file') lines.push(target.instructions?.trim() ? `Its instructions are added as the file “${instructions.name}”: with ${own} they would pass ${PROJECT_INSTRUCTIONS_MAX.toLocaleString('en-US')} characters.` : `Its instructions are added as the file “${instructions.name}”: they pass ${PROJECT_INSTRUCTIONS_MAX.toLocaleString('en-US')} characters.`);
  const added = files.filter((f) => f.action === 'add' || f.action === 'renamed');
  const renamed = files.filter((f) => f.action === 'renamed' && f.from !== INSTRUCTIONS_FILE);
  const skipped = files.filter((f) => f.action === 'skip');
  const noRoom = files.filter((f) => f.action === 'no-room');
  const refused = files.filter((f) => f.action === 'refused');
  if (added.length) lines.push(`${plural(added.length, 'file is', 'files are')} added.`);
  if (renamed.length) lines.push(`Added under another name, because the project has a different file of that name: ${renamed.map((f) => `“${f.from}” as “${f.name}”`).join(', ')}.`);
  if (skipped.length) lines.push(`Already there, skipped: ${quoted(skipped.map((f) => f.from))}.`);
  if (noRoom.length) lines.push(`Not added, past the ${formatSize(PROJECT_FILES_MAX)} a project’s files can take: ${quoted(noRoom.map((f) => f.from))}.`);
  refused.forEach((f) => lines.push(`Not added, “${f.from}”: ${f.reason}`));
  if (lines.length === 0) lines.push('It has no instructions or files to bring.');
  return lines;
}

/** A project's name as the match compares it: case and spacing do not count. */
const nameKey = (name: string): string => name.normalize('NFC').toLowerCase().replace(/\s+/g, '');

/** The registered project with the Claude Project's name, if one has it: offered first, never chosen for the user. */
export function sameNameProject<P extends { id: string; name: string }>(name: string, projects: readonly P[]): P | null {
  const key = nameKey(name);
  return projects.find((p) => nameKey(p.name) === key) ?? null;
}

/** The registered projects in the order the step offers them: the one of the same name first. */
export function intoChoices<P extends { id: string; name: string }>(name: string, projects: readonly P[]): P[] {
  const same = sameNameProject(name, projects);
  return same ? [same, ...projects.filter((p) => p !== same)] : [...projects];
}

/** The name a new project made for a Claude Project gets: its own, with " (Claude)" after it when that is in use (then " (Claude 2)"…). */
export function newProjectName(name: string, projects: readonly { name: string }[]): string {
  const used = new Set(projects.map((p) => p.name.trim().toLowerCase()));
  const base = name.trim().slice(0, 70) || 'Claude Project';
  if (!used.has(base.toLowerCase())) return base;
  for (let n = 1; ; n++) {
    const next = n === 1 ? `${base} (Claude)` : `${base} (Claude ${n})`;
    if (!used.has(next.toLowerCase())) return next;
  }
}
