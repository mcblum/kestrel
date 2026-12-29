// What the package's `test` script hands to Node's runner (run.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PAGES, pagesOf } from './built-pages.ts';
import { testRun } from './run.ts';

const EVERY = ['tests/a.test.ts', 'tests/b-browser.test.ts'];
const LISTINGS = ['design/listings/index.html'];

test('a flag’s separate value is not a file: every file still runs, on pages built once', () => {
  assert.deepEqual(testRun(['--test-concurrency', '8'], EVERY), { args: ['--test-concurrency', '8', ...EVERY], pages: LISTINGS });
  assert.deepEqual(testRun([], EVERY), { args: EVERY, pages: LISTINGS });
});

test('flags with separate values keep their order before the files named', () => {
  const given = ['--test-concurrency', '2', '--test-name-pattern', 'foo', 'tests/a.test.ts'];
  assert.deepEqual(testRun(given, EVERY), { args: given, pages: [] });
  assert.deepEqual(testRun(['--', ...given, 'tests/b-browser.test.ts'], EVERY), { args: [...given, 'tests/b-browser.test.ts'], pages: LISTINGS });
});

test('a pattern runs only what it matches, whatever it ends in, and may match a browser test', () => {
  for (const pattern of ['tests/*.test.ts', 'tests/overview-*.ts', 'tests/{a,b-browser}*']) {
    assert.deepEqual(testRun([pattern], EVERY), { args: [pattern], pages: PAGES });
    const given = ['--test-only', pattern, '--test-concurrency', '2'];
    assert.deepEqual(testRun(given, EVERY), { args: given, pages: PAGES });
  }
});

test('the value of a flag is never taken for a file, even when it looks like one', () => {
  assert.deepEqual(testRun(['--test-name-pattern', 'a.test.ts'], EVERY).args, ['--test-name-pattern', 'a.test.ts', ...EVERY]);
  assert.deepEqual(testRun(['--test-concurrency=2', 'tests/a.test.ts'], EVERY), { args: ['--test-concurrency=2', 'tests/a.test.ts'], pages: [] });
});

test('only the pages the chosen files open are built', () => {
  assert.deepEqual(pagesOf(['tests/a.test.ts', 'tests/session-scroll-browser.test.ts']), []);
  assert.deepEqual(pagesOf(['tests/overview-browser.test.ts', '/repo/ui/tests/plan-browser.test.ts']), ['design/listings/overview.html', ...LISTINGS]);
  assert.equal(new Set(PAGES).size, PAGES.length);
});
