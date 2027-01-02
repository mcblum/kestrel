// The pinned followup's questions one at a time, long options cut to two lines, and their sidebar beside any page
// (docs/designs/followup-decisions.md; design/followup-options), over the listings harness.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browser, skip, url } from './listings-harness.ts';

const shots = process.env.SHOTS;
interface Page { tab: any; pin: any; asked: string[]; reload(): Promise<void>; shot(name: string, whole?: boolean): Promise<void> }

async function withPin(run: (page: Page) => Promise<void>, { query = '&show=many&pin=morning', width = 1480, column = 340, theme = 'light' } = {}): Promise<void> {
  const tab = await browser!.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
  tab.setDefaultTimeout(8_000);
  const errors: string[] = [];
  const asked: string[] = [];
  tab.on('pageerror', (error: Error) => errors.push(error.message));
  tab.on('console', (m: any) => m.text().startsWith('fixture ') && asked.push(m.text().slice(8)));
  const pin = tab.locator('.fu-pinned');
  const ready = () => pin.locator('.fu-items').first().waitFor();
  const shot = async (name: string, whole = false) => {
    if (!shots) return;
    await tab.mouse.move(0, 0);
    await tab.waitForTimeout(250);
    await (whole ? tab : pin).screenshot({ path: `${shots}/${name}-${theme}.png` });
  };
  try {
    await tab.goto(`${url}?page=decisions${query}&column=${column}`);
    await ready();
    await run({ tab, pin, asked, reload: async () => { await tab.reload(); await ready(); }, shot });
    assert.deepEqual(errors, []);
  } finally {
    await tab.close();
  }
}

const until = async (tab: any, holds: () => Promise<boolean>, what: string) => {
  for (let n = 0; n < 80; n++) {
    if (await holds()) return;
    await tab.waitForTimeout(50);
  }
  assert.fail(what);
};
/** The bar that names the questions stands right over the one on show, in one box, and everything else comes under the box. */
const boxed = (pin: any): Promise<boolean> => pin.evaluate((root: HTMLElement) => {
  const box = root.querySelector('.fu-decision-box')!;
  const [bar, list] = [box.querySelector('.fu-decision-bar')!, box.querySelector('.fu-items')!].map((e) => e.getBoundingClientRect());
  const others = root.querySelector('.fu-pin-items');
  return Math.abs(list!.top - bar!.bottom) <= 1 && root.querySelectorAll('[data-decision]').length === box.querySelectorAll('[data-decision]').length
    && (!others || others.getBoundingClientRect().top >= box.getBoundingClientRect().bottom);
});
const keys = (pin: any): Promise<string[]> => pin.locator('[data-decision]').evaluateAll((all: HTMLElement[]) => all.map((e) => e.dataset.decision));
const within = (tab: any, selector: string): Promise<boolean> => tab.evaluate((s: string) => !!document.activeElement?.closest(s), selector);
/** Nothing chosen, checked, planned or started: only a sidebar may have been asked for. */
const changes = (asked: readonly string[]) => asked.filter((a) => !/^POST \/api\/(followups\/(discuss|pinned)|sessions\/aside-)/.test(a));

test('one question at a time: Previous, Next, the arrows, Show all and back; ordinary items stay, and nothing is chosen', { skip }, () => withPin(async ({ tab, pin, asked, reload }) => {
  const next = pin.getByRole('button', { name: 'Next decision' });
  const previous = pin.getByRole('button', { name: 'Previous decision' });
  const status = pin.locator('.overview-pager [role=status]');
  assert.deepEqual(await keys(pin), ['backup']);
  assert.equal(await status.innerText(), 'Decision 1 of 8');
  assert.equal(await boxed(pin), true);
  assert.equal(await previous.getAttribute('aria-disabled'), 'true');
  await previous.press('Enter');
  assert.equal(await status.innerText(), 'Decision 1 of 8');
  const ordinary = () => pin.getByRole('checkbox').count();
  assert.equal(await ordinary(), 2, 'the open and the finished item are there');
  await next.click();
  await next.press('ArrowRight');
  assert.deepEqual(await keys(pin), ['scan']);
  await pin.getByText('Ask who reads the report before 08:00.').waitFor();
  await next.press('ArrowLeft');
  assert.deepEqual(await keys(pin), ['disk']);
  assert.equal(await ordinary(), 2);
  await reload();
  assert.deepEqual(await keys(pin), ['disk'], 'the place is remembered');
  await pin.getByRole('button', { name: 'Show all' }).click();
  assert.equal((await keys(pin)).length, 8);
  assert.equal(await pin.locator('.overview-pager').count(), 0);
  assert.equal(await boxed(pin), true);
  await pin.locator('.fu-decision-bar').getByText('8 decisions', { exact: true }).waitFor();
  await reload();
  assert.equal((await keys(pin)).length, 8, 'and so is Show all');
  await pin.getByRole('button', { name: 'One at a time', exact: true }).click();
  assert.deepEqual(await keys(pin), ['disk']);
  for (let n = 0; n < 8; n++) await next.press('ArrowRight');
  assert.equal(await status.innerText(), 'Decision 8 of 8');
  assert.equal(await next.getAttribute('aria-disabled'), 'true');
  assert.equal(await tab.locator('input[type=radio]:checked').count(), 0);
  assert.deepEqual(changes(asked), []);
}));

test('an answer stays on its page, counts there, and is there after paging and a reload; checking an ordinary item keeps the page', { skip }, () => withPin(async ({ tab, pin, asked, reload }) => {
  const next = pin.getByRole('button', { name: 'Next decision' });
  await next.click();
  await pin.getByRole('radio').first().press('Space');
  await pin.getByRole('radio').first().press('ArrowDown');
  await pin.getByText('7 decisions left').waitFor();
  assert.deepEqual(await keys(pin), ['disk'], 'choosing does not turn the page');
  await next.click();
  await next.press('ArrowLeft');
  assert.equal(await pin.getByRole('radio').nth(1).isChecked(), true);
  await until(tab, async () => changes(asked).length === 2, 'both answers are saved');
  await reload();
  assert.deepEqual(await keys(pin), ['disk']);
  assert.equal(await pin.getByRole('radio').nth(1).isChecked(), true);
  assert.equal(await pin.locator('.overview-pager [role=status]').innerText(), 'Decision 2 of 8', 'a saved choice still counts');
  await pin.getByRole('checkbox', { name: /Check the next scan/ }).click();
  await pin.getByText('2/10 done').waitFor();
  assert.deepEqual(await keys(pin), ['disk']);
  await pin.getByRole('button', { name: /^Clear choice/ }).click();
  await pin.getByText('8 decisions left').waitFor();
  assert.deepEqual(await keys(pin), ['disk']);
}));

test('Show more opens one option without choosing it, by keyboard, and is remembered; a short option has none', { skip }, () => withPin(async ({ tab, pin, asked, reload }) => {
  const more = pin.locator('.wa-option-more');
  assert.equal(await more.count(), 2);
  assert.equal(await pin.locator('.wa-option').nth(2).locator('button').count(), 0);
  const second = pin.locator('.wa-option').nth(1);
  const heights = () => pin.locator('.wa-option').evaluateAll((all: HTMLElement[]) => all.map((e) => e.offsetHeight));
  const before = await heights();
  await second.getByRole('button', { name: /^Show more for Ask the wiki team to review the database settings used by the nightly backup job$/ }).focus();
  await tab.keyboard.press('Enter');
  assert.equal(await second.getByRole('button').getAttribute('aria-expanded'), 'true');
  assert.equal(await within(tab, '.wa-option-more'), true, 'the focus stays on it');
  const after = await heights();
  assert.deepEqual([after[0], after[2]], [before[0], before[2]], 'the others stay as they were');
  assert.ok(after[1]! > before[1]!);
  // Cut or not, the radio says every word.
  await pin.getByRole('radio', { name: /Leave the schedule and credentials unchanged\./ }).waitFor();
  await reload();
  assert.equal(await second.getByRole('button').getAttribute('aria-expanded'), 'true');
  await second.getByRole('button').click();
  assert.deepEqual(await heights(), before);
  assert.equal(await pin.locator('input[type=radio]:checked').count(), 0);
  assert.deepEqual(changes(asked), []);
}));

test('one question is first in its box without pages, wherever it is in the list; a list with none has no box', { skip }, async () => {
  await withPin(async ({ pin }) => {
    assert.deepEqual(await keys(pin), ['memory']);
    assert.equal(await pin.locator('.overview-pager').count(), 0);
    assert.equal(await boxed(pin), true);
    await pin.locator('.fu-decision-bar').getByText('Decision', { exact: true }).waitFor();
  }, { query: '&show=details&pin=morning' });
  await withPin(async ({ pin }) => {
    assert.deepEqual(await keys(pin), []);
    assert.equal(await pin.locator('.fu-decision-box, .fu-decisions').count(), 0);
    assert.equal(await pin.getByRole('checkbox').count(), 2);
  }, { query: '&show=many&pin=plain' });
});

test('questions under and after other steps come first, a nested one names its step; the other steps keep their places', { skip }, () => withPin(async ({ pin, shot }) => {
  assert.deepEqual(await keys(pin), ['restore']);
  assert.equal(await boxed(pin), true);
  await pin.locator('.fu-decision-box').getByText('Part of: Prepare the restore test').waitFor();
  assert.equal(await pin.locator('.fu-pin-items > li').count(), 2);
  assert.equal(await pin.locator('.fu-pin-items > li > ul > li').count(), 1, 'the other step stays under its parent');
  await shot('nested');
  await pin.getByRole('button', { name: 'Next decision' }).click();
  assert.deepEqual(await keys(pin), ['logs']);
  assert.equal(await pin.getByText(/^Part of:/).count(), 0);
}, { query: '&show=nested&pin=morning' }));

test('Choose on a run’s plan shows the question though another page was on show', { skip }, () => withPin(async ({ tab, pin }) => {
  await tab.evaluate(() => { document.querySelector('.fu-pinned')!.id = 'same-column'; });
  // The open question is the one last shown. Out of the plan, the answered one can be answered again: two of them, so they are paged.
  await tab.getByRole('button', { name: /^Choose an option for #3/ }).click();
  await until(tab, () => within(tab, '[data-decision="disk"]'), 'the open question has the focus');
  await pin.getByRole('button', { name: /^Remove “Limit worker 03/ }).click();
  await pin.locator('.overview-pager').waitFor();
  // It comes on show to be answered again, with the focus on its saved answer.
  await until(tab, async () => (await keys(pin)).join() === 'memory' && await tab.evaluate(() => document.activeElement?.matches('[data-decision="memory"] input:checked') ?? false), 'the removed question is on show, its answer has the focus');
  await tab.getByRole('button', { name: /^Choose an option for #3/ }).click();
  await until(tab, async () => (await keys(pin)).join() === 'disk' && await within(tab, '[data-decision="disk"]'), 'the question is on show with the focus');
  assert.equal(await tab.locator('#same-column').count(), 1);
}, { query: '&show=plan&pin=morning' }));

test('Discuss in the pinned column opens the sidebar left of it, over another page; closing gives the focus back; nothing changes', { skip }, () => withPin(async ({ tab, pin, asked, reload, shot }) => {
  const pane = tab.locator('.studio-main > .pane-layout > .pane-columns .aside-pane');
  const discuss = pin.locator('.finding-aside');
  await pin.locator('.wa-option-more').nth(1).click();
  // The page beside it may be a session with a sidebar of its own: that one's message box is not taken for it.
  await tab.evaluate(() => document.querySelector('.tab-body')!.insertAdjacentHTML('afterbegin', '<div class="pane-columns" id="own"><div class="aside-pane"><div class="composer-input" tabindex="0"></div></div></div>'));
  await discuss.focus();
  await tab.keyboard.press('Enter');
  await until(tab, () => within(tab, '.studio-main > .pane-layout > .pane-columns .aside-pane'), 'the focus is in its message box');
  await tab.evaluate(() => document.querySelector('#own')!.remove());
  const [paneBox, pinBox] = [await pane.boundingBox(), await pin.boundingBox()];
  assert.ok(Math.abs(paneBox.x + paneBox.width - pinBox.x) <= 1, 'it stands against the column');
  assert.equal(await tab.getByText('Use in the conversation').count(), 0);
  await tab.keyboard.type('What can we learn from the logs before we change anything?');
  await tab.keyboard.press('Enter');
  await pane.getByText(/Operations can check/).first().waitFor();
  await shot('discussion', true);
  // Another page of the list, then back: the sidebar stays the first question's.
  await pin.getByRole('button', { name: 'Next decision' }).click();
  assert.match(await pane.locator('.pane-head').innerText(), /the wiki backup/);
  await pane.locator('.pane-close').click();
  await until(tab, () => within(tab, '.fu-pinned [data-decision="disk"]'), 'its link is gone: the question on show has the focus');
  await pin.getByRole('button', { name: 'Previous decision' }).click();
  await discuss.click();
  await pane.waitFor();
  await reload();
  await pane.waitFor();
  assert.match(await pane.locator('.pane-head').innerText(), /the wiki backup/, 'it is there again after a reload');
  await pane.locator('.pane-close').click();
  await until(tab, () => within(tab, '.fu-pinned [data-decision="backup"] .finding-aside'), 'the focus is back on the link');
  assert.equal(await tab.locator('input[type=radio]:checked').count(), 0);
  assert.deepEqual(changes(asked), []);
  // Another list in the column: the sidebar goes with its own.
  await discuss.click();
  await pane.waitFor();
  await pin.getByRole('button', { name: 'Close followups' }).click();
  await pane.waitFor({ state: 'detached' });
}, { query: '&show=many&pin=morning&elsewhere' }));

test('on the Followups tab the pinned column and the card share one sidebar', { skip }, () => withPin(async ({ tab, pin }) => {
  await pin.locator('.finding-aside').click();
  await tab.locator('.aside-pane').waitFor();
  assert.equal(await tab.locator('.aside-pane').count(), 1);
  assert.equal(await tab.locator('.fu-wall-card [data-decision="backup"] .finding-aside').getAttribute('aria-pressed'), 'true');
  await tab.locator('.aside-pane .pane-close').click();
  await until(tab, () => within(tab, '.fu-pinned .finding-aside'), 'the focus goes to the link that opened it, not the other copy');
}));

/** The page, the sidebar and the column, as drawn; the sidebar must be whole and take no scrolling. */
const sideBySide = (tab: any): Promise<{ page: number; pane: number; pin: number; wrong: string[] }> => tab.evaluate(() => {
  const area = document.querySelector('.studio-main > .pane-layout')!;
  const columns = area.querySelector(':scope > .pane-columns')!;
  const [page, pane, pin] = [area.querySelector(':scope > .pane-main')!, columns.querySelector('.tools-column')!, document.querySelector('.fu-pinned')!].map((e) => e.getBoundingClientRect());
  const wrong: string[] = [];
  if (columns.scrollWidth > columns.clientWidth) wrong.push(`the sidebar scrolls sideways: ${columns.scrollWidth} in ${columns.clientWidth}`);
  if (document.documentElement.scrollWidth > innerWidth) wrong.push('the window scrolls sideways');
  if (pane!.left < page!.right - 1 || pane!.right > pin!.left + 1 || pin!.right > innerWidth + 1) wrong.push('they overlap or leave the window');
  for (const e of columns.querySelectorAll('.aside-pane *')) {
    const box = e.getBoundingClientRect();
    if (box.width > 1 && (box.left < pane!.left - 1 || box.right > pane!.right + 1)) wrong.push(`${e.className || e.tagName} is cut`);
  }
  return { page: Math.round(page!.width), pane: Math.round(pane!.width), pin: Math.round(pin!.width), wrong };
});

// The harness has no app sidebar: 852 here is the app's narrowest window (900) with its rail, and the three fit from 580 + the column.
for (const theme of ['light', 'dark']) for (const [width, column, drawn] of [[881, 300, 300], [880, 300, 300], [879, 300, 299], [852, 300, 272], [852, 228, 228], [852, 520, 272]] as const) test(`the sidebar beside the column is whole in a narrow window (${theme}, ${width}px, column ${column}px)`, { skip }, () => withPin(async ({ tab, pin, shot }) => {
  await pin.locator('.finding-aside').click();
  await until(tab, () => within(tab, '.aside-pane'), 'the focus is in its message box');
  await until(tab, async () => (await sideBySide(tab)).pin === drawn, `the column is ${drawn}px`);
  const at = await sideBySide(tab);
  assert.deepEqual(at.wrong, []);
  assert.ok(at.pane >= 280 && at.page >= 300, JSON.stringify(at));
  await shot(`window-${width}-${column}`, true);
}, { theme, width, column, query: '&show=many&pin=morning&elsewhere' }));

for (const theme of ['light', 'dark']) test(`a session's own pane stays in reach beside the sidebar in the narrowest window (${theme})`, { skip }, () => withPin(async ({ tab, pin, shot }) => {
  const area = tab.locator('.tab-body .pane-layout');
  const control = area.getByRole('button', { name: 'Stop the build' });
  await pin.locator('.finding-aside').click();
  await until(tab, () => within(tab, '.studio-main > .pane-layout > .pane-columns .aside-pane'), 'the focus is in its message box');
  await until(tab, () => area.evaluate((e: HTMLElement) => e.scrollWidth > e.clientWidth), 'the page scrolls with its pane');
  assert.deepEqual((await sideBySide(tab)).wrong, []);
  await shot('session-pane-before', true);
  // By the wheel over the page, as a person would: a click by the test would scroll to it unasked.
  const box = await area.boundingBox();
  await tab.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await tab.mouse.wheel(1000, 0);
  // Inside the columns' resize edges, which lie over their sides.
  const seen = (locator: any): Promise<boolean> => locator.evaluate((e: HTMLElement) => {
    const at = e.getBoundingClientRect();
    return e.contains(document.elementFromPoint(at.left + 8, at.top + at.height / 2)) && e.contains(document.elementFromPoint(at.right - 8, at.top + at.height / 2));
  });
  await until(tab, () => seen(control), 'its control is on screen, whole');
  assert.equal((await area.locator('.tools-column').boundingBox()).width, 280);
  await shot('session-pane-after', true);
  await area.locator('.pane-close').click();
  await until(tab, () => area.evaluate((e: HTMLElement) => e.scrollWidth <= e.clientWidth && e.scrollLeft === 0), 'closed, the page is whole again');
}, { theme, width: 852, column: 300, query: '&show=many&pin=morning&elsewhere=panes' }));

test('zoomed in, a browser page stays inside the workspace while its session and the sidebar both scroll', { skip }, () => withPin(async ({ tab, pin, shot }) => {
  await pin.locator('.finding-aside').click();
  const outer = tab.locator('.studio-main > .pane-layout');
  const inner = tab.locator('.tab-body .pane-layout');
  await until(tab, async () => (await outer.getAttribute('class')).includes('scrolls-whole') && (await inner.getAttribute('class')).includes('scrolls-whole'), 'both scroll whole');
  const box = tab.locator('.browser-layer-box');
  /** Every 6px across the window: where the browser's box takes the pointer, against where the workspace and the session are both seen. */
  const taken = (): Promise<{ hits: number; outside: number[] }> => tab.evaluate(() => {
    const sees = (s: string) => document.querySelector(s)!.getBoundingClientRect();
    const [a, b] = [sees('.studio-main > .pane-layout'), sees('.tab-body .pane-layout')];
    const xs = Array.from({ length: Math.ceil(innerWidth / 6) }, (_, n) => n * 6).filter((x) => document.elementFromPoint(x, 500)?.closest('.browser-layer-box'));
    return { hits: xs.length, outside: xs.filter((x) => x < Math.max(a.left, b.left) - 1 || x > Math.min(a.right, b.right) + 1) };
  });
  const scroll = (area: any, left: number) => area.evaluate((e: HTMLElement, to: number) => { e.scrollLeft = to; }, left);
  await scroll(inner, 280);
  await until(tab, async () => (await taken()).hits > 40, 'the browser page is on show');
  assert.deepEqual((await taken()).outside, []);
  await scroll(outer, 1000);
  assert.ok(await outer.evaluate((e: HTMLElement) => e.scrollLeft) > 80, 'the workspace scrolled too');
  await until(tab, async () => (await box.boundingBox()).x < 48, 'its box now starts under the rail');
  await tab.waitForTimeout(100);
  const at = await taken();
  assert.deepEqual(at.outside, []);
  assert.ok(at.hits > 10, 'what is left of it in the workspace still takes the pointer');
  assert.equal(await tab.evaluate(() => document.elementFromPoint(24, 500)?.getAttribute('aria-label')), 'Rail');
}, { width: 750, column: 300, query: '&show=many&pin=morning&elsewhere=browser&rail' }));

test('across the breakpoint and back: the draft, the focus, the answer and the open option stay, and the column gets its width again', { skip }, () => withPin(async ({ tab, pin }) => {
  await pin.locator('.finding-aside').click();
  await until(tab, () => within(tab, '.aside-pane'), 'the focus is in its message box');
  await until(tab, async () => (await sideBySide(tab)).pin === 272, 'the column gave way');
  // Opened while the column is narrow: in the wide one its words may fit two lines, in some fonts, and then it has no Show more.
  const option = pin.locator('.wa-option').nth(1);
  await option.locator('.wa-option-more').click();
  await pin.getByRole('radio').first().press('Space');
  await tab.locator('.aside-pane .composer-input').click();
  await tab.keyboard.type('What do the logs say?');
  for (const [width, drawn] of [[1100, 520], [852, 272]] as const) {
    await tab.setViewportSize({ width, height: 700 });
    await until(tab, async () => (await sideBySide(tab)).pin === drawn, `the column is ${drawn}px at ${width}`);
    assert.deepEqual((await sideBySide(tab)).wrong, []);
    assert.equal(await within(tab, '.aside-pane .composer-input'), true, 'the focus stays in the message box');
    assert.match(await tab.locator('.aside-pane .composer-input').innerText(), /What do the logs say\?/);
    assert.equal(await pin.getByRole('radio').first().isChecked(), true);
    assert.equal(await option.locator('[data-whole]').count(), 1, 'the option stays open');
    assert.deepEqual(await keys(pin), ['backup']);
  }
  await tab.locator('.aside-pane .pane-close').click();
  await until(tab, () => within(tab, '.fu-pinned [data-decision="backup"] .finding-aside'), 'the focus is back on the link');
  assert.equal((await pin.boundingBox()).width, 520, 'closed, the column is as wide as it was made');
}, { width: 852, column: 520, query: '&show=many&pin=morning&elsewhere' }));

for (const theme of ['light', 'dark']) for (const column of [228, 300, 340, 520]) test(`the column holds its text and says both counts on one line (${theme}, ${column}px)`, { skip }, () => withPin(async ({ pin, shot }) => {
  const problems = () => pin.evaluate((root: HTMLElement) => {
    const edge = root.getBoundingClientRect();
    const found: string[] = [];
    const body = root.querySelector('.fu-railbody')!;
    if (body.scrollWidth > body.clientWidth) found.push('scrolls sideways');
    for (const e of body.querySelectorAll('.fu-decision-box *, .fu-summary *, [data-decision] *')) if (e.getBoundingClientRect().right > edge.right - 15) found.push(`${e.className || e.tagName} reaches the edge`);
    const [done, left] = [body.querySelector('.fu-count')!, body.querySelector('.fu-decisions')!].map((e) => e.getBoundingClientRect());
    if (Math.abs((done!.top + done!.bottom) / 2 - (left!.top + left!.bottom) / 2) > 2) found.push('counts on two lines');
    for (const radio of body.querySelectorAll('.wa-option input')) if (radio.getBoundingClientRect().left - radio.closest('.wa-option')!.getBoundingClientRect().left < 12) found.push('radio on the edge');
    return found;
  });
  assert.deepEqual(await problems(), []);
  await shot(`one-${column}`);
  await pin.locator('.wa-option-more').first().click();
  assert.deepEqual(await problems(), []);
  await pin.getByRole('button', { name: 'Show all' }).click();
  await pin.locator('.wa-option-more').first().click();
  assert.deepEqual(await problems(), []);
  await shot(`list-${column}`);
}, { theme, column }));

for (const theme of ['light', 'dark']) test(`the list the title opens has the running followups first, each with its mark and its words (${theme})`, { skip }, () => withPin(async ({ tab, pin, shot }) => {
  await pin.getByRole('button', { name: /^Followup:/ }).click();
  const rows = tab.getByRole('dialog', { name: 'Choose a followup' }).getByRole('option');
  await rows.first().waitFor();
  const said = await rows.evaluateAll((all: HTMLElement[]) => all.map((row) => [row.querySelector('strong')!.textContent, row.querySelector('.picker-mark i')?.className ?? null, row.querySelector('small')!.textContent!.split(' · ').slice(0, 2).join(' · ')]));
  assert.deepEqual(said.slice(0, 3), [
    ['Upgrade the workers', 'status-dot amber', '1 needs you · 2 working'],
    ['Renew the certificates', 'working-pulse', 'Reviewing the list · Kestrel'],
    ['Tidy the dashboards', 'working-pulse', '1 working · Kestrel'],
  ]);
  assert.deepEqual(said.slice(3).map(([title, mark]: string[]) => [title, mark]), [['Morning infrastructure decisions', null], ['Handle a failed scan', null], ['Housekeeping', null]]);
  await shot('followup-finder', true);
}, { query: '&show=running&pin=housekeeping', theme }));
