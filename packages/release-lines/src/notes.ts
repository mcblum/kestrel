// The release notes file a cut starts: whether one is due for a version under the project's settings, and its path. The
// Cut dialog shows it and the computer holding the checkout writes it, so both ask here. Pure.

import type { ReleaseNotesStub } from './config.ts';
import { parseVersion } from './semver.ts';
import { numbersOf } from './version-text.ts';

/** The first two numbers of a version made of numbers; empty where it has none. */
function numbersFor(version: string): { readonly major: string; readonly minor: string } {
  const parsed = parseVersion(version);
  if (parsed.ok) return { major: String(parsed.value.major), minor: String(parsed.value.minor) };
  const parts = numbersOf(version);
  return { major: parts?.[0] ?? '', minor: parts?.[1] ?? '' };
}

/** A version as part of a file name: characters a file name cannot hold on some computer become "-". */
const fileText = (version: string): string => version.replace(/[\\/:*?"<>|]/g, '-');

/** A notes path with its placeholders filled for `version`; the numbers stay out when it has none. */
export function notesPathFor(path: string, version: string): string {
  const { major, minor } = numbersFor(version);
  return path.replaceAll('{version}', () => fileText(version)).replaceAll('{major}', major).replaceAll('{minor}', minor);
}

/** Whether `version` starts a new minor: a stable x.y.0, or x.y with nothing but zeros after it. */
function isNewMinor(version: string): boolean {
  const parsed = parseVersion(version);
  if (parsed.ok) return parsed.value.patch === 0 && parsed.value.prerelease.length === 0;
  const parts = numbersOf(version);
  return parts !== null && parts.length > 1 && parts.slice(2).every(p => /^0+$/.test(p));
}

/**
 * The notes file a cut of `version` starts: for every cut, for each new minor, or null for none. A version without the
 * numbers the path asks for starts none, since the path would name another version's file.
 */
export function notesFileFor(notes: ReleaseNotesStub | null, version: string): string | null {
  if (!notes || notes.newFileFor === 'none' || !version) return null;
  if (notes.newFileFor === 'minor' && !isNewMinor(version)) return null;
  const { major, minor } = numbersFor(version);
  if ((notes.path.includes('{major}') && !major) || (notes.path.includes('{minor}') && !minor)) return null;
  return notesPathFor(notes.path, version);
}
