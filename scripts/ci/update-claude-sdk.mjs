#!/usr/bin/env node
// Keeps the pinned Claude Agent SDK current. The SDK carries Claude Code itself: the packaged app and the worker
// bundles run the binary of exactly the pinned version, so a new Claude model reaches Kestrel's model menu only when
// this pin moves.
//
//   node scripts/ci/update-claude-sdk.mjs            exit 0 and print the version when a newer one can be taken, else 1
//   node scripts/ci/update-claude-sdk.mjs --apply    move every exact pin to it and refresh pnpm-lock.yaml
//
// "Can be taken" means the newest stable release on npm's `latest` tag that is at least as old as pnpm's
// minimumReleaseAge, so the update never needs a minimumReleaseAgeExclude entry. Exit 1 (nothing to take) is also
// the answer when npm cannot be asked, with the reason on stderr: a scheduled check skips quietly and tries again.
// Exit 2: --apply failed.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PACKAGE = '@anthropic-ai/claude-agent-sdk';
/** Where the SDK is pinned exactly. The spike follows `latest` on purpose and is left alone. */
export const PINNED_IN = ['server/package.json', 'packages/provider-claude/package.json'];
/** pnpm's default minimumReleaseAge, in minutes, when pnpm-workspace.yaml does not set one. */
const DEFAULT_AGE_MINUTES = 1440;
const STABLE = /^(\d+)\.(\d+)\.(\d+)$/;

const root = join(fileURLToPath(import.meta.url), '..', '..', '..');

/** Negative, zero or positive as `a` is older than, the same as or newer than `b` (stable versions only). */
export function compareVersions(a, b) {
  const x = STABLE.exec(a).slice(1).map(Number);
  const y = STABLE.exec(b).slice(1).map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/**
 * The version to move to, or null. `times` is npm's `time` map (version → publish time), `latest` its `latest` tag.
 * Only stable versions newer than `current`, no newer than `latest`, and published at least `minAgeMs` before `now`.
 */
export function pickVersion({ times, latest, current, now, minAgeMs }) {
  if (!STABLE.test(latest) || !STABLE.test(current)) return null;
  let best = null;
  for (const [version, at] of Object.entries(times)) {
    if (!STABLE.test(version)) continue;
    const published = Date.parse(at);
    if (!Number.isFinite(published) || now - published < minAgeMs) continue;
    if (compareVersions(version, current) <= 0 || compareVersions(version, latest) > 0) continue;
    if (!best || compareVersions(version, best) > 0) best = version;
  }
  return best;
}

/** The exact version a package.json's text pins the SDK at, or null when it does not pin it exactly. */
export function pinnedVersion(text) {
  const pkg = JSON.parse(text);
  const found = pkg.dependencies?.[PACKAGE] ?? pkg.devDependencies?.[PACKAGE];
  return found && STABLE.test(found) ? found : null;
}

/** The same package.json text with the SDK pinned at `version`; nothing else changes. */
export function withPin(text, version) {
  const escaped = PACKAGE.replace(/[/@.-]/g, (c) => `\\${c}`);
  return text.replace(new RegExp(`("${escaped}"\\s*:\\s*")\\d+\\.\\d+\\.\\d+(")`), `$1${version}$2`);
}

const EXCLUDE_HEADER = /^minimumReleaseAgeExclude:\s*(#.*)?$/;
const SEQUENCE_ITEM = /^\s*-(\s|$)/;
const SDK_NAME = /^@anthropic-ai\/claude-agent-sdk(-[a-z0-9-]+)?$/;

/** The string a block sequence line holds (`- 'a@1 || 2'  # why` → `a@1 || 2`), or null when the line is no entry. */
export function sequenceValue(line) {
  const item = /^\s*-\s+(.*)$/.exec(line);
  if (!item) return null;
  const raw = item[1];
  if (raw.startsWith("'")) {
    const quoted = /^'((?:[^']|'')*)'\s*(#.*)?$/.exec(raw);
    return quoted ? quoted[1].replace(/''/g, "'") : null;
  }
  if (raw.startsWith('"')) {
    const quoted = /^"((?:[^"\\]|\\.)*)"\s*(#.*)?$/.exec(raw);
    return quoted ? quoted[1].replace(/\\(.)/g, '$1') : null;
  }
  return raw.replace(/\s+#.*$/, '').trim();
}

/** Whether a minimumReleaseAgeExclude entry names one of the SDK's packages, with any versions or none. */
export function isSdkExclude(value) {
  if (value === null) return false;
  const at = value.indexOf('@', 1);
  return SDK_NAME.test(at < 0 ? value.trim() : value.slice(0, at));
}

const isSdkLine = (line) => isSdkExclude(sequenceValue(line));

/**
 * pnpm-workspace.yaml without minimumReleaseAgeExclude entries for the SDK's own packages (whatever versions they
 * list, `a@1 || 2` included), and without the key itself
 * when that leaves its list empty. Only the block sequence under that key is edited: the lines after it up to the next
 * top-level key, where comments and blank lines are kept and every other entry stays. A flow list (`[a, b]`) or a
 * file without the key comes back unchanged.
 */
export function withoutSdkExcludes(text) {
  const lines = text.split('\n');
  const header = lines.findIndex((line) => EXCLUDE_HEADER.test(line));
  if (header < 0) return text;
  let end = header + 1;
  while (end < lines.length && (lines[end].trim() === '' || /^[\s#]/.test(lines[end]) || SEQUENCE_ITEM.test(lines[end]))) end++;
  const block = lines.slice(header + 1, end);
  const dropped = block.filter(isSdkLine);
  if (dropped.length === 0) return text;
  const kept = block.filter((line) => !isSdkLine(line));
  const keepHeader = kept.some((line) => SEQUENCE_ITEM.test(line));
  return [...lines.slice(0, header), ...(keepHeader ? [lines[header]] : []), ...kept, ...lines.slice(end)].join('\n');
}

/** pnpm's minimumReleaseAge from pnpm-workspace.yaml, in milliseconds. */
export function minimumAgeMs(workspaceText) {
  const set = /^minimumReleaseAge:\s*(\d+)\s*$/m.exec(workspaceText);
  return (set ? Number(set[1]) : DEFAULT_AGE_MINUTES) * 60_000;
}

export const WORKSPACE = 'pnpm-workspace.yaml';
export const LOCKFILE = 'pnpm-lock.yaml';

/**
 * Moves every pin to `version`, drops the SDK's age exceptions and runs `install`. All or nothing: when any step
 * fails, or pnpm had to add an age exception for the SDK, the pins, the workspace file and the lockfile are put back
 * as they were, so the next run sees the old version and tries the whole update again.
 */
export function applyUpdate({ version, read, write, install }) {
  const before = new Map([...PINNED_IN, WORKSPACE, LOCKFILE].map((path) => [path, read(path)]));
  try {
    for (const path of PINNED_IN) {
      const moved = withPin(before.get(path), version);
      if (pinnedVersion(moved) !== version) throw new Error(`${path} does not pin ${PACKAGE} at an exact version`);
      write(path, moved);
    }
    write(WORKSPACE, withoutSdkExcludes(before.get(WORKSPACE)));
    install();
    const after = read(WORKSPACE);
    if (withoutSdkExcludes(after) !== after) throw new Error('pnpm added a minimumReleaseAgeExclude entry for the SDK; the version chosen is too new');
  } catch (error) {
    for (const [path, text] of before) write(path, text);
    throw new Error(`${error.message} (pins, ${WORKSPACE} and ${LOCKFILE} restored; run pnpm install --frozen-lockfile to match node_modules)`);
  }
}

/** One run: 0 when a newer version can be taken (and, with --apply, was), 1 when there is none. Throws when --apply fails. */
export function run(args, { read, write, npmInfo, install, now }) {
  const current = pinnedVersion(read(PINNED_IN[0]));
  if (!current) throw new Error(`${PINNED_IN[0]} does not pin ${PACKAGE} at an exact version`);
  let info;
  try {
    info = npmInfo();
  } catch (error) {
    console.error(`Could not ask npm about ${PACKAGE}: ${error.stderr?.toString().trim() || error.message}`);
    return 1;
  }
  const next = pickVersion({ ...info, current, now, minAgeMs: minimumAgeMs(read(WORKSPACE)) });
  if (!next) {
    console.error(`${PACKAGE} ${current} is current (npm latest ${info.latest || 'unknown'}).`);
    return 1;
  }
  console.log(`${PACKAGE} ${current} → ${next}`);
  if (!args.includes('--apply')) return 0;
  applyUpdate({ version: next, read, write, install });
  return 0;
}

function npmInfo() {
  const out = execFileSync('npm', ['view', PACKAGE, 'time', 'dist-tags', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const info = JSON.parse(out);
  return { times: info.time ?? {}, latest: info['dist-tags']?.latest ?? '' };
}

const disk = {
  read: (path) => readFileSync(join(root, path), 'utf8'),
  write: (path, text) => writeFileSync(join(root, path), text),
  npmInfo,
  install: () => execFileSync('pnpm', ['install'], { cwd: root, stdio: 'inherit' }),
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exit(run(process.argv.slice(2), { ...disk, now: Date.now() }));
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
}
