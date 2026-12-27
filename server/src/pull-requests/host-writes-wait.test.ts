// A command that writes to the host may wait for its turn behind others (@kestrel/agent-host/commands). Cancelled in that
// time, it is not started: asked again as it starts, through the runner the server uses, with stand-ins for git, gh and glab.
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inBackground, runCommand } from '@kestrel/agent-host/commands';
import type { PullRequest } from '@kestrel/agent-contract/core';
import { cancelConflictCI } from './cancel-conflict-ci.ts';
import { markReady, publishPR } from './create.ts';
import { gitlabCommands } from './gitlab.ts';
import { performMerge, type MergeContext } from './merge.ts';
import { NotAllowed } from './step-failure.ts';

const sha = 'a'.repeat(40);
const REQUEST = { number: 7, state: 'OPEN', headRefName: 'feat', baseRefName: 'main', headRefOid: sha, mergeStateStatus: 'CLEAN', mergeable: 'MERGEABLE', url: 'https://github.com/o/r/pull/7' };
const conflicting = { number: 7, state: 'open', html_url: 'https://github.com/o/r/pull/7', mergeable: false, head: { sha, ref: 'feat', repo: { id: 1 } }, base: { repo: { id: 1 } } };
const jobs = { workflow_runs: [{ id: 5, event: 'pull_request', head_sha: sha, head_branch: 'feat', status: 'queued', pull_requests: [{ number: 7 }] }] };
const SHIM = `#!${process.execPath}
const { appendFileSync } = require('node:fs');
const args = process.argv.slice(2);
const line = [require('node:path').basename(process.argv[1]), ...args].join(' ');
appendFileSync(__dirname + '/ran.log', line + '\\n');
const answers = ${JSON.stringify([['git rev-parse --verify', sha], ['pr list', '[]'], ['mr list', '[]'], ['pr view', JSON.stringify(REQUEST)], ['/actions/runs?', JSON.stringify(jobs)], ['/cancel', ''], ['/merge', '{"merged":true}'], ['pulls/7', JSON.stringify(conflicting)], ['repos/o/r', '{"allow_squash_merge":true}'], ['create', 'https://github.com/o/r/pull/7']])};
console.log((answers.find(([part]) => line.includes(part)) ?? ['', ''])[1]);
`;

const ctx = (cwd: string): MergeContext => ({ cwd, host: 'github', hostname: 'github.com', repository: 'o/r', branch: 'feat' });
const form = { title: 'T', body: 'B', base: 'main', draft: false };
type Allowed = () => Promise<boolean>;
/** Each write: how it is made, the command that must not run, and which time it is asked is the one right before that. */
const WRITES: [string, string, number, (cwd: string, allowed: Allowed) => Promise<unknown>, unknown][] = [
  ['the push', 'git push', 1, (cwd, allowed) => publishPR(cwd, 'feat', form, { allowed }), NotAllowed],
  ['opening the request', 'gh pr create', 3, (cwd, allowed) => publishPR(cwd, 'feat', form, { allowed }), NotAllowed],
  ['opening it on GitLab', 'glab mr create', 3, (cwd, allowed) => publishPR(cwd, 'feat', form, { allowed, commands: gitlabCommands }), NotAllowed],
  ['marking it ready', 'gh pr ready', 0, (cwd, allowed) => markReady(cwd, 'github', 'https://github.com/o/r/pull/7', allowed), NotAllowed],
  ['marking it ready on GitLab', 'glab mr update --ready', 0, (cwd, allowed) => markReady(cwd, 'gitlab', 'https://git.example/o/r/7', allowed), NotAllowed],
  ['the merge', 'pulls/7/merge', 1, (cwd, allowed) => performMerge(ctx(cwd), 7, { sha, base: 'main', method: 'squash' }, undefined, allowed), false],
  ['cancelling its CI', 'actions/runs/5/cancel', 1, (cwd, allowed) => cancelConflictCI(ctx(cwd), { number: 7, headSha: sha, headBranch: 'feat', readiness: 'conflicts', url: REQUEST.url } as PullRequest, allowed), 0],
];

// Only for a test that hangs: each write runs several programs first.
vi.setConfig({ testTimeout: 30_000 });

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-host-writes-')));
  for (const name of ['git', 'gh', 'glab']) {
    writeFileSync(join(dir, name), SHIM);
    chmodSync(join(dir, name), 0o755);
  }
  vi.stubEnv('PATH', dir);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
const ran = () => (existsSync(join(dir, 'ran.log')) ? readFileSync(join(dir, 'ran.log'), 'utf8') : '');

/** Every place background work may have, taken until the returned is called. */
function fill(): () => Promise<unknown> {
  const stop = new AbortController();
  const held = inBackground(async () => Array.from({ length: 4 }, () => runCommand(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { signal: stop.signal }).catch(() => undefined)));
  return async () => (stop.abort(), Promise.all(await held));
}

describe.skipIf(process.platform === 'win32')('a write to the host that waits for its turn', () => {
  it.each(WRITES)('%s is not started once it was cancelled', async (_name, command, nth, write, answer) => {
    let cancelled = false;
    let asked = 0;
    let free: (() => Promise<unknown>) | undefined;
    const allowed = async () => {
      // Said yes, then every place is taken: the command is asked for and waits.
      if (++asked === Math.max(nth, 1) && !free) free = fill();
      return !cancelled;
    };
    // One that is asked only as it starts waits from the beginning.
    if (nth === 0) free = fill();
    const writing = inBackground(() => write(dir, allowed)).then((value) => ({ value }), (error: unknown) => ({ error }));
    await vi.waitFor(() => expect(free).toBeDefined(), { timeout: 20_000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ran()).not.toContain(command);
    cancelled = true;
    await free!();
    const end = await writing;
    if (answer === NotAllowed) expect(end).toMatchObject({ error: expect.any(NotAllowed) });
    else expect(end).toEqual({ value: answer });
    expect(ran()).not.toContain(command);
  });

  it.each(WRITES)('%s is made when it was not', async (_name, command, _nth, write) => {
    await write(dir, async () => true);
    expect(ran()).toContain(command);
  });
});
