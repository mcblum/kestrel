// The listings harness (design/listings/: the production pages with offline data) in a browser, for the tests that share it:
// importing this serves the harness for the file's tests and stops it after them.
//
// The browser is Playwright's pinned headless Chromium (install it with
// `node server/node_modules/playwright-core/cli.js install --only-shell chromium`) or the one KESTREL_TEST_CHROMIUM
// names. With none it is skipped and says why, except where KESTREL_REQUIRE_BROWSER_TESTS is set (CI), where it fails.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { servePages } from './built-pages.ts';

const require = createRequire(new URL('../../server/package.json', import.meta.url));
const required = !!process.env.KESTREL_REQUIRE_BROWSER_TESTS;
const HARNESS = fileURLToPath(new URL('../../design/listings/vite.config.mjs', import.meta.url));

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
let pages: Awaited<ReturnType<typeof servePages>> | undefined;
/** The harness's page; '' until the tests start. */
export let url = '';

before(async () => {
  if (skip) return;
  if ('missing' in found) throw new Error(found.missing);
  pages = await servePages();
  url = `${pages.origin}/design/listings/`;
});

after(async () => {
  await browser?.close();
  await pages?.close();
});
