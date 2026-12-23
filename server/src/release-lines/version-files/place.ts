// What reading a version file comes to: every place in its text that holds the version, and how text is written there.
// Each format finds its own places; index.ts does the writing, so only the version's own characters are ever replaced.
import type { Result } from '@kestrel/release-lines';

export interface Place {
  /** The characters the value takes in the text, its quotes included where it has any. */
  readonly start: number;
  readonly end: number;
  readonly value: string;
  /** `version` as this place writes it: quoted and escaped the way the value there is now. */
  write(version: string): string;
}

/** Every place that holds the version (more than one only where a format repeats it), or why it cannot be read. */
export type Places = Result<readonly Place[]>;

export const refuse = <T>(reason: string): Result<T> => ({ ok: false, reason });
export const one = (place: Place): Places => ({ ok: true, value: [place] });

export const missing = (path: string, field: string): string => `There is no "${field}" in ${path}. Check the version file and field in the project's release-line settings.`;
export const repeated = (path: string, field: string): string => `"${field}" appears more than once in ${path}, so Kestrel cannot tell which one is the version.`;
export const unparsable = (path: string, kind: string, why: string): string => `${path} is not valid ${kind}, so Kestrel cannot read its version: ${why.split('\n')[0]!.slice(0, 300)}`;
export const notText = (path: string, field: string): string => `"${field}" in ${path} is not text, so it cannot hold a version such as "1.4.0".`;
/** A version the file works out rather than holds. `where` says what to choose instead. */
export const computed = (path: string, field: string, where = 'Choose the file that holds the version itself, or use custom commands.'): string => `"${field}" in ${path} is worked out from something else, so there is no version there to change. ${where}`;
