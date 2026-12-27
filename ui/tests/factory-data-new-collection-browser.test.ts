// JSON first, and a new collection, on a factory's Data page (docs/designs/factories.md, section 15, "A new
// collection"), operated in a browser on the listings harness's made-up store (design/listings/store-fixture.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browser, skip, url } from './listings-harness.ts';

const DATA = '#/factories/x/nm/data';
const NEW = `${DATA}/+`;

async function page(at: string, run: (tab: any) => Promise<void>, { store = '', width = 1280 } = {}) {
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

const button = (tab: any, name: string | RegExp) => tab.getByRole('button', typeof name === 'string' ? { name, exact: true } : { name });
const create = (tab: any) => button(tab, 'Create collection');
const status = (tab: any, text: string) => tab.locator('.save-bar-status').getByText(text, { exact: true }).waitFor();
const toast = (tab: any, text: string | RegExp) => tab.locator('.toast-stack').getByText(text).waitFor();
const rows = (tab: any, collection: string): Promise<any[]> => tab.evaluate((name: string) => (window as any).store.collections[name] ?? [], collection);
const asked = (tab: any): Promise<any[]> => tab.evaluate(() => (window as any).store.asked);
const next = (tab: any, outcome: string) => tab.evaluate((what: string) => (window as any).store.next(what), outcome);
/** Another writer makes the collection, with one record. */
const meanwhile = (tab: any, collection: string, id = 'theirs') => tab.evaluate(([name, record]: string[]) =>
  (window as any).store.put(name, { id: record, madeAt: 1, changedAt: Date.now(), writer: 'Run 9 · Check', fields: { by: 'them' } }), [collection, id]);
const NAME = 'Collection name';
async function type(tab: any, { name = 'settings', id = 'beta', json = '{ "channel": "beta" }' } = {}) {
  await tab.getByLabel(NAME).fill(name);
  await tab.getByLabel('Record ID').fill(id);
  await tab.getByLabel('Record JSON').fill(json);
}
const typed = async (tab: any) => [await tab.getByLabel(NAME).inputValue(), await tab.getByLabel('Record ID').inputValue(), await tab.getByLabel('Record JSON').inputValue()];
const KEPT = ['settings', 'beta', '{ "channel": "beta" }'];
/** The new record is open, and its collection is the one chosen in the list. */
async function opened(tab: any, collection: string, id: string) {
  await button(tab, 'Edit record').waitFor();
  assert.ok(tab.url().endsWith(`${DATA}/${collection}/${id}`), tab.url());
  await tab.waitForFunction((name: string) => document.querySelector('.project-list > a[aria-current="page"] > span')?.textContent === name, collection);
}

test('JSON is the first view and the one a record, its editor and a new one open on; the one picked is kept', { skip }, async () => {
  for (const at of ['results/result-240', 'results/result-240/edit', 'results/+', '+']) {
    await page(`${DATA}/${at}`, async (tab) => {
      const pressed = async () => [await button(tab, 'JSON').getAttribute('aria-pressed'), await button(tab, 'Tree').getAttribute('aria-pressed')];
      await button(tab, 'JSON').waitFor();
      assert.deepEqual(await pressed(), ['true', 'false'], at);
      assert.ok((await button(tab, 'JSON').boundingBox()).x < (await button(tab, 'Tree').boundingBox()).x, `${at}: JSON comes first`);
      await button(tab, 'Tree').click();
      await tab.reload();
      await button(tab, 'Tree').waitFor();
      assert.deepEqual(await pressed(), ['false', 'true'], `${at}, again`);
    });
  }
});

test('A row still opens on its tree', { skip }, () => page(`${DATA}/results`, async (tab) => {
  await button(tab, /^Show JSON for/).first().click();
  await tab.locator('.record-table .json-tree').waitFor();
}));

test('A collection is made with its first record in one write, by keyboard, and both are opened', { skip }, () => page(`${DATA}/results`, async (tab) => {
  await button(tab, 'New collection').focus();
  await tab.keyboard.press('Enter');
  await tab.getByRole('heading', { name: 'New collection' }).waitFor();
  assert.equal(await tab.locator('.project-list > a[aria-current]').count(), 0);
  await tab.waitForFunction(() => document.activeElement?.matches('input'));
  assert.equal(await create(tab).isDisabled(), true);
  await tab.getByText('A collection exists only while it has records.').waitFor();
  await tab.keyboard.type('settings');
  await tab.keyboard.press('Tab');
  await tab.keyboard.type('beta');
  await status(tab, 'New collection settings');
  await tab.getByLabel('Record JSON').fill('{ "channel": "beta", "nested": [1, { "a": null }] }');
  assert.deepEqual(await asked(tab), [], 'nothing is made before it is saved');
  await create(tab).focus();
  await tab.keyboard.press('Enter');
  await opened(tab, 'settings', 'beta');
  const sent = await asked(tab);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].body, { fields: { channel: 'beta', nested: [1, { a: null }] }, expect: null, newCollection: true });
  assert.equal((await rows(tab, 'settings')).length, 1);
}));

test('An empty record will do for a first one', { skip }, () => page(NEW, async (tab) => {
  await tab.getByLabel(NAME).fill('settings');
  await tab.getByLabel('Record ID').fill('beta');
  await create(tab).click();
  await opened(tab, 'settings', 'beta');
}));

test('The first collection of an empty store is made from the page itself', { skip }, () => page(DATA, async (tab) => {
  await tab.getByText('No collections yet').waitFor();
  await button(tab, 'New collection').click();
  await type(tab);
  await create(tab).click();
  await opened(tab, 'settings', 'beta');
}, { store: 'empty' }));

test('Where the picker stands in for the list, New collection is beside it', { skip }, () => page(`${DATA}/results`, async (tab) => {
  await tab.getByLabel('Collection', { exact: true }).waitFor();
  assert.equal(await tab.getByRole('button', { name: 'New collection', exact: true }).count(), 1, 'one that can be reached');
  await button(tab, 'New collection').click();
  await type(tab);
  await create(tab).click();
  await button(tab, 'Edit record').waitFor();
  await tab.locator('.record-back').click();
  assert.equal(await tab.getByLabel('Collection', { exact: true }).locator('option:checked').innerText(), 'settings (1)');
}, { width: 430 }));

test('A name in use is said to be, and the record goes to that collection only when asked to, as typed', { skip }, () => page(NEW, async (tab) => {
  await type(tab, { name: 'results' });
  await status(tab, 'results already exists. Choose another name, or add this record to it.');
  assert.equal(await create(tab).isDisabled(), true);
  assert.equal(await tab.getByLabel(NAME).getAttribute('aria-invalid'), 'true');
  await button(tab, 'Add this record to results').click();
  await status(tab, 'New record in results');
  assert.deepEqual(await typed(tab), ['results', ...KEPT.slice(1)]);
  assert.equal(await tab.getByLabel('Record ID').evaluate((el: Element) => el === document.activeElement), true);
  // Another name is a new collection again.
  await tab.getByLabel(NAME).fill('settings');
  await create(tab).waitFor();
  await tab.getByLabel(NAME).fill('results');
  await button(tab, 'Create record').click();
  await opened(tab, 'results', 'beta');
  const sent = await asked(tab);
  assert.equal(sent.length, 1);
  assert.equal('newCollection' in sent[0].body, false);
  assert.equal((await rows(tab, 'results')).length, 46);
}));

test('A record ID in use in the collection joined is asked for again, and that record is left alone', { skip }, () => page(NEW, async (tab) => {
  await type(tab, { name: 'results', id: 'result-240' });
  await button(tab, 'Add this record to results').click();
  await button(tab, 'Create record').click();
  await status(tab, 'That ID already exists in results. Choose a different ID.');
  assert.equal('channel' in (await rows(tab, 'results')).find((row) => row.id === 'result-240').fields, false);
}));

test('A collection that appears while its name is typed is said to exist', { skip }, () => page(NEW, async (tab) => {
  await type(tab);
  await status(tab, 'New collection settings');
  await meanwhile(tab, 'settings');
  await status(tab, 'settings already exists. Choose another name, or add this record to it.');
  await tab.getByText('settings already has 1 record.').waitFor();
  assert.equal(await create(tab).isDisabled(), true);
  assert.deepEqual(await typed(tab), KEPT);
}));

test('One found only by the write is said to exist too, and nothing is added to it', { skip }, () => page(NEW, async (tab) => {
  await type(tab);
  // Made without the page being told, so only the write can tell.
  await tab.evaluate(() => { (window as any).store.collections.settings = [{ id: 'beta', madeAt: 1, changedAt: 1, writer: 'Run 9 · Check', fields: { by: 'them' } }]; });
  await create(tab).click();
  await status(tab, 'settings already exists. Choose another name, or add this record to it.');
  assert.deepEqual((await rows(tab, 'settings')).map((row) => row.fields), [{ by: 'them' }]);
  assert.deepEqual(await typed(tab), KEPT);
  await button(tab, 'Add this record to settings').click();
  await tab.getByLabel('Record ID').fill('mine');
  await button(tab, 'Create record').click();
  await opened(tab, 'settings', 'mine');
  assert.equal((await rows(tab, 'settings')).length, 2);
}));

test('A refused save, one that never arrived and one whose answer was lost keep the draft; saving again makes it once', { skip }, () => page(NEW, async (tab) => {
  await type(tab);
  await next(tab, 'refused');
  await create(tab).click();
  await toast(tab, 'Record not saved. This looks like a key. Remove it and keep secrets in Kestrel Vault.');
  assert.deepEqual(await typed(tab), KEPT);
  await next(tab, 'unreached');
  await create(tab).click();
  await toast(tab, 'Couldn’t reach the store. Your edits are still here. Try saving again.');
  await next(tab, 'lost');
  await create(tab).click();
  await tab.waitForFunction(() => (window as any).store.collections.settings?.length === 1);
  await toast(tab, 'Couldn’t reach the store. Your edits are still here. Try saving again.');
  // The list has it by now: it is this draft's own, so it is not said to be in the way.
  await tab.locator('.project-list > a', { hasText: 'settings' }).waitFor();
  assert.deepEqual(await typed(tab), KEPT);
  await create(tab).click();
  await opened(tab, 'settings', 'beta');
  assert.equal((await rows(tab, 'settings')).length, 1);
}));

test('A lost answer does not let a collection someone else made pass for this one', { skip }, () => page(NEW, async (tab) => {
  await type(tab);
  await next(tab, 'unreached');
  await create(tab).click();
  await toast(tab, /reach the store/);
  await meanwhile(tab, 'settings', 'beta');
  await create(tab).click();
  await status(tab, 'settings already exists. Choose another name, or add this record to it.');
  assert.deepEqual((await rows(tab, 'settings')).map((row) => row.fields), [{ by: 'them' }]);
}));

test('Leaving with a name typed asks first', { skip }, () => page(NEW, async (tab) => {
  await tab.getByLabel(NAME).fill('settings');
  await tab.locator('.record-back').click();
  const leave = tab.getByRole('dialog', { name: 'Save your changes to the new collection?' });
  await button(leave, 'Cancel').first().click();
  assert.equal(await tab.getByLabel(NAME).inputValue(), 'settings');
  await button(tab, 'Cancel').click();
  await button(leave, 'Discard').click();
  await tab.locator('.record-table').waitFor();
}));

test('Names follow the store’s rules, and a bare list is asked to go in a named field', { skip }, () => page(NEW, async (tab) => {
  await type(tab, { name: 'my settings' });
  await status(tab, 'Invalid collection name. Use up to 120 letters, digits, hyphens or underscores.');
  await tab.getByLabel(NAME).fill('a'.repeat(121));
  await status(tab, 'Invalid collection name. Use up to 120 letters, digits, hyphens or underscores.');
  await tab.getByLabel(NAME).fill('a'.repeat(120));
  await tab.getByLabel('Record JSON').fill('["linux-x64"]');
  await status(tab, 'A record is a JSON object. Put the list in a named field, such as { "items": ["linux-x64"] }.');
  assert.equal(await create(tab).isDisabled(), true);
}));

test('A store that cannot know which names are free makes no collection here, and says why', { skip }, async () => {
  await page(`${DATA}/checks`, async (tab) => {
    await tab.getByText('Until then, no new collection can be made here.').waitFor();
    assert.equal(await button(tab, 'New collection').isDisabled(), true);
    assert.ok(await button(tab, 'New collection').getAttribute('title'));
  }, { store: 'partial' });
  await page(NEW, async (tab) => {
    await type(tab);
    assert.equal(await create(tab).isDisabled(), true);
    assert.equal(await tab.locator('.save-bar-status').getByText('New collection settings').count(), 0);
    // One it can see is still one a record can be added to.
    await tab.getByLabel(NAME).fill('checks');
    await button(tab, 'Add this record to checks').click();
    await button(tab, 'Create record').click();
    await opened(tab, 'checks', 'beta');
  }, { store: 'partial' });
  await page(NEW, async (tab) => {
    await tab.getByText('This computer hasn’t read your account yet.').waitFor();
    assert.equal(await tab.getByLabel(NAME).count(), 0);
  }, { store: 'waiting' });
});

test('A new record makes no collection either where its name may be taken', { skip }, async () => {
  await page(`${DATA}/unused/+`, async (tab) => {
    await tab.getByLabel('Record ID').fill('beta');
    await tab.locator('.save-bar-status').getByText(/cannot tell whether this collection name is free/).waitFor();
    assert.equal(await button(tab, 'Create record').isDisabled(), true);
  }, { store: 'partial' });
  await page(`${DATA}/unused`, async (tab) => {
    await tab.getByText('No records in unused.').waitFor();
    assert.equal(await button(tab, 'New record').isDisabled(), true);
  }, { store: 'partial' });
  await page(`${DATA}/releases/+`, async (tab) => {
    await tab.getByLabel('Record ID').fill('beta');
    await status(tab, 'New record in releases');
    // Emptied without the page being told: the store refuses it.
    await tab.evaluate(() => { (window as any).store.collections.releases = []; });
    await button(tab, 'Create record').click();
    await toast(tab, /cannot tell whether this collection name is free/);
    assert.equal((await rows(tab, 'releases')).length, 0);
  }, { store: 'partial' });
});

test('Deleting the last record says the collection goes too, and it does', { skip }, () => page(`${DATA}/releases`, async (tab) => {
  const goes = /so the collection goes too\.$/;
  const ask = tab.getByRole('dialog');
  const remove = async () => {
    await button(tab, 'More record actions').click();
    await tab.getByRole('menuitem', { name: 'Delete selected…' }).click();
    await ask.waitFor();
  };
  const boxes = tab.locator('.record-table tbody input');
  await boxes.first().waitFor();
  for (let i = 1; i < 6; i++) await boxes.nth(i).check();
  await remove();
  assert.equal(await ask.getByText(goes).count(), 0, 'one is left');
  await button(ask, 'Cancel').click();
  await boxes.first().check();
  await remove();
  await ask.getByText('These are all the records in releases, so the collection goes too.').waitFor();
  await button(ask, 'Cancel').click();
  await boxes.first().uncheck();
  await remove();
  await button(ask, 'Delete 5 records').click();
  await tab.waitForFunction(() => document.querySelectorAll('.record-table tbody tr').length === 1);
  await tab.locator('.record-table [data-record]').click();
  await button(tab, 'Delete').click();
  await ask.getByText('This is the last record in releases, so the collection goes too.').waitFor();
  await button(ask, 'Delete record').click();
  await tab.waitForFunction(() => ![...document.querySelectorAll('.project-list > a > span')].some((each) => each.textContent === 'releases'));
}));

for (const width of [1280, 430, 340]) {
  test(`New collection fits, its fields inside the page's inset (${width}px)`, { skip }, () => page(NEW, async (tab) => {
    const fits = async (what: string) => {
      const seen = await tab.locator('.page').evaluate((el: Element) => {
        const records = el.querySelector('.records')!.getBoundingClientRect();
        const parts = [...el.querySelectorAll('.record-new-id > *, .save-bar button')].map((each) => each.getBoundingClientRect());
        return { over: el.scrollWidth - el.clientWidth, start: Math.min(...parts.map((each) => each.left)) - records.left, end: records.right - Math.max(...parts.map((each) => each.right)) };
      });
      assert.equal(seen.over, 0, what);
      assert.ok(seen.start >= 11.5 && seen.end >= 11.5, `${what}: ${JSON.stringify(seen)}`);
    };
    await tab.getByLabel(NAME).waitFor();
    await fits('empty');
    await tab.getByLabel(NAME).fill('a'.repeat(120));
    await fits('a long name');
    await meanwhile(tab, 'a'.repeat(120));
    await button(tab, /^Add this record to/).waitFor();
    await fits('a long name in use');
    await button(tab, /^Add this record to/).click();
    await fits('joined');
  }, { width }));
}
