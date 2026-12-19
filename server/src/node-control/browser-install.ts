// Installing a worker node's browser (docs/designs/factories.md, section 15): Playwright's own installer, run with the
// bundle's Node and pointed at Kestrel's folder (`~/.kestrel/browser`), never globally and never with sudo. Whether the
// system lacks libraries the browser needs is asked of the installed browser itself (`ldd` on its binary, then a quick
// headless launch), only on the person's command (`kestrel node configure`, `kestrel node browser`), never on a timer;
// the rule is `browserLibrariesOf`. Playwright's `install-deps` is only the administrator's command shown when they are
// missing (`kestrel node configure` offers to run it, as it does bubblewrap and socat). Kestrel writes no installer.
import type { RunProgram } from './agents-programs.ts';
import { browserInstallArgs, browserInstallEnv, browserLibrariesCommand } from '@kestrel/agent-contract/shared/node-browser';
import { browserLibrariesOf, unresolvedLibraries, type BrowserLibrariesHere, type BrowserProbe, type NodeBrowser } from '@kestrel/agent-contract/shared/node-browser-state';
import type { Platform } from '@kestrel/agent-contract/shared/platform';

/** `ldd` reads one binary; the launch loads one blank page. Both are short: a hang counts as "cannot tell". */
const LDD_TIMEOUT_MS = 15_000;
const LAUNCH_TIMEOUT_MS = 30_000;
const INSTALL_TIMEOUT_MS = 15 * 60_000;

/** The quick launch: the headless shell loads a blank page and prints it, then exits. */
export const BROWSER_LAUNCH_ARGS: readonly string[] = ['--headless', '--no-sandbox', '--disable-gpu', '--no-first-run', '--dump-dom', 'about:blank'];

export interface BrowserInstallDeps {
  run: RunProgram;
  /** The Node that runs Kestrel: the bundle's own on a node. */
  node: string;
  /** `playwright-core`'s cli.js, or null when it is not in this bundle. */
  cli: string | null;
  /** `~/.kestrel/browser`. */
  folder: string;
  env: Record<string, string | undefined>;
  cwd: string;
  platform: Platform;
  /** Whether a program is on PATH (`ldd`; apt-get, which Playwright's installer of the libraries needs). */
  has(program: string): boolean;
}

/** Asks the browser's own binary: its unresolved libraries, then, when there are none, whether it starts. Never rejects. */
export async function probeBrowser(d: BrowserInstallDeps, program: string): Promise<BrowserProbe> {
  let unresolved: string[] | null = null;
  if (d.has('ldd')) {
    const ldd = await d.run('ldd', [program], { env: d.env, cwd: d.cwd, quiet: true, timeoutMs: LDD_TIMEOUT_MS });
    if (ldd.code !== null) unresolved = unresolvedLibraries(ldd.output);
  }
  // A library it cannot find is answer enough: launching would only fail on it.
  if (unresolved && unresolved.length > 0) return { unresolved, launched: null };
  const launch = await d.run(program, BROWSER_LAUNCH_ARGS, { env: d.env, cwd: d.cwd, quiet: true, timeoutMs: LAUNCH_TIMEOUT_MS });
  return { unresolved, launched: launch.code === null ? null : launch.code === 0 };
}

/** Whether the browser the node would use lacks libraries here, by the one rule. Never rejects. */
export async function browserLibrariesHere(d: BrowserInstallDeps, browser: NodeBrowser): Promise<BrowserLibrariesHere> {
  const asks = d.platform === 'linux' && browser.ready;
  const probe = asks ? await probeBrowser(d, browser.program) : null;
  const install = d.cli && d.has('apt-get') ? browserLibrariesCommand(d.node, d.cli) : null;
  return browserLibrariesOf({ platform: d.platform, browser, probe, install });
}

export type BrowserInstallOutcome = { ok: true } | { ok: false; reason: string; output: string };

/** Playwright's installer for the pinned headless shell, into Kestrel's folder, on the person's terminal. Never rejects. */
export async function installBrowser(d: BrowserInstallDeps): Promise<BrowserInstallOutcome> {
  if (!d.cli) return { ok: false, reason: "this node's bundle has no playwright-core, so there is no installer to run. Upgrade the node (kestrel upgrade).", output: '' };
  const ran = await d.run(d.node, browserInstallArgs(d.cli), { env: browserInstallEnv(d.env, d.folder), cwd: d.cwd, quiet: false, timeoutMs: INSTALL_TIMEOUT_MS });
  if (ran.code === 0) return { ok: true };
  return { ok: false, reason: ran.code === null ? `it did not finish in ${INSTALL_TIMEOUT_MS / 60_000} minutes.` : `it ended with exit code ${ran.code}.`, output: ran.output };
}
