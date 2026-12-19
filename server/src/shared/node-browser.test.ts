import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  browserFolder,
  browserInstallArgs,
  browserInstallEnv,
  browserLibrariesCommand,
  browserPinOf,
  browserPinText,
  installedMarker,
  parseBrowserPin,
  pinnedBrowserDir,
  pinnedBrowserProgram,
  type BrowserPin,
} from '@kestrel/agent-contract/shared/node-browser';
import {
  browserFact,
  browserStatusLine,
  nodeBrowserOf,
  nodeBrowserStatus,
  noBrowserRefusal,
  notAMacRefusal,
  type NodeBrowser,
  type NodeBrowserInputs,
} from '@kestrel/agent-contract/shared/node-browser-state';

const PIN: BrowserPin = { playwright: '1.65.2', revision: '1255', browserVersion: '159.0.8154.6' };
const BROWSERS = { browsers: [{ name: 'chromium', revision: '1300', browserVersion: '159.0.8154.6' }, { name: 'chromium-headless-shell', revision: '1255', browserVersion: '159.0.8154.6' }] };
const FOLDER = join('/home/k/.kestrel', 'browser');

describe('the browser pin the bundle carries', () => {
  test('is read from the exact playwright-core version and its headless shell, as the build writes it', () => {
    const pin = browserPinOf({ dependencies: { 'playwright-core': '1.65.2' } }, BROWSERS);
    expect(pin).toEqual(PIN);
    expect(parseBrowserPin(browserPinText(pin))).toEqual(pin);
  });

  test('a range or a missing headless shell stops the build, saying which', () => {
    expect(() => browserPinOf({ dependencies: { 'playwright-core': '^1.65.2' } }, BROWSERS)).toThrow('must be one exact version (it is ^1.65.2)');
    expect(() => browserPinOf({ dependencies: {} }, BROWSERS)).toThrow('(it is missing)');
    expect(() => browserPinOf({ dependencies: { 'playwright-core': '1.65.2' } }, { browsers: [BROWSERS.browsers[0]!] })).toThrow('names no chromium-headless-shell');
  });

  test('a pin file that is missing or not what the build writes is no pin', () => {
    expect(parseBrowserPin(null)).toBeNull();
    expect(parseBrowserPin('not json')).toBeNull();
    expect(parseBrowserPin(JSON.stringify({ ...PIN, revision: '../1255' }))).toBeNull();
    expect(parseBrowserPin(JSON.stringify({ ...PIN, playwright: 'latest' }))).toBeNull();
  });
});

describe('where the pinned browser lives', () => {
  test("in Kestrel's own folder, laid out as Playwright's installer lays it out", () => {
    expect(browserFolder('/home/k/.kestrel')).toBe(FOLDER);
    expect(pinnedBrowserDir(FOLDER, PIN)).toBe(join(FOLDER, 'chromium_headless_shell-1255'));
    expect(installedMarker(pinnedBrowserDir(FOLDER, PIN))).toBe(join(FOLDER, 'chromium_headless_shell-1255', 'INSTALLATION_COMPLETE'));
  });

  test.each([
    ['linux', 'x64', ['chrome-headless-shell-linux64', 'chrome-headless-shell']],
    ['linux', 'arm64', ['chrome-headless-shell-linux-arm64', 'chrome-headless-shell']],
    ['mac', 'x64', ['chrome-headless-shell-mac-x64', 'chrome-headless-shell']],
    ['mac', 'arm64', ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell']],
    ['windows', 'x64', ['chrome-headless-shell-win64', 'chrome-headless-shell.exe']],
  ] as const)('%s on %s', (platform, arch, parts) => {
    expect(pinnedBrowserProgram(FOLDER, PIN, platform, arch)).toBe(join(FOLDER, 'chromium_headless_shell-1255', ...parts));
  });

  test('a system Playwright ships no build for has none', () => {
    expect(pinnedBrowserProgram(FOLDER, PIN, 'windows', 'arm64')).toBeNull();
    expect(pinnedBrowserProgram(FOLDER, PIN, 'linux', 'ia32')).toBeNull();
  });
});

describe("Playwright's own installer and library install", () => {
  test('the install is pointed at the folder through its environment, never global, never with sudo', () => {
    expect(browserInstallArgs('/b/cli.js')).toEqual(['/b/cli.js', 'install', '--only-shell', '--no-progress', 'chromium']);
    expect(browserInstallEnv({ PATH: '/usr/bin' }, FOLDER)).toEqual({ PATH: '/usr/bin', PLAYWRIGHT_BROWSERS_PATH: FOLDER });
  });

  test("only the libraries' install is the administrator's: Playwright's command, shown when the browser cannot start", () => {
    expect(browserLibrariesCommand('/b/node', '/b/cli.js')).toBe('sudo /b/node /b/cli.js install-deps chromium-headless-shell');
  });
});

describe('which browser a node drives: one rule', () => {
  const pinned = pinnedBrowserProgram(FOLDER, PIN, 'linux', 'x64')!;
  const marker = installedMarker(pinnedBrowserDir(FOLDER, PIN));
  const inputs = (over: Partial<NodeBrowserInputs> = {}): NodeBrowserInputs => ({ setting: '', pin: PIN, folder: FOLDER, platform: 'linux', arch: 'x64', exists: () => false, ...over });

  test('the pinned one once its installer finished', () => {
    expect(nodeBrowserOf(inputs({ exists: (p) => p === pinned || p === marker }))).toEqual({ ready: true, source: 'pinned', program: pinned, version: '159.0.8154.6' });
    // A program with no marker is an install cut short: not used.
    expect(nodeBrowserOf(inputs({ exists: (p) => p === pinned }))).toEqual({ ready: false, why: 'not-installed', program: pinned });
  });

  test('the Browser setting wins whenever it names something, and says so when that is not there', () => {
    const everything = inputs({ setting: '/usr/bin/chromium', exists: () => true });
    expect(nodeBrowserOf(everything)).toEqual({ ready: true, source: 'setting', program: '/usr/bin/chromium', version: null });
    expect(nodeBrowserOf({ ...everything, exists: (p) => p !== '/usr/bin/chromium' })).toEqual({ ready: false, why: 'setting-missing', program: '/usr/bin/chromium' });
  });

  test('no pin, or no build for this system: the setting is the only way', () => {
    expect(nodeBrowserOf(inputs({ pin: null }))).toEqual({ ready: false, why: 'no-build', program: null });
    expect(nodeBrowserOf(inputs({ arch: 'ia32' }))).toEqual({ ready: false, why: 'no-build', program: null });
  });
});

describe('every sentence about it comes from that rule', () => {
  const ready: NodeBrowser = { ready: true, source: 'pinned', program: '/p/chrome-headless-shell', version: '159.0.8154.6' };
  const own: NodeBrowser = { ready: true, source: 'setting', program: '/usr/bin/chromium', version: null };
  const none = { ready: false, why: 'not-installed', program: '/p/chrome-headless-shell' } as const;
  const gone = { ready: false, why: 'setting-missing', program: '/usr/bin/chromium' } as const;
  const noBuild = { ready: false, why: 'no-build', program: null } as const;

  test("status's line and the node page's fact", () => {
    expect(browserStatusLine(nodeBrowserStatus(ready, 'linux'))).toBe('Browser: Chromium 159.0.8154.6 headless, installed by Kestrel.');
    expect(browserStatusLine(nodeBrowserStatus(own, 'linux'))).toBe('Browser: /usr/bin/chromium (the Browser setting).');
    expect(browserStatusLine(nodeBrowserStatus(none, 'linux'))).toBe('Browser: not available. Not installed. Run "kestrel node browser" to install it. Without it the browser tools (browser_navigate and the rest) refuse on this node.');
    expect(browserFact(nodeBrowserStatus(ready, 'linux'))).toBe('Chromium 159.0.8154.6 headless, installed by Kestrel.');
    expect(browserFact(nodeBrowserStatus(none, 'linux'))).toMatch(/^Not available\. Not installed\./);
    expect(nodeBrowserStatus(gone, 'linux').why).toContain('names /usr/bin/chromium, which is not there');
    expect(nodeBrowserStatus(noBuild, 'linux').why).toContain('no build for this architecture');
    expect(nodeBrowserStatus(noBuild, 'windows').why).toContain('no build for this system');
  });

  test("the tools' refusal names the node and the command to run there", () => {
    expect(noBrowserRefusal('Worker node 1', none)).toBe('Worker node 1 has no browser installed. Run "kestrel node browser" there to install it, then try again.');
    expect(noBrowserRefusal('Worker node 1', gone)).toContain('at the path its Browser setting names (/usr/bin/chromium)');
    expect(noBrowserRefusal('Worker node 1', noBuild)).toContain("Kestrel's pinned Chromium has no build for it");
    expect(noBrowserRefusal('  ', none)).toMatch(/^This worker node has no browser/);
  });

  test('the simulator on a computer that is not a Mac says why, not "has no screen"', () => {
    expect(notAMacRefusal('Worker node 1')).toBe('Worker node 1 is not a Mac with Xcode. The simulator pane and the simulator tools need one.');
  });
});
