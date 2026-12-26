// The listings harness (design/listings/: the production pages with offline data) in a browser, for the tests that share it:
// importing this serves the harness for the file's tests and stops it after them.
//
// The browser is Playwright's pinned headless Chromium (install it with
// `node server/node_modules/playwright-core/cli.js install --only-shell chromium`) or the one KESTREL_TEST_CHROMIUM
// names. With none it is skipped and says why, except where KESTREL_REQUIRE_BROWSER_TESTS is set (CI), where it fails.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../../server/package.json', import.meta.url));
const required = !!process.env.KESTREL_REQUIRE_BROWSER_TESTS;
const HARNESS = fileURLToPath(new URL('../../design/listings/vite.config.mjs', import.meta.url));
const WARM_UP_MS = 120_000;

type Browser = { close(): Promise<void>; newPage(options: object): Promise<any> };

/** The browser, or why there is none. Playwright finds its own pinned headless Chromium when none is named. */
async function launch(): Promise<{ browser: Browser } | { missing: string }> {
  if (!existsSync(HARNESS)) return { missing: 'The listings harness (design/listings/) is not in this copy of the source.' };
  const named = process.env.KESTREL_TEST_CHROMIUM;
  if (named && !existsSync(named)) return { missing: `KESTREL_TEST_CHROMIUM names ${named}, which is not there.` };
  try {
    return { browser: await require('playwright-core').chromium.launch(named ? { executablePath: named } : {}) };
  } catch (error) {
    return { missing: `No headless Chromium could be started for the listings harness (${(error as Error).message.split('\n')[0]}). Install it with: node server/node_modules/playwright-core/cli.js install --only-shell chromium (or set KESTREL_TEST_CHROMIUM).` };
  }
}

const found = await launch();
export const browser = 'browser' in found ? found.browser : undefined;
export const skip = 'missing' in found && !required ? found.missing : false;
let vite: { close(): Promise<void>; httpServer: { address(): AddressInfo | string | null } | null } | undefined;
/** The harness's page; '' until the tests start. */
export let url = '';

before(async () => {
  if (skip) return;
  if ('missing' in found) throw new Error(found.missing);
  const { createServer } = await import('vite');
  const server = await createServer({ configFile: HARNESS, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
  await server.listen();
  vite = server;
  url = `http://127.0.0.1:${(server.httpServer!.address() as AddressInfo).port}/design/listings/`;
  // The first load waits for Vite to prepare the harness's dependencies, which takes longer than a test's own timeout on
  // a cold CI runner. Load it once here so every test opens a page that is ready.
  const tab = await browser!.newPage();
  try {
    await tab.goto(`${url}?page=sessions`, { timeout: WARM_UP_MS });
    await tab.locator('.review-queue-selection').first().waitFor({ timeout: WARM_UP_MS });
  } finally {
    await tab.close();
  }
});

after(async () => {
  await browser?.close();
  await vite?.close();
});
