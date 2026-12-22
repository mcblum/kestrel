import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCKFILE, PINNED_IN, WORKSPACE, compareVersions, minimumAgeMs, pickVersion, pinnedVersion, run, withPin, withoutSdkExcludes } from './update-claude-sdk.mjs';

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
