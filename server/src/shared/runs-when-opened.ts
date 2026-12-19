// Files that run when opened (a script, a program, a shortcut to one): Open on one of a project's files shows
// such a file in its folder instead of opening it, on every platform (project-material/api.ts through
// file-open-api.ts `openInDefaultApp`). One list for all three, since a project's files travel between computers.
import type { Platform } from '@kestrel/agent-contract/shared/platform';

/** The extensions, lower case, that run (or launch something that runs) when opened on any of the three platforms. */
export const RUNS_WHEN_OPENED: readonly string[] = [
  // macOS
  'app', 'command', 'tool', 'terminal', 'workflow', 'action', 'scpt', 'scptd', 'applescript', 'pkg', 'mpkg', 'prefpane', 'webloc', 'inetloc', 'fileloc',
  // Windows
  'exe', 'com', 'bat', 'cmd', 'lnk', 'pif', 'scr', 'msi', 'msp', 'msc', 'cpl', 'hta', 'ps1', 'psm1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'reg', 'url', 'appref-ms', 'application', 'gadget', 'jar',
  // Linux, and scripts anywhere
  'desktop', 'appimage', 'run', 'sh', 'bash', 'zsh', 'csh', 'ksh', 'fish', 'py', 'pl', 'rb',
];

const LISTED = new Set(RUNS_WHEN_OPENED);

/** Whether opening `name` would run something: by its extension, or, off Windows, by its executable bit (`mode`). */
export function runsWhenOpened(name: string, mode: number | null, platform: Platform): boolean {
  const dot = name.lastIndexOf('.');
  if (dot > 0 && LISTED.has(name.slice(dot + 1).toLowerCase())) return true;
  return platform !== 'windows' && mode !== null && (mode & 0o111) !== 0;
}
