import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCKFILE, PINNED_IN, WORKSPACE, applyUpdate, compareVersions, minimumAgeMs, pickVersion, pinnedVersion, run, sdkExcludes, withPin, withoutSdkExcludes } from './update-claude-sdk.mjs';

const DAY = 86_400_000;
const now = Date.parse('2026-12-22T15:00:00Z');
const times = {
  created: '2025-01-01T00:00:00Z',
  modified: '2026-12-22T05:59:00Z',
  '0.3.322': '2026-11-10T01:57:38Z',
  '0.3.353': '2026-12-18T17:39:32Z',
  '0.3.354': '2026-12-21T18:19:03Z',
  '0.3.355': '2026-12-22T05:45:37Z',
  '0.4.0-beta.1': '2026-12-01T00:00:00Z',
};

test('compares versions by number, not text', () => {
  assert.ok(compareVersions('0.3.10', '0.3.9') > 0);
  assert.ok(compareVersions('0.10.0', '0.9.99') > 0);
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0);
});

test('takes the newest stable release old enough for pnpm, never one still inside the age limit', () => {
  assert.equal(pickVersion({ times, latest: '0.3.355', current: '0.3.322', now, minAgeMs: DAY }), '0.3.353');
  assert.equal(pickVersion({ times, latest: '0.3.355', current: '0.3.322', now: now + DAY, minAgeMs: DAY }), '0.3.355');
});

test('never goes past the latest tag, never back, and skips prereleases', () => {
  assert.equal(pickVersion({ times, latest: '0.3.353', current: '0.3.322', now: now + DAY, minAgeMs: DAY }), '0.3.353');
  assert.equal(pickVersion({ times, latest: '0.3.355', current: '0.3.355', now: now + DAY, minAgeMs: DAY }), null);
  assert.equal(pickVersion({ times: { '0.4.0-beta.1': times['0.4.0-beta.1'] }, latest: '0.3.355', current: '0.3.322', now, minAgeMs: DAY }), null);
});

test('reads and moves an exact pin, and leaves a range alone', () => {
  const text = '{\n  "dependencies": {\n    "@anthropic-ai/claude-agent-sdk": "0.3.322",\n    "zod": "4.0.0"\n  }\n}\n';
  assert.equal(pinnedVersion(text), '0.3.322');
  assert.equal(withPin(text, '0.3.354'), text.replace('0.3.322', '0.3.354'));
  assert.equal(pinnedVersion('{"dependencies":{"@anthropic-ai/claude-agent-sdk":"latest"}}'), null);
});

test('drops only the SDK age exceptions, and the list once it is empty', () => {
  const kept = "minimumReleaseAgeExclude:\n  - electron@45.3.2\n  - '@anthropic-ai/claude-agent-sdk-darwin-arm64@0.3.355'\n  - '@anthropic-ai/claude-agent-sdk@0.3.355'\noverrides:\n";
  assert.equal(withoutSdkExcludes(kept), 'minimumReleaseAgeExclude:\n  - electron@45.3.2\noverrides:\n');
  const emptied = "allowBuilds:\n  nx: false\nminimumReleaseAgeExclude:\n  - '@anthropic-ai/claude-agent-sdk@0.3.355'\noverrides:\n";
  assert.equal(withoutSdkExcludes(emptied), 'allowBuilds:\n  nx: false\noverrides:\n');
});

test("uses pnpm's own age limit, a day unless the workspace sets one", () => {
  assert.equal(minimumAgeMs('packages:\n  - server\n'), DAY);
  assert.equal(minimumAgeMs('minimumReleaseAge: 60\n'), 3_600_000);
});

test('reads the age limit as YAML: comments, quotes, escapes and flow style; refuses a value or file it cannot settle', () => {
  assert.equal(minimumAgeMs('minimumReleaseAge: 2880 # two days\n'), 2 * DAY);
  assert.equal(minimumAgeMs("packages:\n  - server\nminimumReleaseAge : '2880'\r\nminimumReleaseAgeExclude:\n  - electron@45.3.2\n"), 2 * DAY);
  assert.equal(minimumAgeMs('"minimumReleaseAge": 2880\n'), 2 * DAY);
  assert.equal(minimumAgeMs('"minimumRelease\\u0041ge": 2880\n'), 2 * DAY);
  assert.equal(minimumAgeMs('{ minimumReleaseAge: 2880 }\n'), 2 * DAY);
  assert.equal(minimumAgeMs('? minimumReleaseAge\n: 2880\n'), 2 * DAY);
  assert.equal(minimumAgeMs('minimumReleaseAge:\n  2880\n'), 2 * DAY);
  assert.equal(minimumAgeMs('base: &age 2880\nminimumReleaseAge: *age\n'), 2 * DAY);
  // Not the top-level setting: the default.
  assert.equal(minimumAgeMs('packages: # minimumReleaseAge: 2880\n  - server\n'), DAY);
  assert.equal(minimumAgeMs('settings: { minimumReleaseAge: 2880 }\nnotes: "minimumReleaseAge: 2880"\n'), DAY);
  assert.equal(minimumAgeMs('minimumReleaseAgeExclude:\n  - electron@45.3.2\n'), DAY);
  assert.equal(minimumAgeMs(''), DAY);
  for (const text of ['minimumReleaseAge: 2_880\n', 'minimumReleaseAge: 2880#x\n', 'minimumReleaseAge: two days\n', 'minimumReleaseAge: -1\n', 'minimumReleaseAge: 1.5\n', 'minimumReleaseAge: true\n', 'minimumReleaseAge: [2880]\n']) {
    assert.throws(() => minimumAgeMs(text), /Cannot read minimumReleaseAge/, text);
  }
  for (const text of ['minimumReleaseAge: 60\nminimumReleaseAge: 2880\n', 'minimumReleaseAge: 60\n"minimumRelease\\u0041ge": 2880\n', 'base: &b { minimumReleaseAge: 2880 }\n<<: *b\n', '- a\n', 'minimumReleaseAge: [\n']) {
    assert.throws(() => minimumAgeMs(text), /Cannot read pnpm-workspace\.yaml/, text);
  }
});

test('does not offer a release younger than an age limit written with an escaped key', () => {
  const now = Date.parse('2026-12-20T00:00:00Z');
  const files = new Map([...PINNED_IN.map((p) => [p, JSON.stringify({ dependencies: { '@anthropic-ai/claude-agent-sdk': '0.3.322' } })]), [WORKSPACE, '"minimumRelease\\u0041ge": 2880\n']]);
  const read = (path) => files.get(path);
  const npmInfo = () => ({ latest: '0.3.354', times: { '0.3.322': new Date(now - 30 * DAY).toISOString(), '0.3.354': new Date(now - 1.5 * DAY).toISOString() } });
  assert.equal(quiet(() => run([], { read, write: () => assert.fail('no write'), npmInfo, install: () => assert.fail('no install'), now })), 1);
  assert.equal(quiet(() => run([], { read, write: () => assert.fail('no write'), npmInfo, install: () => assert.fail('no install'), now: now + DAY })), 0);
});

test('does not offer a release younger than a commented age limit', () => {
  const now = Date.parse('2026-12-20T00:00:00Z');
  const files = new Map([...PINNED_IN.map((p) => [p, JSON.stringify({ dependencies: { '@anthropic-ai/claude-agent-sdk': '0.3.322' } })]), [WORKSPACE, 'minimumReleaseAge: 2880 # two days\n']]);
  const read = (path) => files.get(path);
  const npmInfo = () => ({ latest: '0.3.354', times: { '0.3.322': new Date(now - 30 * DAY).toISOString(), '0.3.354': new Date(now - 1.5 * DAY).toISOString() } });
  assert.equal(quiet(() => run([], { read, write: () => assert.fail('no write'), npmInfo, install: () => assert.fail('no install'), now })), 1);
  assert.equal(quiet(() => run([], { read, write: () => assert.fail('no write'), npmInfo, install: () => assert.fail('no install'), now: now + DAY })), 0);
});

test('keeps other exceptions when a comment sits before them, and edits nothing outside the list', () => {
  const commented = "minimumReleaseAgeExclude:\n  - '@anthropic-ai/claude-agent-sdk@0.3.355'\n  # Electron waits for its own release\n  - electron@45.3.2\n# next\noverrides:\n";
  assert.equal(withoutSdkExcludes(commented), 'minimumReleaseAgeExclude:\n  # Electron waits for its own release\n  - electron@45.3.2\n# next\noverrides:\n');
  const outside = "catalog:\n  - '@anthropic-ai/claude-agent-sdk@0.3.355'\nminimumReleaseAgeExclude:\n  - electron@45.3.2\n";
  assert.equal(withoutSdkExcludes(outside), outside);
  const unindented = 'minimumReleaseAgeExclude:\n- "@anthropic-ai/claude-agent-sdk@0.3.355" # new SDK\n- electron@45.3.2\npackages:\n  - server\n';
  assert.equal(withoutSdkExcludes(unindented), 'minimumReleaseAgeExclude:\n- electron@45.3.2\npackages:\n  - server\n');
  const flow = "minimumReleaseAgeExclude: ['@anthropic-ai/claude-agent-sdk@0.3.355']\n";
  assert.equal(withoutSdkExcludes(flow), flow);
});

function checkout() {
  const pin = (v) => `{\n  "dependencies": {\n    "@anthropic-ai/claude-agent-sdk": "${v}"\n  }\n}\n`;
  const files = new Map([...PINNED_IN.map((p) => [p, pin('0.3.322')]), [WORKSPACE, 'minimumReleaseAgeExclude:\n  - electron@45.3.2\n'], [LOCKFILE, 'lock 0.3.322\n']]);
  return { files, original: new Map(files), read: (p) => files.get(p), write: (p, t) => files.set(p, t) };
}
const info = () => ({ times, latest: '0.3.354' });
const quiet = (fn) => {
  const [log, error] = [console.log, console.error];
  console.log = console.error = () => {};
  try { return fn(); } finally { [console.log, console.error] = [log, error]; }
};

test('a failed --apply puts every file back, and the next run applies the update', () => {
  const disk = checkout();
  let installs = 0;
  const install = () => {
    installs += 1;
    if (installs === 1) throw new Error('registry unreachable');
    disk.files.set(LOCKFILE, 'lock 0.3.354\n');
  };
  assert.throws(() => quiet(() => run(['--apply'], { ...disk, npmInfo: info, install, now: now + DAY })), /registry unreachable.*restored/);
  assert.deepEqual(disk.files, disk.original);
  assert.equal(quiet(() => run(['--apply'], { ...disk, npmInfo: info, install, now: now + DAY })), 0);
  assert.equal(installs, 2);
  for (const p of PINNED_IN) assert.equal(pinnedVersion(disk.files.get(p)), '0.3.354');
  assert.equal(disk.files.get(LOCKFILE), 'lock 0.3.354\n');
});

test('an update pnpm needs an age exception for is undone', () => {
  const disk = checkout();
  const install = () => {
    disk.files.set(WORKSPACE, "minimumReleaseAgeExclude:\n  - electron@45.3.2\n  - '@anthropic-ai/claude-agent-sdk@0.3.354'\n");
    disk.files.set(LOCKFILE, 'lock 0.3.354\n');
  };
  assert.throws(() => quiet(() => run(['--apply'], { ...disk, npmInfo: info, install, now: now + DAY })), /too new/);
  assert.deepEqual(disk.files, disk.original);
});

test('drops an SDK exception that lists several versions, or none, and keeps look-alikes', () => {
  const several = "minimumReleaseAgeExclude:\n  - '@anthropic-ai/claude-agent-sdk@0.3.353 || 0.3.354'\n  - \"@anthropic-ai/claude-agent-sdk-linux-x64@0.3.353 || 0.3.354\" # both\n  - @anthropic-ai/claude-agent-sdk\n  - electron@45.3.2 || 45.3.3\n  - '@anthropic-ai/claude-agent-sdkx@1.0.0'\n  - '@anthropic-ai/sdk@1.8.0'\n";
  assert.equal(withoutSdkExcludes(several), "minimumReleaseAgeExclude:\n  - electron@45.3.2 || 45.3.3\n  - '@anthropic-ai/claude-agent-sdkx@1.0.0'\n  - '@anthropic-ai/sdk@1.8.0'\n");
});

test('an update pnpm needs a multi-version age exception for is undone', () => {
  const disk = checkout();
  const install = () => disk.files.set(WORKSPACE, "minimumReleaseAgeExclude:\n  - electron@45.3.2\n  - '@anthropic-ai/claude-agent-sdk@0.3.353 || 0.3.354'\n");
  assert.throws(() => quiet(() => run(['--apply'], { ...disk, npmInfo: info, install, now: now + DAY })), /too new/);
  assert.deepEqual(disk.files, disk.original);
});

test('reads SDK exceptions as YAML, under a quoted key or in a flow list', () => {
  assert.deepEqual(sdkExcludes("\"minimumReleaseAgeExclude\": ['@anthropic-ai/claude-agent-sdk@0.3.355', electron@45.3.2]\n"), ['@anthropic-ai/claude-agent-sdk@0.3.355']);
  assert.deepEqual(sdkExcludes('packages:\n  - server\n'), []);
  assert.throws(() => sdkExcludes('minimumReleaseAgeExclude: electron@45.3.2\n'), /not a list/);
});

test('refuses, before any pin moves, an SDK exception it cannot remove (a quoted key, a flow list)', () => {
  for (const workspace of [
    "\"minimumReleaseAgeExclude\":\n  - electron@45.3.2\n  - '@anthropic-ai/claude-agent-sdk@0.3.354'\n",
    "minimumReleaseAgeExclude: ['@anthropic-ai/claude-agent-sdk@0.3.354', electron@45.3.2]\n",
    "minimumReleaseAgeExclude: ['@anthropic-ai/claude-agent-sdk@0.3.354']\n",
  ]) {
    const disk = checkout();
    disk.files.set(WORKSPACE, workspace);
    const original = new Map(disk.files);
    let writes = 0;
    assert.throws(() => applyUpdate({ version: '0.3.354', read: disk.read, write: (p, t) => { writes += 1; disk.write(p, t); }, install: () => assert.fail('no install') }), /remove them by hand/, workspace);
    assert.equal(writes, 0, workspace);
    assert.deepEqual(disk.files, original);
  }
});

test('an update pnpm needs an age exception for is undone, whatever form pnpm writes it in', () => {
  for (const after of [
    "\"minimumReleaseAgeExclude\":\n  - electron@45.3.2\n  - '@anthropic-ai/claude-agent-sdk@0.3.354'\n",
    "minimumReleaseAgeExclude: [electron@45.3.2, '@anthropic-ai/claude-agent-sdk-linux-x64@0.3.354']\n",
  ]) {
    const disk = checkout();
    const install = () => { disk.files.set(WORKSPACE, after); disk.files.set(LOCKFILE, 'lock 0.3.354\n'); };
    assert.throws(() => quiet(() => run(['--apply'], { ...disk, npmInfo: info, install, now: now + DAY })), /too new/, after);
    assert.deepEqual(disk.files, disk.original);
  }
});

test('removes block-list SDK exceptions and leaves every other setting as it was', () => {
  const disk = checkout();
  disk.files.set(WORKSPACE, "packages:\n  - server\nminimumReleaseAgeExclude:\n  # why\n  - '@anthropic-ai/claude-agent-sdk@0.3.354'\n  - electron@45.3.2\noverrides:\n  a: 1\n");
  applyUpdate({ version: '0.3.354', read: disk.read, write: disk.write, install: () => {} });
  assert.equal(disk.files.get(WORKSPACE), 'packages:\n  - server\nminimumReleaseAgeExclude:\n  # why\n  - electron@45.3.2\noverrides:\n  a: 1\n');
});
