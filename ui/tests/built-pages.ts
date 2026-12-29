// The design pages the browser tests open, built once and served as a few files. Vite's development server sends every
// module by itself, over a thousand requests for each page a test opens, and a new tab has nothing cached: that was much
// of the time these tests took, and what is loaded on first use came later than a test's own timeout.
//
// A test file run by itself builds them. For many files, build them first (a build takes up to 3 GB of memory, too much
// for one in each file at a time) and name the folder in KESTREL_BUILT_PAGES, as CI's test-browser does:
//   node tests/built-pages.ts <folder> [test files…]
// With test files named it builds the pages they open, else every page. The package's `test` script (run.ts) does the same.
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const LISTINGS = 'design/listings/index.html';
/** The pages of the browser tests that open others than the listings harness's, which is what the rest open. */
const OPENS: Record<string, readonly string[]> = {
  'cards-layout-browser.test.ts': ['design/card-style-guide/index.html', 'design/scope-of-work/pane-built.html', 'design/nested-prs/built.html'],
  'overview-browser.test.ts': ['design/listings/overview.html'],
  'session-scroll-browser.test.ts': [],
};
export const PAGES: readonly string[] = [LISTINGS, ...Object.values(OPENS).flat()];

/** The design pages these test files open. */
export function pagesOf(files: readonly string[]): string[] {
  return [...new Set(files.filter((file) => file.endsWith('-browser.test.ts')).flatMap((file) => OPENS[basename(file)] ?? [LISTINGS]))];
}
const SHARED = { configFile: join(ROOT, 'design/design-review-docked/vite.config.mjs'), mode: 'development', logLevel: 'error' as const };

/** `built` is told how long each page took. */
export async function buildPages(outDir: string, pages: readonly string[], built?: (page: string, seconds: number) => void): Promise<void> {
  // React as in development, and the parts of the app that are only in a development build.
  process.env.NODE_ENV ??= 'development';
  const { build } = await import('vite');
  // One at a time: built together, pages share stylesheets, which then load in another order than the page imports them.
  for (const page of pages) {
    const started = performance.now();
    await build({ ...SHARED, build: { outDir, emptyOutDir: false, minify: false, reportCompressedSize: false, rollupOptions: { input: join(ROOT, page) } } });
    built?.(page, (performance.now() - started) / 1000);
  }
}

/** The pages the running test file opens, each at its own path in the repository, under `origin`. */
export async function servePages(pages = pagesOf([process.argv[1]!])): Promise<{ origin: string; close(): Promise<void> }> {
  const given = process.env.KESTREL_BUILT_PAGES;
  const outDir = given ? resolve(given) : await mkdtemp(join(tmpdir(), 'kestrel-pages-'));
  const clean = async () => { if (!given) await rm(outDir, { recursive: true, force: true }); };
  try {
    if (!given) await buildPages(outDir, pages);
    const missing = pages.filter((page) => !existsSync(join(outDir, page)));
    if (missing.length) throw new Error(`KESTREL_BUILT_PAGES names ${outDir}, which has no ${missing.join(', ')}. Build it with: node tests/built-pages.ts <folder>`);
    const { preview } = await import('vite');
    const server = await preview({ ...SHARED, appType: 'mpa', build: { outDir }, preview: { host: '127.0.0.1', port: 0 } });
    return {
      origin: `http://127.0.0.1:${(server.httpServer.address() as AddressInfo).port}`,
      close: async () => {
        await server.close();
        await clean();
      },
    };
  } catch (error) {
    await clean();
    throw error;
  }
}

if (import.meta.main) {
  const [folder, ...files] = process.argv.slice(2);
  if (!folder) throw new Error('Name the folder to build into: node tests/built-pages.ts <folder> [test files…]');
  await buildPages(resolve(folder), files.length ? pagesOf(files) : PAGES);
}
