// Which test files each part of a `parallel` job runs, from how long they took lately on main (test-times.mjs records it).
// Every part works this out by itself, before anything is installed, so the answer may depend only on what all parts of a
// pipeline share: the commit, the recorded times that pipeline loaded once, and when the pipeline was created. Without
// usable times each suite keeps the fixed split it had before (`FALLBACK_PARTS`).
import { readFileSync } from 'node:fs';

/** How many parts each suite has when there are no times to go by. */
export const FALLBACK_PARTS = { server: 2, ui: 1, browser: 2 };
/** A part this short ends no later than the typechecks, so another one would only take a runner. */
export const TARGET_SECONDS = 100;
/** Without reaching the target, a further part has to save at least this share. */
const WORTH_A_PART = 0.1;
/** The median of the newest runs is used, and never of fewer than MIN_RUNS: one slow runner says nothing about a file. */
const RECENT_RUNS = 5;
export const MIN_RUNS = 3;
const RECORD_EVERY_MS = 24 * 60 * 60 * 1000;
const STALE_AFTER_MS = 14 * 24 * 60 * 60 * 1000;

export function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const isSeconds = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** The runs of a recorded history. Anything that is not one is no runs. */
export function runsOf(text) {
  try {
    const { runs } = JSON.parse(text);
    return Array.isArray(runs) ? runs.filter(run => run?.suites && Number.isFinite(Date.parse(run.at))) : [];
  } catch {
    return [];
  }
}

/** Whether a run of every suite is wanted for its times: none was recorded in the day before this pipeline. */
export function recordingDue(text, created) {
  const asked = Date.parse(created);
  return !runsOf(text).some(run => asked - Date.parse(run.at) < RECORD_EVERY_MS);
}

/** A suite's recent times, or null when there are too few or they are old. `created` is when the pipeline asking was
 *  created: a clock would give parts that start at different moments different answers. */
export function timesFrom(text, suite, created) {
  const asked = Date.parse(created);
  const runs = runsOf(text).filter(run => run.suites[suite] && Date.parse(run.at) < asked)
    .toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, RECENT_RUNS);
  if (runs.length < MIN_RUNS || asked - Date.parse(runs[0].at) > STALE_AFTER_MS) return null;
  const samples = kind => {
    const seen = new Map();
    for (const run of runs) {
      for (const [name, seconds] of Object.entries(run.suites[suite][kind] ?? {})) {
        if (isSeconds(seconds)) seen.set(name, [...seen.get(name) ?? [], seconds]);
      }
    }
    return seen;
  };
  const medians = seen => new Map([...seen].map(([name, values]) => [name, median(values)]));
  const timed = samples('files');
  const files = medians(timed);
  // A new file is shared out by the few times it has, but only a file with enough of them can be called slow.
  const settled = new Set([...timed].filter(([, values]) => values.length >= MIN_RUNS).map(([name]) => name));
  const atOnce = runs.map(run => run.suites[suite].atOnce).filter(value => isSeconds(value) && value >= 1);
  if (!files.size || !atOnce.length) return null;
  return { files, settled, pages: medians(samples('pages')), steps: medians(samples('steps')), atOnce: median(atOnce) };
}

export function readTimes(path, suite, created) {
  try {
    return timesFrom(readFileSync(path, 'utf8'), suite, created);
  } catch {
    return null;
  }
}

/** What a file nobody has timed yet is taken for: the average one. */
const secondsOf = times => {
  const known = [...times.files.values()];
  const average = known.reduce((sum, value) => sum + value, 0) / known.length;
  return file => times.files.get(file) ?? average;
};

/** Whether the first of the costs that differ is lower. */
function cheaper(cost, than) {
  const differs = cost.findIndex((value, i) => value !== than[i]);
  return differs >= 0 && cost[differs] < than[differs];
}

/**
 * The files of each of `count` parts, the longest first. Each file goes where it lengthens the longest part least, then
 * where it needs no page built that the part does not build already, then to the shortest part. A part takes as long as
 * the pages it builds and `pinned` (what one of the parts does besides), one after another, then its files, several
 * at once. No part is left without files while there are enough: a test runner refuses to run none.
 */
export function assign(files, times, count, { pagesOf = () => [], pinned } = {}) {
  const seconds = secondsOf(times);
  const pageSeconds = page => times.pages.get(page) ?? 0;
  const parts = Array.from({ length: count }, (_, index) => ({
    files: [], pages: new Set(), sum: 0, longest: 0, building: 0, before: pinned?.part === index + 1 ? pinned.seconds : 0, seconds: 0,
  }));
  const withFile = (part, file) => {
    const pages = new Set([...part.pages, ...pagesOf([file])]);
    const sum = part.sum + seconds(file);
    const longest = Math.max(part.longest, seconds(file));
    const building = [...pages].reduce((total, page) => total + pageSeconds(page), 0);
    return { ...part, files: [...part.files, file], pages, sum, longest, building,
      seconds: part.before + building + Math.max(longest, sum / times.atOnce) };
  };
  const size = file => seconds(file) + pagesOf([file]).reduce((total, page) => total + pageSeconds(page), 0);
  const order = files.map(file => ({ file, size: size(file) }))
    .toSorted((a, b) => b.size - a.size || (a.file < b.file ? -1 : 1));
  for (const [index, { file }] of order.entries()) {
    const empty = parts.filter(part => !part.files.length).length;
    const mustFill = order.length - index <= empty;
    const longest = Math.max(...parts.map(part => part.seconds));
    let best = null;
    for (const [at, part] of parts.entries()) {
      if (mustFill && part.files.length) continue;
      const next = withFile(part, file);
      // The last one spreads the files that cost nothing yet, while one long file decides how long the part takes.
      const cost = [Math.max(longest, next.seconds), next.building - part.building, next.seconds, next.sum];
      if (!best || cheaper(cost, best.cost)) best = { at, next, cost };
    }
    parts[best.at] = best.next;
  }
  return parts.map(part => ({ files: part.files, seconds: Math.max(part.seconds, part.before) }));
}

/** The fewest parts, up to `most`, that reach the target, or after which one more saves little. `pin` is the seconds one
 *  part spends on something else first: the first part, or the last. */
export function split(files, times, most, { pagesOf, pin } = {}) {
  const options = [];
  for (let count = 1; count <= Math.max(1, Math.min(most, files.length)); count++) {
    const pinned = pin && { part: pin.at === 'last' ? count : 1, seconds: pin.seconds };
    const parts = assign(files, times, count, { pagesOf, pinned });
    options.push({ parts, seconds: Math.max(...parts.map(part => part.seconds)) });
  }
  const chosen = options.find(option => option.seconds <= TARGET_SECONDS);
  if (chosen) return chosen.parts;
  const shortest = Math.min(...options.map(option => option.seconds));
  return options.find(option => option.seconds * (1 - WORTH_A_PART) <= shortest).parts;
}
