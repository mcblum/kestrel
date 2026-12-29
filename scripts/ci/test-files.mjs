// Every test file of the suites that are split into parts, as their runners name them.
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const tests = (folder, options) => readdirSync(ROOT + folder, options).map(file => file.replaceAll('\\', '/'))
  .filter(file => file.endsWith('.test.ts')).toSorted();

export function testFiles() {
  const ui = tests('ui/tests').map(file => `tests/${file}`);
  return {
    server: tests('server/src', { recursive: true }).map(file => `src/${file}`),
    // The browser files too: where there is no browser they skip or say so, which is a check of its own.
    ui,
    browser: ui.filter(file => file.endsWith('-browser.test.ts')),
  };
}
