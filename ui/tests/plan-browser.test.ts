// The plan of a followup's run (ui/src/followups/plan) driven in a browser over the listings harness, whose sample plan
// answers by the server's own rules: rearranging by keyboard and drag, an order that cannot work, choosing and starting,
// and a run's marks. Needs the headless Chromium of listings-browser.test.ts, and skips like it.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../../server/package.json', import.meta.url));
const HARNESS = fileURLToPath(new URL('../../design/listings/vite.config.mjs', import.meta.url));
const required = !!process.env.KESTREL_REQUIRE_BROWSER_TESTS;
const named = process.env.KESTREL_TEST_CHROMIUM;

async function launch(): Promise<{ browser: any } | { missing: string }> {
  if (!existsSync(HARNESS)) return { missing: 'The listings harness (design/listings/) is not in this copy of the source.' };
  try {
    return { browser: await require('playwright-core').chromium.launch(named ? { executablePath: named } : {}) };
  } catch (error) {
    return { missing: `No headless Chromium could be started (${(error as Error).message.split('\n')[0]}).` };
  }
}

const found = await launch();
const browser = 'browser' in found ? found.browser : undefined;
const skip = 'missing' in found && !required ? found.missing : false;
let vite: { close(): Promise<void> } | undefined;
let url = '';

before(async () => {
  if (skip) return;
  if ('missing' in found) throw new Error(found.missing);
  const { createServer } = await import('vite');
  const server = await createServer({ configFile: HARNESS, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
  await server.listen();
  vite = server;
  url = `http://127.0.0.1:${(server.httpServer!.address() as AddressInfo).port}/design/listings/?page=plan`;
  const tab = await browser.newPage();
  await tab.goto(url, { timeout: 120_000 });
  await tab.locator('.plan-box').first().waitFor({ timeout: 120_000 });
  await tab.close();
});
after(async () => {
  await browser?.close();
  await vite?.close();
});

async function withPlan(which: string, run: (tab: any) => Promise<void>, width = 1480): Promise<void> {
  const tab = await browser.newPage({ viewport: { width, height: 1000 } });
  tab.setDefaultTimeout(8_000);
  const errors: string[] = [];
  tab.on('pageerror', (error: Error) => errors.push(error.message));
  try {
    await tab.goto(`${url}&plan=${which}`);
    await tab.locator('.plan-panel').first().waitFor();
    await run(tab);
    assert.deepEqual(errors, []);
  } finally {
    await tab.close();
  }
}

/** The tracks as they are drawn: each box by its item numbers. */
const drawn = (tab: any): Promise<string> => tab.evaluate(() => [...document.querySelectorAll('.plan-track')].map((track) =>
  [...track.querySelectorAll('.plan-box')].map((box) => [...box.querySelectorAll('.plan-item .plan-number')].map((n) => n.textContent!.slice(1)).join(',')).join(' ')).join(' | '));
async function until(tab: any, want: string): Promise<void> {
  for (let n = 0; n < 40 && (await drawn(tab)) !== want; n++) await tab.waitForTimeout(50);
  assert.equal(await drawn(tab), want);
}
const START = '1,4,7 10 11,14 | 2,8 5,9,12 15,18 | 3 6,13 16 | 17';

test('a grip moves work by arrow key, keeps the focus and says where it went, and Undo puts it back', { skip }, () => withPlan('ready', async (tab) => {
  await tab.locator('[data-grip="item:item-4"]').focus();
  await tab.keyboard.press('ArrowDown');
  await until(tab, START.replace('1,4,7', '1,7,4'));
  await tab.getByText('Retry failed deliveries, in Fix receipt emails, track 1, item 3 of 3').waitFor({ state: 'attached' });
  assert.equal(await tab.evaluate(() => (document.activeElement as HTMLElement).dataset.grip), 'item:item-4');
  await tab.keyboard.press('ArrowRight');
  await until(tab, '1,7 10 11,14 | 4 2,8 5,9,12 15,18 | 3 6,13 16 | 17');
  await tab.getByRole('button', { name: 'Undo move' }).click();
  await until(tab, START.replace('1,4,7', '1,7,4'));
  await tab.getByRole('button', { name: 'Undo move' }).click();
  await until(tab, START);
}));

test('work is dragged into a box, before a box, and to a track of its own', { skip }, () => withPlan('ready', async (tab) => {
  await tab.locator('[data-grip="item:item-17"]').dragTo(tab.locator('[data-plan-item="item-6"]'), { targetPosition: { x: 40, y: 3 } });
  await until(tab, '1,4,7 10 11,14 | 2,8 5,9,12 15,18 | 3 17,6,13 16');
  const grip = await tab.locator('[data-grip="box:box-0-0"]').boundingBox();
  await tab.mouse.move(grip.x + 8, grip.y + 8);
  await tab.mouse.down();
  await tab.mouse.move(grip.x + 40, grip.y + 40, { steps: 4 });
  const fresh = await tab.locator('.plan-empty').boundingBox();
  await tab.mouse.move(fresh.x + 60, fresh.y + 20, { steps: 4 });
  await tab.mouse.up();
  await until(tab, '10 11,14 | 2,8 5,9,12 15,18 | 3 17,6,13 16 | 1,4,7');
}));

test('an order that cannot work is said at once, keeps Start off, and each way out settles it', { skip }, () => withPlan('ready', async (tab) => {
  const start = tab.getByRole('button', { name: 'Start selected' });
  const alert = tab.locator('.plan-conflicts');
  const upend = async () => {
    await tab.locator('[data-grip="box:box-1-1"]').focus();
    await tab.keyboard.press('ArrowUp');
    await alert.getByText('Needs the new credentials').waitFor();
    assert.equal(await start.isDisabled(), true);
  };
  await upend();
  await alert.getByRole('button', { name: 'Undo' }).click();
  await alert.waitFor({ state: 'detached' });
  await until(tab, START);
  await upend();
  await alert.getByRole('button', { name: 'Fix order' }).click();
  await alert.waitFor({ state: 'detached' });
  await until(tab, START);
  await upend();
  await alert.getByRole('button', { name: 'Run anyway' }).click();
  await alert.waitFor({ state: 'detached' });
  await until(tab, '1,4,7 10 11,14 | 5,9,12 2,8 15,18 | 3 6,13 16 | 17');
  assert.equal(await start.isDisabled(), false);
}));

test('work is chosen by item, range, box, track and all; a prerequisite left out is flagged; and Start makes it a run', { skip }, () => withPlan('ready', async (tab) => {
  const count = async (n: number) => { await tab.getByText(`${n} selected`, { exact: true }).waitFor(); };
  await count(15);
  await tab.getByRole('checkbox', { name: 'Select #2 Replace the signing token' }).click();
  await tab.locator('.plan-conflicts').getByRole('button', { name: 'Select #2' }).click();
  await count(15);
  await tab.getByRole('checkbox', { name: 'Select track 4' }).click();
  await count(14);
  await tab.getByRole('checkbox', { name: 'Select Brief support' }).click();
  await count(16);
  await tab.getByRole('checkbox', { name: 'Select Brief support' }).click();
  await count(14);
  await tab.getByRole('checkbox', { name: 'Select #14 Document retry limits' }).click();
  await tab.getByRole('checkbox', { name: 'Select #14 Document retry limits' }).click();
  await tab.getByRole('checkbox', { name: 'Select #11 Verify receipts in production' }).click({ modifiers: ['Shift'] });
  await count(13);
  await tab.getByRole('button', { name: 'Start selected' }).click();
  await tab.getByText('Run progress · Saved with this followup').waitFor();
  assert.equal(await tab.locator('.plan-page .listing-check').count(), 0);
  await tab.getByRole('button', { name: 'Add deferred items (5)' }).click();
  await tab.getByRole('button', { name: 'Add selected' }).waitFor();
}));

test('during a run the marks take the checkbox’s place without moving the text, and Needs you goes to the item', { skip }, async () => {
  const textAt = (tab: any, item: number) => tab.locator(`[data-plan-item="item-${item}"] .inbox-title`).evaluate((el: Element) => el.getBoundingClientRect().x);
  let planned = 0;
  await withPlan('ready', async (tab) => { planned = await textAt(tab, 4); });
  await withPlan('running', async (tab) => {
    assert.ok(Math.abs(await textAt(tab, 4) - planned) < 1);
    const box = (name: string) => tab.getByRole('region', { name });
    assert.equal(await box('Test export capacity').locator('.working-trace').count(), 1);
    assert.equal(await box('Test export capacity').locator('.working-pulse').count(), 2);
    assert.equal(await box('Fix receipt emails').locator('.working-pulse, .working-trace').count(), 0);
    assert.equal(await box('Fix receipt emails').locator('.plan-stand[data-stand=done] svg').count(), 4);
    await box('Clear old reports').getByRole('button', { name: 'Try again' }).waitFor();
    await box('Rotate credentials').getByRole('button', { name: /^Needs you/ }).click();
    await tab.waitForFunction(() => (document.activeElement as HTMLElement).dataset.planDone === 'item-2');
    await tab.keyboard.press('Enter');
    await box('Rotate credentials').locator('.plan-item[data-done]').waitFor();
  });
});

test('a review can be cancelled and asked for again, and a failed one says why', { skip }, async () => {
  await withPlan('reviewing', async (tab) => {
    await tab.getByText('No work starts until you confirm it.').waitFor();
    await tab.getByRole('button', { name: 'Cancel review' }).click();
    await tab.getByRole('button', { name: 'Review again' }).click();
    await tab.getByRole('button', { name: 'Cancel review' }).waitFor();
  });
  await withPlan('failed', async (tab) => {
    await tab.getByText('The review was stopped.').waitFor();
    await tab.getByRole('button', { name: 'Try again' }).waitFor();
  });
});

test('a box’s settings show only what applies to who does it, and a wait can be removed', { skip }, () => withPlan('ready', async (tab) => {
  await tab.getByRole('button', { name: 'Settings of Verify webhook security' }).click();
  const field = (name: string) => tab.locator('.plan-settings').getByLabel(name, { exact: true });
  await field('Agent').selectOption('codex');
  await field('Model').waitFor();
  await field('Who does it').selectOption('factory');
  await field('Factory').waitFor();
  assert.equal(await field('Agent').count(), 0);
  await field('Who does it').selectOption('you');
  assert.equal(await field('Factory').count(), 0);
  await field('Name').fill('Check the webhooks');
  await field('Name').press('Enter');
  await tab.getByRole('region', { name: 'Check the webhooks' }).waitFor();
  await tab.getByRole('button', { name: '#5 need not wait for #2 Replace the signing token' }).click();
  await tab.getByText('After “Rotate credentials”').waitFor();
  await tab.locator('.plan-settings').getByRole('button', { name: 'Done' }).click();
  assert.equal(await tab.locator('.plan-settings').count(), 0);
}));

test('the plan’s computers are chosen in place; a step follows them until it has its own, and can follow again', { skip }, () => withPlan('ready', async (tab) => {
  const plan = tab.locator('.plan-uses').getByRole('button');
  const flip = (name: RegExp) => tab.getByRole('menuitemcheckbox', { name }).click();
  const on = (box: string, words: string) => tab.getByRole('region', { name: box }).locator(`.plan-doer[title$="${words}"]`).waitFor();
  assert.equal(await plan.innerText(), '4 computers');
  await plan.click();
  await flip(/Orion/);
  // Two more at once, before either is answered; one that is asleep can still be taken out.
  await flip(/Willow/);
  await flip(/This/);
  await tab.getByRole('menuitemcheckbox', { name: /Atlas At least one is needed/ }).waitFor();
  await tab.keyboard.press('Escape');
  assert.equal(await plan.innerText(), 'Atlas');
  await on('Audit the queue', '· On Atlas');
  await tab.getByRole('button', { name: 'Settings of Clear old reports' }).click();
  const own = tab.locator('.plan-settings .ctl-field button');
  assert.equal(await own.innerText(), 'Same as the plan · Atlas');
  await own.click();
  await flip(/Orion/);
  await flip(/Atlas/);
  await tab.keyboard.press('Escape');
  assert.equal(await own.innerText(), 'Orion');
  await plan.click();
  await flip(/Willow/);
  await tab.keyboard.press('Escape');
  await on('Clear old reports', '· On Orion');
  await on('Audit the queue', '· On Atlas or Willow');
  await own.click();
  await flip(/Same as the plan/);
  await tab.keyboard.press('Escape');
  assert.equal(await own.innerText(), 'Same as the plan · Atlas, Willow');
  await tab.locator('.plan-settings').getByLabel('Who does it', { exact: true }).selectOption('you');
  await own.waitFor({ state: 'detached' });
}));

test('work none of its computers could ever do is said before Start, and choosing another settles it', { skip }, () => withPlan('nowhere', async (tab) => {
  const start = tab.getByRole('button', { name: 'Start selected' });
  await tab.locator('.plan-conflicts').getByText('None of the computers chosen for “Clear old reports” can work on its project.').waitFor();
  assert.equal(await start.isDisabled(), true);
  await tab.getByRole('button', { name: 'Choose its computers' }).click();
  await tab.locator('.plan-settings .ctl-field button').click();
  await tab.getByRole('menuitemcheckbox', { name: /Atlas/ }).click();
  await tab.locator('.plan-conflicts').waitFor({ state: 'detached' });
  assert.equal(await start.isDisabled(), false);
}));

test('a run says which computer each step is on, and one computer is no choice', { skip }, async () => {
  await withPlan('running', async (tab) => {
    assert.match(await tab.getByRole('region', { name: 'Test export capacity' }).locator('.plan-doer').getAttribute('title'), /On Orion$/);
  });
  await withPlan('alone', async (tab) => {
    assert.equal(await tab.locator('.plan-uses').getByRole('button').count(), 0);
    assert.doesNotMatch(await tab.getByRole('region', { name: 'Clear old reports' }).locator('.plan-doer').getAttribute('title'), / On /);
    await tab.getByRole('button', { name: 'Settings of Clear old reports' }).click();
    assert.equal(await tab.locator('.plan-settings .ctl-field').count(), 0);
  });
});

test('a narrow window keeps the same rows, one track under another', { skip }, () => withPlan('ready', async (tab) => {
  const wide = await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.equal(wide, 0);
  const x = await tab.locator('.plan-track').evaluateAll((tracks: Element[]) => new Set(tracks.map((t) => t.getBoundingClientRect().x)).size);
  assert.equal(x, 1);
}, 430));

test('a long todo takes two lines until it is opened, and a line stands under each header', { skip }, () => withPlan('ready', async (tab) => {
  const item = tab.locator('[data-plan-item="item-3"]');
  const height = () => item.locator('.inbox-title').evaluate((e: HTMLElement) => e.clientHeight);
  assert.equal(await height(), 36);
  await item.click();
  assert.ok((await height()) > 36);
  const strokes: string[] = await tab.locator('.plan-head').evaluateAll((heads: HTMLElement[]) => heads.map((h) => `${getComputedStyle(h).borderBottomWidth} ${getComputedStyle(h).borderBottomStyle}`));
  assert.deepEqual([...new Set(strokes)], ['1px solid']);
}));
