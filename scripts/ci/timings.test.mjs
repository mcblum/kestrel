import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firstTries, limited, median, phases, ranEverything, report, sections, summarize, wall } from './timings.mjs';

const START = Date.parse('2026-01-01T00:00:00Z') / 1000;
const line = (after, text, stream = '01O ') => `${new Date((START + after) * 1000).toISOString().replace('Z', '000Z')} ${stream}${text}`;
const mark = (edge, after, name) => line(after, `section_${edge}:${START + after}:${name}\r\x1b[0K`, '00O+');
const REASON = 'Full verification typecheck-ui, test-ui, test-browser, build-ui, typecheck-server, test-server, test-app';

const trace = (reason = REASON) => [
  mark('start', 0, 'prepare_executor'), mark('end', 1, 'prepare_executor'),
  mark('start', 1, 'prepare_script'), mark('end', 31, 'prepare_script'),
  mark('start', 31, 'get_sources'), mark('end', 47, 'get_sources'),
  mark('start', 47, 'restore_cache'), mark('end', 59, 'restore_cache'),
  mark('start', 59, 'step_script'),
  line(59.5, '\x1b[32;1m$ if [ "$CI_JOB_NAME" != x ]; then # collapsed multi-line command\x1b[0;m'),
  line(60, reason, '01E '),
  line(65, '\x1b[32;1m$ pnpm install --frozen-lockfile\x1b[0;m'),
  line(74, '. prepare$ node scripts/enable-git-hooks.mjs'),
  line(75, '\x1b[32;1m$ pnpm --filter @kestrel/ui test\x1b[0;m'),
  line(80, 'section_start:1:get_sources'),
  mark('end', 175, 'step_script'),
  mark('start', 175, 'archive_cache'), mark('end', 178, 'archive_cache'),
].join('\n');

test('a job is divided into its phases, which add up to its duration', () => {
  const found = phases({ queued_duration: 4, duration: 180 }, trace());
  assert.deepEqual(found, { queue: 4, startup: 31, git: 16, cache: 15, tools: 6, install: 10, work: 100, other: 2 });
});

test('without line times or an install, the whole script counts as work', () => {
  const unstamped = trace().replace(/^\S+Z \d\d[OE][ +]?/gm, '');
  const found = phases({ queued_duration: null, duration: 178 }, unstamped);
  assert.equal(found.install, null);
  assert.equal(found.tools, null);
  assert.equal(found.work, 116);
  assert.equal(found.queue, 0);
});

const cutOff = trace().slice(0, trace().indexOf(mark('end', 175, 'step_script')));

test('a log cut off during the script leaves the phases from there on unknown, not zero', () => {
  assert.equal(sections(cutOff).get('step_script').end, undefined);
  assert.deepEqual(phases({ queued_duration: 4, duration: 600 }, cutOff),
    { queue: 4, startup: 31, git: 16, cache: null, tools: null, install: null, work: null, other: null });
});

test('a log cut off after the script still tells the work', () => {
  const found = phases({ duration: 600 }, trace().slice(0, trace().indexOf(mark('end', 178, 'archive_cache'))));
  assert.equal(found.work, 100);
  assert.equal(found.cache, null);
  assert.equal(found.other, null);
});

test('the log says whether every check ran', () => {
  assert.equal(ranEverything(trace()), true);
  assert.equal(ranEverything(trace(REASON.replace('Full verification', 'Unscoped change: package.json'))), true);
  assert.equal(ranEverything(trace('Affected checks typecheck-ui, test-ui')), false);
  assert.equal(ranEverything(trace('Version only ')), false);
  assert.equal(ranEverything('nothing here'), null);
});

test('other output that names a job is not taken for the choice of checks', () => {
  assert.equal(ranEverything('Skipping test-app'), null);
  assert.equal(ranEverything('$ echo test-server'), null);
  assert.equal(ranEverything(trace('$ echo test-server\nAffected checks test-ui')), false);
  assert.equal(ranEverything(trace('Affected checks are listed below\n' + REASON)), true);
});

test('wall time runs from the creation of the pipeline to the end of its last check', () => {
  const jobs = [{ name: 'test-ui', finished_at: '2026-01-01T00:05:00Z' }, { name: 'test-app', finished_at: '2026-01-01T00:02:00Z' }];
  assert.deepEqual(wall({ created_at: '2026-01-01T00:00:00Z' }, jobs), { seconds: 300, last: 'test-ui' });
});

test('a median ignores jobs that had no such phase', () => {
  assert.equal(median([3, null, 1]), 2);
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([null]), null);
});

test('a job whose log was cut off keeps its duration and stays out of the median work', () => {
  const job = (duration, log) => ({ name: 'test-ui', runner: 'a', duration, phases: phases({ duration }, log) });
  const [group] = summarize([{ jobs: [job(180, trace()), job(600, cutOff)] }]);
  assert.equal(group.phases.work, 100);
  assert.equal(group.total, 390);
});

test('runners are summarized apart, and the report names both', () => {
  const job = (runner, duration) => ({ name: 'test-ui', runner, duration, phases: phases({ duration }, trace()) });
  const pipelines = [{ id: 1, created: '2026-01-01T00:00:00Z', ref: 'main', wall: 200, gitlabDuration: 190, last: 'test-ui',
    jobs: [job('a', 180), job('b', 200), job('a', 190)] }];
  assert.deepEqual(summarize(pipelines).map(({ runner, runs, total }) => [runner, runs, total]), [['a', 2, 185], ['b', 1, 200]]);
  assert.match(report(pipelines), /\| test-ui \| a \| 2 \|[^\n]*\| 185 \| 180-190 \|/);
});

test('no more than the limit run at once, every call finishes, and a failure frees its place', async () => {
  let running = 0;
  let most = 0;
  const call = limited(2, async value => {
    most = Math.max(most, ++running);
    await new Promise(resolve => setImmediate(resolve));
    running--;
    if (value === 1) throw new Error('refused');
    return value;
  });
  const results = await Promise.allSettled([0, 1, 2, 3, 4].map(value => call(value)));
  assert.equal(most, 2);
  assert.deepEqual(results.map(({ status, value }) => (status === 'fulfilled' ? value : status)), [0, 'rejected', 2, 3, 4]);
});

test('a job run again counts by its first try, and the parts of a job stay apart', () => {
  const tries = [{ id: 9, name: 'test-server 1/2' }, { id: 3, name: 'test-server 2/2' }, { id: 2, name: 'test-server 1/2' }];
  assert.deepEqual(firstTries(tries).map(({ id }) => id), [2, 3]);
});
