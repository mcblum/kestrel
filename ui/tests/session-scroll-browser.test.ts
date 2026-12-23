// A session never scrolls as a whole (0.2.12): drawn with the app's own stylesheets in a headless Chromium, revealing a
// transcript row (the way the browser's own scrollIntoView does, and the way Kestrel's centreWithin does) moves the
// transcript alone, the session's header and message box stay in place, and a long queue of held messages scrolls in
// a box of its own so its oldest Edit and Take back stay reachable. The browser is found as in cards-layout-browser.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../../server/package.json', import.meta.url));
const required = !!process.env.KESTREL_REQUIRE_BROWSER_TESTS;
const src = new URL('../src/', import.meta.url);

/** Every stylesheet the app loads: main.tsx's, in its order, then those its components import. */
function appStyles(): string {
  const sheets = new Set<string>();
  const take = (file: URL) => {
    for (const [, path] of readFileSync(file, 'utf8').matchAll(/^import '(\.{1,2}\/[^']+\.css)';/gm)) sheets.add(new URL(path!, file).href);
  };
  take(new URL('main.tsx', src));
  for (const file of readdirSync(src, { recursive: true }) as string[]) if (/\.tsx?$/.test(file) && !file.includes('test')) take(new URL(file, src));
  return [...sheets].map((href) => readFileSync(new URL(href), 'utf8')).join('\n');
}

async function launch(): Promise<{ browser: any } | { missing: string }> {
  const named = process.env.KESTREL_TEST_CHROMIUM;
  if (named && !existsSync(named)) return { missing: `KESTREL_TEST_CHROMIUM names ${named}, which is not there.` };
  try {
    return { browser: await require('playwright-core').chromium.launch(named ? { executablePath: named } : {}) };
  } catch (error) {
    return { missing: `No headless Chromium could be started (${(error as Error).message.split('\n')[0]}). Install it with: node server/node_modules/playwright-core/cli.js install --only-shell chromium (or set KESTREL_TEST_CHROMIUM).` };
  }
}

const found = await launch();
const browser = 'browser' in found ? found.browser : undefined;
const skip = 'missing' in found && !required ? found.missing : false;
after(() => browser?.close());

const row = (n: number) => `<div class="message-row" data-index="${n}" id="row-${n}" style="height: 120px">Row ${n}</div>`;
const held = (n: number) => `<div class="queued-item dock-row"><p class="queued-text">Held ${n}</p><span class="queued-actions"><button class="queued-icon" id="edit-${n}">Edit</button></span></div>`;
/** The other things that share the dock: a workflow card, the background strip, a suggestion and Needs you. */
const cards = ['Pull request workflow', 'Background tasks', 'Suggestion', 'Needs you'].map((name, n) =>
  `<section class="interaction-card" style="height: 160px; margin-bottom: 8px"><button id="card-${n}">${name}</button></section>`).join('');
const session = (queued: number, mixed = false) => `
<div id="root"><div class="kestrel session-open"><div class="studio-shell" style="grid-template-columns: 252px minmax(0, 1fr)">
  <aside class="sidebar"></aside>
  <main class="studio-main"><div class="workspace-panes"><section class="workspace-pane">
    <div class="tab-strip" id="tabs">Tab</div>
    <div class="tab-body"><section class="session-workspace">
      <header id="session-bar" style="flex: none; height: 40px">Session</header>
      <div class="pane-layout"><section class="pane-main"><div class="session-content"><div class="session-view-body"><div class="conversation">
        <div class="conversation-body" id="transcript"><div class="conversation-inner" style="padding-bottom: 200px">
          ${Array.from({ length: 60 }, (_, n) => row(n)).join('')}
          <div id="below" style="position: absolute; top: 4000px; height: 10px">overflowing below the session</div>
        </div></div>
        <div class="composer-dock"><div class="composer-wrap">
          <div class="composer-above">${mixed ? cards : ''}
            ${queued ? `<div class="queued">${Array.from({ length: queued }, (_, n) => held(n)).join('')}</div>` : ''}
          </div>
          <div class="composer-box"><textarea class="composer-input" id="composer">${mixed ? 'line\n'.repeat(30) : ''}</textarea></div>
          <div class="composer-under" id="controls">Model · Mode</div>
        </div></div>
      </div></div></div></section></div>
    </section></div>
  </section></div></main>
</div></div></div>`;

async function page(queued: number, height = 900, mixed = false) {
  const p = await browser.newPage({ viewport: { width: 1280, height } });
  await p.setContent(`<!doctype html><html><head><style>${appStyles()}</style></head><body>${session(queued, mixed)}</body></html>`);
  return p;
}

/** Runs in the page: where the fixed parts are, and how far every box above the transcript has scrolled. */
function measure() {
  const top = (id: string) => document.getElementById(id)!.getBoundingClientRect().top;
  const scrolled = [...document.querySelectorAll('.studio-main, .workspace-pane, .tab-body, .session-workspace, .session-content, .session-view-body, .conversation')]
    .map((el) => el.scrollTop).reduce((a, b) => a + b, 0);
  const composer = document.getElementById('composer')!.getBoundingClientRect();
  return { tabs: top('tabs'), bar: top('session-bar'), composerBottom: composer.bottom, transcript: document.getElementById('transcript')!.scrollTop, scrolled, height: innerHeight };
}

test('revealing a transcript row scrolls the transcript alone', { skip }, async () => {
  const p = await page(0);
  const before = await p.evaluate(measure);
  for (const how of ['native', 'below']) {
    await p.evaluate((how: string) => document.getElementById(how === 'native' ? 'row-55' : 'below')!.scrollIntoView({ block: 'center' }), how);
    const now = await p.evaluate(measure);
    assert.equal(now.scrolled, 0, `${how}: no box above the transcript scrolled`);
    assert.equal(now.tabs, before.tabs, `${how}: the tab strip stayed`);
    assert.equal(now.bar, before.bar, `${how}: the session's header stayed`);
    assert.equal(now.composerBottom, before.composerBottom, `${how}: the message box stayed`);
    assert.ok(now.composerBottom <= now.height, `${how}: the message box is in the window`);
  }
  assert.ok((await p.evaluate(measure)).transcript > 0, 'the transcript itself scrolled');
});

test('a long queue in a short window keeps its oldest actions and the message box reachable', { skip }, async () => {
  const p = await page(40, 600);
  const { bar, composerBottom, height } = await p.evaluate(measure);
  assert.ok(composerBottom <= height, 'the message box is in the window');
  await p.evaluate(() => document.getElementById('edit-0')!.scrollIntoView({ block: 'nearest' }));
  const edit = await p.evaluate(() => document.getElementById('edit-0')!.getBoundingClientRect().toJSON());
  assert.ok(edit.top >= bar && edit.bottom <= height, `the oldest Edit is inside the session (top ${edit.top}, header ${bar})`);
  assert.equal((await p.evaluate(measure)).scrolled, 0, 'the session did not scroll to show it');
  assert.ok(await p.evaluate(() => document.querySelector('.queued')!.scrollHeight > document.querySelector('.queued')!.clientHeight), 'the queue scrolls on its own');
});

test('a mixed stack and a long draft in a short window keep every dock control reachable', { skip }, async () => {
  const p = await page(40, 560, true);
  const { bar, height } = await p.evaluate(measure);
  const controls = await p.evaluate(() => document.getElementById('controls')!.getBoundingClientRect().toJSON());
  assert.ok(controls.bottom <= height && controls.top >= bar, 'the message box controls are inside the session');
  for (const id of ['card-0', 'card-3', 'edit-0', 'edit-39']) {
    await p.evaluate((id: string) => document.getElementById(id)!.scrollIntoView({ block: 'nearest' }), id);
    const box = await p.evaluate((id: string) => document.getElementById(id)!.getBoundingClientRect().toJSON(), id);
    assert.ok(box.top >= bar && box.bottom <= height, `${id} is inside the session (top ${box.top}, header ${bar})`);
    assert.equal((await p.evaluate(measure)).scrolled, 0, `the session did not scroll to show ${id}`);
  }
  const above = await p.evaluate(() => document.querySelector('.composer-above')!.getBoundingClientRect().toJSON());
  assert.ok(above.top >= bar, 'the shared box above the message box starts inside the session');
});

test('with the mixed stack expanded, some transcript shows and a message jumped to lands in it', { skip }, async () => {
  const { centreWithin, coverOf } = await import('../src/scrollWithin.ts');
  const p = await page(40, 560, true);
  const seen = await p.evaluate(([centre, cover]: string[]) => {
    const centreWithin = new Function(`return ${centre}`)();
    const coverOf = new Function(`return ${cover}`)();
    const scroller = document.getElementById('transcript')!;
    for (const n of [5, 30, 58]) {
      centreWithin(scroller, document.getElementById(`row-${n}`)!, coverOf(scroller));
      const row = document.getElementById(`row-${n}`)!.getBoundingClientRect();
      const dock = document.querySelector('.composer-dock')!.getBoundingClientRect();
      const area = scroller.getBoundingClientRect();
      if (row.top < area.top || row.bottom > dock.top) return `row ${n} at ${row.top}–${row.bottom}, transcript shows ${area.top}–${dock.top}`;
    }
    const dock = document.querySelector('.composer-dock')!.getBoundingClientRect();
    return dock.top - scroller.getBoundingClientRect().top;
  }, [centreWithin.toString(), coverOf.toString()]);
  assert.equal(typeof seen, 'number', String(seen));
  assert.ok((seen as number) >= 120, `at least the reserve of transcript shows above the dock (${seen}px)`);
  assert.equal((await p.evaluate(measure)).scrolled, 0, 'the session did not scroll');
});

test('a jump to a message, with no part of it named, lands above the expanded dock', { skip }, async () => {
  const module = await import('../src/scrollWithin.ts');
  const source = [module.centreWithin, module.coverOf, module.afterFrames, module.centreWhenDrawn, module.jumpToRow, module.rowSelector]
    .map((fn) => `const ${fn.name} = ${fn.toString()};`).join('\n') + `\nconst SETTLE_FRAMES = ${module.SETTLE_FRAMES}, DRAW_WAIT_FRAMES = ${module.DRAW_WAIT_FRAMES};`;
  const p = await page(40, 560, true);
  for (const n of [5, 30, 58]) {
    const seen = await p.evaluate(async ([source, n]: [string, number]) => {
      const { jumpToRow, rowSelector } = new Function(`${source}\nreturn { jumpToRow, rowSelector };`)();
      const scroller = document.getElementById('transcript')!;
      // What the virtualizer does with align: 'center': the middle of the whole transcript, behind the dock.
      const near = (index: number) => {
        const row = document.getElementById(`row-${index}`)!;
        scroller.scrollTop = row.offsetTop + row.offsetHeight / 2 - scroller.clientHeight / 2;
      };
      const centred = await jumpToRow(() => scroller, near, n, rowSelector(n));
      const row = document.getElementById(`row-${n}`)!.getBoundingClientRect();
      const dock = document.querySelector('.composer-dock')!.getBoundingClientRect();
      return { centred, top: row.top, bottom: row.bottom, from: scroller.getBoundingClientRect().top, to: dock.top };
    }, [source, n]);
    assert.ok(seen.centred, `row ${n} was centred`);
    assert.ok(seen.top >= seen.from && seen.bottom <= seen.to, `row ${n} at ${seen.top}–${seen.bottom}, transcript shows ${seen.from}–${seen.to}`);
  }
  assert.equal((await p.evaluate(measure)).scrolled, 0, 'the session did not scroll');
});

/** The real widget component, built for the page: what it sets on its frame is what this checks. */
async function widgetScript(): Promise<string> {
  const { build } = await import('vite');
  const entry = '\0widget-entry';
  const component = JSON.stringify(fileURLToPath(new URL('components/Widget.tsx', src)));
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    root: fileURLToPath(new URL('../', import.meta.url)),
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{
      name: 'widget-entry',
      resolveId: (id: string) => (id.endsWith('widget-entry') ? entry : undefined),
      load: (id: string) => (id === entry
        ? `import { createElement } from 'react'; import { createRoot } from 'react-dom/client'; import { WidgetView } from ${component};
           createRoot(document.getElementById('row-0')).render(createElement(WidgetView, { widget: { title: 'Drawing', code: '<p>Drawn</p>' }, onPrompt() {} }));`
        : undefined),
    }],
    build: { write: false, minify: false, lib: { entry: 'widget-entry', formats: ['iife'], name: 'WidgetTest' } },
  });
  const [bundle] = [result].flat() as { output: { type: string; code?: string }[] }[];
  return bundle!.output.find((file) => file.type === 'chunk')!.code!;
}

test('a drawn widget is hidden with its conversation while a document tab is open', { skip }, async () => {
  const p = await page(0);
  await p.addScriptTag({ content: await widgetScript() });
  // The frame is hidden until it reports its height; wait for that, or a frame never measured would pass.
  await p.waitForFunction(() => {
    const frame = document.querySelector('.widget-card iframe');
    return frame && getComputedStyle(frame).visibility === 'visible';
  }, undefined, { timeout: 10_000 });
  const parked = (value: boolean) => p.evaluate((value: boolean) => {
    document.querySelector<HTMLElement>('.conversation')!.dataset.parked = String(value);
    return getComputedStyle(document.querySelector('.widget-card iframe')!).visibility;
  }, value);
  assert.equal(await parked(true), 'hidden', 'it does not show over the document');
  assert.equal(await parked(false), 'visible', 'it is back with the conversation');
});
