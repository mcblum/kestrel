// One suite, run against both of the browser tools' backends (docs/designs/factories.md, section 15): the window's pane,
// reached through BrowserBridge's messages, and a worker node's headless Chromium (headless-browser/). The tools'
// inputs, the numbered elements, the answers and the refusals must be the same on both.
//
// The part that needs no browser runs everywhere. The part that drives a real page needs a headless Chromium: the
// pinned one (`kestrel node browser`'s, or Playwright's installer run by hand), or KESTREL_TEST_CHROMIUM naming one. With
// none it is skipped and says why, except where KESTREL_REQUIRE_BROWSER_TESTS is set (CI's test-browser), where it fails. The window's side has no Electron here, so its stand-in answers each request the way
// the pane does, with the one shared performer (shared/browser-perform.ts) over a real page: what is held equal is
// everything from the tool call to the answer, through the bridge's messages.
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { BrowserBridge, type BridgeTimers } from './browser-bridge.ts';
import { BrowserTools, type BrowserBackend, type BrowserToolHost } from './browser-tools.ts';
import { HeadlessBrowser, MAX_PAGES, IDLE_MS, type HeadlessTimers } from './headless-browser/headless.ts';
import { browserPin } from './headless-browser/locate.ts';
import { pinnedBrowserProgram } from '@kestrel/agent-contract/computers';
import { platformOf } from '@kestrel/agent-contract/core';

const SERVER_PORT = 4317;
const GUARD = { serverPort: SERVER_PORT, appOrigins: ['http://127.0.0.1:5173'] };

/** A headless Chromium for the real-page part, or null with the reason it is skipped. */
function testChromium(): { program: string } | { skip: string } {
  const named = process.env.KESTREL_TEST_CHROMIUM;
  if (named) return existsSync(named) ? { program: named } : { skip: `KESTREL_TEST_CHROMIUM names ${named}, which is not there.` };
  const pin = browserPin(homedir());
  if (!pin) return { skip: 'No browser pin could be read (playwright-core is not installed).' };
  const caches = [process.env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), 'Library', 'Caches', 'ms-playwright'), join(homedir(), '.cache', 'ms-playwright'), process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ms-playwright') : undefined];
  for (const folder of caches) {
    const program = folder ? pinnedBrowserProgram(folder, pin, platformOf(process.platform), process.arch) : null;
    if (program && existsSync(program)) return { program };
  }
  return { skip: `No headless Chromium ${pin.browserVersion} is installed for these tests. Install it with: node server/node_modules/playwright-core/cli.js install --only-shell chromium (or set KESTREL_TEST_CHROMIUM).` };
}

type Kind = 'pane' | 'node';

interface Rig {
  host: BrowserToolHost;
  headless: HeadlessBrowser;
  shots: string;
  close(): Promise<void>;
}

const instantTimers: BridgeTimers = { set: () => 0, clear: () => undefined };

/** The node's backend; `launch` is never reached by the part that needs no browser. */
function nodeBackend(program: string | null, timers?: HeadlessTimers): { headless: HeadlessBrowser; shots: string } {
  const shots = mkdtempSync(join(tmpdir(), 'kb-shots-'));
  const headless = new HeadlessBrowser({
    program: () => program ?? { refused: 'no browser in this test' },
    name: () => 'Worker node 1',
    shotsDir: (id) => join(shots, id),
    ...(timers ? { timers } : {}),
  });
  return { headless, shots };
}

/**
 * The tools as each kind serves them. `pane`: a window on the bridge's messages, which performs each op with the shared
 * performer over a real page (a headless one stands in for the webview). `node`: the headless backend itself.
 */
function rig(kind: Kind, program: string | null): Rig {
  const { headless, shots } = nodeBackend(program);
  let backend: BrowserBackend = headless;
  if (kind === 'pane') {
    const bridge = new BrowserBridge({ timers: instantTimers });
    const connection = bridge.connect((payload) => {
      const m = payload as { requestId: string; sessionId: string; op: Parameters<HeadlessBrowser['request']>[1]; args: Record<string, unknown> };
      void headless.request(m.sessionId, m.op, m.args, 60_000).then((outcome) => connection.message({ type: 'browser-response', requestId: m.requestId, ...outcome }));
    });
    connection.message({ type: 'browser-serve', sessionId: 's1', capable: true });
    backend = bridge;
  }
  const tools = new BrowserTools(backend, { notice: () => undefined });
  tools.protect(GUARD);
  return { host: tools.hostFor('s1'), headless, shots, close: async () => (await headless.shutdown(), rmSync(shots, { recursive: true, force: true })) };
}

describe.each(['pane', 'node'] as const)('the browser tools, %s', (kind) => {
  test('refuse the same inputs, with the same words, before any browser is asked', async () => {
    const r = rig(kind, null);
    const said = [
      await r.host.browserNavigate({ url: '' }),
      await r.host.browserNavigate({ url: 'file:///etc/hosts' }),
      await r.host.browserNavigate({ url: 'javascript:alert(1)' }),
      await r.host.browserNavigate({ url: `http://localhost:${SERVER_PORT}/api/state` }),
      await r.host.browserNavigate({ url: 'http://127.0.0.1:5173/' }),
      await r.host.browserClick({ ref: 0 }),
      await r.host.browserType({ ref: 1 } as { ref: number; text: string }),
      await r.host.browserType({ ref: 1, text: 'x'.repeat(10_001) }),
    ];
    expect(said.every((s) => s.isError)).toBe(true);
    expect(said.map((s) => s.text)).toEqual([
      'url is empty. Give the full address, like https://example.com.',
      'file: addresses are not opened in the browser pane. Read local files with your own file tools.',
      'javascript: addresses are not opened. Use browser_click and browser_type to act on the page.',
      "That address is Kestrel's own server. The browser pane does not open Kestrel's API.",
      "That address is Kestrel's own interface. The browser pane does not open Kestrel itself.",
      'ref must be the number of an element from the last browser_read, like 3.',
      'text is required: what to type into the field.',
      'text is longer than 10000 characters.',
    ]);
    await r.close();
  });

  test('before anything is loaded: reading says to navigate first, and the console is empty', async () => {
    const r = rig(kind, null);
    expect(await r.host.browserRead({})).toEqual({ isError: true, text: 'No page is open in the browser pane. Call browser_navigate first.' });
    expect((await r.host.browserConsole()).text).toBe('No console messages or page errors yet. Page: (no address)');
    await r.close();
  });
});

// ---- a real page ------------------------------------------------------------------------------------------------

const chromium = testChromium();
const skip = 'skip' in chromium ? chromium.skip : null;
if (skip && process.env.KESTREL_REQUIRE_BROWSER_TESTS) throw new Error(skip);
if (skip) console.info(`[browser-contract] the real-page part is skipped: ${skip}`);

const PAGE = `<!doctype html><title>Contract</title><h1>Hello</h1>
<a href="/next">Next page</a>
<label>Name <input id="n"></label>
<label>Password <input type="password" id="p"></label>
<button onclick="document.getElementById('out').textContent = 'Clicked ' + document.getElementById('n').value; console.log('clicked')">Go</button>
<button onclick="for (let i = 0; i < 6; i++) window.open('/next', '_blank')">Many</button>
<p id="out"></p>
<script>console.warn('loaded')</script>`;

describe.skipIf(skip !== null)('the browser tools on a real page', () => {
  let server: Server;
  let base = '';

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/hop') return void res.writeHead(302, { location: '/next' }).end();
      if (req.url === '/to-kestrel') return void res.writeHead(302, { location: `http://127.0.0.1:${SERVER_PORT}/api/state` }).end();
      res.setHeader('content-type', 'text/html');
      res.end(req.url === '/next' ? '<title>Next</title><p>Second page</p>' : PAGE);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  /** One walk through the page: every answer, in order, with the picture's bytes left out. */
  async function walk(kind: Kind): Promise<unknown[]> {
    const r = rig(kind, (chromium as { program: string }).program);
    try {
      const answers: unknown[] = [];
      const say = (result: { text: string; isError?: boolean; image?: { mediaType: string } }) => answers.push({ text: result.text.replace(/screenshot-\d+\.png/, 'screenshot-N.png').replace(r.shots, '<shots>'), isError: result.isError === true, image: result.image?.mediaType ?? null });
      say(await r.host.browserNavigate({ url: base }));
      say(await r.host.browserRead({}));
      say(await r.host.browserType({ ref: 3, text: 'secret' }));
      say(await r.host.browserType({ ref: 2, text: 'Dana' }));
      say(await r.host.browserClick({ ref: 4 }));
      say(await r.host.browserRead({}));
      say(await r.host.browserScreenshot());
      const console = await r.host.browserConsole();
      answers.push({ console: console.text.split('\n').filter((l) => l.startsWith('[')).map((l) => l.replace(/ \d\d:\d\d:\d\d /, ' ').replace(/ \(.*\)$/, '')) });
      return answers;
    } finally {
      await r.close();
    }
  }

  test('both give the same answers, numbered elements and refusals, step for step', async () => {
    const [pane, node] = [await walk('pane'), await walk('node')];
    expect(pane).toEqual(node);
    const text = (i: number) => (node[i] as { text: string }).text;
    expect(text(0)).toBe(`Loaded: ${base}\nTitle: Contract`);
    expect(text(1)).toContain('[1] link "Next page" → ');
    expect(text(1)).toContain('[2] textbox "Name" type=text');
    expect(text(1)).toContain('[3] textbox "Password" type=password');
    expect(text(1)).toContain('[4] button "Go"');
    // The password rule is the pane's: refused, the user is asked to type it themselves.
    expect(node[2]).toMatchObject({ isError: true, text: expect.stringContaining('is a password field. Kestrel does not type passwords') });
    expect(text(3)).toBe(`Typed 4 characters into [2] textbox "Name".\nNow at: ${base}\nTitle: Contract`);
    expect(text(4)).toBe(`Clicked [4] button "Go".\nNow at: ${base}\nTitle: Contract`);
    expect(text(5)).toContain('Clicked Dana');
    expect(node[6]).toMatchObject({ isError: false, image: 'image/png', text: expect.stringContaining('call send_file with <shots>') });
    expect((node[7] as { console: string[] }).console).toEqual(['[warning] loaded', '[info] clicked']);
  }, 60_000);

  test("a page cannot redirect the node's browser to Kestrel's own server, and file: is never loaded", async () => {
    const r = rig('node', (chromium as { program: string }).program);
    try {
      const sent = await r.host.browserNavigate({ url: `${base}to-kestrel` });
      expect(sent.isError).toBe(true);
      expect(sent.text).toMatch(/^The page did not load: /);
      expect((await r.host.browserConsole()).text).toContain("Kestrel did not load http://127.0.0.1:4317/api/state: That address is Kestrel's own server.");
      // An ordinary redirect is still followed: only its target is held to the rule.
      const hopped = await r.host.browserNavigate({ url: `${base}hop` });
      expect(hopped.text).toBe(`Loaded: ${base}next\nTitle: Next`);
      expect(await r.host.browserNavigate({ url: 'file:///etc/hosts' })).toMatchObject({ isError: true, text: expect.stringMatching(/^file: addresses are not opened/) });
    } finally {
      await r.close();
    }
  }, 60_000);

  test('keeps each session to its bound of pages, and its screenshots to files send_file can take', async () => {
    const r = rig('node', (chromium as { program: string }).program);
    try {
      await r.host.browserNavigate({ url: base });
      await r.host.browserRead({});
      await r.host.browserClick({ ref: 5 });
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const pages = (r.headless as unknown as { tabs: Map<string, Promise<{ pages: unknown[] }>> }).tabs.get('s1');
      expect((await pages!).pages.length).toBeLessThanOrEqual(MAX_PAGES);
      await r.host.browserScreenshot();
      expect(readdirSync(join(r.shots, 's1')).filter((f) => f.endsWith('.png'))).toHaveLength(1);
    } finally {
      await r.close();
    }
  }, 60_000);

  test('closes a session’s browser when it is no longer live, when it is idle, and every one when the node stops', async () => {
    let now = 1_000;
    const timers: HeadlessTimers = { now: () => now, every: () => () => undefined };
    const { headless, shots } = nodeBackend((chromium as { program: string }).program, timers);
    try {
      const go = (id: string) => headless.request(`session:${id}`, 'navigate', { url: base }, 30_000);
      expect((await go('a')).ok).toBe(true);
      expect((await go('b')).ok).toBe(true);
      expect(headless.openSessions().sort()).toEqual(['a', 'b']);
      await headless.keepOnly(new Set(['b']));
      expect(headless.openSessions()).toEqual(['b']);
      now += IDLE_MS;
      await headless.sweepNow();
      expect(headless.openSessions()).toEqual([]);
      expect((await go('c')).ok).toBe(true);
      await headless.shutdown();
      expect(headless.openSessions()).toEqual([]);
      expect(await go('c')).toEqual({ ok: false, error: 'Worker node 1 is stopping; its browser is closed.' });
      // Only a session's own browser is reachable, as on the pane.
      expect(await headless.request('project:p1', 'read', {}, 1000)).toEqual({ ok: false, error: 'Kestrel’s browser tools only reach the calling session’s own browser.' });
    } finally {
      await headless.shutdown();
      rmSync(shots, { recursive: true, force: true });
    }
  }, 60_000);
});
