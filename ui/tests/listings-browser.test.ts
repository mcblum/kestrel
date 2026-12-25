// The listing standard (docs/designs/listings.md) on the production pages, in light and dark, wide and narrow: every row,
// header and selection bar keeps its content the listing inset from its background's edges. It opens the listings
// harness (design/listings/, the production pages with offline data), which it starts itself; the public copy of the
// source has none and skips. A new listing is covered by adding its page to the harness and its row to the list below.
//
// The browser is Playwright's pinned headless Chromium (install it with
// `node server/node_modules/playwright-core/cli.js install --only-shell chromium`) or the one KESTREL_TEST_CHROMIUM
// names. With none it is skipped and says why, except where KESTREL_REQUIRE_BROWSER_TESTS is set (CI), where it fails.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../../server/package.json', import.meta.url));
const required = !!process.env.KESTREL_REQUIRE_BROWSER_TESTS;
const HARNESS = fileURLToPath(new URL('../../design/listings/vite.config.mjs', import.meta.url));
const INSET = 12;
const WIDE = 1100;
const NARROW = 430;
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
    return { missing: `No headless Chromium could be started for the listing tests (${(error as Error).message.split('\n')[0]}). Install it with: node server/node_modules/playwright-core/cli.js install --only-shell chromium (or set KESTREL_TEST_CHROMIUM).` };
  }
}

const found = await launch();
const browser = 'browser' in found ? found.browser : undefined;
const skip = 'missing' in found && !required ? found.missing : false;
let vite: { close(): Promise<void>; httpServer: { address(): AddressInfo | string | null } | null } | undefined;
let url = '';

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

type Box = { x: number; y: number; width: number; height: number };
const right = (b: Box) => b.x + b.width;
const bottom = (b: Box) => b.y + b.height;

async function open(page: string, theme: string, width: number) {
  const tab = await browser!.newPage({ viewport: { width, height: 800 } });
  tab.setDefaultTimeout(8_000);
  const errors: Error[] = [];
  tab.on('pageerror', (error: Error) => errors.push(error));
  await tab.goto(`${url}?page=${page}&theme=${theme}`);
  await tab.locator('.review-queue-selection').first().waitFor();
  return { tab, errors, close: () => tab.close() };
}

/** Select all sits over the row checkboxes, and each end of a row keeps the inset from its background. */
async function checkInsets(tab: any, rowSelector: string, centeredOn = rowSelector) {
  const all = await tab.locator('.review-queue-selection .listing-check').first().boundingBox();
  const row = tab.locator(rowSelector).first();
  const rowBox = await row.boundingBox();
  const check = await row.locator('.listing-check').first().boundingBox();
  assert.ok(Math.abs(all.x - check.x) <= 1, `Select all at ${all.x}, the row's checkbox at ${check.x}`);
  assert.ok(check.x - rowBox.x >= INSET - 1, `the row's checkbox is ${check.x - rowBox.x}px inside its row`);
  // Centered on the row, or on the part of it that holds the title where other facts sit under that.
  const middle = await tab.locator(centeredOn).first().boundingBox();
  assert.ok(Math.abs(check.y + check.height / 2 - (middle.y + middle.height / 2)) <= 1, 'the row checkbox is vertically centered');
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

/** Hovered, the row's hover background (the row's own, or a box inside it that paints one) keeps every control and
 *  text the listing inset from its left and right edges: a select or button may never touch the hover state. */
async function checkHovered(tab: any, rowSelector: string) {
  const row = tab.locator(rowSelector).first();
  await row.hover({ position: { x: 4, y: 4 } });
  const gaps = await row.evaluate((el: Element) => {
    const painted = (node: Element) => { const c = getComputedStyle(node).backgroundColor; return c !== 'transparent' && !/rgba\(.*, 0\)$/.test(c); };
    const backgrounds = [el, ...el.querySelectorAll('*')].filter((node) => painted(node) && node.getBoundingClientRect().width > el.getBoundingClientRect().width * 0.9);
    const bg = (backgrounds[0] ?? el).getBoundingClientRect();
    let first = Infinity, last = -Infinity;
    for (const child of el.querySelectorAll('input, svg, button, select, label')) {
      const b = child.getBoundingClientRect();
      if (!b.width || !b.height) continue;
      first = Math.min(first, b.left); last = Math.max(last, b.right);
    }
    return { left: first - bg.left, right: bg.right - last };
  });
  assert.ok(gaps.left >= INSET - 1, `hovered, the first control is ${gaps.left}px from the hover background's left edge`);
  assert.ok(gaps.right >= INSET - 1, `hovered, the last control is ${gaps.right}px from the hover background's right edge`);
}

/** A read-only row (no checkbox, no bar): its first and last text or icon keep the listing inset from the row's edges. */
async function checkTextEnds(tab: any, rowSelector: string) {
  const ends = await tab.locator(rowSelector).first().evaluate((el: Element) => {
    const r = el.getBoundingClientRect();
    let first = Infinity, last = -Infinity;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const b of range.getClientRects()) if (b.width) { first = Math.min(first, b.left); last = Math.max(last, b.right); }
    }
    for (const child of el.querySelectorAll('svg')) {
      const b = child.getBoundingClientRect();
      if (b.width && b.height) { first = Math.min(first, b.left); last = Math.max(last, b.right); }
    }
    return { left: first - r.left, right: r.right - last };
  });
  assert.ok(ends.left >= INSET - 1, `the row's first content is ${ends.left}px from its start`);
  assert.ok(ends.right >= INSET - 1, `the row's last content is ${ends.right}px from its end`);
}

for (const theme of ['light', 'dark']) {
  test(`Factories keeps 11 failures until acknowledged individually or together (${theme})`, { skip }, async () => {
    const tab = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    tab.setDefaultTimeout(8000);
    try {
      await tab.goto(`${url}?page=failures&theme=${theme}`);
      const badge = tab.locator('.side-link.active .pr-count');
      const rows = tab.locator('.failed-run');
      await rows.first().locator('a').hover();
      assert.equal(await badge.innerText(), '11');
      assert.equal(await rows.count(), 10);
      await tab.getByRole('button', { name: 'Show more' }).click();
      assert.equal(await rows.count(), 11);
      await rows.last().getByRole('button').click();
      await tab.getByRole('button', { name: 'Acknowledge all (10)' }).waitFor();
      assert.equal(await badge.innerText(), '10');
      await tab.getByRole('button', { name: 'Acknowledge all (10)' }).click();
      await badge.waitFor({ state: 'detached' });
      assert.equal(await rows.locator('button').count(), 0);
      assert.equal(await rows.count(), 11);
    } finally {
      await tab.close();
    }
  });

  test(`On a touch screen one tap acknowledges one failure, without opening its run (${theme})`, { skip }, async () => {
    const tab = await browser!.newPage({ viewport: { width: 1024, height: 900 }, hasTouch: true, isMobile: true });
    tab.setDefaultTimeout(8000);
    try {
      await tab.goto(`${url}?page=failures&theme=${theme}`);
      const rows = tab.locator('.failed-run');
      await rows.first().waitFor();
      assert.equal(await tab.evaluate(() => matchMedia('(hover: none)').matches), true);
      const button = rows.first().getByRole('button');
      assert.equal(await button.evaluate((el: Element) => getComputedStyle(el).opacity), '1');
      const box = await button.boundingBox();
      const address = tab.url();
      await tab.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await tab.getByRole('button', { name: 'Acknowledge all (10)' }).waitFor();
      assert.equal(await rows.first().getByRole('button').count(), 0);
      assert.equal(tab.url(), address, 'the run was not opened');
    } finally {
      await tab.close();
    }
  });

  test(`Bearings' spending: Work starts at one edge, in the heading and in every row of a period (${theme})`, { skip }, async () => {
    const tab = await browser!.newPage({ viewport: { width: WIDE, height: 900 } });
    tab.setDefaultTimeout(8000);
    try {
      await tab.goto(`${url}?page=bearings-spending&theme=${theme}`);
      const work = tab.locator('table:has(th[scope=rowgroup]) :is(thead th:nth-child(2), th[scope=row])');
      await work.first().waitFor();
      const starts = await work.evaluateAll((els: Element[]) => els.map((el) => {
        const range = document.createRange(); range.selectNodeContents(el); return Math.round(range.getBoundingClientRect().x);
      }));
      assert.ok(starts.length > 4, `${starts.length} cells`);
      assert.equal(new Set(starts).size, 1, `Work text starts at ${starts}`);
    } finally {
      await tab.close();
    }
  });

  test(`One MCP server's page folds by its pane, and a computer's row keeps the inset when hovered (${theme})`, { skip }, async () => {
    const tab = await browser!.newPage({ viewport: { width: WIDE, height: 900 } });
    tab.setDefaultTimeout(8000);
    try {
      await tab.goto(`${url}?page=mcp-server&case=worker&server=service-monitor&theme=${theme}`);
      const rows = tab.locator('.mcp-machine');
      await rows.first().waitFor();
      await tab.getByText('Available to sessions on Worker B only').waitFor();
      const tops = () => tab.locator('.mcp-columns > section').evaluateAll((els: Element[]) => els.map((el) => Math.round(el.getBoundingClientRect().y)));
      for (const [width, beside] of [[WIDE, true], [NARROW, false]] as const) {
        await tab.setViewportSize({ width, height: 900 });
        const [access, connection] = await tops();
        assert.equal(access === connection, beside, `at ${width}px: ${access}, ${connection}`);
        await rows.first().locator('.mcp-machine-name').hover();
        const gaps = await rows.first().evaluate((el: Element) => {
          const box = el.getBoundingClientRect(), parts = [...el.querySelectorAll('input, .mcp-machine-status, button')].map((e) => e.getBoundingClientRect());
          return { hovered: getComputedStyle(el).backgroundColor, left: Math.min(...parts.map((p) => p.left)) - box.left, right: box.right - Math.max(...parts.map((p) => p.right)) };
        });
        assert.notEqual(gaps.hovered, 'rgba(0, 0, 0, 0)');
        assert.ok(gaps.left >= INSET - 1 && gaps.right >= INSET - 1, JSON.stringify(gaps));
      }
      // The window stays wide while the pane is narrow: still one column.
      await tab.setViewportSize({ width: WIDE, height: 900 });
      await tab.locator('.settings-body').evaluate((el: HTMLElement) => { el.style.maxWidth = '700px'; });
      const [access, connection] = await tops();
      assert.ok(connection! > access!, 'the pane decides, not the window');
    } finally {
      await tab.close();
    }
  });

  for (const width of [WIDE, NARROW]) {
    const size = width === WIDE ? 'wide' : 'narrow';

    test(`Sessions search sits in the selection bar (${theme}, ${size})`, { skip }, async () => {
      const { tab, errors, close } = await open('sessions', theme, width);
      try {
        const bar = await tab.locator('.listing-bar').boundingBox();
        const search = tab.getByRole('textbox', { name: /^Search \d+ sessions?$/ });
        const field = await search.boundingBox();
        if (width === WIDE) {
          assert.ok(field.y >= bar.y && bottom(field) <= bottom(bar), 'the search is inside the bar');
          const count = await tab.locator('.listing-count').boundingBox();
          const action = await tab.getByRole('button', { name: 'Archive' }).boundingBox();
          assert.ok(field.x > right(count) && right(field) < action.x, 'between the count and the action');
        } else {
          const gray = await tab.locator('.listing-bar .listing-check').first().boundingBox();
          assert.ok(bottom(field) < gray.y, 'the search is on its own row above the bar');
          // All sessions has no container around its table: Project and Group are gone, not wrapped into rows of their own.
          assert.match((await tab.locator('.stable').getAttribute('class'))!, /with-project.*with-group/);
          const cells = await tab.locator('.stable :is(.tcell-project, .tcell-group)').evaluateAll((els: Element[]) => els.map((el) => getComputedStyle(el).display));
          assert.deepEqual([...new Set(cells)], ['none']);
        }
        const tabs = await tab.getByRole('group', { name: 'Filter by status' }).boundingBox();
        assert.ok(Math.abs(bar.y - bottom(tabs) - 8) <= 1, 'the status tabs sit 8px above the controls');
        const table = await tab.locator('.stable').boundingBox();
        assert.ok(Math.abs(table.y - bottom(bar) - 8) <= 1, 'the table starts 8px below the controls');
        const title = await tab.locator('.stable .trow-title').first().boundingBox();
        const metadata = await tab.locator('.stable .trow-sub').first().boundingBox();
        assert.ok(Math.abs(title.x - metadata.x) <= 1, 'the title and metadata share the same left edge');
        await checkInsets(tab, '.stable .trow');

        // Shift-range, Select all's mixed state and the split button.
        const checks = tab.locator('.stable .trow .listing-check');
        await checks.nth(0).click();
        await checks.nth(2).click({ modifiers: ['Shift'] });
        assert.match(await tab.locator('.listing-count').textContent(), /^3 selected · \d+ shown$/);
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
        await close();
      }
    });

    test(`Releases: a branch's changes sit under it with their own bar, indented, separators stopping at the indent (${theme}, ${size})`, { skip }, async () => {
      const { tab, errors, close } = await open('releases', theme, width);
      try {
        const rows = tab.locator('.release-lines-table > .trow, .release-lines-table > .release-changes-bar');
        const kinds = await rows.evaluateAll((els: Element[]) => els.map((el) => (el.classList.contains('release-changes-bar') ? 'bar' : el.classList.contains('release-change') ? 'change' : el.querySelector('.release-fold')!.textContent)));
        assert.deepEqual(kinds, ['main', 'bar', 'change', 'change', 'change', 'change', 'release/0.4', 'release/0.3'], 'develop first, its changes directly under it, then the lines newest first');
        const nestedAll = await tab.locator('.release-changes-bar .listing-bar > .listing-check').boundingBox();
        const change = tab.locator('.release-lines-table .release-change').first();
        const nestedCheck = await change.locator('.listing-check').boundingBox();
        assert.ok(Math.abs(nestedAll.x - nestedCheck.x) <= 1, `the changes' Select all at ${nestedAll.x}, their checkboxes at ${nestedCheck.x}`);
        const rule = await change.locator('.release-rule').boundingBox();
        assert.ok(Math.abs(rule.x - nestedCheck.x) <= 1, `the separator starts at ${rule.x}, the indent at ${nestedCheck.x}`);
        await checkHovered(tab, '.release-lines-table .release-change');
        // Each list selects on its own: the branches' bar counts branches, the changes' bar counts changes.
        const checks = tab.locator('.release-lines-table .release-change .listing-check');
        await checks.nth(0).click();
        await checks.nth(2).click({ modifiers: ['Shift'] });
        assert.equal(await tab.locator('.release-changes-bar .listing-count').textContent(), '3 selected · 4 shown');
        assert.equal(await tab.locator('.listing-count').first().textContent(), 'Select all 3 shown');
        // Also ship to… opens the target picker; Escape closes it and gives the focus back to the button.
        const ship = change.getByRole('button', { name: 'Also ship to…' });
        await ship.click();
        await tab.getByRole('dialog').waitFor();
        await tab.keyboard.press('Escape');
        await tab.getByRole('dialog').waitFor({ state: 'detached' });
        assert.equal(await ship.evaluate((el: Element) => el === document.activeElement), true, 'the focus is back on Also ship to…');
        assert.match(await tab.locator('.release-lines-table').innerText(), /release\/0\.4 · Pull request #496 open/);
        assert.deepEqual(errors, []);
      } finally {
        await close();
      }
    });

    test(`A project of 700 sessions opens a page at a time, families whole, statuses in one column and dots after titles (${theme}, ${size})`, { skip }, async () => {
      const { tab, errors, close } = await open('project-sessions', theme, width);
      try {
        const rows = tab.locator('.stable .trow');
        assert.equal(await rows.count(), 22, 'the page takes the whole of its last family');
        assert.equal(await tab.locator('.stable .trow.nested').count(), 4);
        const page = await tab.locator('.page').evaluate((el: Element) => ({ content: el.scrollWidth, box: el.clientWidth }));
        assert.ok(page.content <= page.box, `the page is ${page.box}px wide and holds ${page.content}px`);
        // Status words start at one x, whatever the row's dot, indent or computer.
        const starts = await tab.locator('.stable .tcell-status').evaluateAll((els: Element[]) => els.map((el) => {
          const range = document.createRange(); range.selectNodeContents(el); return Math.round(range.getBoundingClientRect().x);
        }));
        assert.equal(new Set(starts).size, 1, `status words start at ${[...new Set(starts)]}`);
        // A dot sits right after the last word drawn, on that word's line, wrapped or not.
        const dotsNow = () => tab.locator('.trow-title-button:has(> .status-dot)').evaluateAll((els: Element[]) => els.map((el) => {
          const range = document.createRange(); range.selectNodeContents(el.querySelector('.trow-title-text')!);
          const lines = [...range.getClientRects()]; const word = lines[lines.length - 1]!; const dot = el.querySelector('.status-dot')!.getBoundingClientRect();
          return { lines: lines.length, after: dot.left - word.right, level: Math.abs(dot.top + dot.height / 2 - (word.top + word.height / 2)) };
        }));
        const beside = (dots: { after: number; level: number }[]) => dots.length > 0 && dots.every((d) => d.after >= 0 && d.after <= 12 && d.level <= 3);
        const dots = await dotsNow();
        assert.ok(beside(dots), JSON.stringify(dots));
        if (width === NARROW) {
          assert.ok(dots.some((d: { lines: number }) => d.lines > 1), 'one of them wraps');
          // Whatever the font, some width makes a title fill its line exactly: the dot never drops to the next line alone.
          const alone: string[] = [];
          for (let w = NARROW - 40; w <= NARROW + 40; w += 1) {
            await tab.setViewportSize({ width: w, height: 800 });
            const at = await dotsNow();
            if (!beside(at)) alone.push(`${w}px: ${JSON.stringify(at)}`);
          }
          assert.deepEqual(alone, []);
          await tab.setViewportSize({ width: NARROW, height: 800 });
        }
        // The end of the list has no background, hovered or not, and its words keep the inset.
        const more = tab.locator('.stable + .listing-more');
        await more.hover();
        assert.equal(await more.evaluate((el: Element) => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
        assert.equal(await more.innerText().then((t: string) => t.replace(/\s+/g, ' ')), 'Show 20 more 22 of 700 shown');
        await rows.nth(1).locator('.listing-check').click();
        // By keyboard: the focus goes to the first row Show more brought, not past it.
        const focusedRow = () => tab.evaluate(() => [...document.querySelectorAll('.stable .trow')].indexOf(document.activeElement!.closest('.trow')!));
        await more.getByRole('button').focus();
        await tab.keyboard.press('Enter');
        assert.equal(await focusedRow(), 22);
        assert.match(await tab.locator('.listing-count').textContent(), /^1 selected · \d+ shown$/);
        await more.getByRole('button').click();
        const family = tab.locator('.listing-more-row');
        assert.match(await family.innerText(), /Show 7 more\s+5 of 12 shown/);
        const cut = await family.evaluate((el: Element) => [...document.querySelectorAll('.stable .trow, .stable .listing-more-row')].indexOf(el));
        await family.getByRole('button').focus();
        await tab.keyboard.press('Enter');
        assert.equal(await family.count(), 0);
        assert.equal(await focusedRow(), cut, 'the last page takes the button away, and the focus is on its first row');
        await tab.getByRole('textbox', { name: 'Search 700 sessions' }).fill('avalanche');
        await tab.locator('.trow-title-text', { hasText: 'Display avalanche warnings' }).waitFor();
        assert.equal(await rows.count(), 1);
        assert.deepEqual(errors, []);
      } finally {
        await close();
      }
    });

    test(`Start a release line keeps its footer in view while its commits scroll, and Escape closes the list first (${theme}, ${size})`, { skip }, async () => {
      const { tab, errors, close } = await open('releases&view=many', theme, width);
      try {
        // A release branch's history has no controls: its last page puts the focus on its own first new row.
        await tab.getByRole('button', { name: 'release/0.4', exact: true }).click();
        const history = tab.getByRole('button', { name: 'Show 5 more changes on release/0.4' });
        await history.focus();
        await tab.keyboard.press('Enter');
        assert.equal(await history.count(), 0);
        assert.match(await tab.evaluate(() => (document.activeElement as HTMLElement).innerText), /^Earlier change 19\b/);
        await tab.setViewportSize({ width, height: 600 });
        await tab.getByRole('button', { name: 'Start release line…' }).click();
        const dialog = tab.getByRole('dialog');
        const version = dialog.getByRole('textbox', { name: 'Starting version' });
        assert.equal(await version.evaluate((el: Element) => el === document.activeElement), true, 'the version takes the focus');
        await dialog.getByRole('button', { name: 'Choose another commit' }).click();
        const search = dialog.getByRole('textbox', { name: 'Search by title, SHA or request' });
        assert.equal(await search.evaluate((el: Element) => el === document.activeElement), true, 'the search takes the focus');
        await dialog.getByRole('button', { name: 'Show 20 more' }).click();
        assert.equal(await dialog.locator('.start-commit').count(), 40);
        assert.equal(await dialog.locator('.start-commit').nth(20).locator('.inbox-open').evaluate((el: Element) => el === document.activeElement), true, 'the first new commit has the focus');
        const footer = await dialog.locator('.pr-merge-actions').boundingBox();
        const box = await dialog.boundingBox();
        assert.ok(bottom(footer) <= bottom(box) && bottom(box) <= 600, 'the footer is inside the dialog, the dialog inside the window');
        await search.fill('Earlier change 190');
        assert.equal(await dialog.locator('.start-commit').count(), 1);
        await tab.keyboard.press('Escape');
        assert.equal(await dialog.isVisible(), true, 'Escape closes the list, not the dialog');
        assert.equal(await dialog.locator('.start-commit').count(), 0);
        await tab.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' });
        assert.deepEqual(errors, []);
      } finally {
        await close();
      }
    });

    // Each page and its row; `bar` marks a page whose search sits in the selection bar rather than a filter toolbar.
    const listings: [page: string, row: string, bar?: true][] = [
      ['tickets', '.inbox-row'], ['code-reviews', '.inbox-row'], ['pull-requests', '.inbox-row'], ['storage', '.storage-table tbody tr'],
      ['runs', '.runs-table tbody tr'], ['mcp', '.mcp-account-table tbody tr', true], ['mcp-found', '.mcp-found-table tbody tr'], ['factory-inputs', '.directory .entry', true], ['job-runs', '.job-runs tbody tr', true],
      // Artifacts: a file row (a folder entry has no checkbox), on the page and on a factory's tab. Grid is checked below.
      ['artifacts', '.art-row:not(.art-folder-row)'], ['artifacts-factory', '.art-row:not(.art-folder-row)'],
      ['releases', '.release-lines-table .trow.release-branch', true], ['project-sessions', '.stable .trow', true],
    ];
    test(`artifacts tiles keep their checkbox, name and menu inside the tile, hovered or not (${theme}, ${size})`, { skip }, async () => {
      const { tab, errors, close } = await open('artifacts&view=grid', theme, width);
      try {
        const tile = tab.locator('.art-grid .art-row:not(.art-folder-row)').first();
        for (const hovered of [false, true]) {
          if (hovered) await tile.hover({ position: { x: 4, y: 4 } });
          const gaps = await tile.evaluate((el: Element) => {
            const box = el.getBoundingClientRect();
            const check = el.querySelector('.listing-check')!.getBoundingClientRect();
            const menu = el.querySelector('.inbox-row-menu')!.getBoundingClientRect();
            const thumb = el.querySelector('.art-thumb')!.getBoundingClientRect();
            return { left: check.left - box.left, right: box.right - menu.right, thumbLeft: thumb.left - box.left, thumbRight: box.right - thumb.right, below: check.top - thumb.bottom };
          });
          assert.ok(gaps.left >= INSET - 1, `the tile's checkbox is ${gaps.left}px inside it`);
          assert.ok(gaps.right >= INSET - 1, `the tile's menu is ${gaps.right}px from its end`);
          assert.ok(gaps.thumbLeft >= INSET - 1 && gaps.thumbRight >= INSET - 1, 'the thumbnail keeps the inset');
          assert.ok(gaps.below >= 0, 'the checkbox sits under the thumbnail');
        }
        assert.deepEqual(errors, []);
      } finally {
        await close();
      }
    });

    for (const [page, row, searchInBar] of listings) {
      test(`${page} rows, header and bar share the listing inset (${theme}, ${size})`, { skip }, async () => {
        const { tab, errors, close } = await open(page, theme, width);
        try {
          await checkInsets(tab, row, page === 'releases' && width === NARROW ? `${row} > .tcell-main` : row);
          await checkHovered(tab, row);
          // A page with a filter toolbar keeps its search there, never in the bar.
          if (!searchInBar) assert.equal(await tab.locator('.review-queue-selection .inbox-search').count(), 0);
          const action = await tab.locator('.review-queue-selection .listing-action-split, .review-queue-selection > button').last().boundingBox();
          const bar = await tab.locator('.review-queue-selection').first().boundingBox();
          assert.ok(right(bar) - right(action) >= INSET - 1, `the action is ${right(bar) - right(action)}px from the bar's end`);
          assert.deepEqual(errors, []);
        } finally {
          await close();
        }
      });
    }

    // Overview → Cluster: a read-only Listing, with no selection bar or row commands.
    test(`cluster rows and header share the listing inset (${theme}, ${size})`, { skip }, async () => {
      const tab = await browser!.newPage({ viewport: { width, height: 900 } });
      tab.setDefaultTimeout(8_000);
      const errors: Error[] = [];
      tab.on('pageerror', (error: Error) => errors.push(error));
      try {
        await tab.goto(`${url}?page=cluster&theme=${theme}`);
        const row = '.cluster-table tbody tr';
        await tab.locator(row).first().waitFor();
        assert.equal(await tab.locator('.cluster-table .listing-check, .review-queue-selection').count(), 0, 'no selection');
        assert.equal(await tab.locator(`${row} button`).count(), 0, 'no row commands');
        await checkTextEnds(tab, row);
        if (width === WIDE) await checkTextEnds(tab, '.cluster-table thead tr');
        // The caption above and the footnote below start where the header's text does, and no header row is filled.
        const starts = await tab.locator('.cluster-caption h2, .cluster-table thead th:first-child, .cluster-key').evaluateAll((els: Element[]) => els.map((el) => {
          const range = document.createRange(); range.selectNodeContents(el); return Math.round(range.getBoundingClientRect().x);
        }));
        assert.equal(starts.length, 3);
        assert.equal(new Set(starts).size, 1, `caption, header and footnote text start at ${starts}`);
        const caption = await tab.locator('.cluster-caption').evaluate((el: Element) => el.getBoundingClientRect().right - el.lastElementChild!.getBoundingClientRect().right);
        if (width === WIDE) assert.ok(Math.abs(caption - INSET) <= 1, `the online count ends ${caption}px from the edge`);
        assert.equal(await tab.locator('.cluster-table thead th').first().evaluate((el: Element) => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
        await checkHovered(tab, row);
        assert.deepEqual(errors, []);
      } finally {
        await tab.close();
      }
    });
  }
}
