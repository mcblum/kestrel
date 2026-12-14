// The browser a worker node drives for the `browser_*` tools (docs/designs/factories.md, sections 5, 14 and 15): the
// headless build of Chromium that Playwright's own installer puts into Kestrel's folder (`~/.kestrel/browser`), at the
// revision the bundled `playwright-core` was released with. The pin is written into the bundle at build time
// (`browser.json` beside `VERSION`, by make-node-bundle.mjs from `browserPinOf`), as `agents.json` and `tools.json` are,
// so an installed node knows it without a checkout. Nothing here installs anything: it says where the browser goes,
// how Playwright's installer is pointed there, and where the program ends up.
//
// Erasable TypeScript only: the build script imports this file with Node's type stripping.
/**
 * A path on a worker node, joined POSIX-style without `node:path`, so the page can import what this file says (through
 * node-facts.ts) in a browser build. A node is never Windows: it is reached over a Unix socket.
 */
const join = (...parts: string[]): string => parts.join('/').replace(/\/{2,}/g, '/');

/** The package the node drives the browser with, and whose installer it uses. Pinned to one exact version in server/package.json. */
export const PLAYWRIGHT_PACKAGE = 'playwright-core';

/** The build of Chromium installed: the headless shell, which needs no display and is smaller than the full browser. */
export const PINNED_BROWSER = 'chromium-headless-shell';

/** The file in the bundle, beside `VERSION`. */
export const BROWSER_PIN_FILE = 'browser.json';

/** The folder in Kestrel's data folder the browser is installed into. */
export const BROWSER_FOLDER_NAME = 'browser';

export interface BrowserPin {
  /** `playwright-core`'s version: the installer and the driver. */
  playwright: string;
  /** Playwright's revision of the headless shell: the folder it installs into is named by it. */
  revision: string;
  /** Chromium's own version, for what the node says. */
  browserVersion: string;
}

const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const REVISION = /^\d{1,8}$/;
const VERSIONISH = /^[0-9][0-9A-Za-z.-]{0,40}$/;

/**
 * The pin, from the server's package.json and `playwright-core`'s own browsers.json, as the build reads them. Throws
 * when `playwright-core` is not one exact version or its browsers.json has no headless shell.
 */
export function browserPinOf(serverPackage: { dependencies?: Record<string, string> }, browsersJson: { browsers?: readonly { name?: string; revision?: string; browserVersion?: string }[] }): BrowserPin {
  const playwright = serverPackage.dependencies?.[PLAYWRIGHT_PACKAGE];
  if (typeof playwright !== 'string' || !EXACT.test(playwright)) throw new Error(`${PLAYWRIGHT_PACKAGE} in server/package.json must be one exact version (it is ${playwright ?? 'missing'}).`);
  const shell = browsersJson.browsers?.find((b) => b.name === PINNED_BROWSER);
  if (!shell || typeof shell.revision !== 'string' || !REVISION.test(shell.revision) || typeof shell.browserVersion !== 'string' || !VERSIONISH.test(shell.browserVersion)) {
    throw new Error(`${PLAYWRIGHT_PACKAGE}'s browsers.json names no ${PINNED_BROWSER} with a revision and a version.`);
  }
  return { playwright, revision: shell.revision, browserVersion: shell.browserVersion };
}

/** The pin as the bundle carries it. */
export const browserPinText = (pin: BrowserPin): string => `${JSON.stringify({ playwright: pin.playwright, revision: pin.revision, browserVersion: pin.browserVersion }, null, 2)}\n`;

/** The pin a bundle carries, or null when the file is missing or not what the build writes. Never throws. */
export function parseBrowserPin(text: string | null): BrowserPin | null {
  if (text === null) return null;
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    const { playwright, revision, browserVersion } = raw;
    if (typeof playwright !== 'string' || !EXACT.test(playwright)) return null;
    if (typeof revision !== 'string' || !REVISION.test(revision)) return null;
    if (typeof browserVersion !== 'string' || !VERSIONISH.test(browserVersion)) return null;
    return { playwright, revision, browserVersion };
  } catch {
    return null;
  }
}

/** `~/.kestrel/browser`: where Playwright's installer is pointed (`PLAYWRIGHT_BROWSERS_PATH`). Programs only. */
export const browserFolder = (dataDir: string): string => join(dataDir, BROWSER_FOLDER_NAME);

/** The folder the pinned revision is installed into, as Playwright's installer names it. */
export const pinnedBrowserDir = (folder: string, pin: BrowserPin): string => join(folder, `chromium_headless_shell-${pin.revision}`);

/** The file Playwright's installer writes last, once the browser is all there. */
export const installedMarker = (dir: string): string => join(dir, 'INSTALLATION_COMPLETE');

/** Where the program is inside the pinned folder, as Playwright lays it out, by platform and architecture; null where it ships none. */
export function pinnedBrowserProgram(folder: string, pin: BrowserPin, platform: 'mac' | 'windows' | 'linux', arch: string): string | null {
  const layout: Record<string, readonly string[]> = {
    'linux-x64': ['chrome-headless-shell-linux64', 'chrome-headless-shell'],
    'linux-arm64': ['chrome-headless-shell-linux-arm64', 'chrome-headless-shell'],
    'mac-x64': ['chrome-headless-shell-mac-x64', 'chrome-headless-shell'],
    'mac-arm64': ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell'],
    'windows-x64': ['chrome-headless-shell-win64', 'chrome-headless-shell.exe'],
  };
  const parts = layout[`${platform}-${arch}`];
  return parts ? join(pinnedBrowserDir(folder, pin), ...parts) : null;
}

/** Playwright's installer, as it is run with the bundle's Node: `node <playwright-core>/cli.js install …`, never with sudo. */
export const browserInstallArgs = (cli: string): string[] => [cli, 'install', '--only-shell', '--no-progress', 'chromium'];

/** The environment the installer runs in: pointed at Kestrel's folder, so nothing lands in the user's own caches. */
export const browserInstallEnv = (env: Record<string, string | undefined>, folder: string): Record<string, string | undefined> => ({ ...env, PLAYWRIGHT_BROWSERS_PATH: folder });

/**
 * Playwright's installer for the system libraries the browser needs (Debian and Ubuntu: it uses apt-get), shown only when
 * the browser itself cannot start (`browserLibrariesOf`). Only an administrator may run it: shown as it is typed, run on
 * the person's yes.
 */
export const browserLibrariesCommand = (node: string, cli: string): string => `sudo ${node} ${cli} install-deps ${PINNED_BROWSER}`;
