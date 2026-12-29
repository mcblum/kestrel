// The Factories pages gone through as a person does: a stopped run tried again, two proposals approved, an agent and a workflow
// added, and an input's schedule set from words. It runs on the listings harness's made-up factory
// (design/listings/factory-flow-fixture.ts), which answers what the pages ask of the server.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browser, skip, url } from './listings-harness.ts';

for (const theme of ['light', 'dark']) {
  test(`Factories approval, stopped-run controls and Change factory saves in ${theme} mode`, { skip }, async () => {
    const page: any = await browser!.newPage({ viewport: { width: 1450, height: 950 } });
    try {
      page.setDefaultTimeout(8_000);
      const errors: Error[] = [];
      page.on('pageerror', (error: Error) => errors.push(error));
      await page.goto(`${url}?page=factory-flow&theme=${theme}`);
      const open = (view: object) => page.evaluate((to: object) => (window as any).flow.open(to), view);
      const asked = (): Promise<{ method: string; path: string }[]> => page.evaluate(() => (window as any).flow.asked);
      const stopped = page.getByRole('row').filter({ hasText: 'Open pull request' }).filter({ hasText: 'Stopped' });
      await stopped.getByRole('button', { name: 'Retry stage' }).waitFor();
      // One action per row: Move run is the selection menu's Move to another workflow, for the one stopped run chosen.
      assert.equal(await stopped.getByRole('link', { name: 'Move run' }).count(), 0);
      await stopped.getByRole('checkbox').check();
      await page.getByRole('button', { name: 'More actions for selected runs' }).click();
      await page.getByRole('menuitem', { name: /Move to another workflow/ }).waitFor();
      await page.keyboard.press('Escape');
      await stopped.getByRole('checkbox').uncheck();
      await stopped.getByRole('link', { name: /National Machine Software/ }).click();
      // On the run's page Retry stage is the stopped stage's own action, in its split: the status card opens it.
      await page.getByRole('button', { name: 'View stage' }).click();
      await page.getByRole('button', { name: 'Retry stage' }).waitFor();
      await page.getByRole('link', { name: 'Move run' }).waitFor();
      await page.getByRole('button', { name: 'Retry stage' }).click();
      await page.getByText('The run has no stage to retry.', { exact: true }).waitFor();
      for (const [draft, label] of [['new-factory', 'Approve and create'], ['change', 'Approve and apply']] as const) {
        await open({ draft, review: true });
        await page.getByRole('button', { name: label }).click();
        await page.getByText('https://example.test/h/error/example-secret', { exact: true }).waitFor();
        await page.getByRole('link', { name: 'Open the factory' }).click();
        await page.getByRole('heading', { name: 'National Machine Software', exact: true }).waitFor();
        assert.equal(await page.getByText('https://example.test/h/error/example-secret', { exact: true }).count(), 0);
      }
      for (const [section, endpoint] of [['agents', 'agent-book'], ['workflows', 'workflows']] as const) {
        await open({ factory: 'nm', section: 'change', item: section });
        if (section === 'agents') {
          await page.locator('select').filter({ has: page.locator('option[value=__new]') }).selectOption('__new');
          await page.getByLabel('Agent name').fill('Browser regression agent');
        } else {
          await page.locator('select').filter({ has: page.locator('option[value=__new]') }).selectOption('__new');
          await page.getByLabel('Definition').fill(JSON.stringify({ name: 'Browser regression workflow', start: 'done', stages: { done: { does: { command: 'true' }, to: [{ stage: 'end' }] } } }));
        }
        await page.getByRole('button', { name: 'Save changes' }).click();
        await page.getByRole('heading', { name: 'National Machine Software', exact: true }).waitFor();
        assert.equal(await page.getByText('Unsaved changes', { exact: true }).count(), 0);
        assert.equal((await asked()).filter((r) => r.method === 'POST' && r.path === `/api/${endpoint}`).length, 1);
      }
      await open({ factory: 'nm', section: 'address' });
      await page.getByLabel('Name', { exact: true }).fill('Weekly check');
      await page.getByText('Describe it', { exact: true }).click();
      const description = page.getByLabel('When should it run?');
      await description.fill('Every Wednesday at 2pm');
      assert.deepEqual(await page.locator('.floor .page-head h1').evaluate((el: HTMLElement) => {
        const style = getComputedStyle(el);
        return [style.fontSize, style.lineHeight, style.fontWeight];
      }), ['19px', '26px', '600']);
      assert.equal(await page.getByLabel('Name', { exact: true }).evaluate((el: HTMLElement) => getComputedStyle(el).fontWeight), '400');
      // The draft survives leaving the page and coming back.
      await open({ factory: 'nm', section: 'context' });
      await open({ factory: 'nm', section: 'address' });
      assert.equal(await page.getByLabel('Name', { exact: true }).inputValue(), 'Weekly check');
      assert.equal(await description.inputValue(), 'Every Wednesday at 2pm');
      assert.equal(await page.getByRole('button', { name: 'Save changes' }).isDisabled(), true);
      await page.getByText('Set schedule from text', { exact: true }).click();
      await page.getByText('Next runs', { exact: true }).waitFor();
      await page.getByText('Set by hand', { exact: true }).click();
      assert.equal(await page.getByLabel('Interval unit').inputValue(), 'WEEKLY');
      assert.equal(await page.getByLabel('Wed', { exact: true }).isChecked(), true);
      await page.getByRole('button', { name: 'Discard', exact: true }).click();
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
}
