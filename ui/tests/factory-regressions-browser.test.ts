// Run against a Factories QA dev UI with its stopped Bug fix run and saved drafts.
// The browser intercepts approval and save requests so the fixtures and their repositories stay intact.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const url = process.env.KESTREL_FACTORIES_TEST_UI;
const executablePath = process.env.KESTREL_FACTORIES_TEST_CHROMIUM;
const require = createRequire(new URL('../../server/package.json', import.meta.url));

for (const theme of ['light', 'dark']) {
  test(`Factories approval, stopped-run controls and Change factory saves in ${theme} mode`, { skip: !url || !executablePath }, async () => {
    const { chromium } = require('playwright-core');
    const browser = await chromium.launch({ executablePath });
    try {
      const page = await browser.newPage({ viewport: { width: 1450, height: 950 } });
      page.setDefaultTimeout(8_000);
      const errors: Error[] = [];
      page.on('pageerror', (error: Error) => errors.push(error));
      await page.addInitScript((theme: string) => localStorage.setItem('kestrel.appearance', JSON.stringify({ theme })), theme);
      let factory = '';
      let drafts: { session: string; factory: string | null }[] = [];
      let pushApplied = (_session: string) => {};
      await page.routeWebSocket(/127\.0\.0\.1:\d+/, (socket: any) => {
        const server = socket.connectToServer();
        server.onMessage((raw: string | Buffer) => {
          if (typeof raw !== 'string') return socket.send(raw);
          const message = JSON.parse(raw);
          if (message.type !== 'factories') return socket.send(raw);
          const view = message.view;
          factory = view.factories.find((f: { name: string }) => f.name === 'Playground bug desk')?.id ?? factory;
          drafts = view.drafts.filter((draft: { draft?: unknown }) => draft.draft).map((draft: object) => ({ ...draft, state: 'ready', working: false }));
          pushApplied = (session) => socket.send(JSON.stringify({ ...message, view: { ...view, drafts: drafts.map((d) => d.session === session ? { ...d, state: 'applied', applied: factory } : d) } }));
          socket.send(JSON.stringify({ ...message, view: { ...view, drafts } }));
        });
      });
      await page.route(/\/api\/factory-drafts\/[^/]+\/approve$/, async (route: any) => {
        const session = new URL(route.request().url()).pathname.split('/').at(-2)!;
        pushApplied(session);
        await route.fulfill({ json: { factory, addresses: [{ name: 'Error tracker', address: 'https://example.test/h/error/example-secret' }], notes: [] } });
      });
      await page.goto(url);
      const open = (view: object) => page.evaluate(async (view: object) => {
        const path = '/src/route.ts';
        (await import(path)).openView(view);
      }, { kind: 'factories', ...view });
      await page.getByRole('button', { name: 'Factories', exact: true }).first().waitFor();
      await open({ page: 'all' });
      const stopped = page.getByRole('row').filter({ hasText: 'Open pull request' }).filter({ hasText: 'Stopped' });
      await stopped.getByRole('button', { name: 'Retry stage' }).waitFor();
      // One action per row: Move run is the selection menu's Move to another workflow, for the one stopped run chosen.
      assert.equal(await stopped.getByRole('link', { name: 'Move run' }).count(), 0);
      await stopped.getByRole('checkbox').check();
      await page.getByRole('button', { name: 'More actions for selected runs' }).click();
      await page.getByRole('menuitem', { name: /Move to another workflow/ }).waitFor();
      await page.keyboard.press('Escape');
      await stopped.getByRole('checkbox').uncheck();
      await stopped.getByRole('link', { name: /Playground bug desk/ }).click();
      // On the run's page Retry stage is the stopped stage's own action, in its split: the status card opens it.
      await page.getByRole('button', { name: 'View stage' }).click();
      await page.getByRole('button', { name: 'Retry stage' }).waitFor();
      await page.getByRole('link', { name: 'Move run' }).waitFor();
      await page.route(/\/api\/runs\/[^/]+\/retry$/, (route: any) => route.fulfill({ status: 409, json: { error: 'The run has no stage to retry.' } }));
      await page.getByRole('button', { name: 'Retry stage' }).click();
      await page.getByText('The run has no stage to retry.', { exact: true }).waitFor();
      for (const [change, label] of [[false, 'Approve and create'], [true, 'Approve and apply']] as const) {
        const draft = drafts.find((draft) => Boolean(draft.factory) === change);
        assert.ok(draft, label);
        await open({ draft: draft.session, review: true });
        await page.getByRole('button', { name: label }).click();
        await page.getByText('https://example.test/h/error/example-secret', { exact: true }).waitFor();
        await page.getByRole('link', { name: 'Open the factory' }).click();
        await page.getByRole('heading', { name: 'Playground bug desk', exact: true }).waitFor();
        assert.equal(await page.getByText('https://example.test/h/error/example-secret', { exact: true }).count(), 0);
      }
      for (const [section, endpoint] of [['agents', 'agent-book'], ['workflows', 'workflows']] as const) {
        let saves = 0;
        await page.route(new RegExp(`/api/${endpoint}$`), async (route: any) => {
          if (route.request().method() !== 'POST') return route.continue();
          saves++;
          await route.fulfill({ json: { id: 'browser-fixture' } });
        });
        await open({ factory, section: 'change', item: section });
        if (section === 'agents') {
          await page.locator('select').filter({ has: page.locator('option[value=__new]') }).selectOption('__new');
          await page.getByLabel('Agent name').fill('Browser regression agent');
        } else {
          await page.locator('select').filter({ has: page.locator('option[value=__new]') }).selectOption('__new');
          await page.getByLabel('Definition').fill(JSON.stringify({ name: 'Browser regression workflow', start: 'done', stages: { done: { does: { command: 'true' }, to: [{ stage: 'end' }] } } }));
        }
        await page.getByRole('button', { name: 'Save changes' }).click();
        await page.getByRole('heading', { name: 'Playground bug desk', exact: true }).waitFor();
        assert.equal(await page.getByText('Unsaved changes', { exact: true }).count(), 0);
        assert.equal(saves, 1);
      }
      await open({ factory, section: 'address' });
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
      await open({ factory, section: 'context' });
      await open({ factory, section: 'address' });
      assert.equal(await page.getByLabel('Name', { exact: true }).inputValue(), 'Weekly check');
      assert.equal(await description.inputValue(), 'Every Wednesday at 2pm');
      assert.equal(await page.getByRole('button', { name: 'Save changes' }).isDisabled(), true);
      await page.route(/\/api\/jobs\/schedule-from-words$/, (route: any) => route.fulfill({
        json: { schedule: { from: '2026-12-16T14:00', zone: 'America/Chicago', rule: 'FREQ=WEEKLY;BYDAY=WE', said: 'Every Wednesday at 2pm' } },
      }));
      await page.getByText('Set schedule from text', { exact: true }).click();
      await page.getByText('Next runs', { exact: true }).waitFor();
      await page.getByText('Set by hand', { exact: true }).click();
      assert.equal(await page.getByLabel('Interval unit').inputValue(), 'WEEKLY');
      assert.equal(await page.getByLabel('Wed', { exact: true }).isChecked(), true);
      await page.getByRole('button', { name: 'Discard', exact: true }).click();
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
}
