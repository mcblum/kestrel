// The release notes file a cut starts: whether one is due for a version under the project's settings, and its path. The
// Cut dialog shows it and the computer holding the checkout writes it, so both ask here. Pure.

import type { ReleaseNotesStub } from './config.ts';
import { parseVersion } from './semver.ts';

/** A notes path with its placeholders filled for `version`; the numbers stay out when it is not a version. */
export function notesPathFor(path: string, version: string): string {
  const parsed = parseVersion(version);
  const [major, minor] = parsed.ok ? [String(parsed.value.major), String(parsed.value.minor)] : ['', ''];
  return path.replaceAll('{version}', version).replaceAll('{major}', major).replaceAll('{minor}', minor);
}

/** The notes file a cut of `version` starts: for every cut, for each new minor (a stable x.y.0), or null for none. */
export function notesFileFor(notes: ReleaseNotesStub | null, version: string): string | null {
  const parsed = parseVersion(version);
  if (!notes || notes.newFileFor === 'none' || !parsed.ok) return null;
  const newMinor = parsed.value.patch === 0 && parsed.value.prerelease.length === 0;
  return notes.newFileFor === 'every' || newMinor ? notesPathFor(notes.path, version) : null;
}
