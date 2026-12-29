// The package's `test` script: every test file, or the ones named, with Node's own runner.
//   pnpm --filter @kestrel/ui test [flags of node --test] [tests/a.test.ts …]
// The pages its browser tests open (built-pages.ts) are built once here and shared. Each file runs in a process of its own, many at
// a time, and a build in each would take more memory than most computers have.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPages, PAGES, pagesOf } from './built-pages.ts';

const UI = fileURLToPath(new URL('../', import.meta.url));

/** Whether the browser tests will run here. Without the design pages or a browser they skip, or say what is missing. */
async function drawsPages(): Promise<boolean> {
  if (!existsSync(join(UI, '../design/listings/index.html'))) return false;
  const executablePath = process.env.KESTREL_TEST_CHROMIUM;
  try {
    const { chromium } = createRequire(new URL('../../server/package.json', import.meta.url))('playwright-core');
    await (await chromium.launch(executablePath ? { executablePath } : {})).close();
    return true;
  } catch {
    return false;
  }
}

function runTests(args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--test', ...args], { cwd: UI, env, stdio: 'inherit' });
    // Stopping this stops the tests, and the pages are still removed.
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => child.kill(signal));
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });
}

/** Whether a flag of Node's takes the argument after it. Node says so: it refuses such a flag when another flag follows. */
function takesValue(flag: string): boolean {
  return !flag.includes('=') && spawnSync(process.execPath, [flag, '--version'], { encoding: 'utf8' }).stderr.includes('requires an argument');
}

/**
 * What Node's runner is given, in the order it was written here, and the design pages to build for it. Whatever is
 * neither a flag nor the value of one chooses files, by name or by pattern. With none chosen every file is named, so the
 * pages are built for just what runs.
 */
export function testRun(given: string[], every: string[]): { args: string[]; pages: readonly string[] } {
  const args = given.filter((arg) => arg !== '--');
  const chosen: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (!args[i]!.startsWith('-')) chosen.push(args[i]!);
    else if (args[i + 1]?.startsWith('-') === false && takesValue(args[i]!)) i++;
  }
  const files = chosen.length ? chosen : every;
  // A pattern (tests/overview-*.ts) may match a browser test.
  const pages = files.some((file) => /[*?[{(]/.test(file)) ? PAGES : pagesOf(files);
  return { args: chosen.length ? args : [...args, ...every], pages };
}

/** Notes how long a page took to build where CI keeps its test times, so that a page counts when it splits the files. */
function notePage(name: string, seconds: number): void {
  const to = process.env.KESTREL_TEST_TIMES;
  if (to) appendFileSync(to, `${JSON.stringify({ kind: 'page', name, seconds })}\n`);
}

if (import.meta.main) {
  const every = readdirSync(join(UI, 'tests')).filter((file) => file.endsWith('.test.ts')).sort().map((file) => `tests/${file}`);
  const { args, pages } = testRun(process.argv.slice(2), every);
  const shared = !process.env.KESTREL_BUILT_PAGES && pages.length > 0 && await drawsPages() ? await mkdtemp(join(tmpdir(), 'kestrel-pages-')) : null;
  try {
    // Building sets NODE_ENV for itself: the tests get the environment this was started with.
    const env = { ...process.env, ...(shared ? { KESTREL_BUILT_PAGES: shared } : {}) };
    if (shared) await buildPages(shared, pages, notePage);
    process.exitCode = await runTests(args, env);
  } finally {
    if (shared) await rm(shared, { recursive: true, force: true });
  }
}
