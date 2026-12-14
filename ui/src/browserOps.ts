// What each agent browser call does to the session's pane. The pane (BrowserPane.tsx) gives a
// small driver over its <webview>; every op is performed by the one function both browsers share
// (@kestrel/server/browser-perform, which a worker node's headless browser uses too), so the
// answers are the same on both. Only how a script runs, text is typed and a picture is taken is
// the webview's own, here.
import { NO_PAGE, type BrowserGuard, type BrowserOp, type ConsoleEntry, type NavigateResult, type PageInfo } from '@kestrel/server/browser';
import { performOp as performOnPage, type PageDriver } from '@kestrel/server/browser-perform';

/** The parts of Electron's <webview> element the pane uses. Its methods work only after `dom-ready`. */
export interface WebviewElement extends HTMLElement {
  loadURL(url: string): Promise<void>;
  getURL(): string;
  getTitle(): string;
  isLoading(): boolean;
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  reload(): void;
  stop(): void;
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
  insertText(text: string): Promise<void>;
  sendInputEvent(event: { type: 'keyDown' | 'keyUp' | 'char'; keyCode: string }): Promise<void>;
  getWebContentsId(): number;
}

/** One session's pane, as the calls see it. */
export interface PaneDriver {
  /** The page, once it can take calls; null before the first page. */
  page(): WebviewElement | null;
  /** The property the page-side element map lives under (see browser-scripts.ts). */
  readonly refKey: string;
  info(): PageInfo;
  /** Load an address (making the page if there is none yet) and wait for it, up to 20 seconds. */
  open(url: string): Promise<NavigateResult>;
  /** After a click or Enter: wait for a load it started, briefly. */
  settle(): Promise<void>;
  /** The pane is on screen and painted, so a picture shows the page. */
  painted(): Promise<void>;
  console(): readonly ConsoleEntry[];
}

/** The pane's webview as the shared performer drives it. */
function webviewDriver(pane: PaneDriver): PageDriver {
  const page = (): WebviewElement => {
    const p = pane.page();
    if (!p) throw new Error(NO_PAGE);
    return p;
  };
  return {
    hasPage: () => pane.page() !== null,
    refKey: pane.refKey,
    info: () => pane.info(),
    open: (url) => pane.open(url),
    run: (script) => page().executeJavaScript(script, true),
    insertText: (text) => page().insertText(text),
    pressEnter: async () => {
      for (const type of ['keyDown', 'char', 'keyUp'] as const) await page().sendInputEvent({ type, keyCode: type === 'char' ? '\r' : 'Enter' });
    },
    settle: () => pane.settle(),
    picture: async () => {
      const capture = window.kestrelShell?.captureBrowser;
      if (!capture) throw new Error('This version of the desktop app cannot take pictures of the browser pane.');
      await pane.painted();
      const picture = await capture(page().getWebContentsId());
      if (!picture) throw new Error('The browser pane could not take a picture of the page.');
      return picture;
    },
    console: () => pane.console(),
  };
}

/** Perform one call. Throws an Error whose message is the reason to give the agent. */
export function performOp(pane: PaneDriver, op: BrowserOp, args: Record<string, unknown>, guard: BrowserGuard): Promise<object> {
  return performOnPage(webviewDriver(pane), op, args, guard);
}
