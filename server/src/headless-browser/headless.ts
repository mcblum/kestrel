// A worker node's browser (docs/designs/factories.md, sections 5, 14 and 15): the `browser_*` tools' backend on a
// computer with no window. One headless Chromium per node, driven by `playwright-core` (borrowed, not built: Kestrel
// writes no automation of its own beyond calling it), one browser context per session (its own cookies and storage,
// like the pane's partition), at most `MAX_PAGES` pages in it, closed when the session is archived, after `IDLE_MS`
// without a call, or when the node stops. Every op is performed by the same function the pane's is
// (shared/browser-perform.ts), with the same page scripts, so a session gets the same numbered elements, answers and
// refusals as on a desktop. Nobody watches it live: a screenshot is also kept as a file the agent can hand over with
// `send_file`.
//
// What it may reach is the pane's rule and no wider (shared/browser.ts `checkBrowserUrl`): http and https anywhere a
// session's own commands may go, never Kestrel's own server or interface, and never a `file:` address. The rule is
// checked on every request the page makes, not only the address the agent asked for, so a page cannot send it there.
import { keepScreenshot } from '../browser-shots.ts';
import type { Browser, BrowserContext, Page, Route } from 'playwright-core';
import type { BridgeOutcome } from '../browser-bridge.ts';
import { ONLY_OWN_SESSION } from '../browser-bridge.ts';
import type { BrowserBackend } from '../browser-tools.ts';
import { appendConsole, checkBrowserUrl, consoleLevel, NAVIGATE_WAIT_MS, NO_PAGE, type BrowserGuard, type BrowserOp, type ConsoleEntry, type NavigateResult } from '../shared/browser.ts';
import { performOp, type PageDriver, type PagePicture } from '../shared/browser-perform.ts';
import { refStoreKey } from '../shared/browser-scripts.ts';
import { parseScope } from '@kestrel/agent-contract/shared/scope';

/** Pages one session may have open at once (popups included); the oldest that is not in front is closed past it. */
export const MAX_PAGES = 4;
/** Sessions with a browser open at once; the one used longest ago is closed past it. */
export const MAX_SESSIONS = 6;
/** A session's browser unused this long is closed; the next call opens a fresh one. */
export const IDLE_MS = 15 * 60_000;
/** How often idle browsers are looked for. */
const SWEEP_MS = 60_000;
/** After a click or Enter, how long a load it started is waited for. */
const SETTLE_MS = 5_000;
/** How long a failed load waits for Chromium's error page, which would otherwise cut short the next navigation. */
const ERROR_PAGE_MS = 2_000;
/** The page's size: the pane's at a common desktop width, under the width pictures are scaled to. */
export const VIEWPORT = { width: 1280, height: 800 } as const;
/** Screenshots kept per session, newest first; older ones are deleted. */
const LAUNCH_ERROR_CHARS = 600;

/** The clock and the sweep, injected so tests run without waiting. */
export interface HeadlessTimers {
  now(): number;
  every(fn: () => void, ms: number): () => void;
}

const realTimers: HeadlessTimers = {
  now: () => Date.now(),
  every: (fn, ms) => {
    const t = setInterval(fn, ms);
    t.unref?.();
    return () => clearInterval(t);
  },
};

export interface HeadlessOptions {
  /** The browser program to launch (the one rule, shared/node-browser-state.ts), or why there is none. */
  program(): string | { refused: string };
  /** This node, as other devices call it: what a failure names. */
  name(): string;
  /** Where a session's screenshots are kept: a folder `send_file` accepts (Kestrel's scratch folder). */
  shotsDir(sessionId: string): string;
  /** Tests: Chromium launched another way. Default: playwright-core's, headless, from `program`. */
  launch?(program: string): Promise<Browser>;
  timers?: HeadlessTimers;
}

interface Tab {
  context: BrowserContext;
  pages: Page[];
  current: Page | null;
  titles: WeakMap<Page, string>;
  log: ConsoleEntry[];
  lastUsed: number;
  readonly refKey: string;
  /** Calls to one session run one at a time, as the pane's do. */
  queue: Promise<unknown>;
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const firstLines = (text: string): string => text.split('\n').filter((l) => l.trim()).slice(0, 6).join(' ').slice(0, LAUNCH_ERROR_CHARS);

/** Playwright's own launch of a browser program, headless; Kestrel handles the node's signals itself. */
async function launchChromium(program: string): Promise<Browser> {
  const { chromium } = await import('playwright-core');
  return chromium.launch({ executablePath: program, headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false, args: ['--disable-dev-shm-usage'] });
}

export class HeadlessBrowser implements BrowserBackend {
  private browser: Promise<Browser> | null = null;
  private readonly tabs = new Map<string, Promise<Tab>>();
  private guard: BrowserGuard = {};
  private readonly timers: HeadlessTimers;
  private readonly stopSweep: () => void;
  private closed = false;

  constructor(private readonly options: HeadlessOptions) {
    this.timers = options.timers ?? realTimers;
    this.stopSweep = this.timers.every(() => void this.sweep(), SWEEP_MS);
  }

  /** Kestrel's own server port and UI origins: never opened, and never asked for by a page. */
  protect(guard: BrowserGuard): void {
    this.guard = { ...guard };
  }

  /** The sessions with a browser open now. */
  openSessions(): string[] {
    return [...this.tabs.keys()];
  }

  request(sessionId: string, op: BrowserOp, args: Record<string, unknown>, timeoutMs: number): Promise<BridgeOutcome> {
    const scope = parseScope(sessionId);
    if (scope?.kind !== 'session') return Promise.resolve({ ok: false, error: ONLY_OWN_SESSION });
    if (this.closed) return Promise.resolve({ ok: false, error: `${this.here()} is stopping; its browser is closed.` });
    const id = scope.id;
    return this.withTab(id, op, (tab) => this.perform(id, tab, op, args), timeoutMs);
  }

  /** Close one session's browser (archived, deleted). Its screenshots stay: a card may show one. */
  async close(sessionId: string): Promise<void> {
    const tab = this.tabs.get(sessionId);
    if (!tab) return;
    this.tabs.delete(sessionId);
    await tab.then((t) => t.context.close()).catch(() => undefined);
    await this.closeBrowserIfUnused();
  }

  /** Close the browsers of sessions not in `live` (archived or deleted since). */
  async keepOnly(live: ReadonlySet<string>): Promise<void> {
    await Promise.all(this.openSessions().filter((id) => !live.has(id)).map((id) => this.close(id)));
  }

  /** The node stops: every browser closes, and no call opens another. */
  async shutdown(): Promise<void> {
    this.closed = true;
    this.stopSweep();
    await Promise.all(this.openSessions().map((id) => this.close(id)));
    const browser = this.browser;
    this.browser = null;
    await browser?.then((b) => b.close()).catch(() => undefined);
  }

  private here(): string {
    return this.options.name().trim() || 'This worker node';
  }

  /** Runs `work` on the session's browser, after its earlier calls, within `timeoutMs`. Never rejects. */
  private withTab(id: string, op: BrowserOp, work: (tab: Tab) => Promise<object>, timeoutMs: number): Promise<BridgeOutcome> {
    return new Promise((resolve) => {
      let settled = false;
      const settle = (outcome: BridgeOutcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(outcome);
      };
      const timer = setTimeout(() => settle({ ok: false, error: `The browser on ${this.here()} did not answer within ${Math.round(timeoutMs / 1000)} seconds.` }), timeoutMs);
      timer.unref?.();
      this.tab(id, op)
        .then((tab) => {
          // Nothing loaded yet: the pane's answers (an empty console, else "navigate first").
          if (!tab) return settle(op === 'console' ? { ok: true, result: { url: '', title: '', entries: [] } } : { ok: false, error: NO_PAGE });
          tab.lastUsed = this.timers.now();
          const run = tab.queue.then(() => work(tab));
          tab.queue = run.catch(() => undefined);
          return run.then(
            (result) => settle({ ok: true, result }),
            (error: unknown) => settle({ ok: false, error: errorText(error) }),
          );
        })
        .catch((error: unknown) => settle({ ok: false, error: errorText(error) }));
    });
  }

  /** The session's browser, opened for a navigation; null for any other call when it has none (nothing was loaded). */
  private async tab(id: string, op: BrowserOp): Promise<Tab | null> {
    const open = this.tabs.get(id);
    if (open) return open;
    if (op !== 'navigate') return null;
    const made = this.openTab();
    this.tabs.set(id, made);
    made.catch(() => this.tabs.delete(id));
    await this.limitSessions(id);
    return made;
  }

  private async openTab(): Promise<Tab> {
    const browser = await this.launched();
    const context = await browser.newContext({ viewport: VIEWPORT, acceptDownloads: false, serviceWorkers: 'block' });
    const tab: Tab = { context, pages: [], current: null, titles: new WeakMap(), log: [], lastUsed: this.timers.now(), refKey: refStoreKey(), queue: Promise.resolve() };
    // Every request the page makes is held to the pane's address rule, not only the one the agent asked for.
    await context.route('**/*', async (route) => {
      const request = route.request();
      const url = request.url();
      const checked = checkBrowserUrl(url, this.guard);
      if (!checked.ok) return this.refuse(tab, route, url, checked.reason);
      if (!request.isNavigationRequest()) return route.continue();
      // A route sees only a request's first hop; Chromium follows a redirect without asking it again. So a navigation is
      // fetched one hop at a time and its redirect's target checked here: the hop after it comes back through this route.
      const answer = await route.fetch({ maxRedirects: 0 }).catch(() => null);
      if (!answer) return route.continue();
      const location = answer.status() >= 300 && answer.status() < 400 ? answer.headers()['location'] : undefined;
      if (location) {
        const next = new URL(location, url).href;
        const hop = checkBrowserUrl(next, this.guard);
        if (!hop.ok) return this.refuse(tab, route, next, hop.reason);
      }
      return route.fulfill({ response: answer });
    });
    context.on('page', (page) => this.adopt(tab, page));
    return tab;
  }

  /** The node's one Chromium, launched at the first call and again after it went away. */
  private launched(): Promise<Browser> {
    if (this.browser) return this.browser;
    const program = this.options.program();
    if (typeof program !== 'string') return Promise.reject(new Error(program.refused));
    const starting = (this.options.launch ?? launchChromium)(program).then(
      (browser) => {
        browser.on('disconnected', () => {
          if (this.browser === starting) this.browser = null;
          this.tabs.clear();
        });
        return browser;
      },
      (error: unknown) => {
        if (this.browser === starting) this.browser = null;
        throw new Error(`The browser on ${this.here()} did not start: ${firstLines(errorText(error))} Run "kestrel node configure" there: it checks what the browser needs.`);
      },
    );
    this.browser = starting;
    return starting;
  }

  /** A page the session opened (its first, or a popup): listened to, put in front, and the oldest past the bound closed. */
  private adopt(tab: Tab, page: Page): void {
    if (tab.pages.includes(page)) return;
    tab.pages.push(page);
    tab.current = page;
    page.on('console', (m) => {
      const where = m.location();
      this.note(tab, { level: consoleLevel(m.type()), text: m.text(), ...(where.url ? { source: `${where.url}:${where.lineNumber}` } : {}), at: this.timers.now() });
    });
    page.on('pageerror', (error) => this.note(tab, { level: 'error', text: errorText(error), at: this.timers.now() }));
    page.on('requestfailed', (request) => {
      const failure = request.failure()?.errorText ?? 'failed';
      if (failure.includes('BLOCKED_BY_CLIENT')) return; // said already, with the reason
      this.note(tab, { level: 'error', text: `Failed to load (${failure})`, source: request.url().slice(0, 300), at: this.timers.now() });
    });
    page.on('close', () => {
      tab.pages = tab.pages.filter((p) => p !== page);
      if (tab.current === page) tab.current = tab.pages.at(-1) ?? null;
    });
    const extra = tab.pages.filter((p) => p !== tab.current).slice(0, Math.max(0, tab.pages.length - MAX_PAGES));
    for (const old of extra) void old.close().catch(() => undefined);
  }

  /** A request the address rule refuses: said in the console, with the reason, and never sent. */
  private refuse(tab: Tab, route: Route, url: string, reason: string): Promise<void> {
    this.note(tab, { level: 'error', text: `Kestrel did not load ${url.slice(0, 300)}: ${reason}`, at: this.timers.now() });
    return route.abort('blockedbyclient');
  }

  private note(tab: Tab, entry: ConsoleEntry): void {
    tab.log = appendConsole(tab.log, entry);
  }

  private perform(sessionId: string, tab: Tab, op: BrowserOp, args: Record<string, unknown>): Promise<object> {
    return performOp(this.driver(sessionId, tab), op, args, this.guard);
  }

  /** The session's page as the shared performer drives it. */
  private driver(sessionId: string, tab: Tab): PageDriver {
    const page = (): Page => {
      const p = tab.current;
      if (!p || p.isClosed()) throw new Error(NO_PAGE);
      return p;
    };
    const remember = async () => {
      const p = tab.current;
      if (p && !p.isClosed()) tab.titles.set(p, await p.title().catch(() => ''));
    };
    return {
      hasPage: () => tab.current !== null && !tab.current.isClosed(),
      refKey: tab.refKey,
      info: () => {
        const p = tab.current;
        return p && !p.isClosed() ? { url: p.url(), title: tab.titles.get(p) ?? '' } : { url: '', title: '' };
      },
      open: async (url): Promise<NavigateResult> => {
        if (!tab.current || tab.current.isClosed()) {
          const made = await tab.context.newPage();
          if (!tab.pages.includes(made)) this.adopt(tab, made);
        }
        const timedOut = await page()
          .goto(url, { waitUntil: 'load', timeout: NAVIGATE_WAIT_MS })
          .then(
            () => false,
            async (error: unknown) => {
              if (error instanceof Error && error.name === 'TimeoutError') return true;
              // Chromium commits its own error page after a failed load; waiting for it here keeps it from cutting
              // short the next navigation.
              await page().waitForURL((at) => at.protocol === 'chrome-error:', { timeout: ERROR_PAGE_MS }).catch(() => undefined);
              throw new Error(`The page did not load: ${firstLines(errorText(error))}`);
            },
          );
        await remember();
        return { url: page().url(), title: tab.titles.get(page()) ?? '', timedOut };
      },
      run: async (script) => {
        const value = await page().evaluate(script);
        await remember();
        return value;
      },
      insertText: (text) => page().keyboard.insertText(text),
      pressEnter: () => page().keyboard.press('Enter'),
      settle: async () => {
        await page().waitForLoadState('load', { timeout: SETTLE_MS }).catch(() => undefined);
        await remember();
      },
      picture: async (): Promise<PagePicture> => {
        const bytes = await page().screenshot({ type: 'png' });
        const size = page().viewportSize() ?? VIEWPORT;
        const savedAs = this.keepShot(sessionId, bytes);
        return { mediaType: 'image/png', data: bytes.toString('base64'), width: size.width, height: size.height, ...(savedAs ? { savedAs } : {}) };
      },
      console: () => tab.log,
    };
  }

  /** The picture as a file `send_file` can hand over (browser-shots.ts). Null when it could not be written. */
  private keepShot(sessionId: string, bytes: Buffer): string | null {
    return keepScreenshot(this.options.shotsDir(sessionId), bytes, this.timers.now());
  }

  /** Past `MAX_SESSIONS`, the browser used longest ago (not `keep`) is closed. */
  private async limitSessions(keep: string): Promise<void> {
    if (this.tabs.size <= MAX_SESSIONS) return;
    const used = await Promise.all([...this.tabs].filter(([id]) => id !== keep).map(async ([id, t]) => ({ id, at: await t.then((x) => x.lastUsed, () => 0) })));
    used.sort((a, b) => a.at - b.at);
    for (const { id } of used.slice(0, this.tabs.size - MAX_SESSIONS)) await this.close(id);
  }

  /** Browsers unused for `IDLE_MS` are closed, and Chromium itself when none is left. */
  private async sweep(): Promise<void> {
    const now = this.timers.now();
    for (const [id, made] of [...this.tabs]) {
      const tab = await made.catch(() => null);
      if (tab && now - tab.lastUsed >= IDLE_MS) await this.close(id);
    }
  }

  private async closeBrowserIfUnused(): Promise<void> {
    if (this.tabs.size > 0 || !this.browser) return;
    const browser = this.browser;
    this.browser = null;
    await browser.then((b) => b.close()).catch(() => undefined);
  }

  /** For tests: run the idle sweep now. */
  sweepNow(): Promise<void> {
    return this.sweep();
  }
}
