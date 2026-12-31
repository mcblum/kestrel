// Questions in saved followups (docs/designs/followup-decisions.md) driven in a browser over the listings harness: one answer
// at a time, by keyboard too, saved at once; the sidebar beside the lists; what an unanswered question does to a run's plan.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browser, skip, url } from './listings-harness.ts';

interface Page { tab: any; asked: string[]; block(key: string): any }

async function withLists(query: string, run: (page: Page) => Promise<void>, { width = 1480, theme = 'light' } = {}): Promise<void> {
  const tab = await browser!.newPage({ viewport: { width, height: 1000 }, colorScheme: theme });
  tab.setDefaultTimeout(8_000);
  const errors: string[] = [];
  const asked: string[] = [];
  tab.on('pageerror', (error: Error) => errors.push(error.message));
  tab.on('console', (m: any) => m.text().startsWith('fixture ') && asked.push(m.text().slice(8)));
  try {
    await tab.goto(`${url}?page=decisions${query}`);
    await tab.locator(query.includes('show=plan') ? '.plan-track' : '.fu-wall-card').first().waitFor();
    await run({ tab, asked, block: (key) => tab.locator(`.fu-wall-card [data-decision="${key}"]`) });
    assert.deepEqual(errors, []);
  } finally {
    await tab.close();
  }
}

const focused = (tab: any): Promise<string> => tab.evaluate(() => (document.activeElement as HTMLElement).getAttribute('aria-label') ?? (document.activeElement as HTMLInputElement).type ?? document.activeElement!.tagName);
const saved = (asked: readonly string[]) => asked.filter((a) => a.includes('"choose"')).map((a) => JSON.parse(a.slice(a.indexOf('|') + 1)).choose.option);
const until = async (tab: any, holds: () => Promise<boolean>, what: string) => {
  for (let n = 0; n < 60; n++) {
    if (await holds()) return;
    await tab.waitForTimeout(50);
  }
  assert.fail(what);
};

test('an option is saved as it is chosen, only one holds, and Clear choice leaves the question open', { skip }, () => withLists('', async ({ tab, asked, block }) => {
  const card = tab.locator('.fu-wall-card').first();
  await card.getByText('2 decisions left').waitFor();
  await card.getByText('You’ll confirm a plan for 1 item. Unanswered decisions stay open.').waitFor();
  await block('memory').getByRole('radio', { name: /Increase RAM/ }).focus();
  await tab.keyboard.press('Space');
  await tab.keyboard.press('ArrowDown');
  await card.getByText('1 decision left').waitFor();
  await card.getByText('You’ll confirm a plan for 2 items. Unanswered decisions stay open.').waitFor();
  assert.deepEqual(await block('memory').getByRole('radio').evaluateAll((all: HTMLInputElement[]) => all.map((r) => r.checked)), [false, true]);
  await until(tab, async () => saved(asked).length === 2, 'both answers are sent');
  assert.deepEqual(saved(asked), ['expand', 'reduce']);
  await block('disk').getByText('Expand the disk by 100 GiB').click();
  await card.getByText('Choices saved').waitFor();
  assert.equal(await card.getByText('1 of 4 complete').count(), 1, 'a choice completes nothing');
  await block('memory').getByRole('button', { name: /Clear choice/ }).click();
  await card.getByText('1 decision left').waitFor();
  assert.equal(await focused(tab), 'radio');
  assert.equal(await block('memory').locator('input:checked').count(), 0);
  assert.equal(await tab.locator('.fu-pinned').count(), 0, 'choosing does not open the card’s own column');
}));

test('a refused answer goes back to what was saved and says why', { skip }, () => withLists('&refuse', async ({ tab, block }) => {
  await block('memory').getByText('Limit worker 03 to two jobs').click();
  await tab.getByText('This question changed. Choose again.').first().waitFor();
  assert.equal(await block('memory').locator('input:checked').count(), 0);
  await tab.locator('.fu-wall-card').first().getByText('2 decisions left').waitFor();
}));

test('Discuss in sidebar opens the question’s sidebar beside the lists, and changes and starts nothing', { skip }, () => withLists('', async ({ tab, asked, block }) => {
  await block('disk').getByRole('button', { name: /^Discuss in sidebar/ }).focus();
  await tab.keyboard.press('Enter');
  const pane = tab.locator('.aside-pane');
  await pane.getByText('Ask any questions you have about replicas').first().waitFor();
  await until(tab, () => tab.evaluate(() => !!document.activeElement?.closest('.aside-pane')), 'the focus is in its message box');
  assert.equal(await tab.getByText('Use in the conversation').count(), 0);
  assert.equal(await block('disk').getByRole('button', { name: /^Open its sidebar/ }).isDisabled(), true);
  // The other question's takes its place; then closing gives the focus back to the link it came from.
  await block('memory').getByRole('button', { name: /^Discuss in sidebar/ }).click();
  await pane.getByText('Ask any questions you have about memory pressure').first().waitFor();
  await tab.locator('.pane-columns').getByRole('button', { name: /^Close/ }).first().click();
  await pane.waitFor({ state: 'detached' });
  await until(tab, async () => (await focused(tab)).includes('How should we ease memory pressure?'), 'the focus is back on its link');
  assert.deepEqual(asked.filter((a) => !a.startsWith('POST /api/followups/discuss')), []);
  // It is there again after a reload.
  await block('disk').getByRole('button', { name: /^Open its sidebar/ }).click();
  assert.equal(await tab.locator('.fu-wall-card input:checked').count(), 2, 'only the two finished steps are checked');
}));

test('the plan of a run leaves an unanswered question outside until it is answered and added', { skip }, () => withLists('&show=plan', async ({ tab, asked }) => {
  const boxes = () => tab.locator('.plan-box').count();
  assert.equal(await boxes(), 2);
  await tab.getByText('Needs a decision').first().waitFor();
  assert.equal(await tab.getByRole('button', { name: /^Add #3/ }).count(), 0, 'it cannot be added before it is answered');
  await tab.getByRole('button', { name: /^Choose an option for #3/ }).click();
  const column = tab.locator('.fu-pinned');
  await column.locator('[data-decision="disk"]').waitFor();
  await until(tab, async () => (await focused(tab)) === 'radio', 'the focus is on the question');
  await column.locator('[data-decision="disk"]').getByText('Move replicas to worker 02').click();
  await column.getByText('Use Add to run on the plan to include a new choice.').waitFor();
  assert.equal(await boxes(), 2, 'an answer alone changes no plan');
  await tab.getByRole('button', { name: /^Add #3/ }).click();
  await until(tab, async () => (await boxes()) === 3, 'it is in the plan');
  assert.equal(await tab.locator('.plan-box').getByText('Move replicas to worker 02').count() > 0, true);
  await column.getByRole('button', { name: /^Remove “Move replicas to worker 02” from the plan/ }).click();
  await until(tab, async () => (await boxes()) === 2, 'and out of it again');
  assert.equal(await column.locator('[data-decision="disk"] input:checked').count(), 1, 'its answer is kept');
  assert.equal(asked.some((a) => /"do":"(go|start)/.test(a)), false);
}));

test('a new private sidebar is waited for, never replaced by the shared one of the same question', { skip }, () => withLists('&show=private', async ({ tab, block }) => {
  await tab.evaluate(() => {
    const seen = ((window as any).seen = [] as string[]);
    new MutationObserver(() => seen.push(document.querySelector('.aside-pane')?.textContent ?? '')).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  await block('disk').getByRole('button', { name: /^Open its sidebar/ }).click();
  const pane = tab.locator('.aside-pane');
  await pane.getByText('Ask any questions you have about replicas').first().waitFor();
  assert.equal(await tab.evaluate(() => (window as any).seen.some((s: string) => s.includes('the shared one'))), false);
  assert.equal(await pane.locator('select').count(), 0, 'nor offered as another of the same');
}));

for (const theme of ['light', 'dark']) test(`a question whose options cannot be read shows what it asks and offers nothing (${theme})`, { skip }, () => withLists('&show=unread', async ({ tab, block }) => {
  await block('memory').getByText('The options of this question cannot be read on this computer').waitFor();
  await block('memory').getByText('Worker 03 used 94% of its 16 GiB.').waitFor();
  assert.equal(await block('memory').locator('input, button').count(), 0);
  await tab.locator('.fu-wall-card').first().getByText('2 decisions left').waitFor();
  if (process.env.SHOTS) await tab.locator('.fu-wall-card').first().screenshot({ path: `${process.env.SHOTS}/unread-${theme}.png` });
}, { theme }));

for (const theme of ['light', 'dark']) test(`the lists and the pinned column hold their text at narrow widths (${theme})`, { skip }, async () => {
  await withLists('', async ({ tab }) => {
    assert.deepEqual(await tab.evaluate(() => [...document.querySelectorAll('.fu-wall-card')].filter((c) => c.scrollWidth > c.clientWidth + 1).length), 0);
  }, { width: 520, theme });
  await withLists('&show=plan&column=228', async ({ tab }) => {
    await tab.getByRole('button', { name: /^Choose an option for #3/ }).click();
    await tab.locator('.fu-pinned [data-decision="disk"]').waitFor();
    assert.deepEqual(await tab.evaluate(() => [...document.querySelectorAll('.fu-pinned [data-decision] *')].filter((e) => e.getBoundingClientRect().right > document.querySelector('.fu-pinned')!.getBoundingClientRect().right).length), 0);
  }, { theme });
});
