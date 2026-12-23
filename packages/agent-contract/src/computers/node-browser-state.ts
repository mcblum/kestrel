// Which browser a worker node drives for the `browser_*` tools, and every sentence about it (docs/designs/factories.md,
// section 15, "A browser on a worker node"). One pure rule decides it (`nodeBrowserOf`): the path the node's Browser
// setting names when there is one (`NODE_SETTINGS.browserPath`), else the pinned headless shell `kestrel node browser`
// installed into `~/.kestrel/browser`. `kestrel node status`, `status --json`, `configure`, the offers record and the
// tools' refusal are all worded from it, so they never disagree. Pure.
import { nodeCommandLine } from './node-commands.ts';
import { installedMarker, pinnedBrowserDir, pinnedBrowserProgram, type BrowserPin } from './node-browser.ts';
import type { Platform } from '../core/platform.ts';

/** The command that installs the pinned browser (a terminal command: Playwright's installer runs with the person watching). */
export const NODE_BROWSER_COMMAND = nodeCommandLine('browser');

/** What happens without a browser. */
export const WITHOUT_BROWSER = 'Without it the browser tools (browser_navigate and the rest) refuse on this node.';

export type NodeBrowser =
  /** A browser is there and is what the tools drive. */
  | { ready: true; source: 'pinned' | 'setting'; program: string; version: string | null }
  /** None: never installed (or the pin moved with an upgrade), the setting names nothing, or Playwright ships no build here. */
  | { ready: false; why: 'not-installed' | 'setting-missing' | 'no-build'; program: string | null };

export interface NodeBrowserInputs {
  /** The node's Browser setting: a path to another Chromium, or '' for the pinned one. */
  setting: string;
  /** The pin the bundle carries; null in a checkout with no `playwright-core` pin to read. */
  pin: BrowserPin | null;
  /** `~/.kestrel/browser`. */
  folder: string;
  platform: Platform;
  arch: string;
  exists(path: string): boolean;
}

/** The one rule: the setting's path when it is set, else the pinned headless shell once its installer finished. Pure. */
export function nodeBrowserOf(i: NodeBrowserInputs): NodeBrowser {
  const named = i.setting.trim();
  if (named) return i.exists(named) ? { ready: true, source: 'setting', program: named, version: null } : { ready: false, why: 'setting-missing', program: named };
  const program = i.pin ? pinnedBrowserProgram(i.folder, i.pin, i.platform, i.arch) : null;
  if (!i.pin || !program) return { ready: false, why: 'no-build', program: null };
  const complete = i.exists(installedMarker(pinnedBrowserDir(i.folder, i.pin))) && i.exists(program);
  return complete ? { ready: true, source: 'pinned', program, version: i.pin.browserVersion } : { ready: false, why: 'not-installed', program };
}

/** The browser as `status` and `status --json` carry it. */
export interface NodeBrowserStatus {
  ready: boolean;
  /** The pinned headless shell, or the program the Browser setting names; null when there is none. */
  source: 'pinned' | 'setting' | null;
  /** The program the tools drive, or the one that is missing. */
  program: string | null;
  /** Chromium's version, for the pinned one. */
  version: string | null;
  /** What is wrong, in a sentence, with what to run; null when ready. */
  why: string | null;
}

/** Why there is no browser, in the words the node's own terminal reads. Pure. */
function whyNone(b: Extract<NodeBrowser, { ready: false }>, platform: Platform): string {
  if (b.why === 'setting-missing') return `The Browser setting names ${b.program}, which is not there. Fix the path in the node's settings, or clear it to use the pinned browser.`;
  if (b.why === 'no-build') return `Kestrel's pinned browser has no build for this ${platform === 'linux' ? 'architecture' : 'system'}. Set the node's Browser setting to the path of a Chromium installed here.`;
  return `Not installed. Run "${NODE_BROWSER_COMMAND}" to install it. ${WITHOUT_BROWSER}`;
}

/** The value `status` carries. Pure. */
export function nodeBrowserStatus(b: NodeBrowser, platform: Platform): NodeBrowserStatus {
  if (b.ready) return { ready: true, source: b.source, program: b.program, version: b.version, why: null };
  return { ready: false, source: null, program: b.program, version: null, why: whyNone(b, platform) };
}

/** `status`'s one line. Pure. */
export function browserStatusLine(s: NodeBrowserStatus): string {
  if (!s.ready) return `Browser: not available. ${s.why ?? ''}`.trim();
  if (s.source === 'setting') return `Browser: ${s.program} (the Browser setting).`;
  return `Browser: Chromium ${s.version ?? ''} headless, installed by Kestrel.`.replace('  ', ' ');
}

/** The fact the node's page shows, from the same value. Pure. */
export function browserFact(s: NodeBrowserStatus): string {
  return s.ready ? browserStatusLine(s).replace(/^Browser: /, '') : `Not available. ${s.why ?? ''}`.trim();
}

/**
 * What `browser_*` says on a node with no browser, worded once for every provider: names the node and the command to
 * run there. The agent reads it on the node; the person it tells may be at another computer, so it says "there". Pure.
 */
export function noBrowserRefusal(name: string, b: Extract<NodeBrowser, { ready: false }>): string {
  const node = name.trim() || 'This worker node';
  if (b.why === 'setting-missing') return `${node} has no browser at the path its Browser setting names (${b.program}). Change the setting on the node's page, or clear it and run "${NODE_BROWSER_COMMAND}" there.`;
  if (b.why === 'no-build') return `${node} has no browser: Kestrel's pinned Chromium has no build for it. Set its Browser setting to a Chromium installed there.`;
  return `${node} has no browser installed. Run "${NODE_BROWSER_COMMAND}" there to install it, then try again.`;
}

/**
 * What the terminal finds of the libraries the browser needs (docs/designs/factories.md, section 15, "Whether the
 * browser's libraries are missing"): decided by the browser itself, never by Playwright's list.
 */
export interface BrowserLibrariesHere {
  /** True: the browser cannot start for want of them; false: it can; null: Kestrel cannot tell (see `until`). */
  missing: boolean | null;
  /** The administrator's command that installs them (Playwright's), or null where it cannot (no apt-get). */
  install: string | null;
  /** Why it cannot tell yet: the browser is not installed, so there is nothing to ask. Absent otherwise. */
  until?: 'installed';
  /** The libraries the browser's own binary could not find, as `ldd` named them; absent when none or not asked. */
  unresolved?: readonly string[];
}

/** What the probe of the installed browser found, on the person's command only (configure, `kestrel node browser`). */
export interface BrowserProbe {
  /** The libraries `ldd` could not resolve for the browser's binary; null when `ldd` could not be asked. */
  unresolved: readonly string[] | null;
  /** Whether a quick headless launch ended well; null when it was not tried or ran out of time. */
  launched: boolean | null;
}

export interface BrowserLibrariesInputs {
  platform: Platform;
  /** The browser the node would use, from `nodeBrowserOf`. */
  browser: NodeBrowser;
  /** What asking that browser found; null when it was not asked. */
  probe: BrowserProbe | null;
  /** Playwright's install command for the libraries, or null where it cannot run (no apt-get or no installer). */
  install: string | null;
}

/**
 * The one rule: the libraries are missing only when the browser the node would use cannot start, by its own binary's
 * unresolved libraries or a failed quick launch. Playwright's list is only the command shown then: its dry run asks
 * for a desktop's worth of packages the headless shell never loads. Pure.
 */
export function browserLibrariesOf(i: BrowserLibrariesInputs): BrowserLibrariesHere {
  // macOS and Windows ship what the browser needs; only Linux leaves libraries to the system.
  if (i.platform !== 'linux') return { missing: false, install: null };
  if (!i.browser.ready) return { missing: null, install: null, until: 'installed' };
  const p = i.probe;
  if (!p) return { missing: null, install: null };
  if (p.unresolved && p.unresolved.length > 0) return { missing: true, install: i.install, unresolved: p.unresolved };
  if (p.launched === false) return { missing: true, install: i.install };
  if (p.launched === true || p.unresolved !== null) return { missing: false, install: null };
  return { missing: null, install: null };
}

/** The libraries `ldd` names as not found, from its output. Pure. */
export function unresolvedLibraries(lddOutput: string): string[] {
  const found = lddOutput.split('\n').flatMap((line) => {
    const m = /^\s*(\S+)\s+=>\s+not found\s*$/.exec(line);
    return m ? [m[1]!] : [];
  });
  return [...new Set(found)];
}

/** What is said when the browser cannot start for want of libraries. */
export const BROWSER_CANNOT_START = 'The browser does not start: some system libraries it needs are not installed, so the browser tools refuse on this node.';

/** Where Kestrel cannot tell. */
export const BROWSER_LIBRARIES_UNKNOWN = "Kestrel could not ask the browser whether it starts here. If it does not, install Chromium's libraries with your package manager.";

/** Before the browser is installed: there is nothing to ask yet. */
export const BROWSER_LIBRARIES_UNTIL_INSTALLED = `Kestrel checks the browser's libraries once the browser is installed, by asking it to start ("${NODE_BROWSER_COMMAND}" installs it, then checks).`;

/** The simulator on a worker node that is not a Mac: said instead of "has no screen", which is not why. */
export const notAMacRefusal = (name: string): string => `${name.trim() || 'This computer'} is not a Mac with Xcode. The simulator pane and the simulator tools need one.`;
