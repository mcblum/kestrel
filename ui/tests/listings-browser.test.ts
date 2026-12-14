// The listing standard (docs/designs/listings.md) on the production pages, in light and dark, wide and narrow.
// Run against the listings harness: `ui/node_modules/.bin/vite --config design/listings/vite.config.mjs`, then
// KESTREL_LISTINGS_TEST_UI=http://127.0.0.1:5173/design/listings/ and KESTREL_LISTINGS_TEST_CHROMIUM=<a Chromium>.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const url = process.env.KESTREL_LISTINGS_TEST_UI;
const executablePath = process.env.KESTREL_LISTINGS_TEST_CHROMIUM;
const require = createRequire(new URL('../../server/package.json', import.meta.url));
const skip = !url || !executablePath;
const INSET = 12;
const WIDE = 1100;
const NARROW = 430;

type Box = { x: number; y: number; width: number; height: number };
const right = (b: Box) => b.x + b.width;
const bottom = (b: Box) => b.y + b.height;

async function open(chromium: any, page: string, theme: string, width: number) {
  const browser = await chromium.launch({ executablePath });
  const tab = await browser.newPage({ viewport: { width, height: 800 } });
  tab.setDefaultTimeout(8_000);
  const errors: Error[] = [];
  tab.on('pageerror', (error: Error) => errors.push(error));
  await tab.goto(`${url}?page=${page}&theme=${theme}`);
  await tab.locator('.review-queue-selection').first().waitFor();
  return { browser, tab, errors };
}

/** Select all sits over the row checkboxes, and each end of a row keeps the inset from its background. */
async function checkInsets(tab: any, rowSelector: string, checkEnds = true) {
  const all = await tab.locator('.review-queue-selection .listing-check').first().boundingBox();
  const row = tab.locator(rowSelector).first();
  const rowBox = await row.boundingBox();
  const check = await row.locator('.listing-check').first().boundingBox();
  assert.ok(Math.abs(all.x - check.x) <= 1, `Select all at ${all.x}, the row's checkbox at ${check.x}`);
  assert.ok(check.x - rowBox.x >= INSET - 1, `the row's checkbox is ${check.x - rowBox.x}px inside its row`);
  assert.ok(Math.abs(check.y + check.height / 2 - (rowBox.y + rowBox.height / 2)) <= 1, 'the row checkbox is vertically centered');
  if (!checkEnds) return;
  // The rightmost text, checkbox, icon or control drawn in the row, not the cells that hold them.
  const ends = await row.evaluate((el: Element) => {
    const r = el.getBoundingClientRect();
    let last = 0;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const b of range.getClientRects()) if (b.width) last = Math.max(last, b.right);
    }
    for (const child of el.querySelectorAll('input, svg, button, select')) {
      const b = child.getBoundingClientRect();
      if (b.width && b.height) last = Math.max(last, b.right);
    }
    return { right: r.right, last };
  });
  assert.ok(ends.right - ends.last >= INSET - 1, `the row's last content is ${ends.right - ends.last}px from its end`);
}

for (const theme of ['light', 'dark']) {
  for (const width of [WIDE, NARROW]) {
    const size = width === WIDE ? 'wide' : 'narrow';

    test(`Sessions search sits in the selection bar (${theme}, ${size})`, { skip }, async () => {
      const { chromium } = require('playwright-core');
      const { browser, tab, errors } = await open(chromium, 'sessions', theme, width);
      try {
        const bar = await tab.locator('.listing-bar').boundingBox();
        const search = tab.getByRole('textbox', { name: 'Search sessions' });
        const field = await search.boundingBox();
        if (width === WIDE) {
          assert.ok(field.y >= bar.y && bottom(field) <= bottom(bar), 'the search is inside the bar');
          const count = await tab.locator('.listing-count').boundingBox();
          const action = await tab.getByRole('button', { name: 'Archive' }).boundingBox();
          assert.ok(field.x > right(count) && right(field) < action.x, 'between the count and the action');
        } else {
          const gray = await tab.locator('.listing-bar .listing-check').first().boundingBox();
          assert.ok(bottom(field) < gray.y, 'the search is on its own row above the bar');
        }
        const tabs = await tab.getByRole('group', { name: 'Filter by status' }).boundingBox();
        assert.ok(Math.abs(bar.y - bottom(tabs) - 8) <= 1, 'the status tabs sit 8px above the controls');
        const table = await tab.locator('.stable').boundingBox();
        assert.ok(Math.abs(table.y - bottom(bar) - 8) <= 1, 'the table starts 8px below the controls');
        const title = await tab.locator('.stable .trow-title').first().boundingBox();
        const metadata = await tab.locator('.stable .trow-sub').first().boundingBox();
        assert.ok(Math.abs(title.x - metadata.x) <= 1, 'the title and metadata share the same left edge');
        // At narrow widths the session table keeps its columns and scrolls sideways, as drawn.
        await checkInsets(tab, '.stable .trow', width === WIDE);

        // Shift-range, Select all's mixed state and the split button.
        const checks = tab.locator('.stable .trow .listing-check');
        await checks.nth(0).click();
        await checks.nth(2).click({ modifiers: ['Shift'] });
        assert.equal(await tab.locator('.listing-count').textContent(), '3 selected');
        assert.equal(await tab.locator('.listing-bar > .listing-check').evaluate((el: HTMLInputElement) => el.indeterminate), true);
        await tab.getByRole('button', { name: 'More actions for selected sessions' }).click();
        await tab.getByRole('menu').waitFor();
        await tab.keyboard.press('Escape');

        // Nothing matching keeps the bar and its search; the query and focus survive a change of width.
        await search.fill('no session is called this');
        await tab.getByText('No sessions match').first().waitFor();
        assert.equal(await search.isVisible(), true);
        await tab.setViewportSize({ width: width === WIDE ? NARROW : WIDE, height: 800 });
        assert.equal(await search.inputValue(), 'no session is called this');
        assert.equal(await search.evaluate((el: Element) => el === document.activeElement), true);
        await search.fill('');
        await tab.locator('.stable .trow').first().waitFor();
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
    });

    for (const [page, row] of [['tickets', '.inbox-row'], ['code-reviews', '.inbox-row'], ['pull-requests', '.inbox-row'], ['storage', '.storage-table tbody tr'], ['runs', '.runs-table tbody tr'], ['mcp', '.mcp-import-table tbody tr']] as const) {
      test(`${page} rows, header and bar share the listing inset (${theme}, ${size})`, { skip }, async () => {
        const { chromium } = require('playwright-core');
        const { browser, tab, errors } = await open(chromium, page, theme, width);
        try {
          await checkInsets(tab, row);
          // A page with a filter toolbar keeps its search there, never in the bar.
          assert.equal(await tab.locator('.review-queue-selection .inbox-search').count(), 0);
          const action = await tab.locator('.review-queue-selection .listing-action-split, .review-queue-selection > button').last().boundingBox();
          const bar = await tab.locator('.review-queue-selection').first().boundingBox();
          assert.ok(right(bar) - right(action) >= INSET - 1, `the action is ${right(bar) - right(action)}px from the bar's end`);
          assert.deepEqual(errors, []);
        } finally {
          await browser.close();
        }
      });
    }
  }
}
