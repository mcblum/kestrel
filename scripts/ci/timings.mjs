#!/usr/bin/env node
// Where a pipeline's time goes: wall time, and each check's phases, read from GitLab's jobs API and job traces.
//
//   node scripts/ci/timings.mjs                       the last 20 full pipelines
//   node scripts/ci/timings.mjs --last 10 --before 7366
//   node scripts/ci/timings.mjs --json 7368 7369      these pipelines, as data
//
// Reads only. Needs `glab`, signed in, run inside the checkout (it finds the project from the remote).
import { execFile } from 'node:child_process';
import { parseArgs, promisify } from 'node:util';
import { all } from './checks.mjs';

const run = promisify(execFile);
const LINT = 'check-public-tree';
const CONCURRENT_REQUESTS = 12;
const PAGE = 100;
const MAX_TRACE_BYTES = 256 * 1024 * 1024;
// What checks.mjs prints: a reason and the chosen jobs. Only a full selection names them all.
const JOB = `(?:${all.join('|')})`;
const NARROWED = new RegExp(`^(?:Affected checks ${JOB}(?:, ${JOB})*|Version only)\\s*$`);
const EVERYTHING = new RegExp(`^\\S.* ${all.join(', ')}\\s*$`);

/** Seconds of a job, in the order they happen. `work` is the check itself, `other` what no section covers. */
export const PHASES = ['queue', 'startup', 'git', 'cache', 'tools', 'install', 'work', 'other'];

/** GitLab names the parts of a `parallel` job "test-server 1/2". */
export const baseName = name => name.replace(/ \d+\/\d+$/, '');

const plain = text => text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');

/** The trace as lines of text, each with its time when the runner stamps them ("2026-01-01T00:00:00.000000Z 01O text"). */
export function traceLines(trace) {
  return trace.split('\n').map(raw => {
    const [, stamp, text] = raw.match(/^(\d{4}-\d\d-\d\dT[\d:.]+Z) \d\d[OE][ +]?(.*)$/s) ?? [null, null, raw];
    return { at: stamp ? Date.parse(stamp) / 1000 : null, text: plain(text).replace(/\r/g, '') };
  });
}

/** The sections the runner marks, with their start and end. The first of each name counts: a test may print one of its
 *  own. A log cut off at its size limit leaves its last section without an end. */
export function sections(trace) {
  const found = new Map();
  for (const [, edge, at, name] of trace.matchAll(/section_(start|end):(\d+):([a-z_]+)/g)) {
    const section = found.get(name) ?? {};
    if (section[edge] === undefined) found.set(name, { ...section, [edge]: Number(at) });
  }
  return found;
}

/** When the dependency install began and ended: its own command, up to the next one. */
function installSpan(lines) {
  const isCommand = ({ text }) => text.startsWith('$ ');
  const first = lines.findIndex(line => line.at !== null && line.text.startsWith('$ pnpm install'));
  if (first < 0) return null;
  const next = lines.findIndex((line, index) => index > first && line.at !== null && isCommand(line));
  return next < 0 ? null : { start: lines[first].at, end: lines[next].at };
}

/** One job's phases in seconds. `tools` is what the script does before the install (choosing checks, fetching pnpm). A
 *  phase the log cannot tell is null, never zero: `tools` and `install` when nothing was installed or the runner
 *  stamps no times, and everything from the script on when the log was cut off before the script's end. */
export function phases(job, trace) {
  const found = sections(trace);
  const seconds = name => {
    const { start, end } = found.get(name) ?? {};
    return start === undefined || end === undefined ? null : end - start;
  };
  const isCutOff = seconds('step_script') === null || [...found.values()].some(({ end }) => end === undefined);
  const length = (...names) => names.reduce((sum, name) => {
    // A job without this section spent nothing on it. One that began and never ended is unknown.
    const spent = found.has(name) ? seconds(name) : 0;
    return sum === null || spent === null ? null : sum + spent;
  }, 0);
  const script = found.get('step_script');
  const scriptLength = seconds('step_script');
  const install = scriptLength === null ? null : installSpan(traceLines(trace));
  // Sections are stamped in whole seconds and lines in fractions, so the start can seem to be after the first line.
  const tools = install ? Math.max(0, install.start - script.start) : null;
  const installed = install ? install.end - install.start : null;
  const startup = length('prepare_executor', 'prepare_script');
  const git = length('get_sources');
  // The cache is saved after the script, so a log that was cut off does not have all of it.
  const cache = isCutOff ? null : length('restore_cache', 'archive_cache');
  return {
    queue: job.queued_duration ?? 0,
    startup,
    git,
    cache,
    tools,
    install: installed,
    work: scriptLength === null ? null : Math.max(0, scriptLength - (tools ?? 0) - (installed ?? 0)),
    other: isCutOff ? null : Math.max(0, job.duration - (startup + git + cache + scriptLength)),
  };
}

/** Whether the selector ran everything, from the reason a job's log carries. Null when the log has none. */
export function ranEverything(trace) {
  const decision = traceLines(trace).find(({ text }) => NARROWED.test(text) || EVERYTHING.test(text));
  return decision ? !NARROWED.test(decision.text) : null;
}

/** Each job's first try. One run again by hand, perhaps hours later, says nothing about what the pipeline took. */
export function firstTries(tries) {
  return [...Map.groupBy(tries, ({ name }) => name).values()].map(jobs => jobs.reduce((a, b) => (b.id < a.id ? b : a)));
}

/** From the pipeline's creation to its last check's end. Packaging, release and sync jobs are left out, so a release
 *  compares with a merge request. */
export function wall(pipeline, jobs) {
  const last = jobs.reduce((a, b) => (Date.parse(b.finished_at) > Date.parse(a.finished_at) ? b : a));
  return { seconds: (Date.parse(last.finished_at) - Date.parse(pipeline.created_at)) / 1000, last: last.name };
}

export function median(values) {
  const sorted = values.filter(value => value !== null).toSorted((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** The checks grouped by job and runner: the runners differ, so their times are never mixed. */
export function summarize(pipelines) {
  const groups = Map.groupBy(pipelines.flatMap(({ jobs }) => jobs), ({ name, runner }) => `${name}\t${runner}`);
  return [...groups.values()].map(jobs => {
    const totals = jobs.map(({ duration }) => duration);
    return {
      name: jobs[0].name,
      runner: jobs[0].runner,
      runs: jobs.length,
      phases: Object.fromEntries(PHASES.map(phase => [phase, median(jobs.map(job => job.phases[phase]))])),
      total: median(totals),
      shortest: Math.min(...totals),
      longest: Math.max(...totals),
    };
  }).toSorted((a, b) => a.name.localeCompare(b.name) || a.runner.localeCompare(b.runner));
}

/** Runs at most `limit` of the calls at once; the rest wait their turn. */
export function limited(limit, work) {
  const waiting = [];
  let running = 0;
  return async (...args) => {
    if (running >= limit) await new Promise(resolve => waiting.push(resolve));
    else running++;
    try {
      return await work(...args);
    } finally {
      // A waiting call takes over this one's place, so the count stays.
      if (waiting.length) waiting.shift()();
      else running--;
    }
  };
}

// Pipelines are read side by side; this one limit keeps the requests to GitLab bounded.
const glab = limited(CONCURRENT_REQUESTS, async path => {
  const { stdout } = await run('glab', ['api', `projects/:id/${path}`], { maxBuffer: MAX_TRACE_BYTES });
  return stdout;
});
const json = async path => JSON.parse(await glab(path));

/** A finished pipeline's checks with their phases, or the reason it cannot be compared. */
export async function readPipeline(id) {
  const [pipeline, tries] = await Promise.all([
    json(`pipelines/${id}`), json(`pipelines/${id}/jobs?per_page=${PAGE}&include_retried=true`)]);
  const checks = firstTries(tries).filter(({ name }) => name === LINT || all.includes(baseName(name)));
  const names = new Set(checks.map(({ name }) => baseName(name)));
  if (!all.every(name => names.has(name))) return { id, skipped: 'did not have every check' };
  if (checks.some(({ status }) => status !== 'success')) return { id, skipped: 'a check failed at its first try or is unfinished' };
  const traces = await Promise.all(checks.map(({ id: job }) => glab(`jobs/${job}/trace`)));
  // Every check states the pipeline's choice in its log; the lint job makes none.
  const full = traces.filter((_, index) => checks[index].name !== LINT).map(ranEverything);
  if (full.includes(false)) return { id, skipped: 'ran only the affected checks' };
  if (full.includes(null)) return { id, skipped: 'a log does not say which checks were chosen' };
  const { seconds, last } = wall(pipeline, checks);
  return {
    id, ref: pipeline.ref, source: pipeline.source, created: pipeline.created_at,
    wall: seconds, last, gitlabDuration: pipeline.duration,
    jobs: checks.map((job, index) => ({
      name: job.name, runner: job.runner?.description ?? 'unknown', duration: job.duration, phases: phases(job, traces[index]),
    })),
  };
}

/** The pipelines that can be compared. Says why each other one was left out. */
function compared(read) {
  for (const { id, skipped } of read) if (skipped) console.error(`${id}: left out, ${skipped}`);
  return read.filter(({ skipped }) => !skipped);
}

/** The newest `count` full pipelines older than `before`. */
async function lastFull(count, before) {
  const full = [];
  for (let page = 1; full.length < count; page++) {
    const listed = await json(`pipelines?status=success&per_page=${PAGE}&page=${page}`);
    if (!listed.length) break;
    const ids = listed.map(({ id }) => id).filter(id => id < before);
    while (ids.length && full.length < count) {
      // As many as are still missing, so nothing is read that the report would not use.
      const read = await Promise.all(ids.splice(0, count - full.length).map(readPipeline));
      full.push(...compared(read));
    }
  }
  return full;
}

const seconds = value => (value === null ? '-' : String(Math.round(value)));
const table = (head, rows) => [head, head.map(() => '---'), ...rows].map(row => `| ${row.join(' | ')} |`).join('\n');

export function report(pipelines) {
  const walls = pipelines.map(pipeline => pipeline.wall);
  return [
    `Checks' wall time over ${pipelines.length} full pipelines: median ${seconds(median(walls))}s, ` +
      `${seconds(Math.min(...walls))}-${seconds(Math.max(...walls))}s.`,
    table(['Pipeline', 'Created (UTC)', 'Ref', 'Wall', 'GitLab duration', 'Last check'], pipelines.map(pipeline => [
      pipeline.id, pipeline.created.slice(0, 16).replace('T', ' '), pipeline.ref, seconds(pipeline.wall),
      seconds(pipeline.gitlabDuration), pipeline.last])),
    'Median seconds by job and runner. Total leaves the queue out.',
    table(['Job', 'Runner', 'Runs', ...PHASES, 'Total', 'Range'], summarize(pipelines).map(group => [
      group.name, group.runner, group.runs, ...PHASES.map(phase => seconds(group.phases[phase])),
      seconds(group.total), `${seconds(group.shortest)}-${seconds(group.longest)}`])),
  ].join('\n\n');
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { last: { type: 'string', default: '20' }, before: { type: 'string' }, json: { type: 'boolean', default: false } },
  });
  const whole = (text, what) => {
    if (!/^[1-9]\d*$/.test(text)) throw new Error(`${what} must be a whole number above zero, not "${text}"`);
    return Number(text);
  };
  const ids = positionals.map(id => whole(id, 'A pipeline id'));
  const before = values.before === undefined ? Infinity : whole(values.before, '--before');
  const pipelines = ids.length ? compared(await Promise.all(ids.map(readPipeline))) :
    await lastFull(whole(values.last, '--last'), before);
  if (!pipelines.length) throw new Error('No full pipeline to report');
  console.log(values.json ? JSON.stringify(pipelines, null, 2) : report(pipelines));
}
