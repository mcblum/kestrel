// Where a worker node finds its browser: the pin its bundle carries (else the checkout's), and its Browser setting.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { memorySettings } from '../suggestions/prefs.ts';
import { browserPinText } from '@kestrel/agent-contract/shared/node-browser';
import { nodeInstallPaths } from '@kestrel/agent-contract/shared/node-service';
import { browserPin, locateNodeBrowser, NODE_BROWSER_KEY, NodeBrowserSetting, playwrightCli } from './locate.ts';

const HOME = '/home/k';
const PIN = { playwright: '1.65.2', revision: '1255', browserVersion: '159.0.8154.6' };

describe('the pin', () => {
  test("an installed bundle's browser.json wins", () => {
    const file = join(nodeInstallPaths(HOME).current, 'browser.json');
    expect(browserPin(HOME, (path) => (path === file ? browserPinText(PIN) : null))).toEqual(PIN);
  });

  test("a checkout has no bundle: the pin is read the way the build writes it, from this server's playwright-core", () => {
    const pin = browserPin(HOME, (path) => (path.endsWith('browser.json') ? null : readFileSync(path, 'utf8')));
    expect(pin).toMatchObject({ playwright: expect.stringMatching(/^\d+\.\d+\.\d+$/), revision: expect.stringMatching(/^\d+$/) });
    expect(playwrightCli()).toMatch(/cli\.js$/);
  });

  test('nothing readable: no pin', () => {
    expect(browserPin(HOME, () => null)).toBeNull();
  });
});

describe('locateNodeBrowser', () => {
  test("looks in Kestrel's folder for the pinned one, or uses the setting", () => {
    const seen: string[] = [];
    const none = locateNodeBrowser({ dataDir: join(HOME, '.kestrel'), home: HOME, setting: '', platform: 'linux', arch: 'x64', pin: PIN, exists: (p) => (seen.push(p), false) });
    expect(none).toMatchObject({ ready: false, why: 'not-installed' });
    expect(seen[0]).toBe(join(HOME, '.kestrel', 'browser', 'chromium_headless_shell-1255', 'INSTALLATION_COMPLETE'));
    expect(locateNodeBrowser({ dataDir: join(HOME, '.kestrel'), home: HOME, setting: '/usr/bin/chromium', platform: 'linux', arch: 'x64', pin: PIN, exists: () => true })).toMatchObject({ ready: true, source: 'setting' });
  });
});

describe('NodeBrowserSetting', () => {
  test('stored through the settings store, read once, known at once after a write', async () => {
    const store = memorySettings();
    const setting = new NodeBrowserSetting(store);
    expect(setting.known()).toBe('');
    expect(await setting.current()).toBe('');
    await setting.set('/usr/bin/chromium');
    expect(setting.known()).toBe('/usr/bin/chromium');
    expect(await new NodeBrowserSetting(store).current()).toBe('/usr/bin/chromium');
  });

  test('a stored value that is not a full path, or unreadable, is the pinned browser', async () => {
    for (const raw of ['{"path":"chromium"}', 'not json', '{"path":3}']) {
      const store = memorySettings();
      await store.putSetting(NODE_BROWSER_KEY, raw);
      expect(await new NodeBrowserSetting(store).current()).toBe('');
    }
  });
});
