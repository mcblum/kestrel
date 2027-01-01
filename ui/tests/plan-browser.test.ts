// The plan of a followup's run (ui/src/followups/plan) driven in a browser over the listings harness, whose sample plan
// answers by the server's own rules: rearranging by keyboard and drag, an order that cannot work, choosing and starting,
// and a run's marks. Needs the headless Chromium of listings-browser.test.ts, and skips like it.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { servePages } from './built-pages.ts';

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
let pages: Awaited<ReturnType<typeof servePages>> | undefined;
let url = '';

before(async () => {
  if (skip) return;
  if ('missing' in found) throw new Error(found.missing);
  pages = await servePages();
  url = `${pages.origin}/design/listings/?page=plan`;
});
after(async () => {
  await browser?.close();
  await pages?.close();
});

async function withPlan(which: string, run: (tab: any) => Promise<void>, width = 1480): Promise<void> {
  const tab = await browser.newPage({ viewport: { width, height: 1000 } });
  tab.setDefaultTimeout(8_000);
  const errors: string[] = [];
  tab.on('pageerror', (error: Error) => errors.push(error.message));
  try {
    await tab.goto(`${url}&plan=${which}`);
    await tab.locator('.plan-panel, .session-bar, .run-text').first().waitFor();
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

test('work is chosen by item, range, step and all; a prerequisite left out is flagged; and Start makes it a run', { skip }, () => withPlan('ready', async (tab) => {
  const count = async (n: number) => { await tab.getByText(`${n} selected`, { exact: true }).waitFor(); };
  await count(15);
  await tab.getByRole('checkbox', { name: 'Select #2 Replace the signing token' }).click();
  await tab.locator('.plan-conflicts').getByRole('button', { name: 'Select #2' }).click();
  await count(15);
  await tab.getByRole('checkbox', { name: 'Select #17 Archive old audit reports' }).click();
  assert.equal(await tab.locator('.plan-track-head').getByRole('checkbox').count(), 0);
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
  await tab.getByText('0 of 13 items checked', { exact: false }).waitFor();
  assert.equal(await tab.locator('.plan-page .listing-check').count(), 0);
  await tab.getByRole('button', { name: 'Add deferred items (5)' }).click();
  await tab.getByRole('button', { name: 'Add selected' }).waitFor();
}));

test('during a run the marks take the checkbox’s place without moving the text, and Needs you opens the item with what there is to do', { skip }, async () => {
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
    await box('Clear old reports').getByRole('button', { name: 'Stopped. Show why it stopped' }).waitFor();
    await box('Rotate credentials').getByRole('button', { name: /^Needs you/ }).click();
    await tab.waitForFunction(() => { const at = document.activeElement as HTMLElement; return at.dataset.planItem === 'item-2' && at.getAttribute('aria-expanded') === 'true'; });
    const step = box('Rotate credentials');
    await step.getByText('Deliveries fail while neither token is valid.').waitFor();
    // Pressed again it stays open.
    await step.getByRole('button', { name: /^Needs you/ }).click();
    assert.equal(await step.locator('.plan-detail').count(), 1);
    await step.getByRole('button', { name: 'Start session for #2' }).click();
    await tab.getByRole('dialog').getByRole('heading', { name: 'Start a session' }).waitFor();
    await tab.keyboard.press('Escape');
    await tab.getByRole('dialog').waitFor({ state: 'detached' });
  });
});

test('the user’s own step is first on the page and says so on its item; done in one place, both go on to the next', { skip }, () => withPlan('running', async (tab) => {
  const panel = tab.getByRole('region', { name: /^Yours to do: #2 / });
  const step = tab.getByRole('region', { name: 'Rotate credentials' });
  await panel.getByText('Create the new token in the signing service.', { exact: true }).waitFor();
  const order: string[] = await tab.locator('.run-attention, .run-summary, .plan-tracks').evaluateAll((all: HTMLElement[]) => all.map((e) => e.classList.item(e.classList.length - 1)));
  assert.deepEqual(order, ['run-attention', 'run-summary', 'plan-tracks']);
  assert.equal(await step.locator('.plan-item', { hasText: '#2' }).getByText('Yours to do').count(), 1);
  assert.equal(await step.getByText('Yours to do').count(), 1, 'only the one the user is on');
  await panel.getByRole('button', { name: '1 more item' }).click();
  await panel.getByRole('button', { name: 'View #8 in its track' }).click();
  await tab.waitForFunction(() => (document.activeElement as HTMLElement).dataset.planItem === 'item-8');
  await step.getByRole('button', { name: 'Mark as done: #8' }).waitFor();
  await step.getByRole('button', { name: 'Mark as done: #2' }).click();
  await step.locator('.plan-item[data-done]').waitFor();
  await tab.getByRole('region', { name: /^Yours to do: #8 / }).getByRole('button', { name: 'Mark as done: #8' }).click();
  await tab.getByRole('region', { name: /^Yours to do: #[28] / }).waitFor({ state: 'detached' });
  // The keyboard keeps a place.
  await tab.waitForFunction(() => document.activeElement !== document.body);
}));

test('an item of the user’s own that was given to a session leads there, and is theirs to do no more', { skip }, () => withPlan('given&shell=240', async (tab) => {
  const step = tab.getByRole('region', { name: 'Rotate credentials' });
  await step.getByRole('button', { name: 'Open session: Replace the signing token' }).waitFor();
  assert.equal(await step.getByText('Yours to do').count(), 0);
  assert.equal(await tab.getByRole('region', { name: /^Yours to do: #2 / }).count(), 0);
  await step.getByRole('button', { name: 'Working. Open its session' }).click();
  await tab.locator('.studio-shell:not([data-page])').waitFor();
}));

test('the count under the title goes to what needs the user, from another view too', { skip }, () => withPlan('needs', async (tab) => {
  await tab.getByRole('button', { name: /^Results/ }).click();
  await tab.locator('.run-attention').waitFor({ state: 'detached' });
  await tab.getByRole('button', { name: '6 need you' }).click();
  await tab.waitForFunction(() => document.activeElement?.matches('.run-attention .run-need'));
  assert.equal(await tab.locator('.run-attention .chip-count').innerText(), String(await tab.locator('.run-attention .run-need').count()));
}));

test('an item with a session has the way to it first when it is opened', { skip }, () => withPlan('running&shell=240', async (tab) => {
  await tab.locator('[data-plan-item="item-6"]').click();
  const link = tab.getByRole('button', { name: 'Open session: Test export capacity' });
  assert.equal(await link.evaluate((e: HTMLElement) => e.closest('.plan-detail')!.firstElementChild!.contains(e)), true);
  if (process.env.SHOTS) await tab.screenshot({ path: `${process.env.SHOTS}/run.png` });
  await link.click();
  // The page gave way to the session.
  await tab.locator('.studio-shell:not([data-page])').waitFor();
}));

/** The items of one track as they are drawn, a step at a time. */
const track = (tab: any, n: number): Promise<string> => drawn(tab).then((all) => all.split(' | ')[n - 1]!);
async function untilTrack(tab: any, n: number, want: string): Promise<void> {
  for (let i = 0; i < 40 && (await track(tab, n)) !== want; i++) await tab.waitForTimeout(50);
  assert.equal(await track(tab, n), want);
}

test('a question is answered above the tracks, its step leads to it, and a receipt says what was sent', { skip }, () => withPlan('needs', async (tab) => {
  const ask = tab.getByRole('region', { name: /Should a receipt older than 30 days be sent again/ });
  await ask.getByRole('button', { name: 'Hide choices' }).click();
  assert.equal(await ask.getByRole('button', { name: 'Send it again' }).count(), 0);
  await tab.getByRole('region', { name: 'Fix receipt emails', exact: true }).getByRole('button', { name: /^Needs you/ }).click();
  await ask.getByRole('button', { name: 'Send it again' }).click();
  await tab.getByText('Sent to Fix receipt emails · Send it again').waitFor();
  await ask.waitFor({ state: 'detached' });
  // What a session only wrote is there to read, and its step can be tried again.
  const open = tab.getByRole('region', { name: 'Track 3 · #6, #13' });
  await open.getByText('Do you want them moved to a queue of their own?').waitFor();
  await tab.getByRole('region', { name: /^Track 4 stopped/ }).getByRole('button', { name: 'Try again' }).click();
  await tab.getByRole('region', { name: /^Track 4 stopped/ }).waitFor({ state: 'detached' });
}));

test('work is added at the end of a track and before a step, shows at once, and starts', { skip }, () => withPlan('running&wait=700', async (tab) => {
  const add = async (words: string, position?: string) => {
    await tab.getByRole('button', { name: 'Add work to Track 3' }).click();
    await tab.getByLabel('Work to add', { exact: true }).fill(words);
    if (position) await tab.getByLabel('Position', { exact: true }).selectOption({ label: position });
    await tab.getByRole('button', { name: 'Add to queue' }).click();
  };
  await add('Check the export log');
  assert.equal(await track(tab, 3), '3 6,13 16 21');
  await add('Warn the largest accounts', 'Before Audit the queue');
  assert.equal(await track(tab, 3), '3 6,13 22 16 21');
  await tab.waitForTimeout(4_000);
  assert.equal(await track(tab, 3), '3 6,13 22 16 21');
  assert.equal(await tab.getByRole('region', { name: 'Check the export log' }).getByText('For later').count(), 0);
}));

test('a track is added with its items, and Escape leaves none', { skip }, () => withPlan('running', async (tab) => {
  await tab.getByRole('button', { name: 'Add track' }).click();
  await tab.getByLabel('Track name').fill('Refund emails');
  await tab.getByLabel('Track name').press('Escape');
  assert.equal(await tab.locator('.run-add').count(), 0);
  await tab.getByRole('button', { name: 'Add track' }).click();
  await tab.getByLabel('Track name').fill('Refund emails');
  await tab.getByLabel('Work items, one per line').fill('Retry failed refunds\n\nTest a partial refund');
  await tab.getByRole('button', { name: 'Add and start track' }).click();
  // One session does them in order.
  await untilTrack(tab, 5, '21,22');
  await tab.locator('.plan-track').getByRole('heading', { name: 'Refund emails', level: 2 }).waitFor();
}));

test('a refused addition goes away and the form has its words again', { skip }, () => withPlan('running&refuse', async (tab) => {
  await tab.getByRole('button', { name: 'Add work to Track 4' }).click();
  await tab.getByLabel('Work to add', { exact: true }).fill('Tell the archive team');
  await tab.getByRole('button', { name: 'Add to queue' }).click();
  await untilTrack(tab, 4, '17');
  assert.equal(await tab.getByLabel('Work to add', { exact: true }).inputValue(), 'Tell the archive team');
}));

test('a queued item leaves the run, or the list too, and Undo puts it back; started work has no such button', { skip }, () => withPlan('running', async (tab) => {
  const remove = (n: number) => tab.getByRole('button', { name: new RegExp(`^Remove #${n} `) });
  assert.equal(await remove(6).count(), 0);
  await remove(9).click();
  await tab.getByRole('button', { name: 'Remove from run', exact: true }).click();
  await untilTrack(tab, 2, '2,8 5,12 15,18');
  await tab.locator('.plan-outside').getByText('Replay a signed event').waitFor();
  await tab.getByRole('button', { name: 'Undo' }).last().click();
  await untilTrack(tab, 2, '2,8 5,9,12 15,18');
  await remove(9).click();
  await tab.getByRole('button', { name: 'More ways to remove it' }).click();
  await tab.getByRole('menuitem', { name: 'Remove from run and delete item…' }).click();
  await tab.getByRole('button', { name: 'Remove and delete item' }).click();
  // The list is numbered again without it.
  await untilTrack(tab, 2, '2,8 5,11 14,17');
  assert.equal(await tab.getByText('Replay a signed event').count(), 0);
  await tab.getByRole('button', { name: 'Undo' }).last().click();
  await untilTrack(tab, 2, '2,8 5,9,12 15,18');
}));

test('an item marked done or started while an earlier one is being deleted is still the one that was pressed', { skip }, async () => {
  const deleting = (then: (tab: any, panel: any) => Promise<void>, how = 'wait=900') => withPlan(`running&${how}`, async (tab) => {
    await tab.getByRole('button', { name: /^Remove #9 / }).click();
    await tab.getByRole('button', { name: 'More ways to remove it' }).click();
    await tab.getByRole('menuitem', { name: 'Remove from run and delete item…' }).click();
    await tab.getByRole('button', { name: 'Remove and delete item' }).click();
    // Numbered without it already, and not answered yet.
    await then(tab, tab.getByRole('region', { name: 'Yours to do: #9 Publish the mail fix' }));
  });
  await deleting(async (tab, panel) => {
    const checked = tab.waitForEvent('console', (m: any) => m.text().startsWith('fixture check|'));
    await panel.getByRole('button', { name: 'Mark as done: #9' }).click();
    await panel.waitFor({ state: 'detached', timeout: 500 });
    assert.equal((await checked).text(), 'fixture check|Publish the mail fix|true');
    await tab.waitForTimeout(150);
    assert.equal(await panel.count(), 0);
  });
  await deleting(async (tab, panel) => {
    await panel.getByRole('button', { name: 'Start session for #9' }).click();
    const text = tab.getByRole('dialog').getByRole('textbox').first();
    await text.waitFor();
    assert.match(await text.evaluate((e: any) => e.value ?? e.textContent), /Publish the mail fix/);
  });
  // The page is left once the deletion was taken, and before the list without the item arrives.
  await deleting(async (tab, panel) => {
    await tab.waitForTimeout(200);
    const checked = tab.waitForEvent('console', (m: any) => m.text().startsWith('fixture check|'));
    await panel.getByRole('button', { name: 'Mark as done: #9' }).click();
    await tab.getByRole('button', { name: 'Open its session, #1 Trace missing receipt emails' }).click();
    await tab.locator('.plan-tracks').waitFor({ state: 'detached' });
    assert.equal((await checked).text(), 'fixture check|Publish the mail fix|true');
    await tab.locator('.run-line').getByRole('button', { name: /^View run/ }).click();
    await tab.locator('.plan-tracks').waitFor();
    await tab.locator('.plan-item[data-done]', { hasText: 'Publish the mail fix' }).waitFor();
    assert.equal(await tab.getByText('The checklist changed.').count(), 0);
  }, 'shell=240&late=2500');
  // Another checkbox is pressed meanwhile: the list held here changes, and is not the one without the item yet.
  await deleting(async (tab, panel) => {
    const checked = tab.waitForEvent('console', (m: any) => m.text().startsWith('fixture check|'));
    await panel.getByRole('button', { name: 'Mark as done: #9' }).click();
    await tab.getByText('The checklist changed.').first().waitFor();
    assert.equal((await checked).text(), 'fixture check|Publish the mail fix|true');
    await tab.locator('.plan-item[data-done]', { hasText: 'Publish the mail fix' }).waitFor();
  }, 'late=2500&touch=1200');
  // Undone before the list without the item came, which then never comes: the check is not held for good.
  await deleting(async (tab, panel) => {
    await tab.clock.install();
    const checks: string[] = [];
    tab.on('console', (m: any) => { if (m.text().startsWith('fixture check|')) checks.push(m.text()); });
    await panel.getByRole('button', { name: 'Mark as done: #9' }).click();
    await tab.getByRole('button', { name: 'Undo' }).last().click();
    await untilTrack(tab, 2, '2,8 5,9,12 15,18');
    assert.deepEqual(checks, []);
    await tab.clock.fastForward(11_000);
    await tab.waitForEvent('console', { predicate: () => checks.length > 0, timeout: 3_000 }).catch(() => undefined);
    assert.deepEqual(checks, ['fixture check|Publish the mail fix|true']);
  }, 'wait=300&late=1500');
  // The list without the item is late: it is read from the server before the check is asked.
  await deleting(async (tab, panel) => {
    await tab.clock.install();
    const said: string[] = [];
    tab.on('console', (m: any) => { if (/^fixture (check|list)/.test(m.text())) said.push(m.text()); });
    await panel.getByRole('button', { name: 'Mark as done: #9' }).click();
    // The deletion is answered, and the wait for its list begins.
    await tab.waitForTimeout(900);
    assert.deepEqual(said, []);
    await tab.clock.fastForward(11_000);
    await tab.waitForEvent('console', { predicate: () => said.length > 1, timeout: 3_000 }).catch(() => undefined);
    assert.deepEqual(said, ['fixture list', 'fixture check|Publish the mail fix|true']);
    assert.equal(await tab.getByText('The checklist changed.').count(), 0);
    await tab.locator('.plan-item[data-done]', { hasText: 'Publish the mail fix' }).waitFor();
  }, 'wait=600&late=15000');
});

test('a step’s Needs you goes to the question its session asks, not to the user’s other item there', { skip }, () => withPlan('asked&shell=240', async (tab) => {
  await tab.getByRole('region', { name: 'Yours to do: #8 Rotate the webhook secret' }).waitFor();
  const question = tab.getByRole('region', { name: /Should a receipt older than 30 days be sent again\?$/ });
  await question.getByRole('button', { name: 'Hide choices' }).click();
  await tab.getByRole('region', { name: 'Rotate credentials', exact: true }).getByRole('button', { name: 'Needs you. Show what it asks' }).click();
  await question.getByRole('button', { name: 'Send it again' }).waitFor();
  assert.equal(await question.evaluate((e: Element) => e.contains(document.activeElement)), true);
}));

test('the count goes to what finished work needs, also from Change plan', { skip }, () => withPlan('open&shell=240', async (tab) => {
  await tab.getByRole('button', { name: /^(Change plan|Add deferred items)/ }).click();
  await tab.getByRole('button', { name: 'Back to run' }).waitFor();
  assert.equal(await tab.locator('.run-attention').count(), 0);
  await tab.locator('.run-counts button').click();
  await tab.waitForFunction(() => document.activeElement?.matches('.run-work[data-needs]'));
}));

test('the sidebar says how a run stands down to 200px, and a session’s header goes back to its step', { skip }, async () => {
  await withPlan('needs&shell=200', async (tab) => {
    const line = tab.locator('.run-line');
    await line.getByRole('button', { name: /^View run, 6 need you$/ }).waitFor();
    assert.equal(await line.locator('.run-line-words').isVisible(), false);
    const ends = await line.evaluate((el: Element) => { const row = el.closest('.side-link')!.getBoundingClientRect(); return row.right - Math.max(...[...el.children].map((c) => c.getBoundingClientRect().right)); });
    assert.ok(ends >= 12, `the line ends ${ends}px from the row's edge`);
    assert.equal(await tab.locator('.side-link.active').count(), 1);
  });
  await withPlan('needs&shell=280', async (tab) => { assert.equal(await tab.locator('.run-line-words').isVisible(), true); });
  await withPlan('needs&shell=240&session=plan-s1', async (tab) => {
    await tab.getByRole('button', { name: /^View run · Track 1 · #1, #4, #7/ }).click();
    await tab.waitForFunction(() => (document.activeElement as HTMLElement).dataset.planBox === 'box-0-0');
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
  await field('Agent').waitFor({ state: 'detached' });
  await field('Who does it').selectOption('you');
  await field('Factory').waitFor({ state: 'detached' });
  await field('Name').fill('Check the webhooks');
  await field('Name').press('Enter');
  await tab.getByRole('region', { name: 'Check the webhooks' }).waitFor();
  await tab.getByRole('button', { name: '#5 need not wait for #2 Replace the signing token' }).click();
  await tab.getByText('After “Rotate credentials”').waitFor();
  await tab.locator('.plan-settings').getByRole('button', { name: 'Done' }).click();
  await tab.locator('.plan-settings').waitFor({ state: 'detached' });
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

test('the computer of the orchestrator is chosen before the review, and those of the tasks above the tracks', { skip }, async () => {
  await withPlan('new', async (tab) => {
    const asked: string[] = [];
    tab.on('console', (line: any) => { if (line.text().startsWith('fixture run|')) asked.push(line.text().slice(12)); });
    await tab.getByRole('button', { name: /^Runs on This/ }).click();
    assert.match(await tab.locator('[role^="menuitem"]', { hasText: 'Willow' }).innerText(), /asleep/);
    await tab.locator('[role^="menuitem"]', { hasText: 'Orion' }).click();
    await tab.getByRole('button', { name: 'Runs on Orion' }).waitFor();
    await tab.getByRole('button', { name: 'Review plan' }).click();
    await tab.getByText(/^Reviewing \d+ items/).waitFor();
    assert.deepEqual(asked, ['orion']);
  });
  await withPlan('ready', async (tab) => {
    const top = (selector: string) => tab.locator(selector).first().evaluate((e: Element) => e.getBoundingClientRect().top);
    assert.ok((await top('.plan-uses')) < (await top('.plan-track')));
    await tab.getByText(/^Orchestrator on This/).waitFor();
  });
});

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
    assert.match(await tab.getByRole('region', { name: 'Test export capacity' }).locator('.plan-item [data-started]').first().getAttribute('title'), /On Orion$/);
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

const prose = (tab: any) => tab.getByRole('region', { name: /^Track 3 · #6, #13: Its session finished/ });
/** Every reply the page asks for, as `[session, words]`. */
const repliesOf = (tab: any): [string, string][] => {
  const sent: [string, string][] = [];
  tab.on('console', (m: any) => { const [mark, session, words] = m.text().split('|'); if (mark === 'fixture reply') sent.push([session, words]); });
  return sent;
};

test('a question in prose is answered where it is read, in a session on another computer, and shows at once', { skip }, () => withPlan('needs&shell=240&wait=700', async (tab) => {
  const sent = repliesOf(tab);
  await tab.getByRole('region', { name: 'Summary' }).getByText('6 things need you.').waitFor();
  // Its step leads to the field, and offers nothing that would start the work over before it.
  const step = tab.getByRole('region', { name: 'Test export capacity', exact: true });
  assert.equal(await step.getByRole('button', { name: 'Try again' }).count(), 0);
  // The step is a label: no icon that looks like its items' links, and nothing its panel says too.
  assert.equal(await step.locator('.plan-head .plan-doer').count(), 0);
  assert.equal(await step.locator('.plan-note').count(), 0);
  assert.equal(await step.getByRole('button', { name: 'Reply', exact: true }).count(), 0);
  await step.getByRole('button', { name: 'Needs you. Show what it asks' }).click();
  assert.equal(await tab.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Reply to Test export capacity');
  assert.equal(await prose(tab).getByRole('button', { name: 'Send reply' }).isDisabled(), true);
  await prose(tab).getByText('Starts this work over in a new session.').waitFor();
  await tab.keyboard.type('Yes, a queue of their own.');
  await tab.keyboard.press('Enter');
  await tab.getByText('Sending to Test export capacity · Yes, a queue of their own.').waitFor({ timeout: 500 });
  assert.equal(await prose(tab).count(), 0);
  await tab.getByRole('region', { name: 'Summary' }).getByText('5 things need you.').waitFor();
  await tab.getByRole('button', { name: /^View run, 5 need you$/ }).waitFor();
  await tab.getByText('Sent to Test export capacity · Yes, a queue of their own.').waitFor();
  await tab.waitForTimeout(300);
  assert.equal(await prose(tab).count(), 0);
  assert.deepEqual(sent, [['plan-s2', 'Yes, a queue of their own.']]);
}));

test('a refused reply brings the question back with the words, also after the page is opened again', { skip }, () => withPlan('needs&refuse', async (tab) => {
  await prose(tab).getByRole('textbox').fill('Yes, move them.');
  await prose(tab).getByRole('button', { name: 'Send reply' }).click();
  await tab.waitForTimeout(300);
  assert.equal(await prose(tab).getByRole('textbox').inputValue(), 'Yes, move them.');
  assert.equal(await tab.getByText(/^(Sending|Sent) to/).count(), 0);
  await tab.getByRole('region', { name: 'Summary' }).getByText('6 things need you.').waitFor();
  await tab.reload();
  await prose(tab).waitFor();
  assert.equal(await prose(tab).getByRole('textbox').inputValue(), 'Yes, move them.');
}));

test('a finished step’s last words can be answered in its item, and a stopped step keeps Try again', { skip }, async () => {
  await withPlan('quiet', async (tab) => {
    await tab.locator('[data-plan-item=item-4]').click();
    await tab.getByRole('textbox', { name: 'Reply to Fix receipt emails' }).fill('Send them once only.');
    await tab.keyboard.press('Enter');
    await tab.locator('.plan-detail').getByText('Sent to Fix receipt emails · Send them once only.').waitFor();
  });
  await withPlan('needs', async (tab) => {
    const stopped = tab.getByRole('region', { name: /^Track 4 stopped/ });
    assert.equal(await stopped.getByRole('textbox').count(), 0);
    assert.equal(await stopped.locator('button.secondary-button', { hasText: 'Try again' }).count(), 1);
  });
});

test('a step the orchestrator checks in on says so and asks nothing of the user', { skip }, async () => {
  await withPlan('checking', async (tab) => {
    const step = tab.locator('.plan-box[data-stand=checking]');
    await step.getByText('The orchestrator is checking in.', { exact: false }).waitFor();
    assert.equal(await step.count(), 1);
    assert.equal(await step.getByRole('button', { name: 'Try again' }).count(), 0);
    assert.equal(await tab.locator('.run-need:not(.run-own)').count(), 0);
  });
});

/** What the page asked of its plan, as the sample server heard it. */
const plansAsked = (tab: any): any[] => {
  const asked: any[] = [];
  tab.on('console', (m: any) => { const [kind, change] = String(m.text()).split(/\|(.*)/s); if (kind === 'fixture plan') asked.push(JSON.parse(change!)); });
  return asked;
};
async function asked(all: any[], what: string): Promise<any> {
  for (let n = 0; n < 60 && !all.some((a) => a.do === what); n++) await new Promise((r) => setTimeout(r, 50));
  return all.find((a) => a.do === what);
}

test('the plan shows what its orchestrator may do beside the user’s own words, and Start sends exactly that', { skip }, () => withPlan('ready', async (tab) => {
  const all = plansAsked(tab);
  await tab.goto(`${url}&plan=granting`);
  const panel = tab.getByRole('region', { name: 'How this run will work' });
  await panel.getByText('From your instructions: “When everything is green, merge it”').waitFor();
  await panel.getByText(/Starting this run lets agents .* merge them/).waitFor();
  // Shown at once, and what stood on it goes with it.
  await panel.getByText('Matches the instructions').waitFor();
  await panel.getByRole('button', { name: 'Edit run settings' }).click();
  await panel.getByRole('combobox', { name: 'Autopilot' }).selectOption('no');
  await panel.getByRole('button', { name: 'Done' }).click();
  await panel.getByText('No permission to merge', { exact: true }).waitFor();
  await panel.getByText('2 settings differ from the instructions').waitFor();
  await panel.getByText('Instructions read as “Allowed without asking again”. This run is set to “No permission to merge”.').waitFor();
  const start = tab.getByRole('button', { name: 'Start and allow opening PRs' });
  await start.click();
  const { policy } = await asked(all, 'start');
  assert.deepEqual([policy.open, policy.autopilot, policy.merge], [true, false, false]);
  await tab.getByRole('navigation', { name: 'Views of this run' }).getByRole('button', { name: 'Instructions' }).click();
  await tab.getByRole('region', { name: 'How this run will work' }).or(tab.getByRole('region', { name: 'How this run works' })).getByText('No permission to merge', { exact: true }).waitFor();
}));

test('the instructions stand on the plan with their edit button, and edited run settings can be saved as the default', { skip }, () => withPlan('ready', async (tab) => {
  const puts: string[] = [];
  tab.on('console', (m: any) => { if (m.text().startsWith('fixture defaults|')) puts.push(m.text().slice(17)); });
  const words = tab.getByRole('region', { name: 'Run instructions' });
  await words.getByText(/^Use one orchestrator and as few workers/).waitFor();
  const panel = tab.getByRole('region', { name: 'How this run will work' });
  // Edited for this run alone, nothing is saved.
  await panel.getByRole('button', { name: 'Edit run settings' }).click();
  await panel.getByRole('combobox', { name: 'Review' }).selectOption('no');
  await panel.getByRole('button', { name: 'Done' }).click();
  await panel.getByText('1 setting differs from the instructions').waitFor();
  assert.deepEqual(puts, []);
  await panel.getByRole('button', { name: 'Edit run settings' }).click();
  await panel.getByRole('checkbox', { name: /^Save as my default for new runs/ }).check();
  await panel.getByRole('button', { name: 'Save as default' }).click();
  await panel.getByRole('button', { name: 'Edit run settings' }).click();
  await panel.getByText('These are your default settings for new runs.').waitFor();
  assert.deepEqual(puts.map((p) => JSON.parse(p)), [{ settings: { orchestrators: 'run', combine: 'repository', review: false, open: false, autopilot: false, merge: false } }]);
  // They are shown, and removed, where the default instructions are.
  await words.getByRole('button', { name: 'Edit instructions' }).click();
  await tab.getByRole('button', { name: 'Edit defaults' }).click();
  const usual = tab.getByRole('region', { name: 'Default run settings' });
  await usual.getByText('Run checks without a review').waitFor();
  // Other default instructions leave them as they are.
  await tab.getByRole('textbox', { name: 'Instructions for every new run' }).fill('Review everything twice.');
  await tab.getByRole('button', { name: 'Save changes' }).click();
  await tab.getByText('No changes to save.').waitFor();
  await usual.getByText('Run checks without a review').waitFor();
  await tab.getByRole('button', { name: 'Remove default settings' }).click();
  await tab.getByRole('region', { name: 'Default run settings' }).waitFor({ state: 'detached' });
}));

test('saved settings that allow more than the instructions say so on each line, beside what Start allows', { skip }, () => withPlan('ready', async (tab) => {
  await tab.goto(`${url}&plan=contrary`);
  await tab.getByRole('region', { name: 'Run instructions' }).getByText('Never open or merge anything yourself. I do that.').waitFor();
  const panel = tab.getByRole('region', { name: 'How this run will work' });
  await panel.getByText('3 settings differ from the instructions').waitFor();
  await panel.getByText('Instructions read as “No permission to merge”. This run is set to “Allowed without asking again”.').waitFor();
  await panel.getByText(/Starting this run lets agents .* merge them/).waitFor();
  assert.equal(await panel.getByRole('alert').count(), 0);
  await tab.getByRole('button', { name: 'Start and allow automatic merges' }).waitFor();
}));

test('a plan from before runs had a policy starts without one, and says nothing of authority', { skip }, () => withPlan('ready', async (tab) => {
  const all = plansAsked(tab);
  await tab.goto(`${url}&plan=old`);
  await tab.getByText('No tasks started').waitFor();
  assert.equal(await tab.getByRole('region', { name: 'How this run will work' }).count(), 0);
  await tab.getByRole('button', { name: 'Start selected' }).click();
  assert.equal('policy' in (await asked(all, 'start')), false);
}));

const finished = (tab: any) => tab.locator('.run-work').first();

test('finished work is chosen, set apart and combined at once; a refusal gives the choice back', { skip }, async () => {
  await withPlan('ready', async (tab) => {
    const all = plansAsked(tab);
    await tab.goto(`${url}&plan=loose&wait=700`);
    await finished(tab).getByRole('button', { name: 'Choose sessions' }).click();
    const row = finished(tab).getByRole('checkbox', { name: /Verify webhook security/ });
    await row.uncheck();
    await finished(tab).getByText('2 selected').waitFor();
    // The choice is there again after a reload.
    await tab.reload();
    await finished(tab).getByText('2 selected').waitFor();
    await finished(tab).getByRole('button', { name: 'Combine selected…' }).click();
    await tab.getByRole('dialog').getByRole('button', { name: 'Combine now' }).click();
    await finished(tab).getByText('Combining 2 sessions').first().waitFor({ timeout: 500 });
    assert.deepEqual((await asked(all, 'combine')).items.sort(), ['item-1', 'item-13', 'item-4', 'item-6', 'item-7']);
  });
  await withPlan('loose&refuse', async (tab) => {
    await finished(tab).getByRole('button', { name: 'Combine 3 now…' }).click();
    await tab.getByRole('dialog').getByRole('button', { name: 'Combine now' }).click();
    await tab.getByText('This computer cannot change the run now.').waitFor();
    await finished(tab).getByText('3 sessions ready to combine').waitFor();
  });
});

test('a session in the way is named with why, is left out of the choice, and the rest can go on without it', { skip }, () => withPlan('blocked', async (tab) => {
  const all = plansAsked(tab);
  await finished(tab).getByText('It has 2 files that are not committed.').waitFor();
  assert.equal(await tab.locator('.run-work').count(), 1);
  await finished(tab).getByRole('button', { name: 'Choose sessions' }).click();
  assert.equal(await finished(tab).getByRole('checkbox', { name: /Test export capacity/ }).isChecked(), false);
  await finished(tab).getByRole('button', { name: 'Combine selected…' }).click();
  await tab.getByRole('dialog').getByText(/Test export capacity will go into a later PR/).waitFor();
  await tab.getByRole('dialog').getByRole('button', { name: 'Combine now' }).click();
  assert.equal((await asked(all, 'combine')).items.some((key: string) => ['item-6', 'item-13'].includes(key)), false);
}));

test('a request says how it stands on the page and beside each result; the view opened is there after a reload', { skip }, () => withPlan('merged', async (tab) => {
  await finished(tab).getByRole('button', { name: 'View MR !482' }).waitFor();
  await tab.getByRole('navigation', { name: 'Views of this run' }).getByRole('button', { name: /Results/ }).click();
  const result = (text: string) => tab.locator('.run-result', { hasText: text });
  await result('Trace missing receipt emails').getByRole('button', { name: 'MR !482 · merged' }).waitFor();
  await result('Trace missing receipt emails').getByText('fix/receipts').waitFor();
  await result('Check the new signature').getByText('No MR needed').waitFor();
  await tab.reload();
  await result('Trace missing receipt emails').waitFor();
}));

test('a track with an orchestrator of its own leads to it, and one without says who has it', { skip }, () => withPlan('tracks', async (tab) => {
  await tab.getByRole('button', { name: 'Track orchestrator' }).waitFor();
  assert.equal(await tab.getByRole('button', { name: 'Track orchestrator' }).count(), 1);
  await tab.getByText('The run’s orchestrator has this track.').waitFor();
  await tab.getByRole('button', { name: 'Activity' }).click();
  await tab.getByRole('list', { name: 'Activity' }).getByText(/has no orchestrator of its own: the run has its limit/).waitFor();
}));

test('a list is run by words of its own, which stay after a reload; the default is changed beside them and restored', { skip }, () => withPlan('new', async (tab) => {
  const field = () => tab.getByRole('textbox', { name: 'Instructions for this run' });
  await field().fill('Only the receipts, please.');
  await tab.reload();
  assert.equal(await field().inputValue(), 'Only the receipts, please.');
  await tab.getByRole('button', { name: 'Edit defaults' }).click();
  const mine = tab.getByRole('textbox', { name: 'Instructions for every new run' });
  await mine.fill('Ask me before anything is combined.');
  await tab.getByRole('button', { name: /^Save/ }).click();
  await tab.getByRole('button', { name: 'Restore Kestrel default' }).waitFor();
  await tab.getByRole('button', { name: 'Back to this run' }).click();
  await tab.getByText('Ask me before anything is combined.').waitFor();
  await tab.getByRole('button', { name: 'Use my default' }).waitFor();
  assert.equal(await field().inputValue(), 'Only the receipts, please.');
  await tab.getByRole('button', { name: 'Review plan' }).click();
  await tab.getByText(/^Reviewing/).waitFor();
}));

test('a change the orchestrator proposed is something the run needs, and is accepted or cancelled on its page', { skip }, async () => {
  const says = (tab: any) => tab.locator('.run-line-open').first().getAttribute('aria-label');
  const card = (tab: any) => tab.getByRole('region', { name: 'Orchestrator: The orchestrator proposes a track: Refund emails' });
  await withPlan('proposed&shell=240&wait=500', async (tab) => {
    await card(tab).waitFor();
    assert.match(await tab.locator('.page-header, .plan-top').first().innerText(), /5 need you/);
    assert.match(await says(tab), /5 need you/);
    const sent = tab.waitForEvent('console', (m: any) => m.text().startsWith('fixture answer'));
    await card(tab).getByRole('button', { name: 'Edit track' }).click();
    await card(tab).getByRole('textbox', { name: 'Track name' }).fill('Refund mails');
    await card(tab).getByRole('button', { name: 'Add and start track' }).click();
    assert.equal((await sent).text(), 'fixture answer|{"name":"Refund mails"}');
    await tab.locator('.plan-track').getByRole('heading', { name: 'Refund mails', level: 2 }).waitFor();
    await card(tab).waitFor({ state: 'detached' });
    assert.match(await says(tab), /4 need you/);
    await tab.getByText('Added and started the track “Refund emails”').waitFor();
  });
  await withPlan('proposed&shell=240&wait=1500', async (tab) => {
    await card(tab).getByRole('button', { name: 'Cancel run change' }).click();
    await card(tab).waitFor({ state: 'detached', timeout: 1000 });
    assert.match(await says(tab), /4 need you/);
  });
  await withPlan('proposed&shell=240&refuse', async (tab) => {
    await card(tab).getByRole('button', { name: 'Cancel run change' }).click();
    await tab.getByText('This computer cannot change the run now.').first().waitFor();
    await card(tab).waitFor();
    assert.match(await says(tab), /5 need you/);
  });
});

test('the default run instructions are changed in Settings, saved by its Save bar, and go back to Kestrel’s', { skip }, async () => {
  const tab = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  tab.setDefaultTimeout(8_000);
  const puts: string[] = [];
  tab.on('request', (r: any) => { if (r.method() === 'PUT') puts.push(r.postData()); });
  try {
    await tab.goto(`${url.replace('page=plan', 'page=settings')}&case=workflow&here`);
    const text = tab.getByRole('textbox', { name: 'Instructions for every new run' });
    await text.waitFor();
    assert.match(await text.inputValue(), /^Use one orchestrator/);
    const restore = tab.getByRole('button', { name: 'Restore Kestrel default' });
    assert.equal(await restore.isDisabled(), true);
    await text.fill('Ask me before opening anything.');
    const save = tab.getByRole('button', { name: 'Save changes' });
    assert.equal(await save.count(), 1);
    await save.click();
    await tab.getByText('No changes to save.').waitFor();
    assert.equal(await text.inputValue(), 'Ask me before opening anything.');
    await restore.click();
    await save.click();
    await tab.getByText('No changes to save.').waitFor();
    assert.match(await text.inputValue(), /^Use one orchestrator/);
  } finally {
    await tab.close();
  }
});

test('a track is one card in every state: its header, its steps and Add work are inside one outline, with no checkbox of its own', { skip }, async () => {
  const cards = (tab: any) => tab.evaluate(() => [...document.querySelectorAll<HTMLElement>('.plan-track')].map((card) => {
    const box = card.getBoundingClientRect();
    const parts = [...card.querySelectorAll<HTMLElement>('.plan-track-head, .plan-box, .plan-bridges, .plan-add, .plan-empty')];
    return {
      outlined: getComputedStyle(card).borderTopWidth === '1px' && [...card.querySelectorAll('.plan-box')].every((b) => getComputedStyle(b).borderTopWidth === '0px'),
      inside: parts.every((p) => { const r = p.getBoundingClientRect(); return r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom; }),
      header: getComputedStyle(card.querySelector('.plan-track-head')!).backgroundColor !== getComputedStyle(card).backgroundColor,
      choices: card.querySelectorAll('.plan-track-head input').length,
    };
  }));
  const isOne = (all: object[], n: number) => assert.deepEqual(all, Array.from({ length: n }, () => ({ outlined: true, inside: true, header: true, choices: 0 })));
  await withPlan('single', async (tab) => {
    isOne(await cards(tab), 3);
    // The checkboxes stand under the selection bar's.
    const lefts = await tab.locator('.listing-bar input, .plan-track:first-child .listing-check').evaluateAll((all: Element[]) => [...new Set(all.map((e) => Math.round(e.getBoundingClientRect().left)))]);
    assert.equal(lefts.length, 1);
    await tab.getByRole('button', { name: 'Add track' }).click();
    await tab.getByText('Every step has a track of its own already.').waitFor();
    isOne(await cards(tab), 4);
  });
  for (const [which, n] of [['running', 4], ['needs', 4], ['tracks', 5], ['quiet', 5]] as const) await withPlan(which, async (tab) => isOne(await cards(tab), n));
  await withPlan('single', async (tab) => isOne(await cards(tab), 3), 430);
});

test('a step of one item is that item’s row alone, with the step’s icon, settings and mark on it', { skip }, async () => {
  await withPlan('ready', async (tab) => {
    const step = tab.getByRole('region', { name: 'Clear old reports' });
    assert.equal(await step.locator('.inbox-row').count(), 1);
    assert.equal(await step.locator('.plan-head').count(), 0);
    assert.equal(await step.getByRole('checkbox').count(), 1);
    assert.equal(await step.locator('.plan-grip').count(), 1);
    await step.locator('.plan-doer').waitFor();
    await step.getByRole('button', { name: 'Settings of Clear old reports' }).click();
    await step.locator('.plan-settings').waitFor();
    // Dropped on another step of one item it stands beside it, not in it.
    await tab.locator('[data-grip="item:item-17"]').dragTo(tab.locator('[data-plan-item="item-16"]'), { targetPosition: { x: 40, y: 3 } });
    await until(tab, '1,4,7 10 11,14 | 2,8 5,9,12 15,18 | 3 6,13 17 16');
  });
  await withPlan('running', async (tab) => {
    const step = tab.getByRole('region', { name: 'Clear old reports' });
    await step.locator('.plan-item .plan-chip').getByText('Stopped').waitFor();
    assert.equal(await step.locator('.plan-doer').count(), 0);
    assert.match(await step.locator('[data-started]').getAttribute('title'), /On This (computer|Mac)|On Studio/);
  });
});

test('while running, the mark beside a track’s count says what its steps need', { skip }, () => withPlan('running', async (tab) => {
  const marks: string[] = await tab.locator('.plan-track-count .plan-stand').evaluateAll((all: HTMLElement[]) => all.map((e) => e.dataset.stand!));
  assert.deepEqual(marks, ['needs', 'needs', 'working', 'stopped']);
}));

test('a started item links to what it started by its kind, and a working step opens the workflow under way', { skip }, () => withPlan('workflows&shell=240', async (tab) => {
  const kinds: string[] = await tab.locator('.plan-item [data-started]').evaluateAll((all: HTMLElement[]) => all.map((e) => `${e.closest('.plan-item')!.querySelector('.plan-number')!.textContent} ${e.dataset.started}`));
  assert.deepEqual(kinds, ['#1 session', '#4 session', '#7 session', '#3 workflow', '#6 session', '#13 session', '#17 workflow']);
  // The opened item names all of them.
  await tab.locator('[data-plan-item="item-1"]').click();
  await tab.getByRole('button', { name: 'Verify missed backups, workflow run' }).waitFor();
  await tab.getByRole('button', { name: 'Open session: Fix receipt emails' }).waitFor();
  // What stopped is reached from its panel too.
  await tab.getByRole('region', { name: /^Track 4 stopped/ }).getByRole('button', { name: 'Restore volume access, workflow run' }).waitFor();
  await tab.getByRole('region', { name: 'Diagnose export stalls' }).getByRole('button', { name: 'Working. Open its workflow run' }).click();
  await tab.locator('[data-page$="wf-diagnose/runs/diagnose"]').waitFor();
}));

test('a failed step can be handed to an agent to troubleshoot, from its panel, which its step leads to, beside Try again', { skip }, () => withPlan('workflows', async (tab) => {
  const step = tab.getByRole('region', { name: 'Clear old reports' });
  const panel = tab.getByRole('region', { name: /^Track 4 stopped/ });
  await panel.getByRole('button', { name: 'Troubleshoot Clear old reports' }).waitFor();
  await panel.getByRole('button', { name: 'Try again' }).waitFor();
  assert.equal(await step.locator('.plan-note').count(), 0);
  await step.getByRole('button', { name: 'Stopped. Show why it stopped' }).click();
  const asked = tab.waitForEvent('console', (m: any) => m.text().startsWith('fixture plan|'));
  await panel.getByRole('button', { name: 'Troubleshoot Clear old reports' }).click();
  assert.equal((await asked).text(), 'fixture plan|{"do":"troubleshoot","box":"box-3-0"}');
  await panel.waitFor({ state: 'detached' });
  // A session does it from here on.
  await step.locator('.plan-chip[data-stand="stopped"]').waitFor({ state: 'detached' });
}));
