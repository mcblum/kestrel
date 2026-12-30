import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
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

test('the history goes on after a skip that was meant, and a full run without notes fails', async t => {
  const dir = scratch(t);
  const kept = '{"runs":[{"pipeline":1,"at":"2026-01-01T00:00:00Z","suites":{}}]}';
  const server = createServer((_, response) => response.end(kept)).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const record = async (chosen, folder) => {
    writeFileSync(join(dir, 'chosen.json'), JSON.stringify(chosen));
    await promisify(execFile)(process.execPath, [fileURLToPath(new URL('./test-times.mjs', import.meta.url)), folder, join(dir, 'h.json'), join(dir, 'chosen.json')],
      { env: { ...process.env, ...env, CI_API_V4_URL: `http://127.0.0.1:${server.address().port}`, CI_PIPELINE_ID: '2' } });
  };
  // Nothing noted: no folder at all, as when no artifact came, or an empty one.
  for (const folder of [join(dir, 'missing'), mkdtempSync(join(dir, 'empty-'))]) {
    await assert.rejects(record({ vitest: ['run'] }, folder), folder);
    assert.equal(existsSync(join(dir, 'h.json')), false);
  }
  await record({ accepted: true }, join(dir, 'missing'));
  assert.equal(readFileSync(join(dir, 'h.json'), 'utf8'), kept);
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
