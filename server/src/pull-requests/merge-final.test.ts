// A merge's last check before its host write (merge-api.ts `finalMergeCheck`): the pilot that is merging and the run that
// turned it on, read as one snapshot, so pausing or stopping the run, or turning the pilot off, while the merge reads the
// host holds the merge, and no write lands between the two reads.
import { describe, expect, it, vi } from 'vitest';
import type { AutopilotRecord } from '@kestrel/agent-contract/reviews';
import { parseWorkflow, STORED } from '@kestrel/agent-contract/workflows';
import { newRun, type Run } from '@kestrel/agent-contract/workflows';
import { memoryPersistence } from '../persistence/memory.ts';
import { Workspace } from '../workspace.ts';
import { finalMergeCheck, type MergeAllowed } from './merge-api.ts';
import { performMerge, type MergeContext } from './merge.ts';
import { runMayMerge } from './request-actions.ts';
import type { CommandRunner } from './types.ts';

const sha = 'a'.repeat(40);
const ctx: MergeContext = { cwd: '/repo', host: 'github', repository: 'owner/repo', hostname: 'github.com', branch: 'feature' };
const pr = { number: 12, state: 'OPEN', headRefName: 'feature', baseRefName: 'main', headRefOid: sha, mergeStateStatus: 'CLEAN', mergeable: 'MERGEABLE', url: 'https://github.com/owner/repo/pull/12' };
const repo = { allow_squash_merge: true, allow_merge_commit: false, allow_rebase_merge: false };
// What the runtime hands the merge (runtime.ts `runAllowsMerge`): the run that turned the pilot on, from the same snapshot.
const allowed: MergeAllowed = (pilot, runs) => !pilot.workflowId || runMayMerge(runs.find((run) => run.id === pilot.workflowId) ?? null, pilot, 12);

async function world() {
  const workspace = new Workspace(memoryPersistence());
  const parsed = parseWorkflow({ name: 'Ship a fix', start: 'merge', stages: { merge: { does: { action: 'merge-when-green' }, to: [{ stage: 'end' }] } }, limits: { stages: 20, minutes: 600 } }, STORED);
  if (!parsed.ok) throw new Error(parsed.problem);
  const run: Run = { ...newRun({ id: 'run-1', workflow: { id: 'wf-1', version: 1, name: 'Ship a fix' }, def: parsed.workflow, machine: 'here', lead: 'lead', project: null, input: { kind: 'you', text: 'Fix it.', session: null } }, 0), state: 'waiting', at: 'merge', data: { request: { number: 12, host: 'github' } } };
  await workspace.runs.put(run);
  const pilot: AutopilotRecord = { runId: 'ap-12', number: 12, merge: true, watch: false, watchMinutes: 10, rounds: 0, maxRounds: 2, roundMinutes: 10, handled: [], workflowId: 'run-1' } as AutopilotRecord;
  await workspace.setAutopilot('lead', pilot);
  const last = () => finalMergeCheck(workspace, 'lead', 'ap-12', allowed);
  return { workspace, run, pilot, last };
}

describe('a merge\'s last check', () => {
  it('sends no merge when the run is paused while the merge reads the host', async () => {
    const { workspace, run, last } = await world();
    const commands = vi.fn<CommandRunner>().mockImplementation(async () => {
      const reply = [pr, repo, { merged: true }][commands.mock.calls.length - 1];
      // The user pauses the run while the merge is still reading the request and the repository.
      if (commands.mock.calls.length === 2) await workspace.runs.put({ ...run, state: 'paused' });
      return { stdout: JSON.stringify(reply) };
    });
    await expect(performMerge(ctx, 12, { sha, base: 'main', method: 'squash' }, commands, last)).resolves.toBe(false);
    expect(commands).toHaveBeenCalledTimes(2);
  });

  it('reads the pilot and its run as one moment: a pause either lands before the snapshot and holds it, or after it', async () => {
    const { workspace, run, last } = await world();
    // Asked first, the pause queued behind it: the snapshot is from before the pause, whole.
    const [before] = await Promise.all([last(), workspace.runs.put({ ...run, state: 'paused' })]);
    expect(before).toBe(true);
    expect(await last()).toBe(false);
    // The pause queued first: the snapshot sees it.
    await workspace.runs.put(run);
    const pausing = workspace.runs.put({ ...run, state: 'paused' });
    const after = last();
    await pausing;
    expect(await after).toBe(false);
  });

  it('holds the merge for a pilot turned off, replaced, or not merging, and for a run stopped or past its merge stage', async () => {
    const { workspace, run, pilot, last } = await world();
    expect(await last()).toBe(true);
    await workspace.setAutopilot('lead', { ...pilot, merge: false });
    expect(await last()).toBe(false);
    await workspace.setAutopilot('lead', { ...pilot, runId: 'ap-other', workflowId: undefined });
    expect(await last()).toBe(false);
    await workspace.setAutopilot('lead', pilot);
    await workspace.runs.put({ ...run, state: 'stopped' });
    expect(await last()).toBe(false);
  });
});
