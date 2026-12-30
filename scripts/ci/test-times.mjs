// How long each test file takes on main, kept for the pipelines after it (test-parts.mjs splits the suites by it).
//
// While they run on main, the reporters beside this file and ui/tests/run.ts add a line for each file, page and step to
// the file KESTREL_TEST_TIMES names; GitLab keeps those as artifacts. `record-test-times` then runs
//   node scripts/ci/test-times.mjs <folder of those files> <history.json> <chosen-checks.json>
// which adds the run to the history of the last recorded pipeline and writes the new history, an artifact of its own.
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runsOf } from './test-parts.mjs';
import { testFiles } from './test-files.mjs';
import { FILE_BUDGET_SECONDS, fileLines, filesOver, recentTimes } from './time-budget.mjs';

const KEPT_RUNS = 20;
const JOB = 'record-test-times';
const FETCH_TIMEOUT_MS = 30_000;
const KINDS = { file: 'files', page: 'pages', step: 'steps' };

/** Adds one line to the file this run's times go to. Without one, nothing is recorded. */
export function note(kind, name, seconds, to = process.env.KESTREL_TEST_TIMES) {
  if (to) appendFileSync(to, JSON.stringify({ kind, name, seconds: Math.round(seconds * 1000) / 1000 }) + '\n');
}

/** One suite's times from the lines of all its parts. `atOnce` is how many files' worth of time passed in each second, in
 *  the part that managed most: another part may have waited for one long file. */
export function suiteFrom(parts) {
  const suite = { files: {}, pages: {}, steps: {}, atOnce: 1 };
  const twice = [];
  for (const lines of parts) {
    let sum = 0;
    for (const { kind, name, seconds } of lines) {
      if (kind === 'file') {
        if (name in suite.files) twice.push(name);
        sum += seconds;
      }
      if (kind === 'wall') suite.atOnce = Math.max(suite.atOnce, seconds > 0 ? sum / seconds : 1);
      // Two parts may build the same page: the slower one counts.
      else suite[KINDS[kind]][name] = Math.max(suite[KINDS[kind]][name] ?? 0, seconds);
    }
  }
  return { suite, twice };
}

/** The suites of a folder of recorded parts (`server-1.jsonl`), and what is wrong with them against the files there are. */
export function collect(folder, expected) {
  const names = readdirSync(folder).filter(name => name.endsWith('.jsonl'));
  const suites = {};
  const problems = [];
  for (const [name, files] of Object.entries(expected)) {
    const parts = names.filter(file => file.startsWith(`${name}-`))
      .map(file => readFileSync(join(folder, file), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)));
    const { suite, twice } = suiteFrom(parts);
    const missing = files.filter(file => !(file in suite.files));
    if (missing.length) problems.push(`${name}: no part ran ${missing.join(', ')}`);
    if (twice.length) problems.push(`${name}: more than one part ran ${twice.join(', ')}`);
    suites[name] = suite;
  }
  return { suites, problems };
}

/** The history with this run first. A retried job replaces its own run. */
export const withRun = (runs, run) => ({
  runs: [run, ...runs.filter(({ pipeline }) => pipeline !== run.pipeline)].slice(0, KEPT_RUNS),
});

/** The history the last recorded pipeline of this branch left. None yet is an empty one; any other failure is thrown, so
 *  that a GitLab that is down for a moment does not start the history over. */
export async function lastHistory(env, file, get = fetch) {
  const url = `${env.CI_API_V4_URL}/projects/${env.CI_PROJECT_ID}/jobs/artifacts/${encodeURIComponent(env.CI_COMMIT_BRANCH)}` +
    `/raw/${file}?job=${JOB}&search_recent_successful_pipelines=true`;
  const response = await get(url, { headers: { 'JOB-TOKEN': env.CI_JOB_TOKEN }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`GitLab answered ${response.status} when asked for the recorded test times`);
  return runsOf(await response.text());
}

if (import.meta.main) {
  const [folder, file, chosen] = process.argv.slice(2);
  if (!folder || !file || !chosen) throw new Error('Usage: node scripts/ci/test-times.mjs <folder> <history.json> <chosen-checks.json>');
  const history = await lastHistory(process.env, file);
  if (JSON.parse(readFileSync(chosen, 'utf8')).accepted === true) {
    // Its commit had passed as a merge request, so no suite ran. The history goes on, or it would expire. A pipeline that
    // ran the suites and noted nothing is a failure, which `record` reports.
    writeFileSync(file, JSON.stringify({ runs: history }));
    console.log('No suite ran here: the history stays as it was.');
  } else record(folder, file, history);
}

function record(folder, file, earlier) {
  const { suites, problems } = collect(folder, testFiles());
  if (problems.length) throw new Error(`The parts did not run every test file exactly once.\n${problems.join('\n')}`);
  const run = { pipeline: Number(process.env.CI_PIPELINE_ID), at: new Date().toISOString(), suites };
  const history = withRun(earlier, run);
  writeFileSync(file, JSON.stringify(history));
  for (const [name, { files }] of Object.entries(suites)) {
    const slowest = Object.entries(files).toSorted(([, a], [, b]) => b - a).slice(0, 5);
    console.log(`${name}: ${Object.keys(files).length} files. Slowest: ${slowest.map(([path, seconds]) => `${path} ${Math.round(seconds)}s`).join(', ')}`);
  }
  console.log(`${history.runs.length} runs kept.`);
  // A failed job keeps no history, so this only says it (in yellow).
  const over = filesOver(recentTimes(JSON.stringify(history), new Date().toISOString()), testFiles());
  if (over.length) console.log(`\x1b[33mWarning: test files over the budget of ${FILE_BUDGET_SECONDS}s\n${fileLines(over).join('\n')}\x1b[0m`);
}
