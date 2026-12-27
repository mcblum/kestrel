// Settings with another computer picked, and an account's MCP servers (docs/designs/mcp-servers.md, sections 8 and 18;
// drawn in design/mcp-copies), on the production pages in a browser: whose settings are being changed, copies found in
// other apps settled as one server, and one computer's value taken for all of them by Save and nothing before it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browser, skip, url } from './listings-harness.ts';

const INSET = 12;
const CLEAR = 'rgba(0, 0, 0, 0)';
/** A whole page load, unbundled, on a busy CI runner; what is done on the page keeps the shorter timeout. */
const LOAD_MS = 60_000;

interface Shown { tab: any; asked: () => Promise<{ path: string; method: string; body: any }[]> }

async function onPage(query: string, run: (shown: Shown) => Promise<void>, size: { width?: number; height?: number } = {}): Promise<void> {
  const tab = await browser!.newPage({ viewport: { width: 1360, height: 900, ...size } });
  tab.setDefaultTimeout(8_000);
  tab.setDefaultNavigationTimeout(LOAD_MS);
  const errors: string[] = [];
  tab.on('pageerror', (error: Error) => errors.push(error.message));
  try {
    await tab.goto(`${url}?page=settings&${query}`);
    await tab.locator('.settings-body h1').first().waitFor();
    await run({ tab, asked: () => tab.evaluate(() => (window as any).settingsAsked) });
    assert.deepEqual(errors, []);
  } finally {
    await tab.close();
  }
}

const pick = (tab: any, name: string) => tab.locator('.mcp-found-table').getByLabel(`Select ${name}`, { exact: true });
const copiesOf = (tab: any, name: string) => tab.locator('.mcp-copies-toggle', { hasText: name });
const background = (el: Element) => getComputedStyle(el).backgroundColor;
/** Where the first words of an element are drawn. */
const textStart = (el: Element) => { const range = document.createRange(); range.selectNodeContents(el); return Math.round(range.getBoundingClientRect().x); };
/** Nothing on the page is waiting for a Save any more. */
const saved = (tab: any) => tab.getByText('No changes to save.').waitFor();
const share = async (tab: any) => { await tab.locator('.mcp-value-line').first().click(); await tab.getByLabel('Same on all computers').click(); };

for (const theme of ['light', 'dark']) {
  test(`another computer’s settings say whose they are until the account’s begin, and switch back (${theme})`, { skip }, () => onPage(`case=general&theme=${theme}`, async ({ tab }) => {
    const notice = tab.locator('.computer-notice.editing');
    assert.equal(await notice.locator('strong').innerText(), 'Editing Harbor');
    assert.notEqual(await notice.evaluate(background), CLEAR);
    // Still in view with the last of that computer's settings, and gone with them.
    await tab.locator('.settings-body').evaluate((el: Element) => { const room = document.createElement('div'); room.style.height = '900px'; el.append(room); el.scrollTop = 120; });
    const top = (await tab.locator('.settings-body').boundingBox()).y;
    assert.ok(Math.abs((await notice.boundingBox()).y - top) <= 1, 'the notice stays at the top');
    const region = await tab.locator('.computer-region').boundingBox(), order = await tab.locator('.account-section').boundingBox();
    assert.ok(order.y >= region.y + region.height, 'the account’s section comes after the region');
    assert.equal(await tab.locator('.account-section .scope-mark').innerText(), 'All computers');
    const back = notice.getByRole('button', { name: 'Switch to Fieldbook (here)' });
    await back.hover();
    assert.equal(await back.evaluate((el: Element) => getComputedStyle(el).textDecorationLine), 'none');
    await back.click();
    await notice.waitFor({ state: 'detached' });
    assert.equal(await tab.locator('.computer-switcher-name').innerText(), 'Fieldbook');
  }, { height: 420 }));

  test(`copies to choose from and copies of a server Kestrel has open under the same lines (${theme})`, { skip }, async () => {
    const at: number[][] = [];
    for (const [scene, name] of [['review', 'issue-desk'], ['existing', 'signal-feed']] as const) {
      await onPage(`case=${scene}&theme=${theme}`, async ({ tab }) => {
        await copiesOf(tab, name).click();
        const panel = tab.locator('.mcp-copies-panel');
        const box = await panel.boundingBox(), check = await pick(tab, name).boundingBox();
        assert.ok(Math.abs(box.x - (check.x + check.width / 2)) <= 1, 'the line is under the middle of the checkbox');
        const heading = await tab.locator('.mcp-found-table th').nth(1).evaluate(textStart), title = await panel.locator('.mcp-copies-head strong').evaluate(textStart);
        assert.ok(Math.abs(heading - title) <= 1, `the panel’s text starts at ${title}, the column’s at ${heading}`);
        at.push([Math.round(box.x), title]);
        // The panel is no row: hovering it paints nothing.
        await panel.locator('.mcp-copies-head').hover();
        assert.equal(await tab.locator('tr.mcp-copies').evaluate(background), CLEAR);
      });
    }
    assert.deepEqual(at[0], at[1]);
  });
}

test('an offline computer’s settings are read only and say when it was seen; this computer’s have no notice', { skip }, async () => {
  await onPage('case=general&offline', async ({ tab }) => {
    assert.match(await tab.locator('.computer-notice.editing').innerText(), /Editing Harbor\s+It is offline, so its settings are read only\. Last seen/);
    assert.equal(await tab.getByLabel('Keep Harbor awake during a session').isDisabled(), true);
  });
  await onPage('case=general&here', async ({ tab }) => {
    await tab.getByText('Session order').first().waitFor();
    assert.equal(await tab.locator('.computer-notice.editing').count(), 0);
  });
});

test('only ready servers are counted and brought in, each once, with the copies it stands for', { skip }, () => onPage('case=review', async ({ tab, asked }) => {
  assert.equal(await tab.locator('.mcp-found-table tbody tr').count(), 5);
  assert.equal(await pick(tab, 'weather').count(), 0, 'one that cannot come in cannot be picked');
  assert.match(await tab.locator('tr', { hasText: 'weather' }).innerText(), /Can’t import\s+TOKEN uses a substitution/);
  for (const name of ['atlas-search', 'issue-desk']) await pick(tab, name).click();
  await tab.getByRole('button', { name: 'Bring 1 into Kestrel' }).waitFor();
  await tab.getByText('Choose a copy of issue-desk to include it in this import.').waitFor();
  await copiesOf(tab, 'issue-desk').click();
  const copies = tab.getByRole('radiogroup', { name: 'Copy of issue-desk to use' }).getByRole('radio');
  assert.equal(await copies.count(), 3);
  assert.equal(await tab.locator('.mcp-copies-panel input:checked').count(), 0, 'nothing is chosen for the person');
  await copies.nth(2).check();
  await tab.getByRole('button', { name: 'Bring 2 into Kestrel' }).click();
  await tab.getByText('Brought issue_desk into Kestrel · 2 more copies settled').waitFor();
  const sent = (await asked()).filter((a) => a.path.endsWith('/bring'));
  assert.deepEqual(sent.map((a) => [a.body.covers.length, a.body.run]), [[3, []], [2, []]]);
  assert.match(sent[1]!.body.key, /atlas/);
  assert.deepEqual(await tab.locator('.mcp-copies-toggle').allInnerTexts(), ['map-tiles', 'release-log', 'weather']);
}));

test('a server that could not be brought in stays in the list, with why', { skip }, () => onPage('case=list&fail=map-tiles', async ({ tab }) => {
  for (const name of ['map-tiles', 'release-log']) await pick(tab, name).click();
  await tab.getByRole('button', { name: 'Bring 2 into Kestrel' }).click();
  const why = tab.locator('.computer-notice.warn');
  await why.waitFor();
  assert.match(await why.innerText(), /map-tiles is not in Kestrel yet\s+This copy changed since it was shown/);
  assert.equal(await copiesOf(tab, 'map-tiles').count(), 1);
  assert.equal(await copiesOf(tab, 'release-log').count(), 0);
}));

for (const alsoRun of [false, true]) {
  test(`copies of a server Kestrel has are settled ${alsoRun ? 'and it runs there too when that is asked for' : 'and nothing else changes'}`, { skip }, () => onPage('case=existing', async ({ tab, asked }) => {
    await copiesOf(tab, 'signal-feed').click();
    assert.deepEqual(await tab.locator('.mcp-copies-panel .mcp-value-line strong').allInnerTexts(), ['Matches Kestrel', 'Different saved value B', 'Different arguments and saved value C']);
    const run = tab.getByRole('switch', { name: 'Also run signal-feed on Fieldbook for all projects' });
    assert.equal(await run.isChecked(), false);
    if (alsoRun) await run.check(); else await pick(tab, 'signal-feed').click();
    await tab.getByRole('button', { name: alsoRun ? 'Resolve 12 copies and enable on Fieldbook' : 'Resolve 12 copies', exact: true }).click();
    await tab.getByText('Kept signal-feed in Kestrel · 12 copies resolved').waitFor();
    await tab.getByText(alsoRun ? 'Now running on Harbor and Fieldbook.' : 'Still running only on Harbor.').waitFor();
    const [sent, ...more] = await asked();
    assert.equal(more.length, 0);
    assert.match(sent!.path, /\/cover$/);
    assert.equal(sent!.body.pin, 'a'.repeat(32));
    assert.deepEqual([sent!.body.copies.length, sent!.body.run], [12, alsoRun ? ['c-fieldbook'] : []]);
  }));
}

test('a server that changed after a computer was chosen for it is chosen again before anything is sent', { skip }, () => onPage('case=existing', async ({ tab, asked }) => {
  await copiesOf(tab, 'signal-feed').click();
  await tab.getByRole('switch', { name: 'Also run signal-feed on Fieldbook for all projects' }).check();
  await copiesOf(tab, 'signal-feed').click();
  await tab.getByRole('button', { name: 'Resolve 12 copies and enable on Fieldbook' }).waitFor();
  await tab.evaluate(() => (window as any).settingsChangePin('b'.repeat(32)));
  await tab.getByRole('button', { name: 'Rescan' }).click();
  const bar = tab.getByRole('button', { name: 'Bring into Kestrel', exact: true });
  await bar.waitFor();
  assert.equal(await bar.isDisabled(), true);
  assert.equal(await pick(tab, 'signal-feed').isChecked(), false);
  assert.deepEqual(await asked(), []);
  await pick(tab, 'signal-feed').click();
  await tab.getByRole('button', { name: 'Resolve 12 copies', exact: true }).click();
  await tab.getByText('Still running only on Harbor.').waitFor();
  assert.deepEqual((await asked()).map((a) => [a.body.pin, a.body.run]), [['b'.repeat(32), []]]);
}));

test('one computer’s value is taken for all by Save, and by nothing before it', { skip }, () => onPage('case=value', async ({ tab, asked }) => {
  await tab.getByText('This path is in Harbor’s user folder').waitFor();
  await share(tab);
  assert.equal(await tab.getByLabel('Value to share').inputValue(), 'take:c-harbor');
  await tab.getByText('Save Harbor’s secret in Vault. All computers running signal-feed will use it.').waitFor();
  assert.deepEqual(await asked(), [], 'choosing it asks nobody for anything');
  await tab.getByRole('button', { name: 'Discard' }).click();
  await saved(tab);
  assert.deepEqual(await asked(), []);
  await share(tab);
  await tab.getByRole('button', { name: 'Save changes' }).click();
  await saved(tab);
  const [sent, ...more] = await asked();
  assert.equal(more.length, 0);
  assert.deepEqual(sent!.body.env, [{ key: 'FEED_TOKEN', secret: true, create: { name: 'FEED_TOKEN', from: { computer: 'c-harbor', key: 'FEED_TOKEN' } } }]);
}));

test('a Save that stops after the secret was shared says so, and the next one does only the rest', { skip }, () => onPage('case=value&fail', async ({ tab, asked }) => {
  await tab.getByLabel('Command', { exact: true }).last().fill('uvx');
  await share(tab);
  await tab.getByRole('button', { name: 'Save changes' }).click();
  await tab.getByText(/is now in Vault as FEED_TOKEN.*The rest was not saved\./).first().waitFor();
  await tab.getByLabel('Vault secret').waitFor();
  await tab.getByRole('button', { name: 'Save changes' }).click();
  await saved(tab);
  const puts = (await asked()).filter((a) => a.method === 'PUT');
  assert.equal(puts.length, 2);
  assert.deepEqual(puts[1]!.body.env, [{ key: 'FEED_TOKEN', secret: true, vaultId: 'v-feed' }]);
  assert.equal(puts[1]!.body.command, 'uvx');
}));

test('with several values none is chosen, and one that is away cannot be saved', { skip }, () => onPage('case=several', async ({ tab, asked }) => {
  await share(tab);
  const save = tab.getByRole('button', { name: 'Save changes' });
  assert.equal(await tab.getByRole('radiogroup', { name: 'Value to share' }).locator('input:checked').count(), 0);
  assert.equal(await save.isDisabled(), true);
  await tab.getByLabel('Saved on Summit · Offline').check();
  await tab.getByText('Summit is offline. Retry when it reconnects').first().waitFor();
  assert.equal(await save.isDisabled(), true);
  await tab.getByLabel('Saved on Harbor').check();
  await tab.getByText('This replaces the separate value on Summit.').waitFor();
  assert.equal(await save.isDisabled(), false);
  assert.deepEqual(await asked(), []);
}));

test('a shared value made each computer’s own may be left out on one of them, on purpose', { skip }, () => onPage('case=value&shared', async ({ tab, asked }) => {
  await tab.locator('.mcp-value-line').first().click();
  await tab.getByLabel('Per computer').click();
  const save = tab.getByRole('button', { name: 'Save changes' });
  assert.equal(await save.isDisabled(), true);
  await tab.getByLabel('Fieldbook (here)').fill('a-made-up-value');
  assert.equal(await save.isDisabled(), true, 'Harbor would lose its value without a word');
  await tab.getByRole('button', { name: 'Leave Harbor without a value' }).click();
  await tab.getByText('No value', { exact: true }).waitFor();
  await save.click();
  await saved(tab);
  assert.deepEqual((await asked())[0]!.body.env, [{ key: 'FEED_TOKEN', secret: true, value: 'a-made-up-value', others: { 'c-harbor': null } }]);
}));

test('in a narrow window the first arrow press moves the settings list from the width it shows', { skip }, () => onPage('case=list&sidebar=400', async ({ tab }) => {
  const edge = tab.locator('.pane-resize.at-end').first();
  const width = async () => edge.evaluate((el: Element) => el.parentElement!.getBoundingClientRect().width);
  const shown = await width();
  assert.ok(shown < 400, `shown at ${shown}px`);
  await edge.focus();
  await tab.keyboard.press('ArrowLeft');
  assert.ok(Math.abs((await width()) - (shown - 24)) <= 1, `from ${shown} to ${await width()}`);
}, { width: 700 }));

for (const [width, sidebar] of [[1360, 170], [1360, 400], [820, 0], [640, 0]] as const) {
  test(`the pages fit a ${width}px window${sidebar ? ` with a ${sidebar}px settings list` : ''}, with nothing past the edge`, { skip }, async () => {
    for (const scene of ['general', 'review', 'existing', 'several']) {
      await onPage(`case=${scene}${sidebar ? `&sidebar=${sidebar}` : ''}`, async ({ tab }) => {
        if (scene === 'review' || scene === 'existing') await tab.locator('.mcp-copies-toggle').nth(scene === 'review' ? 1 : 0).click();
        if (scene === 'several') await share(tab);
        const body = await tab.locator('.settings-body').evaluate((el: Element) => [el.scrollWidth, el.clientWidth]);
        assert.ok(body[0]! <= body[1]!, `${scene}: ${body[0]}px in ${body[1]}px`);
        for (const table of await tab.locator('.mcp-import-table').all()) {
          const [name, check] = await Promise.all([table.locator('th').nth(1).evaluate(textStart), table.locator('.listing-check').first().boundingBox()]);
          assert.ok(name - (check.x + check.width) <= INSET * 2, `${scene}: names start ${name - check.x}px after the checkboxes`);
        }
      }, { width });
    }
  });
}
