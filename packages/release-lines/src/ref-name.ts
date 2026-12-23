// The one rule for a branch or tag name this library makes or accepts: what `git check-ref-format --branch` takes,
// part by part (the "/"-separated parts), plus the one limit git's syntax leaves to the ref store: each part becomes a
// file name. Git sets no limit on the whole name, so neither does this. Pure.

/**
 * The most UTF-8 bytes in the last "/"-separated part. Git writes a loose ref as a file named after that part, through
 * a `<part>.lock` file first, and a file name holds at most 255 bytes on the common file systems, so 250 is the longest
 * last part git can create.
 */
export const REF_PART_BYTES_MAX = 250;
/** The most UTF-8 bytes in a part before the last: a directory, which git never writes with ".lock". */
export const REF_DIR_PART_BYTES_MAX = 255;

// Control characters, space, DEL and the characters git reserves: ~ ^ : ? * [ \
const FORBIDDEN = /[\x00-\x20\x7f~^:?*[\\]/;
const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;
const shown = (text: string): string => JSON.stringify(text.length > 60 ? `${text.slice(0, 60)}…` : text);

function partProblem(part: string, name: string, isLast: boolean): string | null {
  if (!part) return `${shown(name)} has an empty part (a "/" at the start or end, or two together), which git refuses in a name.`;
  if (part.startsWith('.')) return `${shown(name)} has a part starting with ".", which git refuses in a name.`;
  if (part.endsWith('.lock')) return `${shown(name)} has a part ending in ".lock", which git refuses in a name.`;
  const bytes = utf8Bytes(part);
  if (isLast && bytes > REF_PART_BYTES_MAX) return `The last part ${shown(part)} of the name is ${bytes} bytes; git stores it as a file, written through "<part>.lock", so it can be at most ${REF_PART_BYTES_MAX} bytes. Shorten it.`;
  if (bytes > REF_DIR_PART_BYTES_MAX) return `The part ${shown(part)} of the name is ${bytes} bytes; git stores each "/"-separated part as a directory, so it can be at most ${REF_DIR_PART_BYTES_MAX} bytes. Shorten it.`;
  return null;
}

/** Why git would refuse `name` as a branch or tag, or null when it would take it. */
export function refNameProblem(name: string): string | null {
  if (typeof name !== 'string' || !name) return 'A branch or tag name cannot be empty.';
  if (name.startsWith('-')) return `${shown(name)} starts with "-", which git reads as an option, not a name.`;
  if (name === 'HEAD') return 'HEAD names the current commit in git, so it cannot be a branch.';
  if (FORBIDDEN.test(name)) return `${shown(name)} contains a space, a control character or one of ~ ^ : ? * [ \\, which git refuses in a name.`;
  if (name.includes('..')) return `${shown(name)} contains "..", which git refuses in a name.`;
  if (name.includes('@{')) return `${shown(name)} contains "@{", which git refuses in a name.`;
  if (name.endsWith('.')) return `${shown(name)} ends with ".", which git refuses in a name.`;
  const parts = name.split('/');
  for (const [i, part] of parts.entries()) {
    const problem = partProblem(part, name, i === parts.length - 1);
    if (problem) return problem;
  }
  return null;
}
