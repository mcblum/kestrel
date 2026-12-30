// Every card is drawn in a real browser before it ships. linkedom has no layout, so the markup tests cannot see a card
// whose buttons stack or whose text wraps a letter a line (0.2.6's review question did both: its button row was a size
// container sized by an auto margin, so it was zero wide). This opens the card gallery (design/card-style-guide/, the
// production components with sample data) in a headless Chromium, in both themes and at three widths, and holds every
// card in it to what no card may do, whatever it holds. A new card is covered by adding it to the gallery.
//
// It starts the gallery itself (the public copy of the source has none, and skips). The browser is Playwright's pinned headless Chromium (install it with
// `node server/node_modules/playwright-core/cli.js install --only-shell chromium`) or the one KESTREL_TEST_CHROMIUM
// names. With none it is skipped and says why, except where KESTREL_REQUIRE_BROWSER_TESTS is set (CI), where it fails.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { servePages } from './built-pages.ts';

const require = createRequire(new URL('../../server/package.json', import.meta.url));
const required = !!process.env.KESTREL_REQUIRE_BROWSER_TESTS;
const VIEWS = ['Composer', 'Conversation'];
const GALLERY = fileURLToPath(new URL('../../design/card-style-guide/vite.config.mjs', import.meta.url));
const WIDTHS = [1280, 760, 420];
const REVIEW_SPECIMENS = ['Review suggestion', 'Review suggestion with Autopilot'];

type Browser = { close(): Promise<void>; newPage(options: object): Promise<any> };

/** The browser, or why there is none. Playwright finds its own pinned headless Chromium when none is named. */
async function launch(): Promise<{ browser: Browser } | { missing: string }> {
  if (!existsSync(GALLERY)) return { missing: 'The card gallery (design/card-style-guide/) is not in this copy of the source.' };
  const named = process.env.KESTREL_TEST_CHROMIUM;
  if (named && !existsSync(named)) return { missing: `KESTREL_TEST_CHROMIUM names ${named}, which is not there.` };
  try {
    return { browser: await require('playwright-core').chromium.launch(named ? { executablePath: named } : {}) };
  } catch (error) {
    return { missing: `No headless Chromium could be started for the card layout tests (${(error as Error).message.split('\n')[0]}). Install it with: node server/node_modules/playwright-core/cli.js install --only-shell chromium (or set KESTREL_TEST_CHROMIUM).` };
  }
}

/** Specimens that are not a card in a shell: a strip or a row of the dock, a transcript receipt. They must still draw. */
const NO_SHELL: Record<string, string[]> = { Composer: ['Background tasks', 'Queued messages'], Conversation: ['Review round'] };

/** What each view must draw: the gallery's own list, so a specimen taken out of it is missed here. */
async function expectedIn(view: string): Promise<{ name: string; card: boolean }[]> {
  const { dock, inline } = await import(new URL('../../design/card-style-guide/specimens.ts', import.meta.url).href) as { dock: { name: string }[]; inline: { name: string }[] };
  const listed = (view === 'Composer' ? dock : inline).map((item) => item.name);
  for (const name of [...REVIEW_SPECIMENS, 'Suggestion']) assert.ok(listed.includes(name), `the gallery's ${view} view lists “${name}”`);
  if (view === 'Composer') {
    for (const name of ['Child approval', 'Needs you', 'Concurrent requests']) assert.ok(listed.includes(name), `missing ${name}`);
  }
  return listed.map((name) => ({ name, card: !NO_SHELL[view]!.includes(name) }));
}

const found = await launch();
const browser = 'browser' in found ? found.browser : undefined;
const skip = 'missing' in found && !required ? found.missing : false;

/** Runs in the page: what is wrong with the cards drawn there, in words that name the card and the element. */
function cardProblems(expected: { name: string; card: boolean }[]): string[] {
  const problems: string[] = [];
  const words = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 50);
  /** Drawn at all: not `display: none`, hidden or inert. A drawn box may still have no size, which is a fault below. */
  const drawn = (el: Element) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[hidden], [inert]');
  const shown = (el: Element) => {
    const box = el.getBoundingClientRect();
    return drawn(el) && box.width > 0 && box.height > 0;
  };
  /** Clipped or scrolled by something between it and its card: where it is drawn is then that box's to say. */
  const clipped = (el: Element, card: Element) => {
    for (let at = el.parentElement; at && at !== card; at = at.parentElement) {
      const style = getComputedStyle(at);
      if (/auto|scroll|hidden|clip/.test(style.overflowX + style.overflowY)) return true;
    }
    return false;
  };
  // Every specimen the gallery lists is there, and draws what it is for: a card of a size to read, or its own surface.
  for (const { name, card } of expected) {
    const spec = document.getElementById(name.toLowerCase().replaceAll(' ', '-'));
    if (!spec || !shown(spec)) { problems.push(`${name}: the gallery does not draw this specimen`); continue; }
    if (!/^Production component/.test(spec.querySelector('.example-origin')?.textContent ?? '')) problems.push(`${name}: is drawn as a design fixture, not the production component`);
    const inputCounts: Record<string, number> = { 'Child approval': 1, 'Needs you': 1, 'Concurrent requests': 5 };
    if (name in inputCounts) {
      const requests = [...spec.querySelectorAll('.interaction-card:not(.needs-you-card)')].filter(shown);
      if (requests.length !== inputCounts[name] || requests.some(request =>
        !request.querySelector(':scope > .attention-trace') || !request.querySelector('.interaction-card-source') ||
        !request.querySelector('[data-pending-card]'))) {
        problems.push(`${name}: expected ${inputCounts[name]} separate pending cards with their own source and trace`);
      }
      if (spec.querySelectorAll('.needs-you-card').length !== (name === 'Needs you' ? 1 : 0)) {
        problems.push(`${name}: only plain text requests belong in the summary`);
      }
    }
    if (name === 'Onboarding follow-up') {
      if (spec.querySelector('.interaction-card-header .card-caption-status')) problems.push('Onboarding suggestions should have no status label');
      const title = spec.querySelector('.interaction-card-title')!.getBoundingClientRect();
      const footer = spec.querySelector('.interaction-card-footer')!.getBoundingClientRect();
      if (footer.top - title.bottom < 14) problems.push('Onboarding needs 14px below the heading before the footer');
    }
    if (card) {
      const box = [...spec.querySelectorAll('.interaction-card')].find(shown)?.getBoundingClientRect();
      if (!box) problems.push(`${name}: draws no card`);
      else if (box.width < 200 || box.height < 30) problems.push(`${name}: its card is ${Math.round(box.width)}px by ${Math.round(box.height)}px`);
    } else if (![...spec.children].some((child) => !child.matches('header, .example-origin, details.original, .rule') && shown(child))) problems.push(`${name}: draws nothing`);
  }
  const cards = [...document.querySelectorAll('.interaction-card')].filter(shown);
  for (const card of cards) {
    const name = `${card.closest('.spec')?.querySelector('h2')?.textContent ?? '?'} card`;
    const bounds = card.getBoundingClientRect();

    // A suggestion's lines start at the title's left edge: nothing stands in front of the title to indent them past.
    const title = [...card.querySelectorAll('.interaction-card-title')].find(shown);
    const start = title && title.getBoundingClientRect().left + parseFloat(getComputedStyle(title).paddingLeft);
    for (const el of start === undefined ? [] : card.querySelectorAll('.suggestion-reason, .suggestion-failed, .suggestion-detail, .suggestion-picks, .suggested-followup')) {
      const off = el.getBoundingClientRect().left - start!;
      if (shown(el) && Math.abs(off) > 1) problems.push(`${name}: .${el.classList[0]} starts ${Math.round(off)}px from where the title does`);
    }

    // Text broken a letter or two to a line: its box has no width.
    const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = (node.textContent ?? '').trim();
      const parent = node.parentElement;
      if (text.length < 6 || !parent || !shown(parent) || /pre/.test(getComputedStyle(parent).whiteSpace)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const lines = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
      if (lines >= 3 && text.replace(/\s/g, '').length / lines < 3) problems.push(`${name}: “${text.slice(0, 50)}” is broken over ${lines} lines of a letter or two`);
    }

    // Nothing to click or read may be drawn outside its card, or squeezed to nothing.
    for (const el of card.querySelectorAll('button, input, select, textarea, label, a[href]')) {
      if (!drawn(el)) continue;
      const box = el.getBoundingClientRect();
      const what = `${el.tagName.toLowerCase()} “${words(el) || el.getAttribute('aria-label') || el.getAttribute('type') || ''}”`;
      if (box.width < 4 || box.height < 4) { problems.push(`${name}: ${what} is squeezed to ${Math.round(box.width)}px by ${Math.round(box.height)}px`); continue; }
      if (clipped(el, card)) continue;
      if (box.left < bounds.left - 1 || box.right > bounds.right + 1) problems.push(`${name}: ${what} is drawn outside the card (${Math.round(box.left - bounds.left)}px to ${Math.round(box.right - bounds.right)}px past its edges)`);
      if (box.top < bounds.top - 1 || box.bottom > bounds.bottom + 1) problems.push(`${name}: ${what} is drawn above or below the card`);
    }

    // A footer's actions read across, and go to a new line only when the next one does not fit on the line before it.
    // A row that breaks with room to spare has collapsed or been turned into a column.
    for (const row of card.querySelectorAll('.interaction-card-actions')) {
      const items = [...row.children].filter(shown).map((item) => ({ box: item.getBoundingClientRect(), words: words(item) }));
      const style = getComputedStyle(row);
      const gap = parseFloat(style.columnGap) || 0;
      const room = row.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      let line: typeof items = [];
      for (const item of items) {
        const sameLine = line.length === 0 || item.box.top < line[0]!.box.bottom - 1 && item.box.bottom > line[0]!.box.top + 1;
        if (sameLine) { line.push(item); continue; }
        const used = line.reduce((sum, at) => sum + at.box.width, 0) + gap * line.length;
        if (used + item.box.width <= room + 1) problems.push(`${name}: “${item.words}” is on a new line though the line above (${Math.round(used)}px of ${Math.round(room)}px) had room for its ${Math.round(item.box.width)}px`);
        line = [item];
      }
      if (items.length && room < Math.max(...items.map((item) => item.box.width)) - 1) problems.push(`${name}: its action row is ${Math.round(room)}px wide, narrower than “${items[0]!.words}”`);
    }
  }
  return [...new Set(problems)];
}

let pages: Awaited<ReturnType<typeof servePages>> | undefined;
let origin = '';

before(async () => {
  if (skip) return;
  if ('missing' in found) throw new Error(found.missing);
  pages = await servePages();
  origin = pages.origin;
});

after(async () => {
  await browser?.close();
  await pages?.close();
});

// Include folded and minimized content. Opening it must never reveal a second shell.
async function checkNesting(tab: any) {
  const nested = await tab.locator('.interaction-card .interaction-card').evaluateAll((cards: Element[]) =>
    cards.map(card => card.closest('.spec')?.id ?? card.className));
  assert.deepEqual(nested, [], 'cards must never contain other cards');
}

test('an earlier question stays gone and the bottom stays steady through Thinking', { skip }, async () => {
  const tab = await browser!.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await tab.goto(`${origin}/design/card-style-guide/?next-step-test`);
    const last = tab.getByText('The work is underway.', { exact: true });
    await last.waitFor();
    const settle = () => tab.evaluate(() => new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
    await settle();
    const top = (await last.boundingBox()).y;
    for (const working of [true, false, true, false]) {
      await tab.getByRole('button', { name: 'Toggle thinking' }).click();
      await settle();
      assert.equal(await tab.locator('.turn-working').count(), Number(working));
      assert.equal(await tab.getByText('Waiting on you').count(), 0);
      const gap = await tab.locator('.conversation-body').evaluate((el: HTMLElement) => el.scrollHeight - el.clientHeight - el.scrollTop);
      assert.ok(Math.abs(gap) <= 1, `bottom gap ${gap}`);
      const shift = (await last.boundingBox()).y - top;
      assert.ok(Math.abs(shift) <= 1, `last message moved ${shift}px`);
    }
  } finally {
    await tab.close();
  }
});

for (const remote of [false, true]) test(`a role proposal checks the ${remote ? 'remote' : 'local'} holder’s models on Apply roles`, { skip }, async () => {
  const tab = await browser!.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await tab.goto(`${origin}/design/card-style-guide/?view=Conversation${remote ? '&remote-guide' : ''}`);
    const card = tab.locator('#role-recommendations');
    const apply = card.getByRole('button', { name: 'Apply roles' });
    await apply.waitFor({ timeout: 5000 });
    await apply.click();
    await card.getByRole('button', { name: 'Roles applied' }).waitFor({ timeout: 5000 });
  } finally {
    await tab.close();
  }
});

test('the amber trace never makes the box around its card scroll, wherever it is on the outline', { skip }, async () => {
  const tab = await browser!.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await tab.goto(`${origin}/design/card-style-guide/?view=Composer`);
    await tab.locator('.interaction-card > .attention-trace').first().waitFor({ timeout: 5000 });
    const overflow = await tab.evaluate(() => {
      const trace = document.querySelector('.interaction-card > .attention-trace')!;
      const card = trace.parentElement!;
      // A scrolling box that fits the card exactly, as a message box's dock does.
      const box = document.createElement('div');
      box.style.cssText = 'overflow: auto; width: 600px; padding: 1px';
      card.before(box);
      box.append(card);
      const glows = document.getAnimations().filter((a) => (a.effect as KeyframeEffect).target === trace);
      const steps = 60;
      let wide = 0;
      let tall = 0;
      for (let i = 0; i < steps; i++) {
        for (const glow of glows) { glow.pause(); glow.currentTime = 7200 * (i / steps); }
        wide = Math.max(wide, box.scrollWidth - box.clientWidth);
        tall = Math.max(tall, box.scrollHeight - box.clientHeight);
      }
      return { glows: glows.length, wide, tall };
    });
    assert.deepEqual(overflow, { glows: 2, wide: 0, tall: 0 });
  } finally {
    await tab.close();
  }
});

test('onboarding opens at the bottom even after reading earlier turns', { skip }, async () => {
  const tab = await browser!.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await tab.goto(`${origin}/design/card-style-guide/?next-step-test`);
    const body = tab.locator('.conversation-body');
    await tab.getByText('The work is underway.', { exact: true }).waitFor();
    for (let visit = 0; visit < 2; visit++) {
      await body.evaluate((el: HTMLElement) => { el.scrollTop = 0; });
      await tab.waitForFunction(() => document.querySelector('.conversation-body')!.scrollTop === 0);
      await tab.getByRole('button', { name: 'Reopen as onboarding' }).click();
      await tab.waitForFunction(() => {
        const el = document.querySelector('.conversation-body')!;
        return el.scrollTop > 0 && Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) <= 1;
      }, null, { timeout: 5000 });
    }
  } finally {
    await tab.close();
  }
});

for (const remote of [false, true]) {
  test(`a slow ${remote ? 'remote' : 'local'} reply stays in view through activity and a delayed echo`, { skip }, async () => {
    const tab = await browser!.newPage({ viewport: { width: 1280, height: 900 } });
    try {
      await tab.goto(`${origin}/design/card-style-guide/?next-step-test${remote ? '&remote&theme=dark' : ''}`);
      const input = tab.getByRole('textbox', { name: 'Message the agent' });
      await input.fill('Run this check');
      await input.press('Enter');
      const pending = tab.locator('.sent-there');
      await pending.waitFor({ timeout: 5000 });
      assert.match(await pending.innerText(), remote ? /Connecting to Studio/ : /Sending/);
      const check = async () => {
        await tab.evaluate(() => new Promise<void>(resolve =>
          requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
        assert.equal((await input.innerText()).trim(), '');
        const bubble = tab.locator('.user-text').filter({ hasText: 'Run this check' });
        assert.equal(await bubble.count(), 1);
        const body = tab.locator('.conversation-body');
        const box = await body.boundingBox();
        const message = await bubble.boundingBox();
        assert.ok(message.y >= box.y && bottom(message) <= bottom(box));
        const gap = await body.evaluate((el: HTMLElement) => el.scrollHeight - el.clientHeight - el.scrollTop);
        assert.ok(Math.abs(gap) <= 1, `bottom gap ${gap}`);
      };
      await check();
      for (const name of ['Receive update', 'Accept send', 'Receive message']) {
        await tab.getByRole('button', { name }).click();
        await check();
        assert.equal(await pending.count(), Number(name !== 'Receive message'));
      }
    } finally {
      await tab.close();
    }
  });
}

for (const view of ['Overview', 'Page sections', 'Sidebar', 'Exceptions']) {
  test(`${view} has no nested cards`, { skip }, async () => {
    const tab = await browser!.newPage({ viewport: { width: 1280, height: 900 } });
    try {
      await tab.goto(`${origin}/design/card-style-guide/?${new URLSearchParams({ view })}`);
      await tab.locator('nav [aria-current]').filter({ hasText: view }).waitFor();
      await tab.evaluate(() => document.fonts.ready);
      await checkNesting(tab);
    } finally {
      await tab.close();
    }
  });
}

for (const theme of ['light', 'dark']) test(`the run's status card shows its standing, stage, pulse and one action (${theme})`, { skip }, async () => {
  const tab = await browser!.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await tab.goto(`${origin}/design/card-style-guide/?view=Page+sections&theme=${theme}`);
    const card = tab.locator('#current-stage .run-status');
    await card.waitFor({ timeout: 5000 });
    assert.equal(await card.getByRole('status').innerText(), 'Running · check');
    assert.ok(await card.getByRole('img', { name: 'Running' }).locator('.working-pulse').isVisible());
    assert.equal(await card.getByRole('button').count(), 1);
    assert.ok(await card.getByRole('button', { name: 'View stage' }).isVisible());
  } finally {
    await tab.close();
  }
});

for (const theme of ['light', 'dark']) test(`the sidebar rail renders Factories both pinned and in More (${theme})`, { skip }, async () => {
  const tab = await browser!.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    const errors: string[] = [];
    tab.on('pageerror', (error: Error) => errors.push(error.message));
    await tab.goto(`${origin}/design/card-style-guide/?view=Sidebar&theme=${theme}`);
    const rail = tab.locator('.production-sidebar .sidebar-rail-bar');
    await rail.waitFor();
    const factories = rail.getByRole('button', { name: 'Factories' });
    assert.equal(await factories.count(), 0);
    await tab.evaluate(() => {
      (window as any).gallery.pushFixture({ type: 'agents', view: { factories: true, roles: [], agents: [], scopes: [] } });
    });
    await factories.waitFor({ timeout: 5000 }).catch((error: Error) => { throw errors.length ? new Error(errors.join('\n')) : error; });
    await tab.evaluate(() => {
      const { appStore, setApp } = (window as any).gallery;
      const { tabs } = appStore.get();
      setApp({ tabs: { ...tabs, sidebar: { ...tabs.sidebar, menuHidden: { factories: true } } } });
    });
    await factories.waitFor({ state: 'detached' });
    await rail.getByRole('button', { name: 'More' }).click();
    const link = tab.getByRole('group', { name: 'More destinations' }).getByRole('button', { name: 'Factories' });
    assert.equal(await link.innerText(), 'Factories');
    assert.deepEqual(errors, []);
  } finally {
    await tab.close();
  }
});

for (const theme of ['light', 'dark']) test(`Followups shares a draggable split with Scope of Work and fills the column alone (${theme})`, { skip }, async () => {
  const tab = await browser!.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await tab.goto(`${origin}/design/scope-of-work/pane-built.html?followups&theme=${theme}`);
    const column = tab.locator('.fu-pinned');
    const divider = column.locator('.fu-split-bar');
    const height = async () => (await column.locator('.scope-col').boundingBox()).height;
    await divider.waitFor();
    const box = await column.boundingBox();
    const half = Math.round(box.height / 2);
    assert.equal(await height(), half);
    const bar = await divider.boundingBox();
    await tab.mouse.move(bar.x + 60, bar.y + 2);
    await tab.mouse.down();
    await tab.mouse.move(bar.x + 60, bar.y - 78, { steps: 4 });
    await tab.mouse.up();
    assert.equal(await height(), half + 80);
    await divider.press('ArrowDown');
    assert.equal(await height(), half + 56);
    await divider.dblclick();
    assert.equal(await height(), half);
    await column.getByRole('button', { name: 'Close Scope of Work' }).click();
    assert.equal(await divider.count(), 0);
    const footer = await column.locator('.fu-origin').boundingBox();
    assert.equal(footer.y + footer.height, box.y + box.height);

    // Closing Scope of Work leaves the split in place if workflows are still open.
    await tab.goto(`${origin}/design/scope-of-work/pane-built.html?followups&workflows&theme=${theme}`);
    await divider.waitFor();
    const workflows = column.locator('.pr-wfs');
    assert.equal(await height() + (await workflows.boundingBox()).height, half);
    await column.getByRole('button', { name: 'Close Scope of Work' }).click();
    assert.equal((await workflows.boundingBox()).height, half);
  } finally {
    await tab.close();
  }
});

for (const theme of ['light', 'dark']) test(`an item is added to the sidebar's followup without the editor (${theme})`, { skip }, async () => {
  const tab = await browser!.newPage({ viewport: { width: 1280, height: 640 } });
  try {
    await tab.goto(`${origin}/design/scope-of-work/pane-built.html?followups&theme=${theme}`);
    const column = tab.locator('.fu-pinned');
    const input = column.getByRole('textbox', { name: 'Add an item' });
    const items = column.locator('.fu-item-text');
    const top = async () => (await input.boundingBox()).y;
    await input.waitFor();
    const resting = await top();
    // Enter adds each at the end, and the line is ready for the next, in place while the list grows past its space.
    for (let i = 1; i <= 12; i++) {
      await input.pressSequentially(`Added ${i}`);
      await tab.keyboard.press('Enter');
      await column.getByText(`Added ${i}`, { exact: true }).waitFor();
      assert.equal(await input.inputValue(), '');
    }
    assert.equal(await items.last().innerText(), 'Added 12');
    assert.equal(await column.locator('.fu-count').first().innerText(), '0 of 15 complete');
    assert.equal(await top(), resting);
    const last = await items.last().boundingBox();
    assert.ok(last.y + last.height <= resting, 'the new item is scrolled into view');
    // The + stands under the checkboxes and the words under the items' words.
    assert.ok(Math.abs((await input.boundingBox()).x - last.x) <= 1);
    // Empty adds nothing. Refused words come back, and stay after a reload.
    await input.fill('   ');
    await input.press('Enter');
    assert.equal(await items.count(), 15);
    await input.fill('Refuse this');
    await column.getByRole('button', { name: 'Add', exact: true }).click();
    await tab.getByText('Restore this followup before editing it.').waitFor();
    assert.equal(await input.inputValue(), 'Refuse this');
    await tab.reload();
    await input.waitFor();
    assert.equal(await input.inputValue(), 'Refuse this');
  } finally {
    await tab.close();
  }
});

for (const view of VIEWS) {
  for (const theme of ['light', 'dark']) {
    for (const width of WIDTHS) {
      test(`${view} cards keep their buttons and text inside the card (${theme}, ${width}px)`, { skip, timeout: 120_000 }, async () => {
        const tab = await browser!.newPage({ viewport: { width, height: 900 } });
        try {
          const errors: Error[] = [];
          tab.on('pageerror', (error: Error) => errors.push(error));
          await tab.goto(`${origin}/design/card-style-guide/?${new URLSearchParams({ view, theme })}`, { timeout: 90_000 });
          await tab.locator('.spec .interaction-card').first().waitFor({ timeout: 90_000 });
          await tab.evaluate(() => document.fonts.ready);
          for (const id of ['next-step', 'suggestion']) {
            assert.equal(await tab.locator(`#${id} .card-cancel`).innerText(), 'Dismiss');
          }
          const options = await tab.locator('#suggestion .suggestion-buttons > .suggestion-options').boundingBox();
          const tag = await tab.locator('#suggestion .suggestion-buttons .primary-button').boundingBox();
          if (width >= 760) {
            assert.ok(Math.abs(options.y - tag.y) <= 1);
            assert.ok(Math.abs(tag.x - right(options) - 8) <= 1);
          }
          await checkNesting(tab);
          assert.deepEqual(await tab.evaluate(cardProblems, await expectedIn(view)), []);
          assert.deepEqual(errors.map((e) => e.message), []);
        } finally {
          await tab.close();
        }
      });
    }
  }
}

type Box = { x: number; y: number; width: number; height: number };
const right = (b: Box) => b.x + b.width;
const bottom = (b: Box) => b.y + b.height;
const middle = (b: Box) => b.y + b.height / 2;

/** The review question's parts, each required to be there with a size: a missing or flattened one fails here. Its choices are
 *  a box in the body; the footer is one row, Cancel review at the left and Don't ask again and Start review at the right
 *  (design/card-cancel/). */
async function reviewParts(card: any, autopilot: boolean) {
  const footer = card.locator('.interaction-card-footer');
  const box = async (locator: any, what: string): Promise<Box> => {
    assert.equal(await locator.count(), 1, `${what} is drawn once`);
    const found = await locator.boundingBox();
    assert.ok(found && found.width >= 10 && found.height >= 10, `${what} has a size`);
    return found;
  };
  const choices = card.locator('.suggestion-options-body');
  const labels = ['Ask me before fixing findings', ...(autopilot ? ['Then hand it to Autopilot', 'Merge it when it is green', 'Watch the main pipeline after merging'] : [])];
  const options: Box[] = [];
  for (const label of labels) {
    options.push(await box(choices.getByText(label, { exact: true }), `“${label}”`));
    await box(choices.getByRole('checkbox', { name: label, exact: true }), `the checkbox of “${label}”`);
  }
  assert.equal(await footer.getByRole('button', { name: 'Not now', exact: true }).count(), 0, 'Not now is Cancel review now');
  return {
    footer: await box(footer, 'the footer'),
    choices: await box(choices, 'the box of choices'),
    start: await box(footer.getByRole('button', { name: 'Start review', exact: true }), 'Start review'),
    caret: await box(footer.locator('.suggestion-caret'), 'Start review’s menu'),
    cancel: await box(footer.locator('.card-cancel'), 'Cancel review'),
    never: await box(footer.getByRole('button', { name: "Don't ask again", exact: true }), 'Don’t ask again'),
    options,
  };
}

/** What holds at every width: the choices above the footer, then one row with Cancel at the left and the affirmative last. */
function oneRow(at: Awaited<ReturnType<typeof reviewParts>>) {
  assert.ok(bottom(at.choices) <= at.footer.y + 1, 'the choices sit above the footer');
  for (const option of at.options) assert.ok(option.x >= at.choices.x && right(option) <= right(at.choices) && option.y >= at.choices.y && bottom(option) <= bottom(at.choices), 'each option is inside the box');
  for (let i = 1; i < at.options.length; i++) assert.ok(at.options[i]!.y >= bottom(at.options[i - 1]!) - 1, 'the options read down, one to a line');
  assert.ok(at.cancel.x < at.never.x && right(at.never) <= at.caret.x && at.caret.x < at.start.x, 'Cancel review, Don’t ask again, then Start review: the affirmative action last');
  assert.ok(Math.abs(bottom(at.cancel) - bottom(at.start)) < 4 && Math.abs(middle(at.never) - middle(at.start)) < 2, 'Cancel, Don’t ask again and Start review share one row');
  assert.ok(at.cancel.x - at.footer.x < 24, 'Cancel review is at the footer’s left');
  assert.ok(right(at.footer) - right(at.start) < 24, 'Start review ends at the footer’s right');
}

for (const view of VIEWS) {
  for (const name of REVIEW_SPECIMENS) {
    const autopilot = name !== 'Review suggestion';
    const id = name.toLowerCase().replaceAll(' ', '-');
    const open = async (width: number) => {
      const tab = await browser!.newPage({ viewport: { width, height: 900 } });
      await tab.goto(`${origin}/design/card-style-guide/?${new URLSearchParams({ view, theme: 'dark' })}`, { timeout: 90_000 });
      const card = tab.locator(`#${id} .interaction-card`);
      await card.waitFor({ timeout: 90_000 });
      return { tab, card };
    };

    test(`${name} in ${view}, at the message box's width: the choices above one row of actions`, { skip, timeout: 120_000 }, async () => {
      const { tab, card } = await open(1280);
      try {
        // The gallery's column is narrower than the app's message box; the card is given the width it has there.
        await card.evaluate((el: HTMLElement) => {
          for (const box of [el.closest<HTMLElement>('.spec')!, el]) box.style.cssText = 'width: 800px; max-width: none';
        });
        const at = await reviewParts(card, autopilot);
        for (const option of at.options) assert.ok(option.height < 24, `an option is ${option.height}px tall: one line`);
        oneRow(at);
        assert.ok((await card.boundingBox()).height < (autopilot ? 340 : 260), 'the card is as tall as its content');
        assert.deepEqual(await tab.evaluate(cardProblems, []), []);
      } finally {
        await tab.close();
      }
    });

    test(`${name} in ${view}, narrow: still one row of actions under the choices`, { skip, timeout: 120_000 }, async () => {
      const { tab, card } = await open(420);
      try {
        await card.evaluate((el: HTMLElement) => {
          for (const box of [el.closest<HTMLElement>('.spec')!, el]) box.style.cssText = 'width: 380px; max-width: none; min-width: 0';
        });
        const at = await reviewParts(card, autopilot);
        for (const option of at.options) {
          // Its width is the font's to say (a short label is under 120px in Linux's fallback font): what it may not be is a column of letters.
          assert.ok(option.width >= 60 && option.height <= 40, `an option is ${option.width}px by ${option.height}px: words on a line or two, not letters`);
        }
        oneRow(at);
        assert.deepEqual(await tab.evaluate(cardProblems, []), []);
      } finally {
        await tab.close();
      }
    });
  }
}

test('a long screen title in a design review keeps to one line, whole in a tooltip, docked and over the full-screen dialog', { skip }, async () => {
  const tab = await browser!.newPage({ viewport: { width: 1280, height: 1000 } });
  try {
    await tab.goto(`${origin}/design/card-style-guide/?view=Composer`);
    const long = 'Job details with the full run history and its pre-flight checks';
    const card = tab.locator('.design-review', { hasText: '14 screens' }).last();
    const hover = async (list: any) => {
      const rows = list.locator('.dr-screen');
      const heights = await rows.evaluateAll((all: HTMLElement[]) => all.map((row) => row.offsetHeight));
      assert.equal(new Set(heights).size, 1, `every row is one line high: ${heights}`);
      // Scrolled into view first: a scroll puts a tooltip away.
      const row = rows.filter({ hasText: long });
      await row.scrollIntoViewIfNeeded();
      await tab.mouse.move(1, 1);
      await tab.waitForTimeout(200);
      await row.hover();
      const tip = tab.locator('[role="tooltip"]');
      await tip.waitFor({ timeout: 5000 });
      assert.equal(await tip.textContent(), long);
      // Drawn on top: in the open dialog when there is one, which covers the page.
      return tip.evaluate((el: HTMLElement) => !!el.closest('dialog[open]'));
    };
    assert.equal(await hover(card.locator('.dr-screen-list')), false);
    await card.locator('button.dr-shot').click();
    assert.equal(await hover(tab.locator('dialog[open] .dr-screen-list')), true);
  } finally {
    await tab.close();
  }
});

for (const theme of ['light', 'dark']) test(`long cards above the message box share one scroll, each keeping its header and footer in view (${theme})`, { skip }, async () => {
  const tab = await browser!.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await tab.goto(`${origin}/design/card-style-guide/?view=Composer&theme=${theme}`);
    const above = tab.locator('#long-cards-together .composer-above[data-scrolls]');
    await above.waitFor({ timeout: 5000 });
    // The box can be grabbed and wheeled anywhere: it takes the pointer, and nothing the cards hold scrolls up and down.
    // (Only the list of screens beside a design's picture does, and at its end the wheel goes on to the box.)
    const found = await above.evaluate((box: HTMLElement) => ({
      pointer: getComputedStyle(box).pointerEvents,
      nested: [...box.querySelectorAll<HTMLElement>('*')].filter((el) => !el.closest('[inert]') && !(el.matches('.dr-screen-rows') && getComputedStyle(el).overscrollBehaviorY === 'auto') && /auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1).map((el) => el.className),
      cards: box.querySelectorAll('.interaction-card').length,
    }));
    assert.deepEqual(found, { pointer: 'auto', nested: [], cards: 5 });
    // With each card's middle scrolled to, its stoplights and title are at the box's top and its actions at the foot.
    const kept = await above.evaluate((box: HTMLElement) => [...box.querySelectorAll<HTMLElement>('.interaction-card')].flatMap((card) => {
      const view = () => box.getBoundingClientRect();
      const name = card.querySelector('.interaction-card-title')!.textContent;
      if (card.offsetHeight <= box.clientHeight + 40) return [];
      box.scrollTop += card.getBoundingClientRect().top - view().top + 20;
      const at = (part: string) => card.querySelector(part)!.getBoundingClientRect();
      return [{ name, header: Math.round(at('.card-stoplights').top - view().top) < 12 && at('.card-stoplights').top >= view().top, title: card.querySelector<HTMLElement>('.interaction-card-content')!.dataset.dockHeader === 'band' || at('.interaction-card-title').bottom < view().bottom && at('.interaction-card-title').top >= view().top, footer: Math.abs(at('.interaction-card-footer').bottom - view().bottom) <= 1 }];
    }));
    assert.ok(kept.length >= 2, 'the long command and the design review are taller than the box');
    for (const { name, ...parts } of kept) assert.deepEqual(parts, { header: true, title: true, footer: true }, name);
    // Wherever the box is scrolled to, no card's actions are drawn over its title: Allow once is never seen without its command.
    const over = await above.evaluate((box: HTMLElement) => {
      const names = new Set<string>();
      for (box.scrollTop = 0; ;) {
        for (const card of box.querySelectorAll<HTMLElement>('.interaction-card')) {
          const footer = card.querySelector('.interaction-card-footer')!.getBoundingClientRect();
          const title = card.querySelector('.interaction-card-title')!;
          if (footer.top < title.getBoundingClientRect().bottom) names.add(title.textContent!);
        }
        const before = box.scrollTop;
        box.scrollTop += 24;
        if (box.scrollTop === before) return [...names];
      }
    });
    assert.deepEqual(over, []);
  } finally {
    await tab.close();
  }
});

for (const width of [1280, 420]) test(`a pull request workflow's title keeps to one line, whole in its tooltip (${width}px)`, { skip }, async () => {
  const tab = await browser!.newPage({ viewport: { width, height: 900 } });
  try {
    await tab.goto(`${origin}/design/card-style-guide/?view=Composer`);
    const title = tab.locator('#long-cards-together .pr-wfd-card .interaction-card-title .pr-wfd-title').first();
    await title.waitFor({ timeout: 5000 });
    const { height, cut, number } = await title.evaluate((el: HTMLElement) => {
      const [text, small] = el.children as unknown as HTMLElement[];
      return { height: el.offsetHeight, cut: text!.scrollWidth > text!.clientWidth, number: small!.getBoundingClientRect().right <= el.getBoundingClientRect().right + 1 };
    });
    assert.ok(height < 30, `the title is ${height}px tall: one line`);
    assert.ok(cut && number, 'the title is cut short and its number still shows');
    // Scrolled into view first: a scroll puts a tooltip away.
    await title.scrollIntoViewIfNeeded();
    await tab.mouse.move(1, 1);
    await tab.waitForTimeout(200);
    await title.hover();
    const tip = tab.locator('[role="tooltip"]');
    await tip.waitFor({ timeout: 5000 });
    assert.match(await tip.textContent(), /^Keep the release checklist.* before it is published #418$/);
  } finally {
    await tab.close();
  }
});

for (const theme of ['light', 'dark']) test(`the request dropdown of a session that brought many in stays short: open first, the finished ones on asking (${theme})`, { skip }, async () => {
  const tab = await browser!.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await tab.goto(`${origin}/design/nested-prs/built.html?theme=${theme}`);
    await tab.getByRole('button', { name: /^27 MRs/ }).click();
    const popover = tab.getByRole('dialog');
    const cards = popover.locator('.pr-group-card');
    assert.equal(await cards.count(), 3);
    await popover.getByRole('button', { name: 'Show 24 merged or closed' }).click();
    assert.equal(await cards.count(), 27);
    assert.ok((await popover.boundingBox()).height <= 420, 'it is no taller with all of them');
    const list = popover.locator(':scope > .pr-group-list');
    assert.ok(await list.evaluate((el: HTMLElement) => el.scrollHeight > el.clientHeight), 'the list scrolls');
    assert.ok(await popover.evaluate((el: HTMLElement) => el.scrollHeight <= el.clientHeight + 1), 'and nothing else does');
    const hide = popover.getByRole('button', { name: 'Hide 24 merged or closed' });
    assert.ok(await hide.isVisible());
    // Remembered.
    await tab.reload();
    await tab.getByRole('button', { name: /^27 MRs/ }).click();
    assert.equal(await cards.count(), 27);
    await hide.click();
    assert.equal(await cards.count(), 3);
    // With nothing open they are the list.
    await tab.goto(`${origin}/design/nested-prs/built.html?open=0&done=2&theme=${theme}`);
    await tab.getByRole('button', { name: /^2 MRs/ }).click();
    assert.equal(await cards.count(), 2);
    assert.equal(await popover.getByRole('button', { name: /merged or closed$/ }).count(), 0);
  } finally {
    await tab.close();
  }
});
