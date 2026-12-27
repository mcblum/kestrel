// A factory's Data page on a wide window (docs/designs/factories.md, section 15, "Width"), on the listings harness's
// made-up store (design/listings/store-fixture.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browser, skip, url } from './listings-harness.ts';

const AT = '#/factories/x/nm/data';
const LONG_ID = '0_5_0-beta_23-linux-x64-codex-0_181_0-alpha_30';

async function page(at: string, width: number, run: (tab: any) => Promise<void>, store = '') {
  const tab = await browser!.newPage({ viewport: { width, height: 860 } });
  tab.setDefaultTimeout(8_000);
  const errors: Error[] = [];
  tab.on('pageerror', (error: Error) => errors.push(error));
  try {
    await tab.goto(`${url}?page=factory-data&theme=light${store && `&store=${store}`}${at}`, { timeout: 30_000 });
    await run(tab);
    assert.deepEqual(errors, []);
  } finally {
    await tab.close();
  }
}

const drawn = (tab: any, selector = '.record-table tbody tr') => tab.locator(selector).first().waitFor();
const box = (tab: any, selector: string) => tab.locator(selector).first().boundingBox();
const resize = async (tab: any, width: number) => {
  await tab.setViewportSize({ width, height: 860 });
  await tab.waitForTimeout(250);
};
const headings = (tab: any): Promise<string[]> => tab.locator('.record-table thead th:visible').allInnerTexts();
const contentWidth = (tab: any): Promise<number> => tab.locator('.paper.column').first().evaluate((node: HTMLElement) => {
  const style = getComputedStyle(node);
  return node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
});
const sideways = (tab: any): Promise<number> => tab.evaluate(() => { const at = document.querySelector('.page')!; return at.scrollWidth - at.clientWidth; });

test('Data uses the width of its pane up to its limit, on every one of its pages; other factory pages keep theirs', { skip }, () => page(`${AT}/results`, 1920, async (tab) => {
  for (const at of ['results', 'results/result-240', 'results/result-240/edit', 'results/+']) {
    await tab.goto(`${url}?page=factory-data&theme=light${AT}/${at}`);
    await drawn(tab, '.record-table tbody tr, .code-block, .code-field');
    await resize(tab, 1920);
    const pane = (await box(tab, '.page'))!;
    const records = (await box(tab, '.records'))!;
    assert.ok(pane.x + pane.width - (records.x + records.width) <= 48, `${at} reaches the page's margin`);
    assert.equal((await box(tab, '.project-list'))!.width, 187 + 17, 'the collections keep their width');
    await resize(tab, 3440);
    assert.equal(await contentWidth(tab), 2200, `${at} stops at the limit`);
    assert.equal(await sideways(tab), 0);
  }
  await tab.locator('.rail > a', { hasText: 'Overview' }).click();
  await tab.locator('.floor:not(.factory-data)').first().waitFor();
  assert.ok(await contentWidth(tab) <= 1040);
}));

test('A wide list shows more fields, the same ones over paging, searching and selecting', { skip }, () => page(`${AT}/measures`, 1280, async (tab) => {
  await drawn(tab);
  assert.equal((await headings(tab)).length, 7, 'its checkbox, id, four fields and when it changed');
  await resize(tab, 1920);
  const wide = await headings(tab);
  assert.ok(wide.length > 8, wide.join());
  const widths = () => tab.locator('.record-table thead th').evaluateAll((all: HTMLElement[]) => all.map((each) => Math.round(each.getBoundingClientRect().width)));
  const before = await widths();
  await tab.getByRole('button', { name: /^Show \d+ more/ }).click();
  await tab.waitForFunction(() => document.querySelectorAll('.record-table tbody tr').length > 20);
  await tab.getByLabel('Select check-1885').check();
  await tab.getByLabel('Search records').fill('check-188');
  await tab.waitForFunction(() => document.querySelectorAll('.record-table tbody tr').length < 11);
  assert.deepEqual(await headings(tab), wide);
  assert.deepEqual(await widths(), before);
  await resize(tab, 1280);
  assert.equal((await headings(tab)).length, 7);
}, 'many'));

test('Where there is room an id is on one line and a preview reads into what is nested', { skip }, () => page(`${AT}/results`, 1920, async (tab) => {
  await drawn(tab);
  const id = tab.locator(`[data-record="${LONG_ID}"] > b`);
  const row = tab.locator('.record-table tbody tr').first();
  const lines = () => id.evaluate((node: HTMLElement) => new Set([...node.getClientRects()].map(({ top }) => Math.round(top))).size === 1 && node.getBoundingClientRect().height < 24);
  assert.equal(await lines(), true);
  assert.match(await row.innerText(), /"target": \{"client": \{"version": "0\.94\.0"/);
  // Both ends of a row stay inside its background.
  const [edge, check, changed] = [await row.boundingBox(), await row.locator('input').boundingBox(), await row.locator('time').boundingBox()];
  assert.ok(check.x - edge.x >= 12 && edge.x + edge.width - changed.x - changed.width >= 11.5);
  await resize(tab, 1100);
  assert.equal(await lines(), false);
  assert.match(await row.innerText(), /"target": \{…\}/);
}, 'long'));

test('Resizing keeps the place in the list, what is picked and what is open', { skip }, () => page(`${AT}/results`, 1920, async (tab) => {
  await drawn(tab);
  // Enough of them that the page is longer than its window at every width.
  await tab.getByRole('button', { name: /^Show \d+ more/ }).click();
  await tab.waitForFunction(() => document.querySelectorAll('.record-table tbody tr').length === 40);
  const picked = tab.locator('.record-table tbody input').nth(12);
  await picked.check();
  await tab.locator('.record-table tbody tr').nth(10).getByRole('button').first().click();
  await tab.locator('.record-table .json-tree').waitFor();
  await tab.locator('.page').evaluate((node: HTMLElement) => { node.scrollTop = 900; });
  await tab.waitForTimeout(200);
  // The first whole row on the page, and how far below its top edge it is.
  const top = (): Promise<{ id: string; below: number }> => tab.evaluate(() => {
    const edge = document.querySelector('.page')!.getBoundingClientRect().top;
    const row = [...document.querySelectorAll<HTMLElement>('.record-table tbody tr')].find((each) => each.getBoundingClientRect().top >= edge)!;
    return { id: row.querySelector<HTMLElement>('[data-record]')!.dataset.record!, below: row.getBoundingClientRect().top - edge };
  });
  const before = await top();
  const same = async (what: string) => {
    const now = await top();
    assert.equal(now.id, before.id, what);
    assert.ok(Math.abs(now.below - before.below) <= 2, `${what}: ${now.below}, not ${before.below}`);
  };
  for (const width of [1100, 500, 1100, 1920]) {
    await resize(tab, width);
    await same(`at ${width}`);
    assert.equal(await picked.isChecked(), true);
    assert.equal(await tab.locator('.record-table .json-tree').count(), 1);
  }
  // And coming back from a record to a page of another width.
  await tab.locator(`[data-record="${before.id}"]`).click();
  await tab.locator('.record-back').waitFor();
  await resize(tab, 1100);
  await tab.locator('.record-back').click();
  await drawn(tab);
  await same('back at another width');
}, 'long'));

test('Resizing keeps an unsaved draft, the value being typed and where the caret is', { skip }, () => page(`${AT}/results/result-240/edit`, 1920, async (tab) => {
  await tab.getByRole('button', { name: 'Tree', exact: true }).click();
  await tab.getByRole('button', { name: 'Edit target / client / version' }).click();
  const value = tab.getByLabel('Value', { exact: true });
  await value.fill('0.95');
  for (const width of [900, 3440]) await resize(tab, width);
  assert.equal(await value.inputValue(), '0.95');
  await tab.keyboard.type('.1');
  await tab.keyboard.press('Enter');
  await tab.getByText('Changed target', { exact: true }).waitFor();
  await tab.getByRole('button', { name: 'JSON', exact: true }).click();
  const field = tab.getByLabel('Record JSON');
  await field.evaluate((node: HTMLTextAreaElement) => { node.focus(); node.setSelectionRange(5, 9); });
  await resize(tab, 1100);
  assert.match(await field.inputValue(), /"0\.95\.1"/);
  assert.deepEqual(await field.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd, document.activeElement === node]), [5, 9, true]);
}));

test('A long text on a record keeps to a readable line, read or edited', { skip }, () => page(`${AT}/results/result-240/edit`, 3440, async (tab) => {
  const field = tab.getByLabel('Record JSON');
  await field.fill(JSON.stringify({ text: 'Some words in a long line. '.repeat(40) }));
  const [text, drawnText] = await field.evaluate((node: HTMLTextAreaElement) => [node, node.parentElement!.querySelector('.code-field-tokens')!].map((each) => {
    const style = getComputedStyle(each);
    return [each.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight), parseFloat(style.fontSize)];
  }));
  assert.ok(text![0]! / text![1]! < 80 && text![0]! / text![1]! > 50, String(text));
  assert.deepEqual(text, drawnText, 'the coloured text lies under the typed one');
  await tab.getByRole('button', { name: 'Tree', exact: true }).click();
  const string = await box(tab, '.json-tree .jer-value-string');
  assert.ok(string!.width < 900 && string!.height > 30, JSON.stringify(string));
}));
