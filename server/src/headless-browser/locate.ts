// Where a worker node finds its browser (shared/node-browser-state.ts says which one, by one rule): the pin the installed
// bundle carries (`browser.json` beside `VERSION`; in a checkout, which has no bundle, the same function the build writes
// it from), Playwright's own installer inside the bundled `playwright-core`, and the node's Browser setting, kept on the
// node through the Persistence facade as one setting (`NODE_SETTINGS.browserPath`).
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BROWSER_PIN_FILE, browserFolder, browserPinOf, parseBrowserPin, PLAYWRIGHT_PACKAGE, type BrowserPin } from '@kestrel/agent-contract/shared/node-browser';
import { nodeBrowserOf, type NodeBrowser } from '@kestrel/agent-contract/shared/node-browser-state';
import { nodeInstallPaths } from '@kestrel/agent-contract/shared/node-service';
import { BROWSER_PATH_MAX } from '@kestrel/agent-contract/shared/computer-settings';
import type { Platform } from '@kestrel/agent-contract/shared/platform';
import { memorySettings, type SettingStore } from '../suggestions/prefs.ts';

const readText = (path: string): string | null => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
};

const requireHere = createRequire(import.meta.url);

/** `playwright-core`'s folder: beside the bundled server on a node, in node_modules in a checkout. Null when it is not there. */
export function playwrightDir(): string | null {
  try {
    return dirname(requireHere.resolve(`${PLAYWRIGHT_PACKAGE}/package.json`));
  } catch {
    return null;
  }
}

/** Playwright's command line (its installer and its check of the system's libraries), or null. */
export function playwrightCli(dir: string | null = playwrightDir()): string | null {
  const cli = dir ? join(dir, 'cli.js') : null;
  return cli && existsSync(cli) ? cli : null;
}

/** The pin from a checkout: server/package.json and playwright-core's own browsers.json. Null when either cannot be read. */
function checkoutPin(read: (path: string) => string | null): BrowserPin | null {
  const dir = playwrightDir();
  const serverPackage = read(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json'));
  const browsers = dir ? read(join(dir, 'browsers.json')) : null;
  if (!serverPackage || !browsers) return null;
  try {
    return browserPinOf(JSON.parse(serverPackage) as { dependencies?: Record<string, string> }, JSON.parse(browsers) as { browsers?: [] });
  } catch {
    return null;
  }
}

/** The pin this node installs and drives. `read` is for tests. */
export function browserPin(home: string, read: (path: string) => string | null = readText): BrowserPin | null {
  return parseBrowserPin(read(join(nodeInstallPaths(home).current, BROWSER_PIN_FILE))) ?? checkoutPin(read);
}

/** Which browser the node drives now, by the one rule. Pure but for the file checks. */
export function locateNodeBrowser(i: { dataDir: string; home: string; setting: string; platform: Platform; arch: string; exists?: (path: string) => boolean; pin?: BrowserPin | null }): NodeBrowser {
  return nodeBrowserOf({ setting: i.setting, pin: i.pin === undefined ? browserPin(i.home) : i.pin, folder: browserFolder(i.dataDir), platform: i.platform, arch: i.arch, exists: i.exists ?? existsSync });
}

export const NODE_BROWSER_KEY = 'node-browser';

/** The node's Browser setting: the path of another Chromium to drive instead of the pinned one, or '' for the pinned one. */
export class NodeBrowserSetting {
  private value: string | null = null;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly store: SettingStore = memorySettings()) {}

  async current(): Promise<string> {
    if (this.value !== null) return this.value;
    const raw = await this.store.getSetting(NODE_BROWSER_KEY);
    let path = '';
    try {
      const parsed = raw ? (JSON.parse(raw) as { path?: unknown }) : {};
      path = typeof parsed.path === 'string' && parsed.path.length <= BROWSER_PATH_MAX && (parsed.path === '' || isAbsolute(parsed.path)) ? parsed.path : '';
    } catch {
      path = ''; // unreadable: the pinned browser, and the next write replaces it
    }
    this.value = path;
    return path;
  }

  /** The value as last read: what a call made in the same breath reads (the tools ask at every call, synchronously). */
  known(): string {
    return this.value ?? '';
  }

  set(path: string): Promise<void> {
    const work = this.writes.then(async () => {
      await this.store.putSetting(NODE_BROWSER_KEY, JSON.stringify({ path }));
      this.value = path;
    });
    this.writes = work.catch(() => undefined);
    return work;
  }
}
