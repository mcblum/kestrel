// `kestrel node browser` and what it runs: Playwright's own installer, never with sudo, the check that asks the
// installed browser whether it starts, and the checklist around them (docs/designs/factories.md, section 15).
import { describe, expect, test } from 'vitest';
import type { NodeJoinEvent } from '@kestrel/agent-contract/shared/node-commands';
import { BROWSER_CANNOT_START, BROWSER_LIBRARIES_UNTIL_INSTALLED, type BrowserLibrariesHere, type NodeBrowser, type NodeBrowserStatus } from '@kestrel/agent-contract/shared/node-browser-state';
import type { ProgramOutput, RunProgram } from './agents-programs.ts';
import type { ChecklistIo } from './agents-checklist.ts';
import { BROWSER_LAUNCH_ARGS, browserLibrariesHere, installBrowser, type BrowserInstallDeps } from './browser-install.ts';
import { adminPlanOf, setupStepsOf } from '../shared/node-configure.ts';
import { statusFor } from '../shared/node-status-fixture.ts';
import { runBrowserChecklist, type BrowserChecklistDeps } from './browser-terminal.ts';

const FOLDER = '/home/k/.kestrel/browser';
const PIN = { playwright: '1.65.2', revision: '1255', browserVersion: '159.0.8154.6' };
const LIBRARIES = 'sudo /opt/kestrel/bin/node /opt/kestrel/lib/playwright-core/cli.js install-deps chromium-headless-shell';

function installDeps(answers: ProgramOutput[], over: Partial<BrowserInstallDeps> = {}) {
  const ran: { file: string; args: readonly string[]; env: Record<string, string | undefined>; quiet: boolean }[] = [];
  const run: RunProgram = async (file, args, options) => (ran.push({ file, args, env: options.env, quiet: options.quiet }), answers.shift() ?? { code: 0, output: '' });
  const deps: BrowserInstallDeps = { run, node: '/opt/kestrel/bin/node', cli: '/opt/kestrel/lib/playwright-core/cli.js', folder: FOLDER, env: { PATH: '/usr/bin' }, cwd: '/home/k', platform: 'linux', has: () => true, ...over };
  return { deps, ran };
}

const PROGRAM = `${FOLDER}/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell`;
const INSTALLED: NodeBrowser = { ready: true, source: 'pinned', program: PROGRAM, version: '159.0.8154.6' };
const NOT_INSTALLED: NodeBrowser = { ready: false, why: 'not-installed', program: PROGRAM };
// What an Ubuntu 24.04 node's dry run printed: a desktop's worth of packages the headless shell never loads.
const DRY_RUN_COMPLAINS: ProgramOutput = { code: 1, output: 'sudo -- sh -c "apt-get update && apt-get install -y --no-install-recommends libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libcups2t64 libxcomposite1 libxdamage1 libxkbcommon0 libpango-1.0-0 libcairo2 fonts-liberation …"' };
const LDD_CLEAN: ProgramOutput = { code: 0, output: '\tlinux-vdso.so.1 (0x00007ffd)\n\tlibdl.so.2 => /lib/x86_64-linux-gnu/libdl.so.2 (0x00007f1)\n\tlibnss3.so => /lib/x86_64-linux-gnu/libnss3.so (0x00007f2)\n' };
const LDD_MISSING: ProgramOutput = { code: 0, output: '\tlibdl.so.2 => /lib/x86_64-linux-gnu/libdl.so.2 (0x00007f1)\n\tlibnss3.so => not found\n\tlibnssutil3.so => not found\n\tlibnss3.so => not found\n' };

/** A system that answers by program: `ldd`, the browser's own launch, and Playwright's dry run (which Kestrel must not ask). */
function system(o: { ldd?: ProgramOutput; launch?: ProgramOutput; has?: (program: string) => boolean; platform?: BrowserInstallDeps['platform']; cli?: string | null }) {
  const ran: { file: string; args: readonly string[] }[] = [];
  const run: RunProgram = async (file, args) => {
    ran.push({ file, args });
    if (file === 'ldd') return o.ldd ?? LDD_CLEAN;
    if (file === PROGRAM) return o.launch ?? { code: 0, output: '<html><head></head><body></body></html>' };
    if (args.includes('install-deps')) return DRY_RUN_COMPLAINS;
    return { code: 0, output: '' };
  };
  const deps: BrowserInstallDeps = { run, node: '/opt/kestrel/bin/node', cli: o.cli === undefined ? '/opt/kestrel/lib/playwright-core/cli.js' : o.cli, folder: FOLDER, env: { PATH: '/usr/bin' }, cwd: '/home/k', platform: o.platform ?? 'linux', has: o.has ?? (() => true) };
  return { deps, ran };
}

describe('whether the browser lacks libraries: asked of the installed browser itself', () => {
  test('macOS and Windows ship what the browser needs: nothing is run', async () => {
    for (const platform of ['mac', 'windows'] as const) {
      const { deps, ran } = system({ platform });
      expect(await browserLibrariesHere(deps, INSTALLED)).toEqual({ missing: false, install: null });
      expect(ran).toEqual([]);
    }
  });

  test("nothing unresolved and it starts, though Playwright's dry run complains: no administrator's step is offered", async () => {
    const { deps, ran } = system({});
    const libraries = await browserLibrariesHere(deps, INSTALLED);
    expect(libraries).toEqual({ missing: false, install: null });
    // ldd on the binary, then one quick headless launch; Playwright's list is never asked.
    expect(ran).toEqual([{ file: 'ldd', args: [PROGRAM] }, { file: PROGRAM, args: BROWSER_LAUNCH_ARGS }]);
    expect(BROWSER_LAUNCH_ARGS).toContain('--headless');
    const steps = setupStepsOf(statusFor(), { missing: [], install: null, browserLibraries: libraries });
    expect(steps.find((s) => s.id === 'browser-libraries')).toMatchObject({ done: true, action: null });
    expect(adminPlanOf(steps, 'sudo')).toBeNull();
  });

  test('a library the binary really cannot find: the step is offered with the exact commands', async () => {
    const { deps, ran } = system({ ldd: LDD_MISSING });
    const libraries = await browserLibrariesHere(deps, INSTALLED);
    expect(libraries).toEqual({ missing: true, install: LIBRARIES, unresolved: ['libnss3.so', 'libnssutil3.so'] });
    // ldd answered: no launch is tried.
    expect(ran.map((r) => r.file)).toEqual(['ldd']);
    const steps = setupStepsOf(statusFor(), { missing: [], install: null, browserLibraries: libraries });
    expect(steps.find((s) => s.id === 'browser-libraries')).toMatchObject({ done: false, action: { kind: 'admin', command: LIBRARIES } });
    expect(adminPlanOf(steps, 'sudo')!.commands).toEqual([{ id: 'browser-libraries', text: LIBRARIES, argv: LIBRARIES.split(' ') }]);
    expect(adminPlanOf(steps, 'root')!.commands[0]!.text).toBe(LIBRARIES.replace('sudo ', ''));
  });

  test('a failed launch counts as missing too, where ldd is not there to say which', async () => {
    const { deps } = system({ has: (p) => p !== 'ldd', launch: { code: 127, output: 'error while loading shared libraries: libgbm.so.1' } });
    expect(await browserLibrariesHere(deps, INSTALLED)).toEqual({ missing: true, install: LIBRARIES });
    // Without apt-get Playwright cannot install them: missing, with no command (configure says to use the package manager).
    expect(await browserLibrariesHere(system({ ldd: LDD_MISSING, has: (p) => p !== 'apt-get' }).deps, INSTALLED)).toMatchObject({ missing: true, install: null });
  });

  test('no browser installed yet: it cannot know until the browser is installed, and runs nothing', async () => {
    const { deps, ran } = system({ ldd: LDD_MISSING });
    const libraries = await browserLibrariesHere(deps, NOT_INSTALLED);
    expect(libraries).toEqual({ missing: null, install: null, until: 'installed' });
    expect(ran).toEqual([]);
    const step = setupStepsOf(statusFor(), { missing: [], install: null, browserLibraries: libraries }).find((s) => s.id === 'browser-libraries')!;
    expect(step).toMatchObject({ done: true, left: BROWSER_LIBRARIES_UNTIL_INSTALLED, action: null });
    expect(BROWSER_LIBRARIES_UNTIL_INSTALLED).toContain('"kestrel node browser" installs it, then checks');
  });

  test('a hung launch with no ldd: Kestrel cannot tell, and offers nothing', async () => {
    const { deps } = system({ has: (p) => p !== 'ldd', launch: { code: null, output: '' } });
    expect(await browserLibrariesHere(deps, INSTALLED)).toEqual({ missing: null, install: null });
  });
});

describe("Playwright's installer", () => {
  test("runs with the bundle's Node into Kestrel's folder, shown to the person, never with sudo", async () => {
    const { deps, ran } = installDeps([{ code: 0, output: '' }]);
    expect(await installBrowser(deps)).toEqual({ ok: true });
    expect(ran).toEqual([{ file: '/opt/kestrel/bin/node', args: ['/opt/kestrel/lib/playwright-core/cli.js', 'install', '--only-shell', '--no-progress', 'chromium'], env: { PATH: '/usr/bin', PLAYWRIGHT_BROWSERS_PATH: FOLDER }, quiet: false }]);
  });

  test('a failure says why, with what it printed', async () => {
    expect(await installBrowser(installDeps([{ code: 1, output: 'Download failed' }]).deps)).toEqual({ ok: false, reason: 'it ended with exit code 1.', output: 'Download failed' });
    expect(await installBrowser(installDeps([{ code: null, output: '' }]).deps)).toMatchObject({ ok: false, reason: 'it did not finish in 15 minutes.' });
    expect(await installBrowser(installDeps([], { cli: null }).deps)).toMatchObject({ ok: false, reason: expect.stringContaining('Upgrade the node (kestrel upgrade)') });
  });
});

const READY: NodeBrowserStatus = { ready: true, source: 'pinned', program: `${FOLDER}/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell`, version: '159.0.8154.6', why: null };
const MISSING: NodeBrowserStatus = { ready: false, source: null, program: READY.program, version: null, why: 'Not installed.' };

/** The checklist with a node that answers `node`, a terminal that finds `here` (one entry per look), and typed `answers`. */
function checklist(o: { node?: NodeBrowserStatus | null; here?: NodeBrowserStatus[]; answers?: (string | null)[]; libraries?: BrowserLibrariesHere; installs?: boolean; pin?: typeof PIN | null; cli?: string | null }) {
  const events: NodeJoinEvent[] = [];
  const prompts: string[] = [];
  const answers = [...(o.answers ?? [])];
  const here = [...(o.here ?? [MISSING, READY])];
  let installed = 0;
  const order: string[] = [];
  const io: ChecklistIo = { say: (e) => void events.push(e), ask: async (_step, prompt) => (prompts.push(prompt), answers.length ? answers.shift()! : null), ran: () => undefined };
  const deps: BrowserChecklistDeps = {
    fromNode: async () => (o.node === undefined ? null : o.node),
    here: () => (here.length > 1 ? here.shift()! : here[0]!),
    pin: o.pin === undefined ? PIN : o.pin,
    folder: FOLDER,
    install: {
      cli: o.cli === undefined ? '/b/cli.js' : o.cli,
      libraries: async () => (order.push('libraries'), o.libraries ?? { missing: false, install: null }),
      run: async () => (installed++, order.push('install'), o.installs === false ? { ok: false, reason: 'it ended with exit code 1.', output: 'a\nDownload failed' } : { ok: true }),
    },
  };
  const said = () => events.flatMap((e) => (e.event === 'say' ? [('text' in e && e.text) || ('code' in e && e.code) || ''] : [])).join('\n');
  return { deps, io, prompts, said, installed: () => installed, order };
}

describe('kestrel node browser', () => {
  test('there already: says so and does nothing', async () => {
    const c = checklist({ node: READY });
    expect(await runBrowserChecklist(c.deps, c.io, { unattended: false, section: 0 })).toBe(0);
    expect(c.said()).toContain(`Chromium 159.0.8154.6 is installed in ${FOLDER}.`);
    expect(c.installed()).toBe(0);
    expect(c.prompts).toEqual([]);
  });

  test("the node's Browser setting names one that is there: nothing to install", async () => {
    const c = checklist({ node: { ...READY, source: 'setting', program: '/usr/bin/chromium', version: null } });
    expect(await runBrowserChecklist(c.deps, c.io, { unattended: false, section: 0 })).toBe(0);
    expect(c.said()).toContain("drive /usr/bin/chromium (the node's Browser setting)");
  });

  test("the Browser setting names one that is not there: the pinned one would not be used, so it is not installed", async () => {
    const c = checklist({ node: { ready: false, source: null, program: '/usr/bin/chromium', version: null, why: 'The Browser setting names /usr/bin/chromium, which is not there.' } });
    expect(await runBrowserChecklist(c.deps, c.io, { unattended: true, section: 0 })).toBe(1);
    expect(c.said()).toContain('which is not there');
    expect(c.installed()).toBe(0);
  });

  test('one yes, then the install; Enter is yes', async () => {
    const c = checklist({ node: MISSING, here: [READY], answers: [''] });
    expect(await runBrowserChecklist(c.deps, c.io, { unattended: false, section: 5 })).toBe(0);
    expect(c.prompts).toEqual(['Install it now? [Y/n] ']);
    expect(c.said()).toContain("with Playwright's own installer: never globally, never with sudo");
    expect(c.said()).toContain(`Installed Chromium 159.0.8154.6 in ${FOLDER}.\nThe browser tools work on this node now; it needs no restart.`);
    expect(c.installed()).toBe(1);
  });

  test('no: skipped, with the command for later; a closed terminal stops', async () => {
    const no = checklist({ node: MISSING, answers: ['n'] });
    expect(await runBrowserChecklist(no.deps, no.io, { unattended: false, section: 0 })).toBe(1);
    expect(no.said()).toContain('Skipped. "kestrel node browser" installs it later.');
    expect(no.installed()).toBe(0);
    const closed = checklist({ node: MISSING, answers: [null] });
    expect(await runBrowserChecklist(closed.deps, closed.io, { unattended: false, section: 0 })).toBe(1);
    expect(closed.installed()).toBe(0);
  });

  test('--yes, or no terminal: installs without asking', async () => {
    const c = checklist({ node: null });
    expect(await runBrowserChecklist(c.deps, c.io, { unattended: true, section: 0 })).toBe(0);
    expect(c.prompts).toEqual([]);
    expect(c.installed()).toBe(1);
  });

  test('installs first, then asks the installed browser; missing libraries are shown with the command, never run here', async () => {
    const c = checklist({ node: MISSING, here: [READY], libraries: { missing: true, install: LIBRARIES, unresolved: ['libnss3.so'] } });
    expect(await runBrowserChecklist(c.deps, c.io, { unattended: true, section: 0 })).toBe(1);
    expect(c.order).toEqual(['install', 'libraries']);
    expect(c.said()).toContain(BROWSER_LIBRARIES_UNTIL_INSTALLED);
    expect(c.said()).toContain(`${BROWSER_CANNOT_START}\nIt cannot find libnss3.so.`);
    expect(c.said()).toContain(LIBRARIES);
    expect(c.said()).not.toContain('The browser tools work on this node now');
    const fine = checklist({ node: MISSING, here: [READY] });
    expect(await runBrowserChecklist(fine.deps, fine.io, { unattended: true, section: 0 })).toBe(0);
    expect(fine.order).toEqual(['install', 'libraries']);
    expect(fine.said()).not.toContain('does not start');
    const unknown = checklist({ node: MISSING, here: [READY], libraries: { missing: null, install: null } });
    expect(await runBrowserChecklist(unknown.deps, unknown.io, { unattended: true, section: 0 })).toBe(0);
    expect(unknown.said()).toContain('Kestrel could not ask the browser whether it starts here.');
  });

  test('already installed: the browser is asked again; one that is the Browser setting is not', async () => {
    const c = checklist({ node: READY, libraries: { missing: true, install: LIBRARIES } });
    expect(await runBrowserChecklist(c.deps, c.io, { unattended: true, section: 0 })).toBe(1);
    expect(c.order).toEqual(['libraries']);
    expect(c.said()).toContain(LIBRARIES);
    const own = checklist({ node: { ...READY, source: 'setting', program: '/usr/bin/chromium', version: null }, libraries: { missing: true, install: LIBRARIES } });
    expect(await runBrowserChecklist(own.deps, own.io, { unattended: true, section: 0 })).toBe(0);
    expect(own.order).toEqual([]);
  });

  test('a failed install says why and the last lines it printed', async () => {
    const c = checklist({ node: MISSING, installs: false });
    expect(await runBrowserChecklist(c.deps, c.io, { unattended: true, section: 0 })).toBe(1);
    expect(c.said()).toContain("Playwright's installer did not finish: it ended with exit code 1. The last lines it printed:");
    expect(c.said()).toContain('Download failed');
  });

  test('installed but not where Kestrel looks: says so rather than claiming success', async () => {
    const c = checklist({ node: MISSING, here: [MISSING] });
    expect(await runBrowserChecklist(c.deps, c.io, { unattended: true, section: 0 })).toBe(1);
    expect(c.said()).toContain('The installer finished, but the browser is not where Kestrel looks for it.');
  });

  test('a bundle with no pin or installer says to upgrade', async () => {
    const c = checklist({ node: MISSING, pin: null });
    expect(await runBrowserChecklist(c.deps, c.io, { unattended: true, section: 0 })).toBe(1);
    expect(c.said()).toContain('upgrading it (kestrel upgrade) brings them');
  });
});
