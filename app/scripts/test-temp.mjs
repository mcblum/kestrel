// Runs `node --test` on the files named with TMPDIR, TMP and TEMP pointed at one folder made for this run, and removes
// that folder when the tests end, whatever they did (DEVELOPMENT.md, "Test temp folders"). The app's and the release
// scripts' tests make their temp folders with `mkdtemp(join(tmpdir(), …))`; this is where those go.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'kestrel-apptest-'));
const env = { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir };
const result = spawnSync(process.execPath, ['--test', ...process.argv.slice(2)], { stdio: 'inherit', env });
try {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
} catch (err) {
  console.warn(`[test temp] Could not remove the tests' temp folder ${dir}: ${err instanceof Error ? err.message : err}`);
}
if (result.error) throw result.error;
process.exit(result.status ?? 1);
