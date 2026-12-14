// What each agent browser call does to a page, for both browsers Kestrel drives: the pane's <webview> in a window
// (ui/src/browserOps.ts) and a worker node's headless Chromium (server/src/headless-browser/). Each gives a small driver
// over its page; the scripts that read and act on the page, and the checks on what they return, are
// shared/browser-scripts.ts. So the numbered elements, the password rule and every answer are the same on both: one
// function performs every op, and only how a script is run, text is typed and a picture is taken differ.
// Results go back as data; what a page returns is clipped and checked first and is never acted on by Kestrel.
import { checkBrowserUrl, NO_PAGE, READ_DEFAULT_CHARS, READ_MAX_CHARS, type BrowserGuard, type BrowserOp, type ConsoleEntry, type NavigateResult, type PageInfo } from './browser.ts';
import { clickScript, describeElement, focusForTypingScript, parseAct, parseRead, readScript, settleTypedScript, submitScript } from './browser-scripts.ts';

/** A picture of the visible page. */
export interface PagePicture {
  mediaType: string;
  /** base64 */
  data: string;
  width: number;
  height: number;
  /** Where it was also kept as a file, for `send_file`: a node's browser, which nobody watches live. */
  savedAs?: string;
}

/** One session's page, as the calls see it. Every method that fails throws an Error whose message is the reason. */
export interface PageDriver {
  /** There is a page to run scripts in (false before the first `browser_navigate`). */
  hasPage(): boolean;
  /** The property the page-side element map lives under (see browser-scripts.ts). */
  readonly refKey: string;
  info(): PageInfo;
  /** Load an address (making the page if there is none yet) and wait for it, up to 20 seconds. */
  open(url: string): Promise<NavigateResult>;
  /** Run one of browser-scripts.ts's expressions in the page and return what it returned. */
  run(script: string): Promise<unknown>;
  /** Type text into the focused element as real input. May fail quietly: what landed is checked afterwards. */
  insertText(text: string): Promise<void>;
  /** A real Enter key on the focused element; throws when keys cannot be sent (a script submit is used then). */
  pressEnter(): Promise<void>;
  /** After a click or Enter: wait for a load it started, briefly. */
  settle(): Promise<void>;
  /** The visible page as a picture. */
  picture(): Promise<PagePicture>;
  console(): readonly ConsoleEntry[];
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function needPage(driver: PageDriver): void {
  if (!driver.hasPage()) throw new Error(NO_PAGE);
}

/** Run a page script; a page that throws or has gone away is a plain reason. */
async function inPage(driver: PageDriver, script: string): Promise<unknown> {
  try {
    return await driver.run(script);
  } catch (error) {
    throw new Error(`The page did not run Kestrel's script: ${errorText(error)}`);
  }
}

/** Perform one call. Throws an Error whose message is the reason to give the agent. */
export async function performOp(driver: PageDriver, op: BrowserOp, args: Record<string, unknown>, guard: BrowserGuard): Promise<object> {
  switch (op) {
    case 'navigate':
      return navigate(driver, args, guard);
    case 'read':
      return read(driver, args);
    case 'click':
      return click(driver, args);
    case 'type':
      return type(driver, args);
    case 'screenshot':
      return screenshot(driver);
    case 'console':
      return { ...driver.info(), entries: driver.console() };
  }
}

async function navigate(driver: PageDriver, args: Record<string, unknown>, guard: BrowserGuard): Promise<NavigateResult> {
  // Checked by the server already; checked again here, where the page is.
  const checked = checkBrowserUrl(typeof args.url === 'string' ? args.url : '', guard);
  if (!checked.ok) throw new Error(checked.reason);
  return driver.open(checked.url);
}

async function read(driver: PageDriver, args: Record<string, unknown>): Promise<object> {
  needPage(driver);
  const max = typeof args.maxChars === 'number' ? Math.min(READ_MAX_CHARS, Math.max(1, Math.floor(args.maxChars))) : READ_DEFAULT_CHARS;
  const parsed = parseRead(await inPage(driver, readScript(driver.refKey, max)), max);
  return { ...parsed, more: parsed.moreElements };
}

const refFrom = (args: Record<string, unknown>) => (typeof args.ref === 'number' && Number.isSafeInteger(args.ref) ? args.ref : 0);

async function click(driver: PageDriver, args: Record<string, unknown>): Promise<object> {
  needPage(driver);
  const ref = refFrom(args);
  const outcome = parseAct(await inPage(driver, clickScript(driver.refKey, ref)));
  if (!outcome.ok) return { ...driver.info(), outcome };
  await driver.settle();
  return { ...driver.info(), outcome, done: `Clicked ${describeElement(ref, outcome.role, outcome.name)}` };
}

async function type(driver: PageDriver, args: Record<string, unknown>): Promise<object> {
  needPage(driver);
  const ref = refFrom(args);
  const text = typeof args.text === 'string' ? args.text : '';
  // The password rule is the script's: a password field is refused before anything is typed.
  const ready = parseAct(await inPage(driver, focusForTypingScript(driver.refKey, ref, text)));
  if (!ready.ok) return { ...driver.info(), outcome: ready };
  const what = describeElement(ref, ready.role, ready.name);
  if (ready.selected) return { ...driver.info(), outcome: ready, done: `Chose "${text}" in ${what}` };
  // Real text input first, so the page sees typing; if it did not land, set the value directly.
  await driver.insertText(text).catch(() => undefined);
  const settled = parseAct(await inPage(driver, settleTypedScript(driver.refKey, ref, text)));
  if (!settled.ok) return { ...driver.info(), outcome: settled };
  if (args.submit === true) {
    await pressEnter(driver, ref);
    await driver.settle();
  }
  return { ...driver.info(), outcome: ready, done: `Typed ${text.length} character${text.length === 1 ? '' : 's'} into ${what}${args.submit === true ? ' and pressed Enter' : ''}` };
}

/** A real Enter key, so the page submits the way it would for a person; a script submit if keys cannot be sent. */
async function pressEnter(driver: PageDriver, ref: number): Promise<void> {
  try {
    await driver.pressEnter();
  } catch {
    await inPage(driver, submitScript(driver.refKey, ref));
  }
}

async function screenshot(driver: PageDriver): Promise<object> {
  needPage(driver);
  const picture = await driver.picture();
  return { ...driver.info(), ...picture };
}
