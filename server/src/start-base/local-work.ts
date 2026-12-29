import { createHash } from 'node:crypto';
import { git } from '../repository/git-run.ts';
import { currentBranch, headCommit, oneAtATime, prepareCheckoutEdits, repoRoot, type WorktreeStart } from '../git.ts';
import type { FreshStart } from '../base-refresh.ts';
import { STASH_ARGS, type LocalWorkAnswer, type LocalWorkQuestion } from '@kestrel/settings';
import { Refused } from '@kestrel/agent-contract/core';

/** Return the question before claiming the draft, storing a session or starting its agent. */
export class LocalWorkRequired extends Error {
  constructor(readonly question: LocalWorkQuestion) {
    super('Choose which local work to include.');
  }
}

export function localWorkAnswer(value: unknown): LocalWorkAnswer | 'ask' | undefined {
  if (value === undefined || value === 'ask') return value;
  const answer = value as Partial<LocalWorkAnswer> | null;
  if (typeof answer?.revision !== 'string' || typeof answer.local !== 'boolean') throw new Refused('Choose which local work to include.');
  return answer as LocalWorkAnswer;
}

async function checkoutEdits(repo: string, branch: string, local: string) {
  if (await currentBranch(repo) !== branch || await headCommit(repo) !== local) return '';
  return git(repo, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=all']);
}

export async function resolveLocalWork(repo: string, fresh: FreshStart, answer: LocalWorkAnswer | 'ask', projectId: string, folderId: string, enabled: boolean): Promise<FreshStart> {
  repo = await repoRoot(repo) ?? repo;
  const branch = fresh.start ? fresh.start.baseRef : await currentBranch(repo);
  const local = branch && (await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], { allowFail: true })).trim();
  if (!branch || !local) {
    if (answer !== 'ask') throw new Refused('The local branch changed. Start again to review it.');
    return fresh;
  }
  const tip = fresh.start?.head ?? local;
  const [status, counts] = await Promise.all([
    checkoutEdits(repo, branch, local),
    local === tip ? '0 0' : git(repo, ['rev-list', '--left-right', '--count', `${local}...${tip}`]),
  ]);
  const [ahead = 0, behind = 0] = counts.trim().split(/\s+/).map(Number);
  const edits = status.split('\0').length - 1;
  const revision = workRevision(repo, branch, local, tip, status);
  if (!ahead && !edits && (answer === 'ask' || !answer.local)) return { ...fresh, start: fresh.start ?? { head: local, base: local, baseRef: branch } };
  if (answer === 'ask' || answer.revision !== revision) {
    if (!ahead && !edits) throw new Refused('The local work changed. Start again to review it.');
    const fetchState = fresh.fetched ? 'latest' : !enabled ? 'disabled' : fresh.notice?.level === 'warning' ? 'failed' : 'local';
    throw new LocalWorkRequired({ projectId, folderId, fetchState, branch, ahead, behind, edits, revision });
  }
  const useLocal = answer.local && ahead > 0;
  const head = useLocal ? local : tip;
  const start: WorktreeStart = { head, base: head, baseRef: branch };
  if (answer.local && edits) {
    const copy = await prepareCheckoutEdits(repo, head, { branch, local, status });
    if (copy.length) start.copyEdits = copy;
  }
  return { start, notice: useLocal ? { level: 'info', text: `Started from the local ${branch}.` } : fresh.notice };
}

function workRevision(repo: string, branch: string, local: string, tip: string, status: string): string {
  const snapshot = createHash('sha256').update(JSON.stringify([repo, branch, local, tip, status])).digest('hex');
  return `${tip}:${snapshot}`;
}

/** Only the explicit Run action writes to the project checkout. Never take a command or path from the client. */
export async function stashLocalWork(folder: string, revision: string): Promise<{ revision: string }> {
  const repo = await repoRoot(folder);
  if (!repo) throw new Refused('The project is no longer a Git checkout.');
  return oneAtATime(repo, async () => {
    const branch = await currentBranch(repo);
    if (!branch) throw new Refused('The checkout changed. Cancel and start again to review it.');
    const local = await headCommit(repo);
    const status = await checkoutEdits(repo, branch, local);
    const tip = revision.split(':')[0] ?? '';
    if (!status || revision !== workRevision(repo, branch, local, tip, status)) {
      throw new Refused('The branch or changed files no longer match this dialog. Cancel and start again to review them.');
    }
    const before = await git(repo, ['rev-parse', '--verify', '--quiet', 'refs/stash'], { allowFail: true });
    await git(repo, [...STASH_ARGS]);
    const after = await git(repo, ['rev-parse', '--verify', '--quiet', 'refs/stash'], { allowFail: true });
    if (!after || after === before) throw new Refused('Git did not create a stash. Check the project checkout.');
    return { revision: workRevision(repo, branch, local, tip, '') };
  });
}
