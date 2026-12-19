// `kestrel node browser` in a real terminal (docs/designs/factories.md, section 15): installs the headless Chromium the
// `browser_*` tools drive on this node, at the pin the bundle carries, with Playwright's own installer pointed at
// Kestrel's folder, after one yes. What is left is the node's own answer (`status`, shared/node-browser-state.ts), so a
// second run says it is there and does nothing more than ask it whether it starts. The system libraries the browser
// needs are checked after the install, by asking the installed browser (`browserLibrariesOf`); installing them needs an
// administrator, so they are only shown here, with the exact command (`kestrel node configure` offers to run it). The
// running node needs no word of the install: the tools look for the browser at every call.
import { homedir } from 'node:os';
import { nodeAgentsEnv } from '@kestrel/agent-host/agents/kestrel-agents';
import { hostPlatform } from '@kestrel/agent-host/host';
import { browserLibrariesHere, installBrowser, type BrowserInstallDeps } from './browser-install.ts';
import { browserPin, locateNodeBrowser, playwrightCli } from '../headless-browser/locate.ts';
import { browserFolder, type BrowserPin } from '@kestrel/agent-contract/shared/node-browser';
import { BROWSER_LIBRARIES_UNKNOWN, BROWSER_LIBRARIES_UNTIL_INSTALLED, nodeBrowserStatus, WITHOUT_BROWSER, BROWSER_CANNOT_START, type BrowserLibrariesHere, type NodeBrowserStatus } from '@kestrel/agent-contract/shared/node-browser-state';
import type { JoinStep } from '@kestrel/agent-contract/shared/node-commands';
import { BROWSER_LIBRARIES_BY_HAND } from '../shared/node-configure.ts';
import { lastLinesOf } from '@kestrel/agent-contract/shared/node-agents';
import type { ChecklistIo } from './agents-checklist.ts';
import { saidYes } from './agents-checklist.ts';
import { runProgram } from './agents-programs.ts';
import { onPath, terminalIo, type NestedIn } from './agents-terminal.ts';
import type { BrowserArgs } from './args.ts';
import { askNode, nodeAnswers } from './client.ts';
import { nodeSocketPath } from './socket-path.ts';

/** The section configure draws it under. */
export const BROWSER_SECTION: JoinStep = 5;

export interface BrowserChecklistDeps {
  /** The browser as the running node sees it (its Browser setting included); null when no node answers. */
  fromNode(): Promise<NodeBrowserStatus | null>;
  /** The browser as this terminal sees it, the pinned one only (no node to ask for the setting). */
  here(): NodeBrowserStatus;
  pin: BrowserPin | null;
  /** `~/.kestrel/browser`, as said to the person. */
  folder: string;
  /** `libraries` asks the browser the node would use now whether it starts (the pinned one, as this terminal finds it). */
  install: Pick<BrowserInstallDeps, 'cli'> & { libraries: () => Promise<BrowserLibrariesHere>; run: () => ReturnType<typeof installBrowser> };
}

/** The checklist: said and asked through `io`, under `section`. Resolves with the exit code: 0 there, 1 not. Pure but for `deps`. */
export async function runBrowserChecklist(deps: BrowserChecklistDeps, io: ChecklistIo, options: { unattended: boolean; section: JoinStep }): Promise<number> {
  const step = options.section;
  const say = (kind: 'heading' | 'line' | 'wait' | 'done' | 'problem' | 'quote', text: string) => io.say({ event: 'say', step, kind, text });
  say('heading', 'Browser');
  const now = (await deps.fromNode()) ?? deps.here();
  if (now.ready) {
    say('done', now.source === 'setting' ? `The browser tools drive ${now.program} (the node's Browser setting).` : `Chromium ${now.version ?? ''} is installed in ${deps.folder}.`.replace('  ', ' '));
    // A browser the Browser setting names is the user's own: its libraries are not Kestrel's to check.
    return now.source === 'setting' || sayLibraries(await deps.install.libraries(), say, io, step) ? 0 : 1;
  }
  // The Browser setting names a program that is not there: the pinned one would not be used, so it is not installed.
  if (now.program && !now.program.startsWith(deps.folder)) return say('problem', now.why ?? 'No browser.'), 1;
  if (!deps.pin || !deps.install.cli) {
    say('problem', `${now.why ?? 'No browser.'} This node's bundle carries no browser pin or installer; upgrading it (kestrel upgrade) brings them.`);
    return 1;
  }
  say('line', `The browser tools (browser_navigate and the rest) drive a headless Chromium here. ${WITHOUT_BROWSER}`);
  say('line', BROWSER_LIBRARIES_UNTIL_INSTALLED);
  say('line', `Kestrel installs Chromium ${deps.pin.browserVersion} into ${deps.folder} with Playwright's own installer: never globally, never with sudo. It downloads about 100 MB.`);
  if (!options.unattended) {
    const answer = await io.ask(step, 'Install it now? [Y/n] ');
    if (answer === null) return 1;
    if (answer.trim() !== '' && !saidYes(answer)) return say('line', `Skipped. "kestrel node browser" installs it later.`), 1;
  }
  say('wait', 'Installing the browser…');
  const done = await deps.install.run();
  io.ran();
  if (!done.ok) {
    say('problem', `Playwright's installer did not finish: ${done.reason}${done.output ? ' The last lines it printed:' : ''}`);
    for (const line of lastLinesOf(done.output, 8)) say('quote', line);
    return 1;
  }
  const after = deps.here();
  if (!after.ready) return say('problem', `The installer finished, but the browser is not where Kestrel looks for it. ${after.why ?? ''}`.trim()), 1;
  say('done', `Installed Chromium ${deps.pin.browserVersion} in ${deps.folder}.`);
  if (!sayLibraries(await deps.install.libraries(), say, io, step)) return 1;
  say('done', 'The browser tools work on this node now; it needs no restart.');
  return 0;
}

type Say = (kind: 'heading' | 'line' | 'wait' | 'done' | 'problem' | 'quote', text: string) => void;

/** What asking the installed browser found, said; false when it cannot start for want of libraries. */
function sayLibraries(libraries: BrowserLibrariesHere, say: Say, io: ChecklistIo, step: JoinStep): boolean {
  if (libraries.missing === null && libraries.until !== 'installed') say('line', BROWSER_LIBRARIES_UNKNOWN);
  if (libraries.missing !== true) return true;
  say('problem', BROWSER_CANNOT_START);
  if (libraries.unresolved?.length) say('line', `It cannot find ${libraries.unresolved.join(', ')}.`);
  if (!libraries.install) return say('line', BROWSER_LIBRARIES_BY_HAND), false;
  say('line', 'Only an administrator can install them; "kestrel node configure" offers to, or run:');
  io.say({ event: 'say', step, kind: 'code', code: libraries.install });
  return false;
}

/** The browser as the running node says it, or null when none answers. Never rejects. */
async function fromNode(path: string): Promise<NodeBrowserStatus | null> {
  if (!(await nodeAnswers(path))) return null;
  const reply = await askNode(path, 'status').catch(() => null);
  return reply?.ok && reply.status?.browser ? reply.status.browser : null;
}

/** What the browser's install is run with, on this terminal. */
export function browserInstallHere(dataDir: string): BrowserInstallDeps {
  const env = nodeAgentsEnv(process.env, dataDir);
  return { run: runProgram, node: process.execPath, cli: playwrightCli(), folder: browserFolder(dataDir), env, cwd: homedir(), platform: hostPlatform(), has: onPath(env) };
}

/** `nested`: inside `kestrel node configure`, drawn under its section. */
export async function browserFromTerminal(home: string, dataDir: string, args: BrowserArgs, nested: NestedIn | null = null): Promise<number> {
  const terminal = process.stdin.isTTY === true && process.stdout.isTTY === true;
  const install = browserInstallHere(dataDir);
  const pin = browserPin(home);
  const platform = hostPlatform();
  const pinned = () => locateNodeBrowser({ dataDir, home, setting: '', platform, arch: process.arch, pin });
  return runBrowserChecklist(
    {
      fromNode: () => fromNode(nodeSocketPath(dataDir)),
      here: () => nodeBrowserStatus(pinned(), platform),
      pin,
      folder: install.folder,
      install: { cli: install.cli, libraries: () => browserLibrariesHere(install, pinned()), run: () => installBrowser(install) },
    },
    nested?.io ?? terminalIo(),
    { unattended: args.yes || !terminal, section: nested ? BROWSER_SECTION : 0 },
  );
}
