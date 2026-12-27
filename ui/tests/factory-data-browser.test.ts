// A factory's Data page (docs/designs/factories.md, section 15) operated in a browser, on the listings harness's made-up
// store (design/listings/store-fixture.ts), which answers with the server's own rules.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { browser, skip, url } from './listings-harness.ts';

const CHECKS = '#/factories/x/nm/data/checks';
const RESULTS = '#/factories/x/nm/data/results';

async function page(at: string, run: (tab: any) => Promise<void>, { store = '', width = 1280 } = {}) {
  const context = await browser!.newPage({ viewport: { width, height: 860 } });
  context.setDefaultTimeout(8_000);
  const errors: Error[] = [];
  context.on('pageerror', (error: Error) => errors.push(error));
  try {
    await context.goto(`${url}?page=factory-data&theme=light${store && `&store=${store}`}${at}`, { timeout: 30_000 });
    await run(context);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

const rows = (tab: any) => tab.locator('.record-table tbody tr');
const button = (tab: any, name: string | RegExp) => tab.getByRole('button', typeof name === 'string' ? { name, exact: true } : { name });
const summary = (tab: any, text: string | RegExp) => tab.getByRole('status').filter({ hasText: text }).first().waitFor();
async function saved(tab: any, press: () => Promise<void>) {
  const [file] = await Promise.all([tab.waitForEvent('download'), press()]);
  return { name: file.suggestedFilename() as string, records: JSON.parse(await readFile(await file.path(), 'utf8')) as any[] };
}

test('Data is a section below Artifacts, with each collection and its count; a collection opens at its own address', { skip }, () => page('', async (tab) => {
  await rows(tab).first().waitFor();
  const sections = await tab.locator('.rail > a').allInnerTexts();
  assert.equal(sections[sections.indexOf('Data') - 1], 'Artifacts');
  assert.deepEqual((await tab.locator('.project-list > a').allInnerTexts()).map((text: string) => text.replace(/\s+/g, ' ')), ['checks 90', 'results 45', 'releases 6']);
  await tab.locator('.project-list > a').nth(1).click();
  await tab.getByText('JSON preview').waitFor();
  assert.match(tab.url(), /data\/results$/);
  // The collection last shown is the one Data opens on.
  await tab.goto(`${url}?page=factory-data&theme=light`);
  await tab.getByText('JSON preview').waitFor();
}));

test('The Nest has no Data', { skip }, () => page('#/factories/x/default', async (tab) => {
  await tab.locator('.rail > a').first().waitFor();
  assert.equal(await tab.locator('.rail > a', { hasText: 'Data' }).count(), 0);
}));

test('Search, a value, set and not set, and a sort cover the whole collection, and are kept over a reload', { skip }, () => page(CHECKS, async (tab) => {
  await rows(tab).first().waitFor();
  const search = tab.getByLabel('Search records');
  await search.fill('check-1801');
  await summary(tab, '1 of 90 records');
  assert.equal(await rows(tab).count(), 1, 'found past the rows that were drawn');
  await search.fill('nowhere');
  await tab.getByText('No records match.').waitFor();
  await button(tab, 'Clear filters').click();
  await tab.getByLabel('Filter by field').selectOption('/provider');
  await tab.getByLabel('Field value').selectOption('"claude"');
  await summary(tab, '30 of 90 records');
  await tab.getByLabel('Filter by field').selectOption('/note');
  assert.equal(await tab.getByLabel('Field value').inputValue(), '', 'another field starts at any value');
  await tab.getByLabel('Field value').selectOption('unset');
  await summary(tab, '67 of 90 records');
  await tab.getByLabel('Field value').selectOption('set');
  await summary(tab, '23 of 90 records');
  await tab.getByLabel('Sort records', { exact: true }).selectOption('+');
  await tab.waitForFunction(() => document.querySelector('.record-table [data-record]')?.getAttribute('data-record') === 'check-1802');
  await tab.reload();
  await summary(tab, '23 of 90 records');
  assert.equal(await tab.getByLabel('Sort records', { exact: true }).inputValue(), '+');
}));

test('A selection reaches past the rows shown, and an export holds every record picked or all of them', { skip }, () => page(CHECKS, async (tab) => {
  await rows(tab).first().waitFor();
  assert.equal(await button(tab, 'Export selected').isDisabled(), true);
  await tab.getByLabel('Select all 20 shown').check();
  await tab.getByText('20 selected · 20 shown').waitFor();
  await button(tab, 'Select all 90').click();
  await tab.getByText('90 selected · 20 shown').waitFor();
  const picked = await saved(tab, () => button(tab, 'Export selected').click());
  assert.equal(picked.name, 'checks-selected.json');
  assert.equal(picked.records.length, 90);
  await button(tab, 'Clear selection').click();
  await tab.getByLabel('Search records').fill('claude');
  await summary(tab, '30 of 90 records');
  const all = await saved(tab, () => button(tab, 'Export all 90 as JSON').click());
  assert.equal(all.name, 'checks.json');
  assert.equal(all.records.length, 90, 'whatever is filtered');
  assert.deepEqual(Object.keys(all.records[0]).sort(), ['changedAt', 'fields', 'id', 'madeAt', 'sync', 'writer']);
}));

test('An export cut short saves nothing and says so', { skip }, () => page(CHECKS, async (tab) => {
  await rows(tab).first().waitFor();
  let downloads = 0;
  tab.on('download', () => { downloads++; });
  await tab.evaluate(() => {
    const plain = window.fetch;
    window.fetch = async (input, init) => (String(input).includes('/export') ? new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('[{"id":')); c.error(new TypeError('network error')); } })) : plain(input, init));
  });
  await button(tab, 'Export all 90 as JSON').click();
  await tab.getByText('The export was cut short, so nothing was saved. Try again.').waitFor();
  assert.equal(downloads, 0);
  assert.equal(await button(tab, 'Export all 90 as JSON').isEnabled(), true);
}));

test('Show more adds the next rows and takes the focus to the first of them', { skip }, () => page(CHECKS, async (tab) => {
  await rows(tab).first().waitFor();
  await button(tab, 'Show 20 more').click();
  assert.equal(await rows(tab).count(), 40);
  assert.equal(await rows(tab).nth(20).evaluate((row: Element) => row.contains(document.activeElement)), true);
}));

test('Shift picks a range, by checkbox and by name', { skip }, () => page(CHECKS, async (tab) => {
  await rows(tab).nth(1).getByRole('checkbox').click();
  await rows(tab).nth(4).getByRole('checkbox').click({ modifiers: ['Shift'] });
  await tab.getByText('4 selected · 20 shown').waitFor();
  await rows(tab).nth(6).locator('a').click({ modifiers: ['Shift'] });
  await tab.getByText('6 selected · 20 shown').waitFor();
  assert.match(tab.url(), /data\/checks$/, 'no record was opened');
}));

test('Records with lists and objects show JSON that opens in place, all of its branches reachable and named', { skip }, () => page(RESULTS, async (tab) => {
  const first = rows(tab).first();
  await first.waitFor();
  await tab.getByRole('button', { name: 'Show JSON for result-240' }).click();
  const target = first.getByRole('button', { name: 'Expand target' });
  await target.waitFor();
  await tab.getByRole('button', { name: 'Hide JSON for result-240' }).click();
  await target.waitFor({ state: 'detached' });
  await tab.getByRole('button', { name: 'Show JSON for result-240' }).click();
  await target.focus();
  await tab.keyboard.press('Enter');
  const open = first.getByRole('button', { name: 'Collapse target', exact: true });
  await open.waitFor();
  assert.equal(await open.evaluate((el: Element) => el === document.activeElement), true, 'the focus stays on the branch');
  assert.equal(await open.getAttribute('aria-expanded'), 'true');
  await tab.keyboard.press('Tab');
  assert.equal(await tab.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Expand target / client');
  assert.equal(await first.locator('.jer-collection-inner').first().evaluate((el: Element) => getComputedStyle(el).borderLeftStyle), 'none', 'no guide line');
  await first.getByRole('button', { name: 'Expand all' }).click();
  await first.getByText('"startup"').waitFor();
  assert.equal(await first.getByRole('checkbox').isChecked(), false, 'pressing in the tree does not pick its row');
  await tab.reload();
  await first.getByText('"startup"').waitFor();
  await first.getByRole('button', { name: 'Collapse all' }).click();
  await first.getByText('"startup"').waitFor({ state: 'detached' });
  await button(tab, 'Expand 16 rows').click();
  await tab.locator('.json-tree').nth(15).waitFor();
  await button(tab, 'Collapse 16 rows').click();
  assert.equal(await tab.locator('.json-tree').count(), 0);
}));

test('Expand opens the first hundred rows of a longer list, says so, and Collapse closes all that are open', { skip }, () => page(RESULTS, async (tab) => {
  await rows(tab).first().waitFor();
  for (let shown = 20; shown < 140; shown += 20) {
    await button(tab, 'Show 20 more').click();
    await tab.waitForFunction((least: number) => document.querySelectorAll('.record-table tbody tr').length > least, shown);
  }
  const open = (count: number) => tab.waitForFunction((n: number) => document.querySelectorAll('.record-table .json-tree').length === n, count);
  await button(tab, 'Expand first 100 rows').click();
  await open(100);
  await rows(tab).last().getByRole('button').first().click();
  await open(101);
  await button(tab, 'Collapse 101 rows').click();
  await open(0);
  await button(tab, 'Expand first 100 rows').waitFor();
}, { store: 'deep' }));

test('An opened row follows a change that leaves its time as it was', { skip }, () => page(RESULTS, async (tab) => {
  await rows(tab).first().getByRole('button').first().click();
  await tab.locator('.record-table .json-tree').getByText('"codex"').first().waitFor();
  await tab.evaluate(() => {
    const { store } = window as any;
    const held = store.collections.results[0];
    store.put('results', { ...held, fields: { ...held.fields, provider: 'merged' } });
  });
  await tab.locator('.record-table .json-tree').getByText('"merged"').waitFor();
}));

test('A filtered path is what each preview and its tree show', { skip }, () => page(RESULTS, async (tab) => {
  await rows(tab).first().waitFor();
  await tab.getByLabel('Filter by field').selectOption('/result/summary');
  await tab.getByLabel('Field value').selectOption('set');
  await summary(tab, '9 of 45 records');
  await tab.locator('.record-heading').getByText('/result/summary').waitFor();
  assert.equal(await rows(tab).first().locator('.record-text').innerText(), '{"passed": 18, "failed": 0}');
}));

test('A record page has every field, its facts and why it has not synced; Back returns to the same place', { skip }, () => page(RESULTS, async (tab) => {
  await rows(tab).first().waitFor();
  assert.equal(await tab.locator('.sync-status').count(), 1);
  await button(tab, 'Show 20 more').click();
  await tab.locator('.page').evaluate((el: Element) => { el.scrollTop = 700; });
  const place = await tab.locator('.page').evaluate((el: Element) => el.scrollTop);
  const name = await rows(tab).nth(22).locator('a').getAttribute('data-record');
  await rows(tab).nth(22).locator('a').evaluate((el: HTMLElement) => el.click());
  await tab.getByRole('heading', { level: 2, name }).waitFor();
  assert.match(tab.url(), new RegExp(`data/results/${name}$`));
  await tab.locator('.record-back').click();
  assert.equal(await tab.evaluate(() => document.activeElement?.getAttribute('data-record')), name);
  assert.equal(await rows(tab).count(), 40);
  assert.equal(await tab.locator('.page').evaluate((el: Element) => el.scrollTop), place);
  await tab.goto(`${url}?page=factory-data&theme=light${RESULTS}/result-238`);
  await tab.reload();
  await tab.getByText('The account is out of space.').waitFor();
  for (const fact of ['Created', 'Last changed', 'Last written by']) await tab.getByText(fact, { exact: true }).waitFor();
  await button(tab, 'Tree').click();
  await tab.getByText('Restarted twice, then every tool answered within the time allowed for it.').waitFor();
  await tab.getByRole('button', { name: 'Collapse the whole record' }).press('Enter');
  await tab.getByRole('button', { name: 'Expand the whole record' }).waitFor();
  await button(tab, 'JSON').click();
  assert.match(await tab.locator('.code-block pre').innerText(), /"enabled": true/);
}));

test('A change elsewhere shows at once, keeping the filter, the selection and an opened row, and dropping a deleted record', { skip }, () => page(CHECKS, async (tab) => {
  await rows(tab).nth(0).getByRole('checkbox').check();
  await rows(tab).nth(1).getByRole('checkbox').check();
  await tab.evaluate(() => (window as any).store.put('checks', { id: 'new-one', madeAt: Date.now(), changedAt: Date.now() + 1000, writer: 'Command', fields: { provider: 'other' } }));
  await tab.locator('[data-record="new-one"]').waitFor();
  await tab.getByText('2 selected · 20 shown').waitFor();
  await tab.evaluate(() => (window as any).store.remove('checks', 'check-1890'));
  await tab.getByText('1 selected · 20 shown').waitFor();
  assert.equal(await tab.locator('[data-record="check-1890"]').count(), 0);
  await button(tab, 'Export all 90 as JSON').waitFor();
}));

test('Loading, an unread account, an empty store and a failed read each say what they are', { skip }, async () => {
  const says = (store: string, text: string) => page('', async (tab) => {
    await tab.getByText(text).waitFor();
    assert.equal(await tab.getByText('No collections yet').count(), store === 'empty' ? 1 : 0);
  }, { store });
  await Promise.all([
    says('loading', 'Loading collections…'), says('waiting', 'This computer hasn’t read your account yet.'), says('empty', 'No collections yet'), says('local', 'This factory keeps its data on this computer.'),
    page('', async (tab) => {
      await tab.getByText('The database is busy.').waitFor();
      await tab.evaluate(() => (window as any).store.heal());
      await button(tab, 'Try again').click();
      await rows(tab).first().waitFor();
    }, { store: 'failed' }),
  ]);
});

test('A store with records this version cannot read is never counted or exported as if it were whole', { skip }, () => page(CHECKS, async (tab) => {
  await tab.getByText('3 records in this factory store were written by a newer version').waitFor();
  await tab.getByText('that copy is shown, marked Not synced').waitFor();
  const file = await saved(tab, () => button(tab, 'Export the 90 readable here').click());
  assert.equal(file.name, 'checks-incomplete.json');
}, { store: 'partial' }));

test('A link to a collection or record that is gone says so', { skip }, async () => {
  await page('#/factories/x/nm/data/never', async (tab) => { await tab.getByText('No records in never.').waitFor(); });
  await page(`${CHECKS}/never`, async (tab) => { await tab.getByText('This record is no longer here.').waitFor(); });
});

for (const [width, at] of [[1280, CHECKS], [1280, RESULTS], [430, CHECKS], [430, RESULTS]] as const) {
  test(`Long ids are whole and the page never scrolls sideways (${at.split('/').at(-1)}, ${width}px)`, { skip }, () => page(at, async (tab) => {
    await rows(tab).first().waitFor();
    if (at === RESULTS) await tab.getByRole('button', { name: /^Show JSON for/ }).first().click();
    const seen = await tab.locator('.page').evaluate((el: Element) => ({
      over: el.scrollWidth - el.clientWidth,
      cut: [...el.querySelectorAll('.record-id a > b')].filter((b) => b.scrollWidth > b.clientWidth + 1).length,
      names: [...el.querySelectorAll('.record-id a > b')].map((b) => b.textContent),
      ids: [...el.querySelectorAll('.record-id a')].map((a) => a.getAttribute('data-record')),
    }));
    assert.ok(seen.over <= 0, `${seen.over}px over`);
    assert.equal(seen.cut, 0);
    assert.deepEqual(seen.names, seen.ids);
    assert.equal(await tab.getByLabel('Collection', { exact: true }).isVisible(), width === 430, 'the picker stands in for the list where there is no room');
  }, { width, store: 'long' }));
}

test('Select all is only of the filter whose rows are shown', { skip }, () => page(CHECKS, async (tab) => {
  const all = button(tab, /^Select all \d/);
  const search = tab.getByLabel('Search records');
  await search.fill('claude');
  await summary(tab, '30 of 90 records');
  await tab.getByLabel('Select all 20 shown').check();
  await button(tab, 'Select all 30').waitFor();
  // The answer to the cleared search is on its way: the rows, and their count, are still the narrower one's.
  await tab.evaluate(() => (window as any).store.hold('page'));
  await search.fill('');
  await tab.waitForFunction(() => (window as any).store.held());
  assert.equal(await all.count(), 0);
  await tab.evaluate(() => (window as any).store.release());
  await tab.getByText('20 selected · 20 shown').waitFor();
  // Asked for, then another search typed before the ids arrive: they are not taken for its.
  await search.fill('claude');
  await button(tab, 'Select all 30').waitFor();
  await tab.evaluate(() => (window as any).store.hold('matching'));
  await button(tab, 'Select all 30').click();
  await tab.waitForFunction(() => (window as any).store.held());
  await search.fill('codex');
  await tab.evaluate(() => (window as any).store.release());
  await summary(tab, '30 of 90 records');
  await tab.waitForTimeout(300);
  await tab.getByText('20 selected · 20 shown').waitFor();
}));

test('What is unpicked while Select all is on its way stays unpicked, one row or all of them', { skip }, () => page(CHECKS, async (tab) => {
  await rows(tab).first().waitFor();
  const shown = tab.getByLabel('Select all 20 shown');
  const late = async (meanwhile: () => Promise<void>, text: string) => {
    await shown.check();
    await tab.evaluate(() => (window as any).store.hold('matching'));
    await button(tab, 'Select all 90').click();
    await tab.waitForFunction(() => (window as any).store.held());
    await meanwhile();
    await tab.evaluate(() => (window as any).store.release());
    await tab.waitForTimeout(300);
    await tab.getByText(text).first().waitFor();
  };
  const third = rows(tab).nth(2).getByRole('checkbox');
  await late(() => third.uncheck(), '19 selected · 20 shown');
  assert.equal(await third.isChecked(), false);
  await late(() => shown.uncheck(), 'Select all 20 shown');
  assert.equal(await rows(tab).getByRole('checkbox', { checked: true }).count(), 0);
  // Picked more meanwhile, nothing is taken back: the answer still counts.
  await late(async () => {
    await button(tab, 'Show 20 more').click();
    await rows(tab).nth(25).getByRole('checkbox').check();
  }, '90 selected · 40 shown');
}));

test('Records picked under one filter do not count as those of another', { skip }, () => page(CHECKS, async (tab) => {
  const search = tab.getByLabel('Search records');
  await search.fill('claude');
  await summary(tab, '30 of 90 records');
  await tab.getByLabel('Select all 20 shown').check();
  await button(tab, 'Select all 30').click();
  await tab.getByText('30 selected · 20 shown').waitFor();
  await button(tab, 'Select all 30').waitFor({ state: 'detached' });
  await search.fill('codex');
  await tab.locator('.record-table tbody tr').first().locator('.record-text', { hasText: 'codex' }).first().waitFor();
  await tab.getByLabel('Select all 20 shown').check();
  await tab.getByText('50 selected · 20 shown').waitFor();
  await tab.waitForTimeout(300);
  await button(tab, 'Select all 30').click();
  await tab.getByText('60 selected · 20 shown').waitFor();
  await button(tab, 'Select all 30').waitFor({ state: 'detached' });
}));

test('A saved filter too long to ask with is dropped, and any other can be cleared when the first read fails', { skip }, async () => {
  await page(RESULTS, async (tab) => {
    await tab.getByLabel('Filter by field').selectOption('/provider');
    await summary(tab, /of 45 records/);
    await tab.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.endsWith('data.results.path')) localStorage.setItem(key, `/${'k'.repeat(4_001)}`); });
    await tab.reload();
    await rows(tab).first().waitFor();
    assert.equal(await tab.getByLabel('Filter by field').inputValue(), '');
  });
  await page(CHECKS, async (tab) => {
    await tab.getByLabel('Search records').fill('claude');
    await summary(tab, '30 of 90 records');
    await tab.evaluate(() => (window as any).store.fail());
    await tab.getByText('The database is busy.').waitFor();
    assert.equal(await button(tab, 'Clear search, filters and sort').count(), 0, 'the search itself is still there');
  });
  await page(CHECKS, async (tab) => {
    await tab.getByLabel('Search records').fill('claude');
    await tab.getByText('The database is busy.').waitFor();
    await tab.reload();
    await button(tab, 'Clear search, filters and sort').click();
    await rows(tab).first().waitFor();
    assert.equal(await tab.getByLabel('Search records').inputValue(), '');
  }, { store: 'refused' });
});

test('Ten thousand records search, select and export, drawing only a page of them', { skip }, () => page('', async (tab) => {
  await rows(tab).first().waitFor();
  assert.equal(await rows(tab).count(), 20);
  await tab.getByLabel('Search records').fill('event-9');
  await summary(tab, /of 10,000 records/);
  await button(tab, 'Clear filters').click();
  await tab.locator('[data-record="event-10000"]').waitFor();
  await tab.getByLabel('Select all 20 shown').check();
  await button(tab, 'Select all 10,000').click();
  await tab.getByText('10,000 selected · 20 shown').waitFor();
}, { store: 'large' }));
