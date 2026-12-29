// How long one test file, and one job of the test stage, may take on main. Going over warns and never fails anything: CI
// timings are too noisy for that. record-test-times prints the files over budget; the weekly report adds the jobs:
//   node scripts/ci/time-budget.mjs    exit 0 and print the report when there is something to do, else 1
// It reads GitLab through `glab`, signed in on the computer it runs on. A scheduled check skips quietly on exit 1, so
// timings that cannot be read, or are no longer recorded, are something to do as well.
import { execFileSync } from 'node:child_process';
import { testFiles } from './test-files.mjs';
import { median, MIN_RUNS, timesFrom } from './test-parts.mjs';

/** A part is meant to take about 100 seconds (TARGET_SECONDS): a file well under that leaves room to share the rest out. */
export const FILE_BUDGET_SECONDS = 60;
/** A full run is to take about 4.5 minutes, and lint is over before the test stage starts. */
export const JOB_BUDGET_SECONDS = 240;
const RECENT_PIPELINES = 5;
const JOB_OF = { server: 'test-server', ui: 'test-ui', browser: 'test-browser' };
const byTime = (a, b) => b.seconds - a.seconds;
const shown = seconds => `${Math.round(seconds)}s`;

/** Each suite's recent median times, for the suites with enough recent runs. */
export function recentTimes(history, now) {
  return new Map(Object.keys(JOB_OF).map(suite => [suite, timesFrom(history, suite, now)]).filter(([, times]) => times));
}

/** The files there still are whose median of enough runs is over budget, the longest first. */
export function filesOver(times, existing) {
  return [...times].flatMap(([suite, { files, settled }]) => [...files]
    .filter(([file, seconds]) => seconds > FILE_BUDGET_SECONDS && settled.has(file) && existing[suite].includes(file))
    .map(([file, seconds]) => ({ job: JOB_OF[suite], file: `${suite === 'server' ? 'server' : 'ui'}/${file}`, seconds }))).toSorted(byTime);
}

/** The jobs of the test stage whose median is over budget, the longest first. A job in parts takes as long as its longest. */
export function jobsOver(pipelines) {
  const seen = new Map();
  for (const jobs of pipelines) {
    const longest = new Map();
    for (const { name, stage, status, duration } of jobs) {
      if (stage !== 'test' || status !== 'success') continue;
      const job = name.replace(/ \d+\/\d+$/, '');
      longest.set(job, Math.max(longest.get(job) ?? 0, duration));
    }
    for (const [job, seconds] of longest) seen.set(job, [...seen.get(job) ?? [], seconds]);
  }
  return [...seen].filter(([, all]) => all.length >= MIN_RUNS).map(([job, all]) => ({ job, seconds: median(all) }))
    .filter(({ seconds }) => seconds > JOB_BUDGET_SECONDS).toSorted(byTime);
}

export const fileLines = files => files.map(({ file, seconds, job }) => `- ${file}: ${shown(seconds)} (${job})`);

/** The report, or null when everything is within budget. */
export function report({ history, pipelines, existing, now }) {
  const times = recentTimes(history, now);
  const files = filesOver(times, existing);
  const jobs = jobsOver(pipelines);
  const lines = [];
  // Before the first few recorded runs there is nothing wrong yet.
  const recorded = pipelines.filter(all => all.some(({ name }) => name === 'record-test-times')).length;
  const without = Object.keys(JOB_OF).filter(suite => !times.has(suite));
  if (recorded >= MIN_RUNS && without.length) {
    lines.push(`Problem: no usable recorded times for ${without.join(', ')}. Read the log of the newest record-test-times job on main.`, '');
  }
  if (files.length) lines.push(`Test files over ${FILE_BUDGET_SECONDS}s (median of the newest runs on main):`, ...fileLines(files), '');
  if (jobs.length) {
    lines.push(`Jobs over ${JOB_BUDGET_SECONDS}s (the longest part, median of the newest pipelines on main):`);
    for (const { job, seconds } of jobs) {
      const suite = times.get(Object.keys(JOB_OF).find(name => JOB_OF[name] === job));
      const longest = suite ? [...suite.files, ...suite.pages, ...suite.steps].toSorted(([, a], [, b]) => b - a).slice(0, 3) : [];
      lines.push(`- ${job}: ${shown(seconds)}` +
        (longest.length ? `. Takes longest in it: ${longest.map(([name, took]) => `${name} ${shown(took)}`).join(', ')}` : ''));
    }
    lines.push('');
  }
  // A long file in a job that is over budget holds up the pipeline; one elsewhere does not yet.
  const file = files.find(({ job }) => jobs.some(over => over.job === job)) ?? files[0];
  if (file) lines.push(`Next: split ${file.file}`);
  else if (jobs.length) {
    const { job } = jobs[0];
    const untimed = without.some(suite => JOB_OF[suite] === job);
    lines.push(`Next: find what makes ${job} long. ${untimed ? 'Its test files have too few recorded runs to go by' : 'No test file in it is over budget'}`);
  }
  return lines.length ? lines.join('\n').trim() : null;
}

const glab = path => execFileSync('glab', ['api', `projects/:fullpath/${path}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });

/** The jobs of the newest pipelines on main that ran the tests. */
function recentPipelines(ask) {
  const found = [];
  for (const { id } of JSON.parse(ask('pipelines?ref=main&source=push&status=success&per_page=30'))) {
    const jobs = JSON.parse(ask(`pipelines/${id}/jobs?per_page=100`));
    if (jobs.some(({ name }) => name.startsWith('test-server'))) found.push(jobs);
    if (found.length === RECENT_PIPELINES) break;
  }
  return found;
}

/** The recorded history, or an empty one when no pipeline has left any. */
function recordedHistory(ask) {
  try {
    return ask('jobs/artifacts/main/raw/test-times.json?job=record-test-times&search_recent_successful_pipelines=true');
  } catch (error) {
    if (/\b404\b/.test(error.stderr)) return '{}';
    throw error;
  }
}

/** What the command prints, and whether there is something to do. */
export function check(ask, existing, now) {
  try {
    const text = report({ history: recordedHistory(ask), pipelines: recentPipelines(ask), existing, now });
    return { due: text !== null, text: text ?? 'Nothing is over budget.' };
  } catch (error) {
    return { due: true, text: `Problem: cannot read the timings from GitLab: ${error.stderr?.toString().trim() || error.message}` };
  }
}

if (import.meta.main) {
  const { due, text } = check(glab, testFiles(), new Date().toISOString());
  console.log(text);
  process.exitCode = due ? 0 : 1;
}
