// Editing a factory's records on its Data page (docs/designs/factories.md, section 15, "Editing a record"), operated in
// a browser on the listings harness's made-up store (design/listings/store-fixture.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browser, skip, url } from './listings-harness.ts';

const RESULTS = '#/factories/x/nm/data/results';
const RECORD = `${RESULTS}/result-240`;
const EDIT = `${RECORD}/edit`;

/** `tree`: Tree is picked first, for what is done in it; a record and its editor open on JSON. */
async function page(at: string, run: (tab: any) => Promise<void>, { store = '', width = 1280, tree = false } = {}) {
  const context = await browser!.newPage({ viewport: { width, height: 860 } });
  context.setDefaultTimeout(8_000);
  const errors: Error[] = [];
  context.on('pageerror', (error: Error) => errors.push(error));
  try {
    await context.goto(`${url}?page=factory-data&theme=light${store && `&store=${store}`}${at}`, { timeout: 30_000 });
    if (tree) await button(context, 'Tree').click();
    await run(context);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

const button = (tab: any, name: string | RegExp) => tab.getByRole('button', typeof name === 'string' ? { name, exact: true } : { name });
const status = (tab: any, text: string) => tab.locator('.save-bar-status').getByText(text, { exact: true }).waitFor();
const toast = (tab: any, text: string | RegExp) => tab.locator('.toast-stack').getByText(text).waitFor();
const dialog = (tab: any, title: string) => tab.getByRole('dialog', { name: title });
const focused = (tab: any): Promise<string | null> => tab.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? null);
const store = (tab: any, id = 'result-240', collection = 'results') => tab.evaluate(([c, i]: string[]) => (window as any).store.collections[c!].find((row: any) => row.id === i) ?? null, [collection, id]);
const asked = (tab: any): Promise<any[]> => tab.evaluate(() => (window as any).store.asked);
const next = (tab: any, outcome: string) => tab.evaluate((what: string) => (window as any).store.next(what), outcome);
/** Another writer changes these fields of the record. */
const meanwhile = (tab: any, fields: object) => tab.evaluate((given: object) => {
  const held = (window as any).store.collections.results.find((row: any) => row.id === 'result-240');
  (window as any).store.put('results', { ...held, writer: 'Run 9 · Check', changedAt: Math.max(Date.now(), held.changedAt + 1), fields: { ...held.fields, ...given } });
}, fields);
async function setValue(tab: any, at: string, text: string) {
  await button(tab, `Edit ${at}`).click();
  await tab.getByLabel('Value', { exact: true }).fill(text);
  await tab.keyboard.press('Enter');
}
async function setJson(tab: any, change: (text: string) => string) {
  if (await button(tab, 'JSON').getAttribute('aria-pressed') !== 'true') await button(tab, 'JSON').click();
  const field = tab.getByLabel('Record JSON');
  await field.fill(change(await field.inputValue()));
}

test('A value deep in the record is edited from the keyboard, and only its own field is written', { skip }, () => page(RECORD, async (tab) => {
  await button(tab, 'Edit record').focus();
  await tab.keyboard.press('Enter');
  await status(tab, 'No changes to save.');
  await button(tab, 'Tree').click();
  assert.equal(await button(tab, 'Save changes').isDisabled(), true);
  const before = await store(tab);
  const edit = button(tab, 'Edit target / client / version');
  await edit.focus();
  await tab.keyboard.press('Enter');
  await status(tab, 'Apply this edit with ✓ or cancel it.');
  for (const name of ['JSON', 'Expand all', 'Collapse all', 'Save changes']) assert.equal(await button(tab, name).isDisabled(), true, `${name} waits for the edit`);
  await tab.keyboard.press('Escape');
  await status(tab, 'No changes to save.');
  assert.equal(await focused(tab), 'Edit target / client / version');
  await tab.keyboard.press('Enter');
  await tab.keyboard.type('0.95.0');
  await tab.keyboard.press('Enter');
  await status(tab, 'Changed target');
  assert.equal(await focused(tab), 'Edit target / client / version');
  assert.deepEqual(await asked(tab), [], 'nothing is written before Save');
  await button(tab, 'Save changes').focus();
  await tab.keyboard.press('Enter');
  await tab.locator('.record-facts').getByText('User', { exact: true }).waitFor();
  assert.match(tab.url(), /result-240$/);
  const [{ body }] = await asked(tab);
  assert.deepEqual(body, { fields: { target: { ...before.fields.target, client: { ...before.fields.target.client, version: '0.95.0' } } }, expect: JSON.stringify(before) });
  assert.equal(await focused(tab), 'Edit record');
}, { tree: true }));

test('A key is added, given a type, renamed and removed, and every other key stays where it was', { skip }, () => page(EDIT, async (tab) => {
  await button(tab, 'Add to target / client').click();
  await tab.keyboard.type('note');
  await tab.keyboard.press('Enter');
  await button(tab, 'Edit target / client / note').click();
  await tab.getByLabel('Value type').selectOption('number');
  await tab.getByLabel('Value', { exact: true }).fill('12345678901234567890');
  await tab.keyboard.press('Enter');
  await status(tab, 'This number can’t be kept exactly. Shorten it, or put it in quotes to keep it as text.');
  assert.equal(await tab.getByLabel('Value', { exact: true }).inputValue(), '12345678901234567890', 'what was typed stays');
  await tab.getByLabel('Value', { exact: true }).fill('42');
  await tab.keyboard.press('Enter');
  await button(tab, 'Rename target / client / version').click();
  await status(tab, 'Press Enter to apply the name, or Escape to cancel it.');
  await tab.getByLabel('Key', { exact: true }).fill('release');
  await tab.keyboard.press('Enter');
  await button(tab, 'Remove result / error').click();
  await status(tab, 'Changed target · Changed result');
  await button(tab, 'Remove provider').click();
  await button(tab, 'Save changes').click();
  await button(tab, 'Edit record').waitFor();
  const [{ body }] = await asked(tab);
  assert.deepEqual(body.remove, ['provider']);
  assert.equal(JSON.stringify(body.fields.target), '{"client":{"release":"0.94.0","platform":"linux-x64","note":42},"app":{"version":"0.5.0-beta.23"}}');
  assert.deepEqual(Object.keys(body.fields.result), ['summary', 'tests']);
}, { tree: true }));

test('JSON that does not read keeps its text, says where it stops, and lets nothing else happen', { skip }, () => page(EDIT, async (tab) => {
  await setJson(tab, (text) => text.replace('"passed": 18,', '"passed": 18'));
  await status(tab, 'Invalid JSON at line 15, column 7. Expected a comma or }.');
  assert.equal(await button(tab, 'Tree').isDisabled(), true);
  assert.equal(await button(tab, 'Save changes').isDisabled(), true);
  await button(tab, 'Go to error').click();
  const at = await tab.getByLabel('Record JSON').evaluate((field: HTMLTextAreaElement) => ({ rest: field.value.slice(field.selectionStart), focused: document.activeElement === field }));
  assert.ok(at.focused && at.rest.startsWith('"failed"'), JSON.stringify(at));
  await setJson(tab, () => '{ "a": 1, "a": 2 }');
  await status(tab, 'Two keys have the same name on line 1. Rename one before saving.');
  await setJson(tab, () => '{ "a": 12345678901234567890 }');
  await status(tab, 'Line 1: This number can’t be kept exactly. Shorten it, or put it in quotes to keep it as text.');
  await setJson(tab, () => '[1]');
  await status(tab, 'A record is a JSON object. Put the list in a named field, such as { "items": [1] }.');
  await setJson(tab, () => '"beta"');
  await status(tab, 'A record is a JSON object. Put the value in a named field, such as { "value": "beta" }.');
  await setJson(tab, () => '{ "a b": 1 }');
  await status(tab, 'Invalid top-level field name. Use up to 120 letters, digits, hyphens or underscores.');
  assert.equal(await button(tab, 'Tree').isDisabled(), false, 'a name can be put right in either view');
}));

test('Go to error scrolls a long record to the place', { skip }, () => page(EDIT, async (tab) => {
  await setJson(tab, () => `{\n${Array.from({ length: 200 }, (_, at) => `"f${at}": ${at === 150 ? 'x' : at},`).join('\n')}\n"end": 1 }`);
  const field = tab.getByLabel('Record JSON');
  await field.evaluate((el: HTMLTextAreaElement) => { el.setSelectionRange(0, 0); el.scrollTop = 0; });
  await button(tab, 'Go to error').click();
  await tab.waitForTimeout(100);
  const [top, height, over] = await field.evaluate((el: HTMLTextAreaElement) => [el.scrollTop, el.clientHeight, document.querySelector('.code-field-tokens')?.scrollTop ?? el.scrollTop]);
  const line = 12 + 151 * 12 * 1.65;
  assert.ok(line > top && line < top + height, `${line} is not between ${top} and ${top + height}`);
  assert.equal(over, top, 'the colours scroll with the text');
}));

test('A change to other fields is kept and does not stop a save', { skip }, () => page(EDIT, async (tab) => {
  await setValue(tab, 'target / client / version', '0.95.0');
  await meanwhile(tab, { provider: 'claude' });
  await button(tab, 'Save changes').click();
  await button(tab, 'Edit record').waitFor();
  const { fields } = await store(tab);
  assert.equal(fields.provider, 'claude');
  assert.equal(fields.target.client.version, '0.95.0');
  assert.deepEqual((await asked(tab)).map(({ body }) => Object.keys(body.fields)), [['target'], ['target']]);
}, { tree: true }));

test('A record changed in the same field asks which to keep, as often as it changes', { skip }, () => page(EDIT, async (tab) => {
  await setValue(tab, 'target / client / version', '0.95.0');
  await setValue(tab, 'provider', 'mine');
  await meanwhile(tab, { target: { client: 'first' }, result: 'theirs' });
  const save = button(tab, 'Save changes');
  const changed = dialog(tab, 'This record changed');
  await save.click();
  await changed.getByText('"first"').waitFor();
  assert.equal(await focused(tab), 'Keep editing');
  assert.deepEqual(await changed.locator('h3').allInnerTexts(), ['target'], 'only the field both changed');
  await changed.getByText('Run 9 · Check updated result-240 while you were editing.').waitFor();
  await tab.keyboard.press('Enter');
  await status(tab, 'Changed provider · Changed target');
  await save.click();
  await meanwhile(tab, { target: { client: 'second' } });
  await button(changed, 'Save mine').click();
  await changed.getByText('"second"').waitFor();
  assert.notEqual((await store(tab)).fields.provider, 'mine', 'nothing is written while it is asked');
  await button(changed, 'Use latest').click();
  await status(tab, 'Changed provider');
  await save.click();
  await button(tab, 'Edit record').waitFor();
  assert.deepEqual((await store(tab)).fields, { provider: 'mine', target: { client: 'second' }, result: 'theirs' });
}, { tree: true }));

test('Save mine writes the draft’s version of the field and leaves the rest as it is now', { skip }, () => page(EDIT, async (tab) => {
  await button(tab, 'Remove target').click();
  await meanwhile(tab, { target: 'theirs', provider: 'theirs' });
  await button(tab, 'Save changes').click();
  const changed = dialog(tab, 'This record changed');
  await changed.getByText('Removed', { exact: true }).waitFor();
  await button(changed, 'Save mine').click();
  await button(tab, 'Edit record').waitFor();
  assert.equal(await tab.getByRole('dialog').count(), 0, 'and it leaves without asking about unsaved changes');
  assert.deepEqual(Object.keys((await store(tab)).fields).sort(), ['provider', 'result']);
  assert.equal((await store(tab)).fields.provider, 'theirs');
}, { tree: true }));

test('A record deleted meanwhile is said to be, never made again, and the draft stays', { skip }, () => page(EDIT, async (tab) => {
  await setValue(tab, 'provider', 'mine');
  await tab.evaluate(() => (window as any).store.remove('results', 'result-240'));
  await button(tab, 'Save changes').click();
  await button(dialog(tab, 'This record was deleted'), 'Keep editing').click();
  await status(tab, 'Changed provider');
  assert.equal(await store(tab), null);
  await tab.locator('.json-tree').getByText('"mine"').waitFor();
}, { tree: true }));

test('Another record made with a deleted one’s ID is never written to, however its fields differ', { skip }, () => page(EDIT, async (tab) => {
  await setJson(tab, (text) => text.replace('{', '{ "approved": true,'));
  await tab.evaluate(() => {
    const at = Date.now();
    (window as any).store.remove('results', 'result-240');
    (window as any).store.put('results', { id: 'result-240', madeAt: at, changedAt: at, writer: 'Run 9 · Check', fields: { owner: 'B' } });
  });
  for (let i = 0; i < 2; i++) {
    await button(tab, 'Save changes').click();
    await dialog(tab, 'This record was replaced').getByText('another record was made with its ID').waitFor();
    await button(tab, 'Keep editing').click();
  }
  assert.deepEqual((await store(tab)).fields, { owner: 'B' });
  assert.match(await tab.getByLabel('Record JSON').inputValue(), /"approved": true/);
}));

test('A refused save, one that never arrived and one whose answer was lost keep the draft', { skip }, () => page(EDIT, async (tab) => {
  await setValue(tab, 'provider', 'mine');
  const save = button(tab, 'Save changes');
  // Longer than the window, so the bar sticks to its foot over the page.
  await tab.setViewportSize({ width: 1280, height: 600 });
  await next(tab, 'refused');
  await save.click();
  await toast(tab, 'Record not saved. This looks like a key. Remove it and keep secrets in Kestrel Vault.');
  assert.ok(await tab.evaluate(() => document.querySelector('.toast-stack')!.getBoundingClientRect().bottom <= document.querySelector('.save-bar')!.getBoundingClientRect().top), 'the reason does not cover Save');
  await status(tab, 'Changed provider');
  await next(tab, 'unreached');
  await save.click();
  await toast(tab, 'Couldn’t reach the store. Your edits are still here. Try saving again.');
  await status(tab, 'Changed provider');
  await next(tab, 'lost');
  await save.click();
  await toast(tab, 'Couldn’t reach the store. Your edits are still here. Try saving again.');
  await save.click();
  await button(tab, 'Edit record').waitFor();
  assert.equal((await store(tab)).fields.provider, 'mine');
  assert.equal(await tab.locator('.toast-stack').getByText('reach the store').count(), 0);
}, { tree: true }));

test('A new record needs an id of its own; the store decides whether it is free', { skip }, () => page(RESULTS, async (tab) => {
  await button(tab, 'New record').click();
  const id = tab.getByLabel('Record ID');
  await status(tab, 'New record in results');
  assert.equal(await id.evaluate((el: Element) => el === document.activeElement), true);
  await id.fill('not an id');
  await status(tab, 'Invalid record ID. Use up to 120 letters, digits, hyphens or underscores.');
  await id.fill('result-240');
  await setJson(tab, () => '{ "ok": true }');
  const create = button(tab, 'Create record');
  await create.click();
  await status(tab, 'That ID already exists in results. Choose a different ID.');
  assert.equal(await create.isDisabled(), true);
  assert.equal(Object.keys((await store(tab)).fields).includes('ok'), false);
  await id.fill('mine');
  await next(tab, 'lost');
  await create.click();
  await toast(tab, /reach the store/);
  await create.click();
  await button(tab, 'Edit record').waitFor();
  assert.match(tab.url(), /results\/mine$/);
  assert.deepEqual((await store(tab, 'mine')).fields, { ok: true });
  assert.deepEqual((await asked(tab)).map(({ body }) => body.expect), [null, null, null]);
}));

test('Leaving with changes asks first: stay, discard, or save and go on', { skip }, () => page(EDIT, async (tab) => {
  const leave = dialog(tab, 'Save your changes to this record?');
  await setValue(tab, 'provider', 'mine');
  await button(tab, 'Cancel').click();
  await button(leave, 'Cancel').first().click();
  await status(tab, 'Changed provider');
  await tab.locator('.record-back').click();
  await button(leave, 'Discard').click();
  await tab.locator('.record-table').waitFor();
  assert.notEqual((await store(tab)).fields.provider, 'mine');
  await tab.locator('[data-record="result-240"]').click();
  await button(tab, 'Edit record').click();
  await setValue(tab, 'provider', 'mine');
  await tab.locator('.project-list > a').first().click();
  await button(leave, 'Save').click();
  await tab.locator('.collection-title', { hasText: 'checks' }).waitFor();
  assert.equal((await store(tab)).fields.provider, 'mine');
}, { tree: true }));

test('An edit not yet applied counts as a change to lose', { skip }, () => page(EDIT, async (tab) => {
  await button(tab, 'Edit provider').click();
  await tab.keyboard.type('half');
  await tab.locator('.record-back').click();
  const leave = dialog(tab, 'Save your changes to this record?');
  await leave.waitFor();
  assert.equal(await button(leave, 'Save').isDisabled(), true);
}, { tree: true }));

test('An open editor outlives a read that fails, and nothing typed is kept outside it', { skip }, () => page(EDIT, async (tab) => {
  await setValue(tab, 'provider', 'typed-value');
  await button(tab, 'Add to target').click();
  await tab.keyboard.type('typedKey');
  await tab.keyboard.press('Enter');
  await tab.locator('.json-branch[aria-label="Collapse target"]').click();
  await tab.evaluate(() => (window as any).store.fail());
  await tab.waitForTimeout(300);
  await status(tab, 'Changed provider · Changed target');
  const kept = await tab.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  assert.ok(!kept.includes('typed'), 'neither a value nor a key name');
}, { tree: true }));

test('An open editor outlives a wait for the account, however often the page is asked again meanwhile', { skip }, () => page(EDIT, async (tab) => {
  await setValue(tab, 'provider', 'typed-value');
  await tab.evaluate(() => (window as any).store.wait(true));
  await tab.waitForTimeout(300);
  for (let i = 0; i < 2; i++) {
    await meanwhile(tab, { state: `theirs-${i}` });
    await tab.waitForTimeout(300);
    await status(tab, 'Changed provider');
  }
  await tab.evaluate(() => (window as any).store.wait(false));
  await button(tab, 'Save changes').click();
  await tab.locator('.record-back').waitFor();
  await button(tab, 'Edit record').waitFor();
  const { fields } = await store(tab);
  assert.deepEqual([fields.provider, fields.state], ['typed-value', 'theirs-1']);
}, { tree: true }));

test('Use latest shows the record as it is by then, changed again while the question was open', { skip }, () => page(EDIT, async (tab) => {
  await setValue(tab, 'provider', 'mine');
  await meanwhile(tab, { provider: 'second' });
  await button(tab, 'Save changes').click();
  await button(tab, 'Use latest').waitFor();
  await meanwhile(tab, { provider: 'third' });
  await tab.waitForTimeout(400);
  await button(tab, 'Use latest').click();
  await tab.locator('.json-tree').getByText('"third"').waitFor();
  await status(tab, 'No changes to save.');
}, { tree: true }));

test('Use latest is not undone by an older answer that arrives late', { skip }, () => page(EDIT, async (tab) => {
  await setValue(tab, 'provider', 'mine');
  await meanwhile(tab, { provider: 'second' });
  await tab.waitForTimeout(400);
  // What the question asks for as it opens is answered last, with the record as it was then.
  await tab.evaluate(() => (window as any).store.hold());
  await button(tab, 'Save changes').click();
  await button(tab, 'Use latest').waitFor();
  await tab.waitForFunction(() => (window as any).store.held());
  await meanwhile(tab, { provider: 'third' });
  await tab.waitForTimeout(400);
  await button(tab, 'Use latest').click();
  await tab.waitForTimeout(200);
  await tab.evaluate(() => (window as any).store.release());
  await tab.locator('.json-tree').getByText('"third"').waitFor();
  await tab.waitForTimeout(400);
  assert.equal(await tab.locator('.json-tree').getByText('"third"').count(), 1);
  await status(tab, 'No changes to save.');
}, { tree: true }));

test('A change that leaves the record’s time as it was is a change', { skip }, () => page(EDIT, async (tab) => {
  await setValue(tab, 'provider', 'mine');
  await tab.evaluate(() => {
    const held = (window as any).store.collections.results.find((row: any) => row.id === 'result-240');
    (window as any).store.put('results', { ...held, fields: { ...held.fields, provider: 'theirs' } });
  });
  await button(tab, 'Save changes').click();
  await tab.getByRole('dialog').getByText('theirs').first().waitFor();
  assert.equal((await store(tab)).fields.provider, 'theirs');
}, { tree: true }));

test('Nothing typed yet, the editor follows the record as it is now', { skip }, () => page(EDIT, async (tab) => {
  await button(tab, 'Edit provider').waitFor();
  await meanwhile(tab, { provider: 'theirs' });
  await tab.locator('.json-tree').getByText('"theirs"').waitFor();
  await status(tab, 'No changes to save.');
}, { tree: true }));

test('Deleting a record names it, starts on Cancel, and leaves one that changed', { skip }, () => page(RECORD, async (tab) => {
  await button(tab, 'Delete').click();
  const ask = dialog(tab, 'Delete record?');
  await ask.getByText('result-240').waitFor();
  assert.equal(await focused(tab), 'Cancel');
  await tab.keyboard.press('Enter');
  assert.equal(await focused(tab), 'Delete');
  await button(tab, 'Delete').click();
  await meanwhile(tab, { provider: 'theirs' });
  await button(ask, 'Delete record').click();
  await toast(tab, /^Record not deleted\. 1 changed/);
  assert.ok(await store(tab));
  await tab.locator('.json-tree').getByText('"theirs"').waitFor();
  await button(tab, 'Delete').click();
  await button(ask, 'Delete record').click();
  await tab.locator('.record-table').waitFor();
  assert.equal(await store(tab), null);
}, { tree: true }));

test('Delete selected takes exactly the ids confirmed and says what was left', { skip }, () => page(RESULTS, async (tab) => {
  await tab.locator('.record-table').waitFor();
  const more = button(tab, 'More record actions');
  assert.equal(await more.isDisabled(), true);
  for (const id of ['result-240', 'result-239', 'result-238']) await tab.locator(`tr:has([data-record="${id}"]) input[type=checkbox]`).check();
  await more.click();
  await tab.getByRole('menuitem', { name: 'Delete selected…' }).click();
  const ask = dialog(tab, 'Delete 3 records?');
  await ask.waitFor();
  assert.deepEqual((await ask.locator('li').allInnerTexts()).sort(), ['result-238', 'result-239', 'result-240']);
  await tab.evaluate(() => (window as any).store.remove('results', 'result-239'));
  await meanwhile(tab, { provider: 'theirs' });
  await button(ask, 'Delete 3 records').click();
  await toast(tab, 'Deleted 1 of 3 records. 1 changed after you read it and was kept. Check it, then delete again. 1 was already deleted.');
  assert.equal(await store(tab, 'result-238'), null);
  assert.ok(await store(tab));
  await tab.getByText('1 selected').waitFor();
}));

test('A record unpicked before the confirmation opens is not in it', { skip }, () => page(RESULTS, async (tab) => {
  const pick = (id: string) => tab.locator(`tr:has([data-record="${id}"]) input[type=checkbox]`);
  for (const id of ['result-240', 'result-239', 'result-238']) await pick(id).check();
  await tab.evaluate(() => (window as any).store.hold('revisions'));
  await button(tab, 'More record actions').click();
  await tab.getByRole('menuitem', { name: 'Delete selected…' }).click();
  await tab.waitForFunction(() => (window as any).store.held());
  await pick('result-239').uncheck();
  await tab.evaluate(() => (window as any).store.release());
  const ask = dialog(tab, 'Delete 2 records?');
  await ask.waitFor();
  assert.deepEqual((await ask.locator('li').allInnerTexts()).sort(), ['result-238', 'result-240']);
}));

test('Ten thousand picked are deleted, not only the rows loaded', { skip }, () => page('', async (tab) => {
  await tab.getByLabel('Select all 20 shown').check();
  await button(tab, 'Select all 10,000').click();
  await tab.getByText('10,000 selected · 20 shown').waitFor();
  await tab.evaluate(() => (window as any).store.put('events', { id: 'later', madeAt: 1, changedAt: Date.now(), writer: 'x', fields: {} }));
  await tab.locator('[data-record="later"]').waitFor();
  await button(tab, 'More record actions').click();
  await tab.getByRole('menuitem', { name: 'Delete selected…' }).click();
  const ask = dialog(tab, 'Delete 10,000 records?');
  await ask.getByText('and 9,980 more').waitFor();
  assert.equal(await ask.locator('li').count(), 21);
  await button(ask, 'Delete 10,000 records').click();
  await tab.waitForFunction(() => (window as any).store.collections.events.length === 1);
  assert.equal(await tab.evaluate(() => (window as any).store.collections.events[0].id), 'later', 'one made after they were picked is not one of them');
}, { store: 'large' }));

test('A record a newer Kestrel changed cannot be edited or deleted here, and says why', { skip }, () => page(EDIT, async (tab) => {
  await tab.getByText(/written by a newer version of Kestrel and cannot be read here/).first().waitFor();
  for (const name of ['Edit record', 'Delete']) {
    assert.equal(await button(tab, name).isDisabled(), true);
    assert.match(await button(tab, name).getAttribute('title'), /newer version of Kestrel/);
  }
}, { store: 'partial' }));

for (const width of [1280, 430]) {
  test(`Every state of the editor fits (${width}px)`, { skip }, () => page(EDIT, async (tab) => {
    const fits = async (what: string) => {
      const seen = await tab.locator('.page').evaluate((el: Element) => {
        const right = el.getBoundingClientRect().right;
        return { over: el.scrollWidth - el.clientWidth, past: [...el.querySelectorAll('.record-editor :is(button, input, textarea, select)')].filter((each) => each.getBoundingClientRect().right > right + 1).length };
      });
      assert.deepEqual(seen, { over: 0, past: 0 }, what);
    };
    await button(tab, 'Edit provider').waitFor();
    await fits('read');
    await button(tab, 'Edit target / client / version').click();
    await fits('a value');
    await tab.keyboard.press('Escape');
    await button(tab, 'Edit target / client').click();
    await fits('an object');
    await tab.keyboard.press('Escape');
    await button(tab, 'Add to target / client').click();
    await fits('a key');
    await tab.keyboard.press('Escape');
    await setJson(tab, (text) => `${text}!`);
    await fits('JSON');
  }, { width, tree: true }));
}

test('Guide lines are drawn in a record and its editor, and not in an opened row', { skip }, () => page(RECORD, async (tab) => {
  const line = () => tab.locator('.jer-collection-inner').first().evaluate((el: Element) => getComputedStyle(el).borderLeftWidth);
  assert.equal(await line(), '1px');
  await button(tab, 'Edit record').click();
  await button(tab, 'Tree').click();
  await button(tab, 'Edit provider').waitFor();
  assert.equal(await line(), '1px');
  await tab.locator('.record-back').click();
  await tab.getByRole('button', { name: /^Show JSON for/ }).first().click();
  await tab.locator('.json-tree').waitFor();
  assert.equal(await line(), '0px');
}, { tree: true }));
