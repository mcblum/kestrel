// A collection read as one JSON tree in place of its table (ui/src/factories/data/CollectionTree.tsx), in a browser on the
// listings harness's made-up store.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browser, skip, url } from './listings-harness.ts';

const RESULTS = '#/factories/x/nm/data/results';
const CHECKS = '#/factories/x/nm/data/checks';

async function page(at: string, run: (tab: any) => Promise<void>, { store = '', width = 1280, theme = 'light' } = {}) {
  const tab = await browser!.newPage({ viewport: { width, height: 860 } });
  tab.setDefaultTimeout(8_000);
  const errors: Error[] = [];
  tab.on('pageerror', (error: Error) => errors.push(error));
  try {
    await tab.goto(`${url}?page=factory-data&theme=${theme}${store && `&store=${store}`}${at}`, { timeout: 30_000 });
    await run(tab);
    assert.deepEqual(errors, []);
  } finally {
    await tab.close();
  }
}

const button = (tab: any, name: string) => tab.getByRole('button', { name, exact: true });
const records = (tab: any) => tab.locator('.tree-record');
const toTree = async (tab: any) => { await button(tab, 'Tree').click(); await records(tab).first().waitFor(); };

test('Tree shows whole records under one root, is remembered per collection, and keeps the search and the selection', { skip }, () => page(CHECKS, async (tab) => {
  await tab.locator('.record-table').waitFor();
  assert.equal(await button(tab, 'Table').getAttribute('aria-pressed'), 'true', 'the table is the default');
  await tab.locator('.record-table tbody .listing-check').nth(1).click();
  await tab.getByLabel('Search records').fill('claude');
  await tab.getByText('30 of 90 records').waitFor();
  await toTree(tab);
  assert.equal(await tab.locator('.record-table, .review-queue-selection').count(), 0);
  assert.equal(await records(tab).count(), 20);
  await tab.getByText('30 of 90 records').waitFor();
  await records(tab).first().getByText('"claude"').waitFor();
  await tab.reload();
  await records(tab).first().waitFor();
  assert.equal(await tab.getByLabel('Search records').inputValue(), 'claude');
  await tab.locator('.project-list > a', { hasText: 'results' }).click();
  await tab.locator('.record-table').waitFor();
  await tab.locator('.project-list > a', { hasText: 'checks' }).click();
  await records(tab).first().waitFor();
  await button(tab, 'Table').click();
  await tab.getByText(/^1 selected/).waitFor();
}));

test('Records and what is nested in them open and fold by keyboard, and stay so', { skip }, () => page(RESULTS, async (tab) => {
  await tab.locator('.record-table').waitFor();
  await toTree(tab);
  await button(tab, 'Collapse result-240').waitFor();
  await button(tab, 'Expand target').press('Enter');
  await button(tab, 'Expand target / client').press('Enter');
  await tab.getByText('"0.94.0"').waitFor();
  // A record with nothing in it still closes.
  await button(tab, 'Expand result-236').press('Enter');
  await tab.waitForFunction((record: HTMLElement) => /\}\s*$/.test(record.innerText), await records(tab).nth(4).elementHandle());
  await tab.reload();
  await tab.getByText('"0.94.0"').waitFor();
  await button(tab, 'Collapse result-240').press('Enter');
  assert.equal(await tab.getByText('"0.94.0"').count(), 0);
  assert.equal(await tab.locator('.tree-record .sync-status').count(), 1);
}));

test('Show more takes the focus to the first record it adds, and Open record comes back to the same place', { skip }, () => page(RESULTS, async (tab) => {
  await tab.locator('.record-table').waitFor();
  await toTree(tab);
  await button(tab, 'Show 20 more').click();
  assert.equal(await records(tab).count(), 40);
  assert.equal(await tab.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Expand result-220');
  await tab.locator('.page').evaluate((el: Element) => { el.scrollTop = 500; });
  const link = tab.locator('[data-record="result-215"]');
  const top = () => link.evaluate((el: Element) => Math.round(el.closest('.tree-record')!.getBoundingClientRect().top));
  const before = await top();
  await link.evaluate((el: HTMLElement) => el.click());
  await tab.getByRole('heading', { level: 2, name: 'result-215' }).waitFor();
  await tab.locator('.record-back').click();
  await link.waitFor({ state: 'attached' });
  assert.equal(await tab.evaluate(() => document.activeElement?.getAttribute('data-record')), 'result-215');
  await tab.waitForFunction((was: number) => Math.abs(document.querySelector('[data-record="result-215"]')!.closest('.tree-record')!.getBoundingClientRect().top - was) <= 2, before);
}));

test('Only open records near the screen are drawn, and those left behind keep their height', { skip }, () => page(RESULTS, async (tab) => {
  await tab.locator('.record-table').waitFor();
  await toTree(tab);
  for (let i = 0; i < 3; i++) await button(tab, 'Show 20 more').click();
  await button(tab, 'Expand next 20').click();
  await button(tab, 'Expand next 20').click();
  await button(tab, 'Expand next 20').click();
  await button(tab, 'Expand records').click();
  assert.equal(await tab.locator('.tree-key[aria-expanded="true"]').count(), 80);
  await tab.locator('.tree-record .json-tree').first().waitFor();
  assert.ok(await tab.locator('.tree-record .json-tree').count() < 40);
  const height = () => records(tab).first().evaluate((el: Element) => el.getBoundingClientRect().height);
  const before = await height();
  await tab.locator('.page').evaluate((el: Element) => { el.scrollTop = el.scrollHeight; });
  await tab.waitForFunction(() => !document.querySelector('.tree-record .json-tree')?.closest('.tree-record')?.matches(':first-child'));
  await records(tab).last().locator('.json-tree').waitFor();
  assert.equal(await height(), before);
  await button(tab, 'Collapse records').click();
  assert.equal(await tab.locator('.tree-fields').count(), 0);
}, { store: 'deep' }));

test('A record scrolled away from while it holds the focus stays until the focus leaves it', { skip }, () => page(RESULTS, async (tab) => {
  await tab.locator('.record-table').waitFor();
  await toTree(tab);
  for (let i = 0; i < 3; i++) await button(tab, 'Show 20 more').click();
  for (let i = 0; i < 3; i++) await button(tab, 'Expand next 20').click();
  const first = records(tab).first();
  await first.getByRole('button', { name: 'Expand target', exact: true }).focus();
  await tab.locator('.page').evaluate((el: Element) => { el.scrollTop = el.scrollHeight; });
  await records(tab).nth(58).locator('.json-tree').waitFor();
  await tab.waitForFunction(() => !document.querySelectorAll('.tree-record')[1]!.querySelector('.json-tree'));
  assert.equal(await first.locator('.json-tree').count(), 1, 'what holds the focus is not taken away');
  const height = () => first.evaluate((el: Element) => el.getBoundingClientRect().height);
  const before = await height();
  await records(tab).nth(58).locator('.tree-key').evaluate((el: HTMLElement) => el.focus({ preventScroll: true }));
  await first.locator('.json-tree').waitFor({ state: 'detached' });
  assert.equal(await height(), before);
}, { store: 'deep' }));

for (const theme of ['light', 'dark']) for (const width of [1280, 430]) {
  test(`The tree never scrolls the page sideways, with long ids too (${theme}, ${width}px)`, { skip }, () => page(RESULTS, async (tab) => {
    await tab.locator('.record-table').waitFor();
    await toTree(tab);
    await button(tab, 'Expand records').or(button(tab, 'Expand next 19')).click();
    await tab.locator('.tree-record .json-tree').first().waitFor();
    assert.deepEqual(await tab.evaluate(() => [document.documentElement, document.querySelector('.page')!].map((el) => el.scrollWidth - el.clientWidth)), [0, 0]);
    if (process.env.SHOTS) {
      await records(tab).nth(0).hover();
      await tab.screenshot({ path: `${process.env.SHOTS}/tree-${theme}-${width}.png` });
    }
  }, { width, theme, store: width === 430 ? 'long' : '' }));
}
