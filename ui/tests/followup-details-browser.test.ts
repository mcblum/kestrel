// Titles, details and notes of followup items (docs/designs/followup-details.md) driven in a browser over the listings
// harness: opened apart from the checkbox, remembered, edited with who wrote what kept apart, and added with an item.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browser, skip, url } from './listings-harness.ts';

interface Page { tab: any; column: any; sent(part: string): any[]; row(text: string): any }

async function withColumn(query: string, run: (page: Page) => Promise<void>, { theme = 'light', height = 1000 } = {}): Promise<void> {
  const tab = await browser!.newPage({ viewport: { width: 1480, height }, colorScheme: theme });
  tab.setDefaultTimeout(8_000);
  const errors: string[] = [];
  const asked: string[] = [];
  tab.on('pageerror', (error: Error) => errors.push(error.message));
  tab.on('console', (m: any) => m.text().startsWith('fixture PATCH') && asked.push(m.text()));
  try {
    await tab.goto(`${url}?page=decisions&show=details${query}`);
    await tab.locator('.fu-wall-card .fu-select-title').first().click();
    const column = tab.locator('.fu-pinned');
    await column.waitFor();
    await run({
      tab, column, row: (text) => column.locator('.fu-items li').filter({ hasText: text }).first(),
      sent: (part) => asked.map((a) => JSON.parse(a.slice(a.indexOf('|') + 1))).filter((b) => part in b).map((b) => (part === 'edit' ? b : b[part])),
    });
    assert.deepEqual(errors, []);
  } finally {
    await tab.close();
  }
}

const title = (within: any, name: string) => within.getByRole('button', { name, exact: true });
const until = async (tab: any, holds: () => Promise<boolean> | boolean, what: string) => {
  for (let n = 0; n < 60; n++) {
    if (await holds()) return;
    await tab.waitForTimeout(50);
  }
  assert.fail(what);
};
const MEDIA = 'Find what filled the media pool';

test('a title opens its details by mouse and keyboard, several at once, and completes nothing', { skip }, () => withColumn('', async ({ tab, column, row, sent }) => {
  await column.getByText('1 of 7 complete').waitFor();
  await title(column, MEDIA).click();
  const media = row(MEDIA);
  await media.getByText('From the workflow').waitFor();
  await media.getByText('Your notes', { exact: true }).waitFor();
  await media.getByText('The agent gets the title and both sections.').waitFor();
  await title(column, 'Plan the maintenance window').focus();
  await tab.keyboard.press('Enter');
  await row('Plan the maintenance window').getByText('Ask which evening suits everyone.').waitFor();
  assert.equal(await row('Plan the maintenance window').getByText('From the workflow').count(), 0, 'what the user wrote is not the workflow’s');
  await title(column, 'Save the full scan log').focus();
  await tab.keyboard.press('Space');
  await column.getByText('Kept for 30 days.').waitFor();
  assert.equal(await column.locator('.fu-details').count(), 3);
  assert.deepEqual(sent('checked'), []);
  await column.getByText('1 of 7 complete').waitFor();
  assert.equal(await title(column, 'Check the next scan for gaps').count(), 0, 'nothing to open, so no button');
  await column.getByRole('checkbox', { name: `Complete ${MEDIA}`, exact: true }).check();
  await column.getByText('2 of 7 complete').waitFor();
  await column.getByRole('checkbox', { name: `Reopen ${MEDIA}`, exact: true }).waitFor();
  assert.equal(sent('checked').length, 1);
  // The card beside it keeps its own, and both are there again after a reload.
  assert.equal(await tab.locator('.fu-wall-card .fu-details').count(), 0);
  await tab.reload();
  await tab.locator('.fu-wall-card .fu-select-title').first().click();
  await until(tab, async () => (await column.locator('.fu-details').count()) === 3, 'what was open is open again');
  await title(column, MEDIA).click();
  assert.equal(await column.locator('.fu-details').count(), 2);
}));

test('a long title from before is cut to two lines and opens whole', { skip }, () => withColumn('', async ({ tab, column }) => {
  const long = column.getByRole('button', { name: /^Look into why the media pool/ });
  const lines = () => long.locator('.fu-item-text').evaluate((e: HTMLElement) => Math.round(e.clientHeight / parseFloat(getComputedStyle(e).lineHeight)));
  assert.equal(await lines(), 2);
  await long.click();
  assert.equal(await long.getAttribute('aria-expanded'), 'true');
  assert.equal(await lines() > 2, true);
  assert.equal(await long.locator('.fu-item-text').evaluate((e: HTMLElement) => e.scrollHeight <= e.clientHeight + 1), true);
  assert.match(await long.innerText(), /until the list has been read$/);
}));

test('details opened at the bottom come into view above the add line', { skip }, () => withColumn('', async ({ tab, column, row }) => {
  await title(column, 'Save the full scan log').click();
  await column.getByText('Kept for 30 days.').waitFor();
  const [box, add] = [await row('Save the full scan log').boundingBox(), await column.locator('.fu-quick').boundingBox()];
  assert.equal(box.y + box.height <= add.y + 1, true);
}, { height: 520 }));

test('Edit item opens the editor there: the evidence is read, the notes are written, and only they are sent', { skip }, () => withColumn('', async ({ tab, column, row, sent }) => {
  await title(column, MEDIA).click();
  await row(MEDIA).getByRole('button', { name: 'Edit item' }).click();
  const notes = column.getByLabel('Your notes');
  assert.equal(await notes.inputValue(), 'List the largest additions, grouped by folder. Don’t move or delete anything.');
  await column.getByText('The report doesn’t identify which files account for the increase.').waitFor();
  assert.equal(await column.getByLabel('Details', { exact: true }).count(), 0, 'a workflow’s words are not edited');
  assert.equal(await tab.evaluate(() => document.activeElement!.getAttribute('aria-label')), 'Item title 1');
  await notes.fill('Only the ten largest.\nLeave them there.');
  await column.getByRole('button', { name: 'Cancel' }).click();
  await tab.getByText('Discard your changes?').waitFor();
  await tab.getByRole('button', { name: 'Keep editing' }).first().click();
  // One at a time: another item's take their place, and what was written stays.
  await column.getByRole('button', { name: 'Show details for Plan the maintenance window' }).click();
  await column.getByLabel('Details', { exact: true }).fill('Thursday evening.');
  assert.equal(await notes.count(), 0);
  await column.getByRole('button', { name: 'Save', exact: true }).click();
  await row(MEDIA).getByText('Only the ten largest.').waitFor();
  const [edit] = sent('edit');
  assert.equal(edit.edit.items[0].notes, 'Only the ten largest.\nLeave them there.');
  assert.equal('context' in edit.edit.items[0], false);
  assert.equal(edit.edit.items[2].context, 'Thursday evening.');
  assert.deepEqual(edit.edit.items.map((i: object) => 'context' in i || 'notes' in i), [true, false, true, false, false, false, false]);
  await tab.reload();
  await tab.locator('.fu-wall-card .fu-select-title').first().click();
  await row(MEDIA).getByText('Only the ten largest.').waitFor();
}));

test('details over their limit are named, not cut, and the draft stays', { skip }, () => withColumn('', async ({ tab, column, sent }) => {
  await column.getByRole('button', { name: /^Edit Morning/ }).click();
  await column.getByRole('button', { name: 'Show details for Plan the maintenance window' }).click();
  await column.getByLabel('Details', { exact: true }).fill('x'.repeat(1001));
  await column.getByRole('button', { name: `Show details for ${MEDIA}` }).click();
  await column.getByRole('button', { name: 'Save', exact: true }).click();
  await column.getByRole('alert').getByText('The details of “Plan the maintenance window” can have at most 1,000 characters, and has 1,001.').waitFor();
  assert.equal((await column.getByLabel('Details', { exact: true }).inputValue()).length, 1001);
  assert.deepEqual(sent('edit'), []);
}));

test('the editor by keyboard: Tab reaches the details, Alt+Shift+Down opens them, Escape leaves', { skip }, () => withColumn('', async ({ tab, column }) => {
  await column.getByRole('button', { name: /^Edit Morning/ }).click();
  const focused = () => tab.evaluate(() => { const e = document.activeElement as HTMLElement; return e.getAttribute('aria-label') ?? (e as HTMLTextAreaElement).labels?.[0]?.textContent ?? e.tagName; });
  assert.equal(await focused(), 'Item title 1');
  await tab.keyboard.press('Tab');
  assert.equal(await focused(), `Show details for ${MEDIA}`);
  await tab.keyboard.press('Shift+Tab');
  await tab.keyboard.press('Alt+Shift+ArrowDown');
  await tab.keyboard.press('Tab');
  await tab.keyboard.press('Tab');
  assert.match(await focused(), /^Your notes/);
  await tab.keyboard.press('Escape');
  await title(column, MEDIA).waitFor();
}));

test('an item is added by its title alone, or with details', { skip }, () => withColumn('', async ({ tab, column, row, sent }) => {
  const entry = column.getByRole('textbox', { name: 'Add an item' });
  await entry.fill('Only a title');
  await tab.keyboard.press('Enter');
  await row('Only a title').waitFor();
  await column.getByRole('button', { name: 'Show details for the new item' }).click();
  await entry.fill('Compare the snapshots');
  await column.getByLabel('Details', { exact: true }).fill('The two latest.\nBy folder.');
  await column.locator('.fu-quick').getByRole('button', { name: 'Add', exact: true }).click();
  await title(column, 'Compare the snapshots').click();
  await row('Compare the snapshots').getByText('The two latest.').waitFor();
  assert.deepEqual(sent('addItem'), ['Only a title', { text: 'Compare the snapshots', context: 'The two latest.\nBy folder.' }]);
  assert.equal(await entry.inputValue(), '');
}));

test('an item that is refused keeps its title and details', { skip }, () => withColumn('&refuse', async ({ tab, column }) => {
  await column.getByRole('button', { name: 'Show details for the new item' }).click();
  await column.getByRole('textbox', { name: 'Add an item' }).fill('Compare the snapshots');
  await column.getByLabel('Details', { exact: true }).fill('The two latest.');
  await column.locator('.fu-quick').getByRole('button', { name: 'Add', exact: true }).click();
  await tab.getByText('The followup is full.').first().waitFor();
  assert.equal(await column.getByLabel('Details', { exact: true }).inputValue(), 'The two latest.');
  assert.equal(await column.getByRole('textbox', { name: 'Add an item' }).inputValue(), 'Compare the snapshots');
}));

for (const theme of ['light', 'dark']) test(`open, edited and added details stay inside a column of 228px (${theme})`, { skip }, () => withColumn('&column=228', async ({ tab, column, row }) => {
  const outside = () => tab.evaluate(() => {
    const edge = document.querySelector('.fu-pinned')!.getBoundingClientRect();
    return [...document.querySelectorAll('.fu-pinned :is(.fu-items, .fu-quick, .fu-edit-footer) :is(button, textarea, input, p, b, small, svg)')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > edge.right - 8 || r.left < edge.left + 8); }).map((e) => `${e.tagName}.${e.getAttribute('class')}`);
  });
  await title(column, MEDIA).click();
  await column.getByRole('button', { name: 'Show details for the new item' }).click();
  assert.deepEqual(await outside(), []);
  await row(MEDIA).getByRole('button', { name: 'Edit item' }).click();
  await column.getByLabel('Your notes').waitFor();
  assert.deepEqual(await outside(), []);
}, { theme }));
