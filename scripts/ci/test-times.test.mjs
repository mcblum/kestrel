import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { collect, lastHistory, note, withRun } from './test-times.mjs';

const scratch = t => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-times-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const env = { CI_API_V4_URL: 'https://gitlab.invalid/api/v4', CI_PROJECT_ID: '1', CI_COMMIT_BRANCH: 'main', CI_JOB_TOKEN: 'x' };

test('the parts’ notes become one run, and a file no part or two parts ran is a problem', t => {
  const dir = scratch(t);
  const write = (part, ...lines) => lines.forEach(line => note(...line, join(dir, `${part}.jsonl`)));
  write('server-1', ['step', 'libraries', 80], ['file', 'src/a.test.ts', 30], ['file', 'src/b.test.ts', 30], ['wall', 'files', 20]);
  write('server-2', ['file', 'src/c.test.ts', 50], ['wall', 'files', 50]);
  write('browser-1', ['page', 'p.html', 40], ['file', 'tests/x-browser.test.ts', 5], ['wall', 'files', 5]);
  write('browser-2', ['page', 'p.html', 44], ['file', 'tests/y-browser.test.ts', 5], ['wall', 'files', 5]);
  const expected = { server: ['src/a.test.ts', 'src/b.test.ts', 'src/c.test.ts'], browser: ['tests/x-browser.test.ts', 'tests/y-browser.test.ts'] };
  const { suites, problems } = collect(dir, expected);
  assert.deepEqual(problems, []);
  assert.deepEqual(suites.server, { files: { 'src/a.test.ts': 30, 'src/b.test.ts': 30, 'src/c.test.ts': 50 }, pages: {}, steps: { libraries: 80 }, atOnce: 3 });
  assert.deepEqual(suites.browser.pages, { 'p.html': 44 });
  write('server-2', ['file', 'src/a.test.ts', 1]);
  const broken = collect(dir, { ...expected, server: [...expected.server, 'src/new.test.ts'] }).problems.join('\n');
  assert.match(broken, /no part ran src\/new\.test\.ts/);
  assert.match(broken, /more than one part ran src\/a\.test\.ts/);
});

test('a retried job replaces its own run, and the history stays short', () => {
  const runs = Array.from({ length: 30 }, (_, i) => ({ pipeline: 30 - i }));
  assert.equal(withRun(runs, { pipeline: 31 }).runs.length, 20);
  assert.deepEqual(withRun(runs.slice(0, 2), { pipeline: 30, at: 'later' }).runs, [{ pipeline: 30, at: 'later' }, { pipeline: 29 }]);
});

test('no history yet starts one; a GitLab that fails does not start it over', async () => {
  const answer = (status, body = '') => async () => new Response(body, { status });
  assert.deepEqual(await lastHistory(env, 'h.json', answer(404)), []);
  assert.equal((await lastHistory(env, 'h.json', answer(200, '{"runs":[{"at":"2026-01-01T00:00:00Z","suites":{}}]}'))).length, 1);
  await assert.rejects(lastHistory(env, 'h.json', answer(502)), /502/);
});

test('the node reporter notes each file once with its start and imports, and how long they all took', t => {
  const dir = scratch(t);
  writeFileSync(join(dir, 'slow.test.mjs'), "import { test } from 'node:test'; await new Promise(r => setTimeout(r, 300)); test('one', () => {}); test('two', () => {});");
  writeFileSync(join(dir, 'skips.test.mjs'), "import { test } from 'node:test'; test('no browser here', { skip: true }, () => {});");
  const to = join(dir, 'ui-1.jsonl');
  const { NODE_TEST_CONTEXT, ...outside } = process.env;
  execFileSync(process.execPath, ['--test', `--test-reporter=${fileURLToPath(new URL('./node-times.mjs', import.meta.url))}`,
    '--test-reporter-destination=stderr', 'slow.test.mjs', 'skips.test.mjs'], { cwd: dir, env: { ...outside, KESTREL_TEST_TIMES: to }, stdio: 'pipe' });
  const lines = readFileSync(to, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(lines.map(({ kind, name }) => `${kind} ${name}`).toSorted(), ['file skips.test.mjs', 'file slow.test.mjs', 'wall files']);
  assert.ok(lines.find(({ name }) => name === 'slow.test.mjs').seconds >= 0.3);
});
