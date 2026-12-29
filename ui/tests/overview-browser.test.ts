// The Overview dashboard in the whole app, against the approved drawing's offline data (design/listings/overview.tsx).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browser, skip, url } from './listings-harness.ts';

const options = { skip, timeout: 60_000 };
const WIDE = { width: 1440, height: 940 };

type Page = any;
// Reduced motion: the launch screen takes no time, which every test here would wait out.
async function open(query: string, viewport: object = WIDE, at?: Date): Promise<Page> {
  const page = await browser!.newPage({ viewport, reducedMotion: 'reduce' });
  if (at) await page.clock.install({ time: at });
  await page.goto(`${url}overview.html?theme=light&${query}`);
  await page.locator('.overview-activity').waitFor();
  return page;
}
const section = (page: Page, key: string) => page.locator(`.overview-section[data-section="${key}"]`);
const rowIds = (page: Page, key: string): Promise<string[]> => section(page, key).locator('.overview-slice [data-session]').evaluateAll((rows: HTMLElement[]) => rows.map((r) => r.dataset.session!));
const range = (page: Page, key: string): Promise<string> => section(page, key).locator('[role=status]').first().innerText();
const change = (page: Page, changes: object) => page.evaluate((c: object) => (window as any).fixture.change(c), changes);
const away = (page: Page) => page.mouse.move(2, 2);
/** Where every section and the foot stand. */
const places = (page: Page) => page.locator('.overview-section, .overview-activity').evaluateAll((all: HTMLElement[]) => all.map((e) => {
  const { top, height } = e.getBoundingClientRect();
  return [e.dataset.section ?? 'foot', Math.round(top), Math.round(height)];
}));

for (const [name, query, viewport] of [
  ['the whole width', 'day=busy', WIDE],
  ['Followups open beside it', 'day=busy&followups=1', { width: 1512, height: 1120 }],
] as const) {
  test(`each section pages in place, with ${name}`, options, async () => {
    const page = await open(query, viewport);
    try {
      const limits = { 'needs-you': 3, unread: 2, working: 6, review: 2 };
      let paged = 0;
      for (const [key, limit] of Object.entries(limits)) {
        const pager = section(page, key).locator('.overview-pager');
        assert.ok((await rowIds(page, key)).length <= limit, key);
        if (await pager.count() === 0) {
          assert.match(await section(page, key).locator('.overview-section-head h2').innerText(), /· \d+/, `${key} fits, so its count shows`);
          continue;
        }
        paged += 1;
        await page.waitForTimeout(150);
        const before = await places(page);
        const [, total] = /^1–\d+ of (\d+)$/.exec(await range(page, key))!;
        const seen = new Set(await rowIds(page, key));
        for (let n = 1; n < Math.ceil(Number(total) / limit); n++) {
          await pager.getByRole('button', { name: /^Next/ }).click();
          for (const id of await rowIds(page, key)) seen.add(id);
          assert.deepEqual(await places(page), before, `${key}, page ${n + 1}: nothing on the page moved`);
        }
        assert.equal(seen.size, Number(total), `${key}: every session once`);
        assert.equal(await pager.getByRole('button', { name: /^Next/ }).getAttribute('aria-disabled'), 'true');
        await page.keyboard.press('ArrowLeft');
        assert.notEqual(await range(page, key), `${total} of ${total}`);
      }
      assert.ok(paged > 0);
    } finally {
      await page.close();
    }
  });
}

for (const [how, skipIt] of [['a key', (page: Page) => page.keyboard.press('Space')], ['a click', (page: Page) => page.mouse.click(400, 300)]] as const) {
  test(`${how} skips the launch screen`, options, async () => {
    const page = await browser!.newPage({ viewport: WIDE });
    try {
      // Its own time never ends here, so only the skip can.
      await page.addInitScript(() => {
        const later = window.setTimeout;
        window.setTimeout = ((run: TimerHandler, ms?: number, ...args: unknown[]) => (ms === 2600 ? 0 : later(run, ms, ...args))) as typeof window.setTimeout;
      });
      await page.goto(`${url}overview.html?theme=light&day=quiet`);
      await page.locator('.launch-screen').waitFor();
      await page.waitForTimeout(300);
      assert.equal(await page.locator('.overview-activity').count(), 0, 'it stays until skipped');
      // Electron keeps a click inside a drag region from the page, which Chromium does not: the click must be outside every one.
      const dragged = await page.evaluate(() => [...document.querySelectorAll('*')].filter((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region') === 'drag')
        .map((el) => el.getBoundingClientRect()).filter((box) => box.width && box.height).map((box) => box.bottom));
      assert.deepEqual(dragged, [40], 'the window is dragged by its top edge alone');
      await skipIt(page);
      await page.locator('.overview-activity').waitFor();
      await page.locator('.launch-screen').waitFor({ state: 'detached' });
    } finally {
      await page.close();
    }
  });
}

test('with reduced motion the launch screen is gone the moment the workspace is there', options, async () => {
  const page = await browser!.newPage({ viewport: WIDE, reducedMotion: 'reduce' });
  try {
    // A fade would never end here, so its veil would stay.
    await page.addInitScript(() => {
      const later = window.setTimeout;
      window.setTimeout = ((run: TimerHandler, ms?: number, ...args: unknown[]) => (ms === 400 ? 0 : later(run, ms, ...args))) as typeof window.setTimeout;
    });
    await page.goto(`${url}overview.html?theme=light&day=quiet`);
    await page.locator('.overview-activity').waitFor();
    assert.equal(await page.locator('.launch-veil').count(), 0);
  } finally {
    await page.close();
  }
});

test('a heading opens the whole list, and either Back returns to the page and place left', options, async () => {
  const page = await open('day=busy', { width: 1440, height: 700 });
  try {
    const next = section(page, 'unread').getByRole('button', { name: 'Next Unread' });
    await next.click();
    assert.equal(await range(page, 'unread'), '3–4 of 8');
    const shown = await rowIds(page, 'unread');
    const scrolled = await page.locator('.overview-scroll').evaluate((e: HTMLElement) => { e.scrollTop = 90; return e.scrollTop; });
    assert.equal(scrolled, 90);
    for (const back of ['app', 'link', 'browser']) {
      await section(page, 'unread').locator('h2 button').click();
      const list = page.locator('.overview-list');
      await list.waitFor();
      assert.equal(await page.locator('.overview-list .trow').count(), 8);
      await list.getByRole('checkbox', { name: /Select all/ }).click();
      assert.match(await list.innerText(), /8 selected/);
      await list.getByRole('textbox').fill('journal');
      assert.equal(await page.locator('.overview-list .trow').count(), 1);
      if (back === 'app') await page.locator('[aria-label^="Back"]').first().click();
      else if (back === 'link') await page.getByRole('button', { name: 'Back to dashboard' }).click();
      else await page.mouse.click(700, 500, { button: 'left' }).then(() => page.evaluate(() => window.dispatchEvent(new MouseEvent('mouseup', { button: 3, bubbles: true, cancelable: true }))));
      await section(page, 'unread').waitFor();
      assert.equal(await range(page, 'unread'), '3–4 of 8', back);
      assert.deepEqual(await rowIds(page, 'unread'), shown, back);
      assert.equal(await page.locator('.overview-scroll').evaluate((e: HTMLElement) => e.scrollTop), 90, back);
      // The app's own Back button keeps the focus, so it can be pressed again.
      if (back !== 'app') assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.opens), 'unread', `${back}: the heading has the focus again`);
    }
  } finally {
    await page.close();
  }
});

test('an approval on another computer is answered here, and the next comes forward', options, async () => {
  const page = await open('day=busy&approvals');
  try {
    const lead = section(page, 'needs-you').locator('.overview-request');
    await lead.getByRole('button', { name: 'Allow once' }).waitFor();
    assert.equal(await lead.getAttribute('data-session'), 'preview');
    const answers = () => page.evaluate(() => (window as any).fixture.requests.filter((r: string) => r.endsWith('/answer')));
    await lead.getByRole('button', { name: 'Allow once' }).click();
    await page.locator('.overview-request[data-session="upload"]').waitFor();
    assert.match(await lead.innerText(), /Delete the duplicate photos\?/);
    assert.equal(await range(page, 'needs-you'), '1–3 of 6');
    await page.waitForFunction(() => document.querySelector('.overview-request')!.contains(document.activeElement));
    // The second click of a double-click lands on the request that came next, and must not answer it.
    const allow = lead.getByRole('button', { name: 'Allow once' });
    const press = (detail: number) => allow.evaluate((button: HTMLElement, n: number) => void button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: n })), detail);
    await press(2);
    await page.waitForTimeout(100);
    assert.deepEqual(await answers(), ['POST /api/sessions/preview/answer']);
    await press(1);
    await page.waitForFunction(() => !document.querySelector('.overview-request'));
    assert.deepEqual(await answers(), ['POST /api/sessions/preview/answer', 'POST /api/sessions/upload/answer']);
  } finally {
    await page.close();
  }
});

test('a refused answer says why and keeps the request', options, async () => {
  const page = await open('day=busy&approvals&refuse');
  try {
    await page.getByRole('button', { name: 'Allow once' }).click();
    await page.getByText('The agent disconnected.').waitFor();
    assert.equal(await page.locator('.overview-request').getAttribute('data-session'), 'preview');
  } finally {
    await page.close();
  }
});

test('a request settled elsewhere under the pointer gives way only when the user leaves', options, async () => {
  const page = await open('day=busy&approvals');
  try {
    await page.getByRole('button', { name: 'Allow once' }).hover();
    await change(page, { preview: { state: 'running', pendingInputIds: [], note: 'Deploying' } });
    await page.getByText('This request is no longer waiting.').waitFor();
    assert.equal((await rowIds(page, 'needs-you'))[0], 'preview');
    assert.equal(await page.getByRole('button', { name: 'Allow once' }).count(), 0);
    await away(page);
    await page.locator('.overview-request[data-session="upload"]').waitFor();
  } finally {
    await page.close();
  }
});

for (const [name, query] of [['on its way', 'hold'], ['unreadable', 'fail']] as const) {
  test(`an approval under the pointer is not replaced when an earlier session's conversation, ${name}, is read`, options, async () => {
    const page = await open(`day=busy&approvals&${query}=preview`);
    try {
      const lead = page.locator('.overview-request');
      const allow = lead.getByRole('button', { name: 'Allow once' });
      await allow.hover();
      assert.equal(await lead.getAttribute('data-session'), 'upload');
      await page.evaluate(() => (window as any).fixture.release('preview'));
      await change(page, { preview: { updatedAt: Date.now() - 26 * 60_000 + 1 } });
      await section(page, 'needs-you').getByText('Deploy the map to the preview site?').waitFor();
      assert.equal(await lead.getAttribute('data-session'), 'upload');
      await page.mouse.down();
      await page.mouse.up();
      await page.locator('.overview-request[data-session="preview"]').waitFor();
      assert.deepEqual(await page.evaluate(() => (window as any).fixture.requests.filter((r: string) => r.endsWith('/answer'))), ['POST /api/sessions/upload/answer']);
    } finally {
      await page.close();
    }
  });
}

test('an approval the live conversation shows as answered is not offered, though its session still waits', options, async () => {
  const page = await open('day=busy&approvals');
  try {
    await page.locator('.overview-request[data-session="preview"]').waitFor();
    await page.getByRole('button', { name: 'Allow once' }).hover();
    await page.evaluate(() => (window as any).fixture.settleLive('preview'));
    await page.getByText('This request is no longer waiting.').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Allow once' }).count(), 0);
    await away(page);
    await page.locator('.overview-request[data-session="upload"]').waitFor();
  } finally {
    await page.close();
  }
});

test('a request the held copy does not have yet is asked of its computer', options, async () => {
  const page = await open('day=busy');
  try {
    await page.locator('.overview-request[data-session="preview"]').waitFor();
    await page.evaluate(() => (window as any).fixture.nextAsk('preview', { id: 'purge', kind: 'approval', title: 'Clear the map cache?', detail: 'pnpm cache:clear', tool: 'Bash', options: [{ id: 'allow', role: 'allow', label: 'Allow once' }] }));
    await page.locator('.overview-request').getByText('Clear the map cache?').waitFor();
    const again = await page.evaluate(() => (window as any).fixture.requests.filter((r: string) => r.includes('again=1')));
    assert.deepEqual(again, ['GET /api/sessions/preview?again=1'], 'once');
  } finally {
    await page.close();
  }
});

test('rows keep their place while the user is on a section, and on a later page', options, async () => {
  const page = await open('day=busy');
  try {
    const first = await rowIds(page, 'working');
    await section(page, 'working').locator('[data-session]').nth(2).hover();
    const now = Date.now();
    await change(page, { voice: { updatedAt: now, lastActivityAt: now }, fresh: { title: 'A new one', state: 'running', lastActivityAt: now, updatedAt: now }, [first[1]!]: { state: 'done' } });
    await page.waitForTimeout(100);
    assert.deepEqual(await rowIds(page, 'working'), first, 'hovered: nothing moves, and what finished keeps its row');
    await away(page);
    await page.waitForFunction((id: string) => !document.querySelector(`[data-section=working] [data-session="${id}"]`), first[1]);
    assert.ok((await rowIds(page, 'working')).some((id) => id === 'fresh' || id === 'voice'), 'left: the latest activity comes up');

    await section(page, 'working').getByRole('button', { name: 'Next Working' }).click();
    await away(page);
    await page.waitForTimeout(100);
    const second = await rowIds(page, 'working');
    const later = Date.now() + 1000;
    await change(page, { [second[3]!]: { updatedAt: later, lastActivityAt: later } });
    await page.waitForTimeout(100);
    assert.deepEqual(await rowIds(page, 'working'), second, 'a later page keeps its order with nobody on it');
  } finally {
    await page.close();
  }
});

test('the keyboard holds a section as the pointer does', options, async () => {
  const page = await open('day=busy');
  try {
    const before = await rowIds(page, 'working');
    await section(page, 'working').locator('h2 button').focus();
    await page.keyboard.press('Tab');
    await change(page, { voice: { updatedAt: Date.now(), lastActivityAt: Date.now() } });
    await page.waitForTimeout(100);
    assert.deepEqual(await rowIds(page, 'working'), before);
  } finally {
    await page.close();
  }
});

test('the foot follows the work, then keeps to the window’s edge while the work scrolls above it', options, async () => {
  // At midday: the sample's sessions finished so many hours ago, and just after midnight yesterday holds more of them than fit.
  const page = await open('day=quiet', { width: 1440, height: 900 }, new Date(new Date().setHours(12, 0, 0, 0)));
  try {
    const foot = () => page.locator('.overview-activity').evaluate((e: HTMLElement) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, over: e.scrollHeight - e.clientHeight }; });
    const before = await foot();
    assert.ok(before.bottom < 900, 'below the content, not at the edge');
    await page.locator('.activity-garden-day').nth(28).click();
    const picked = await foot();
    assert.equal(picked.top, before.top, 'it grows downward');
    assert.ok(picked.bottom > before.bottom);
    await page.locator('.activity-garden-project-row').first().click();
    await page.setViewportSize({ width: 1440, height: 700 });
    await page.waitForTimeout(100);
    const edge = await foot();
    assert.ok(Math.abs(edge.bottom - 700) <= 1, `at the edge: ${edge.bottom}`);
    assert.equal(edge.over, 0, 'the foot itself does not scroll');
    assert.ok(await page.locator('.activity-garden-selection ul').evaluate((e: HTMLElement) => e.scrollHeight > e.clientHeight && e.clientHeight > 60), 'its long list does');
    assert.ok(await page.locator('.overview-scroll').evaluate((e: HTMLElement) => e.scrollHeight > e.clientHeight && e.clientHeight >= 139), 'and the work does');
    const links = await page.locator('.overview-links').boundingBox();
    assert.ok(links.y + links.height <= 701, 'the links stay in sight');
  } finally {
    await page.close();
  }
});

for (const viewport of [{ width: 1440, height: 700 }, { width: 1440, height: 540 }, { width: 760, height: 760 }]) {
  test(`every project and the links can be reached with many projects, at ${viewport.width} × ${viewport.height}`, options, async () => {
    const page = await open('day=busy', viewport);
    try {
      await page.evaluate(() => (window as any).fixture.projects(30));
      await page.getByRole('button', { name: /^Show \d+ more projects$/ }).click();
      const reach = async (target: any) => {
        await target.scrollIntoViewIfNeeded();
        return target.evaluate((e: HTMLElement) => {
          const { left, top, width, height } = e.getBoundingClientRect();
          return e.contains(document.elementFromPoint(left + width / 2, top + height / 2));
        });
      };
      const last = page.locator('.activity-garden-project-row').last();
      assert.ok(await reach(last), 'the last project');
      assert.ok(await reach(page.locator('.overview-links button').first()), 'the links');
      assert.ok(await reach(last));
      await last.click();
      assert.ok(await reach(page.locator('.activity-garden-selection li button').last()), 'its sessions');
      assert.ok(await reach(page.locator('.overview-links button').first()), 'the links, with a project picked');
    } finally {
      await page.close();
    }
  });
}

test('a nearly empty account is never blank', options, async () => {
  const page = await open('day=small');
  try {
    assert.deepEqual(await rowIds(page, 'unread'), ['pins']);
    assert.match(await page.locator('.activity-garden').innerText(), /1 session finished/);
    // Read, with nothing waiting: what finished last takes the main place.
    await page.evaluate(() => (window as any).fixture.read(['pins']));
    await section(page, 'done').waitFor();
    assert.equal(await section(page, 'unread').count(), 0);
    // One session that only runs.
    await change(page, { pins: null });
    await page.waitForFunction(() => !document.querySelector('[data-section=done]'));
    assert.deepEqual(await rowIds(page, 'working'), ['routes']);
    assert.match(await page.locator('.activity-garden').innerText(), /0 sessions finished/);
    // And one that only was interrupted: the links lead to it.
    await change(page, { routes: { state: 'interrupted' } });
    await page.evaluate(() => (window as any).fixture.read(['routes']));
    await page.getByText('No sessions are active right now.').waitFor();
    assert.match(await page.locator('.overview-links').innerText(), /Interrupted · 1/);
  } finally {
    await page.close();
  }
});

test('a pull request that needs the user is in Needs you with what is wrong', options, async () => {
  const page = await open('day=small');
  try {
    await page.evaluate(() => (window as any).fixture.read(['pins']));
    await page.evaluate(() => (window as any).fixture.pullRequest('pins', { number: 7, title: 'Pins', state: 'open', checks: 'failing', review: 'none', url: 'https://example.com/pull/7' }));
    await section(page, 'needs-you').waitFor();
    assert.deepEqual(await section(page, 'needs-you').locator('.qrow').count(), 1);
    assert.match(await section(page, 'needs-you').innerText(), /failed|failing/i);
  } finally {
    await page.close();
  }
});

test('over a thousand sessions read only the conversations on show, and one that cannot be read leaves no gap or error', options, async () => {
  const page = await open('day=busy&unreadable');
  try {
    await page.waitForTimeout(300);
    const { reads, sessions } = await page.evaluate(() => {
      const { fixture } = window as any;
      return { sessions: fixture.sessions(), reads: [...new Set(fixture.requests.filter((r: string) => /^GET \/api\/sessions\/[^/]+$/.test(r)))] };
    });
    assert.ok(sessions > 1000);
    assert.ok(reads.length <= 5, reads.join());
    assert.equal(await section(page, 'unread').locator('.overview-excerpt').count(), 0);
    assert.match(await section(page, 'unread').innerText(), /Atlas · Codex[\s\S]*Fix missing map pins/);
    await section(page, 'needs-you').getByRole('button', { name: 'Next Needs you' }).click();
    assert.equal(await page.getByText('Not available').count(), 0);
  } finally {
    await page.close();
  }
});

test('nothing on the dashboard or its lists is underlined, at rest or hovered, and rows keep their inset', options, async () => {
  const page = await open('day=busy');
  const underlined = () => page.evaluate(() => [...document.querySelectorAll('.overview-page *')].filter((e) => getComputedStyle(e).textDecorationLine.includes('underline')).map((e) => e.className));
  try {
    assert.deepEqual(await underlined(), []);
    const hoverable = page.locator('.overview-body button:visible');
    for (let i = 0; i < await hoverable.count(); i++) {
      if (/activity-garden-day/.test(await hoverable.nth(i).getAttribute('class') ?? '')) continue;
      await hoverable.nth(i).hover();
      assert.deepEqual(await underlined(), [], await hoverable.nth(i).innerText());
    }
    for (const row of await page.locator('.overview-row').all()) {
      const [left, right] = await row.evaluate((e: HTMLElement) => {
        const box = e.getBoundingClientRect();
        return [e.firstElementChild!.getBoundingClientRect().left - box.left, box.right - e.lastElementChild!.getBoundingClientRect().right];
      });
      assert.deepEqual([Math.round(left), Math.round(right)], [12, 12]);
    }
  } finally {
    await page.close();
  }
});

for (const [name, query, viewport] of [
  ['many sessions', 'day=busy', WIDE],
  ['one session', 'day=small', WIDE],
  ['a narrow column', 'day=busy&followups=1', { width: 1180, height: 900 }],
] as const) {
  test(`a Working branch ends at the middle of its session's dot, clear of the row's hover background, with ${name}`, options, async () => {
    const page = await open(query, viewport);
    try {
      const computers = await section(page, 'working').locator('.overview-computer').evaluateAll((all: HTMLElement[]) => all.map((computer) => {
        const icon = computer.querySelector('.overview-device-icon')!.getBoundingClientRect();
        const ends = [...computer.querySelectorAll<SVGPathElement>('.overview-branches path')].map((path) => {
          const at = (length: number) => path.getPointAtLength(length).matrixTransform(path.getScreenCTM()!);
          return { start: at(0), end: at(path.getTotalLength()) };
        });
        return [...computer.querySelectorAll<HTMLElement>('.overview-task')].map((task, i) => {
          const row = task.getBoundingClientRect();
          const dot = task.firstElementChild!.getBoundingClientRect();
          const { start, end } = ends[i]!;
          return {
            inset: dot.left - row.left,
            across: end.x - dot.left, down: end.y - (dot.top + dot.height / 2),
            leaves: start.x - icon.right, level: start.y - (icon.top + icon.height / 2),
          };
        });
      }));
      assert.ok(computers.flat().length > 0);
      for (const at of computers.flat()) {
        assert.ok(at.inset >= 8, `the dot is ${at.inset}px inside the hover background`);
        for (const off of [at.across, at.down, at.leaves, at.level]) assert.ok(Math.abs(off) <= 0.6, JSON.stringify(at));
      }
    } finally {
      await page.close();
    }
  });
}
