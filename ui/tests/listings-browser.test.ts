// The listing standard (docs/designs/listings.md) on the production pages, in light and dark: the pages with rules of their
// own. Every listing's rows, header and selection bar are held to the inset in listings-wide-browser and
// listings-narrow-browser. It opens the listings harness (design/listings/, through listings-harness.ts); the public copy
// of the source has none and skips.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browser, skip, url } from './listings-harness.ts';
import { checkHovered, checkInsets, INSET, NARROW, right, WIDE } from './listings-test-support.ts';

for (const theme of ['light', 'dark']) {
  test(`Factories' overview has its runs in one table, its status tabs choosing which, kept over a reload (${theme})`, { skip }, async () => {
    const tab = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    tab.setDefaultTimeout(8000);
    try {
      await tab.goto(`${url}?page=failures&theme=${theme}`);
      const rows = tab.locator('.overview-runs tbody tr');
      const view = (name: string) => tab.getByRole('group', { name: 'Filter runs by status' }).getByRole('button', { name });
      await rows.first().waitFor();
      assert.equal(await rows.count(), 18, 'eleven failed, two running, the last five completed');
      await checkInsets(tab, '.overview-runs tbody tr');
      await checkHovered(tab, '.overview-runs tbody tr');
      for (const [name, count] of [['Failed', 11], ['Running', 2], ['Completed', 5]] as const) {
        await view(name).click();
        assert.equal(await rows.count(), count, name);
      }
      await tab.reload();
      await rows.first().waitFor();
      assert.equal(await view('Completed').getAttribute('aria-pressed'), 'true');
      assert.equal(await rows.count(), 5);
      // Clear takes failures only, so a completed run alone offers none.
      await rows.first().getByRole('checkbox').check();
      assert.equal(await tab.getByRole('button', { name: 'Clear', exact: true }).isDisabled(), true);
    } finally {
      await tab.close();
    }
  });

  test(`A factory's overview has the same table over its own runs, inside the inset in its narrower column (${theme})`, { skip }, async () => {
    const tab = await browser!.newPage({ viewport: { width: WIDE, height: 900 } });
    tab.setDefaultTimeout(8000);
    try {
      await tab.goto(`${url}?page=factory-overview&theme=${theme}`);
      const rows = tab.locator('.overview-runs tbody tr');
      await rows.first().waitFor();
      assert.equal(await rows.count(), 18);
      await checkInsets(tab, '.overview-runs tbody tr');
      await checkHovered(tab, '.overview-runs tbody tr');
      assert.equal(await rows.first().getByText('National Machine Software').count(), 0, 'its own name is not repeated on every row');
      assert.equal(await tab.locator('.overview-runs').evaluate((el: Element) => el.scrollWidth > el.clientWidth), false, 'nothing scrolls sideways');
      assert.equal(await rows.last().locator('time').isVisible(), true, 'each row says when');
      await tab.getByRole('link', { name: 'View runs' }).waitFor();
    } finally {
      await tab.close();
    }
  });

  test(`A project agent's page has the app's page header alone: one title, one row of tabs, one type (${theme})`, { skip }, async () => {
    const tab = await browser!.newPage({ viewport: { width: WIDE, height: 900 } });
    tab.setDefaultTimeout(8000);
    try {
      const type = (selector: string) => tab.locator(selector).first().evaluate((el: Element) => { const { fontFamily, fontSize, fontWeight } = getComputedStyle(el); return { fontFamily, fontSize, fontWeight }; });
      await tab.goto(`${url}?page=project-sessions&theme=${theme}`);
      await tab.locator('.page-head h1').waitFor();
      const project = await type('.page-head h1');
      await tab.goto(`${url}?page=project-agent&theme=${theme}`);
      await tab.getByRole('heading', { level: 1, name: 'Kestrel Design' }).waitFor();
      assert.deepEqual(await type('.page-head h1'), project);
      assert.equal(await tab.locator('h1').count(), 1);
      assert.equal(await tab.locator('.local-tabs:visible').count(), 1);
      const section = await type('.project-agent-overview h2');
      await tab.getByRole('button', { name: 'Configuration' }).click();
      assert.deepEqual(await type('.agent-section h2'), section, 'every tab heads its sections alike');
      await tab.getByRole('button', { name: 'Agents', exact: true }).waitFor();
    } finally {
      await tab.close();
    }
  });

  test(`Factories keeps 11 failures until acknowledged individually or together (${theme})`, { skip }, async () => {
    const tab = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    tab.setDefaultTimeout(8000);
    try {
      await tab.goto(`${url}?page=failures&theme=${theme}`);
      const badge = tab.locator('.side-link.active .pr-count');
      const rows = tab.locator('.overview-runs tbody tr');
      await tab.getByRole('button', { name: 'Failed 11' }).click();
      assert.equal(await badge.innerText(), '11');
      assert.equal(await rows.count(), 11);
      await rows.last().hover();
      await rows.last().getByRole('button').click();
      await tab.getByRole('button', { name: 'Acknowledge all (10)' }).waitFor();
      assert.equal(await badge.innerText(), '10');
      await tab.getByRole('button', { name: 'Acknowledge all (10)' }).click();
      await badge.waitFor({ state: 'detached' });
      assert.equal(await rows.locator('button').count(), 0);
      assert.equal(await rows.count(), 11);
    } finally {
      await tab.close();
    }
  });

  test(`On a touch screen one tap acknowledges one failure, without opening its run (${theme})`, { skip }, async () => {
    const tab = await browser!.newPage({ viewport: { width: 1024, height: 900 }, hasTouch: true, isMobile: true });
    tab.setDefaultTimeout(8000);
    try {
      await tab.goto(`${url}?page=failures&theme=${theme}`);
      const rows = tab.locator('.overview-runs tbody tr');
      // All is by time alone, so its first row need not be a failure.
      await tab.getByRole('button', { name: 'Failed 11' }).click();
      assert.equal(await tab.evaluate(() => matchMedia('(hover: none)').matches), true);
      const button = rows.first().getByRole('button');
      assert.equal(await button.evaluate((el: Element) => getComputedStyle(el).opacity), '1');
      const box = await button.boundingBox();
      const address = tab.url();
      await tab.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await tab.getByRole('button', { name: 'Acknowledge all (10)' }).waitFor();
      assert.equal(await rows.first().getByRole('button').count(), 0);
      assert.equal(tab.url(), address, 'the run was not opened');
    } finally {
      await tab.close();
    }
  });

  test(`Bearings' spending: Work starts at one edge, in the heading and in every row of a period (${theme})`, { skip }, async () => {
    const tab = await browser!.newPage({ viewport: { width: WIDE, height: 900 } });
    tab.setDefaultTimeout(8000);
    try {
      await tab.goto(`${url}?page=bearings-spending&theme=${theme}`);
      const work = tab.locator('table:has(th[scope=rowgroup]) :is(thead th:nth-child(2), th[scope=row])');
      await work.first().waitFor();
      const starts = await work.evaluateAll((els: Element[]) => els.map((el) => {
        const range = document.createRange(); range.selectNodeContents(el); return Math.round(range.getBoundingClientRect().x);
      }));
      assert.ok(starts.length > 4, `${starts.length} cells`);
      assert.equal(new Set(starts).size, 1, `Work text starts at ${starts}`);
    } finally {
      await tab.close();
    }
  });

  test(`One MCP server's page folds by its pane, and a computer's row keeps the inset when hovered (${theme})`, { skip }, async () => {
    const tab = await browser!.newPage({ viewport: { width: WIDE, height: 900 } });
    tab.setDefaultTimeout(8000);
    try {
      await tab.goto(`${url}?page=mcp-server&case=worker&server=service-monitor&theme=${theme}`);
      const rows = tab.locator('.mcp-machine');
      await rows.first().waitFor();
      await tab.getByText('Available to sessions on Worker B only').waitFor();
      const tops = () => tab.locator('.mcp-columns > section').evaluateAll((els: Element[]) => els.map((el) => Math.round(el.getBoundingClientRect().y)));
      for (const [width, beside] of [[WIDE, true], [NARROW, false]] as const) {
        await tab.setViewportSize({ width, height: 900 });
        const [access, connection] = await tops();
        assert.equal(access === connection, beside, `at ${width}px: ${access}, ${connection}`);
        await rows.first().locator('.mcp-machine-name').hover();
        const gaps = await rows.first().evaluate((el: Element) => {
          const box = el.getBoundingClientRect(), parts = [...el.querySelectorAll('input, .mcp-machine-status, button')].map((e) => e.getBoundingClientRect());
          return { hovered: getComputedStyle(el).backgroundColor, left: Math.min(...parts.map((p) => p.left)) - box.left, right: box.right - Math.max(...parts.map((p) => p.right)) };
        });
        assert.notEqual(gaps.hovered, 'rgba(0, 0, 0, 0)');
        assert.ok(gaps.left >= INSET - 1 && gaps.right >= INSET - 1, JSON.stringify(gaps));
      }
      // The window stays wide while the pane is narrow: still one column.
      await tab.setViewportSize({ width: WIDE, height: 900 });
      await tab.locator('.settings-body').evaluate((el: HTMLElement) => { el.style.maxWidth = '700px'; });
      const [access, connection] = await tops();
      assert.ok(connection! > access!, 'the pane decides, not the window');
    } finally {
      await tab.close();
    }
  });
}
