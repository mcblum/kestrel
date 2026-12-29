import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check, filesOver, jobsOver, recentTimes, report } from './time-budget.mjs';

const now = '2026-02-10T00:00:00Z';
const existing = { server: ['src/slow.test.ts', 'src/spike.test.ts', 'src/edge.test.ts'], ui: ['tests/ui.test.ts'], browser: ['tests/x-browser.test.ts'] };
const run = (day, server, browser = 10) => ({ pipeline: day, at: `2026-02-0${day}T00:00:00Z`, suites: {
  server: { files: server, pages: {}, steps: { libraries: 80 }, atOnce: 2 },
  ui: { files: { 'tests/ui.test.ts': 5 }, pages: {}, steps: {}, atOnce: 2 },
  browser: { files: { 'tests/x-browser.test.ts': browser }, pages: {}, steps: {}, atOnce: 1 },
} });
const history = (...runs) => JSON.stringify({ runs });
const slow = history(...[1, 2, 3].map(day => run(day, {
  'src/slow.test.ts': 90 + day, 'src/spike.test.ts': day === 2 ? 300 : 20, 'src/edge.test.ts': 60, 'src/gone.test.ts': 200 }, 95)));
const job = (name, duration, stage = 'test', status = 'success') => ({ name, duration, stage, status });
const pipeline = seconds => [job('test-server 1/2', seconds), job('test-server 2/2', 20), job('typecheck-ui', 100), job('record-test-times', 9, 'sync'),
  job('package-linux', 900, 'package'), job('build-ui', null, 'test', 'manual')];
const pipelines = [pipeline(300), pipeline(260), pipeline(100)];
const quick = history(...[1, 2, 3].map(day => run(day, { 'src/slow.test.ts': 9 })));

test('a file is over budget by its median, not by one slow run, and only while it exists', () => {
  assert.deepEqual(filesOver(recentTimes(slow, now), existing), [
    { job: 'test-browser', file: 'ui/tests/x-browser.test.ts', seconds: 95 },
    { job: 'test-server', file: 'server/src/slow.test.ts', seconds: 92 },
  ]);
});

test('a new file is not over budget before it has enough runs of its own', () => {
  const runs = timed => history(...[1, 2, 3, 4, 5].map(day => run(day, { 'src/edge.test.ts': 9, ...(day > 5 - timed ? { 'src/slow.test.ts': 120 } : {}) })));
  for (const timed of [1, 2]) assert.deepEqual(filesOver(recentTimes(runs(timed), now), existing), []);
  assert.deepEqual(filesOver(recentTimes(runs(3), now), existing).map(({ file }) => file), ['server/src/slow.test.ts']);
});

test('a job takes as long as its longest part, and only the test stage has a budget', () => {
  assert.deepEqual(jobsOver(pipelines), [{ job: 'test-server', seconds: 260 }]);
  assert.deepEqual(jobsOver(pipelines.slice(0, 2)), []);
});

test('the next fix is a long file in a job over budget before a longer one elsewhere', () => {
  assert.match(report({ history: slow, pipelines, existing, now }), /^Next: split server\/src\/slow\.test\.ts$/m);
  assert.match(report({ history: slow, pipelines: [], existing, now }), /^Next: split ui\/tests\/x-browser\.test\.ts$/m);
  const jobOnly = report({ history: quick, pipelines, existing, now });
  assert.match(jobOnly, /test-server: 260s\. Takes longest in it: libraries 80s/);
  assert.match(jobOnly, /^Next: find what makes test-server long\. No test file in it is over budget$/m);
  assert.match(report({ history: '{}', pipelines, existing, now }), /^Next: .* too few recorded runs to go by$/m);
});

test('nothing to do within budget or before the first runs, but recording that stopped is a problem', () => {
  const fine = [pipeline(100), pipeline(100), pipeline(100)];
  assert.equal(report({ history: quick, pipelines: fine, existing, now }), null);
  assert.equal(report({ history: '{}', pipelines: fine.slice(0, 2), existing, now }), null);
  assert.match(report({ history: '{}', pipelines: fine, existing, now }), /^Problem: no usable recorded times for server, ui, browser/);
});

test('the check asks GitLab; no history yet is not a failure, and any other failure is something to do', () => {
  const failing = stderr => () => { throw Object.assign(new Error('glab'), { stderr }); };
  const ask = artifact => path => path.startsWith('jobs/') ? artifact() : path.startsWith('pipelines?') ? '[{"id":1},{"id":2}]' :
    JSON.stringify(path.startsWith('pipelines/1/') ? [job('no-code-changes', 5, 'lint')] : pipeline(100));
  assert.deepEqual(check(ask(failing('glab: 404 Job Not Found (HTTP 404)')), existing, now), { due: false, text: 'Nothing is over budget.' });
  const down = check(ask(failing('glab: 502')), existing, now);
  assert.equal(down.due, true);
  assert.match(down.text, /^Problem: .*502/);
});
