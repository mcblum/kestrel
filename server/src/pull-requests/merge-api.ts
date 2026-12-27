import { isWanted } from '@kestrel/agent-contract/reviews';
import type { AutopilotRecord } from '@kestrel/agent-contract/reviews';
import type { Run } from '@kestrel/agent-contract/workflows';
import type { Workspace } from '../workspace.ts';
import type { PRWorkflowRecord } from './pr-runs.ts';
import { checkoutIn } from '../working-tree.ts';
import { worktreeOwnerId } from '@kestrel/code-review';
import { folderOf } from '@kestrel/agent-contract/projects';
import { currentBranch, originUrl } from '../git.ts';
import { repositoryWebUrl } from '../repository-url.ts';
import { resolveProvider } from './choose.ts';
import { glabFailureReason, sharedGlabSignIn } from './glab.ts';
import { ghFailureReason } from './github.ts';
import { assertMergeOffer, inspectMerge, performMerge, readMergeOffer, type MergeContext } from './merge.ts';
import type { PullRequestStore } from './store.ts';
const active = new Set<string>();

/** The pilot `runId` as `pilot` is now, unless it is off, another one, or the pull request workflow that owns it was cancelled. */
function pilotOf(pilot: AutopilotRecord | null, flows: readonly PRWorkflowRecord[], runId: string): AutopilotRecord | null {
  if (flows.some(flow => flow.cancelled && ((flow.id && flow.id === pilot?.workflowId) || (flow.autopilotRun && (flow.autopilotRun === runId || flow.autopilotRun === pilot?.repairOf))))) return null;
  return isWanted(pilot) && pilot.runId === runId ? pilot : null;
}

/** Recheck ownership just before a host write, including cancellation of the owning workflow. */
export async function currentAutopilot(workspace: Workspace, sessionId: string, runId: string) {
  const [pilot, workflows] = await Promise.all([workspace.autopilot(sessionId), workspace.prWorkflowLists()]);
  return pilotOf(pilot, workflows[sessionId] ?? [], runId);
}

/** Whatever else must allow a merge, judged on the same snapshot as the pilot (the run that turned Autopilot on). */
export type MergeAllowed = (pilot: AutopilotRecord, runs: readonly Run[]) => boolean;

/**
 * A merge's last check before its host write, on one snapshot (`Workspace.mergeSnapshot`): the pilot `runId` still on,
 * still merging and not cancelled with its workflow, and `allowed` on the same moment's runs. Nothing can change between
 * the reads, so turning the pilot off or pausing or stopping its run at any point before the snapshot holds the merge.
 */
export function finalMergeCheck(workspace: Workspace, sessionId: string, runId: string, allowed?: MergeAllowed): Promise<boolean> {
  return workspace.mergeSnapshot(({ autopilot, prLists, runs }) => {
    const pilot = pilotOf(autopilot.get(sessionId) ?? null, prLists[sessionId] ?? [], runId);
    return pilot?.merge === true && (!allowed || allowed(pilot, runs));
  });
}

/**
 * Where a session's request is merged from, and how the host is reached; null for no such session. Throws a reason.
 * `number`: the request it is for. One linked to the session in this very repository is judged by the branch it was
 * opened from, so an earlier request merges though the checkout moved on; any other by the branch checked out now.
 */
export async function mergeContextOf(workspace: Workspace, sessionId: string, number?: number) {
  const state = await workspace.state();
  const session = state.sessions.find(s => s.id === sessionId);
  if (!session) return null;
  const project = state.projects.find(p => p.id === session.startedIn);
  const folder = project && folderOf(project, session.folderId);
  // A guest merges from its host's worktree (working-tree.ts `checkoutIn`).
  const checkout = checkoutIn(state, session, folder);
  if ('reason' in checkout) throw new Error(checkout.reason);
  const cwd = checkout.path;
  const origin = await originUrl(cwd);
  const choice = await resolveProvider(origin, sharedGlabSignIn);
  if (choice.kind === 'none') throw new Error(choice.reason);
  const web = repositoryWebUrl(origin);
  if (!web) throw new Error('The origin remote has no repository URL.');
  const url = new URL(web);
  const own = number === undefined ? undefined : (await workspace.requestLinks(worktreeOwnerId(session)))
    .findLast((link) => link.number === number && link.host === choice.kind && link.url.toLowerCase().startsWith(`${web}/`.toLowerCase()));
  const branch = own?.branch || await currentBranch(cwd);
  if (!branch) throw new Error('The session has no branch.');
  const ctx: MergeContext = {cwd, branch, host:choice.kind, hostname:url.hostname, repository:decodeURIComponent(url.pathname.slice(1))};
  return { session, ctx, web };
}

/**
 * Autopilot's Merge when green: what the Merge dialog does, with the first method the host allows, at the
 * commit the host says is ready. `granted`: whether the user still allows it, for one a followup's run makes, asked again
 * right before the host write. One merge of a request at a time, shared with the dialog's. Throws a reason.
 */
export async function mergeWhenGreen(workspace: Workspace, store: PullRequestStore, sessionId: string, number: number, expectedHead?: string, runId?: string, allowed?: MergeAllowed, granted?: () => Promise<boolean>): Promise<void | false> {
  const found = await mergeContextOf(workspace, sessionId, number);
  if (!found) throw new Error('The session is gone.');
  const { session, ctx, web } = found;
  const key = `${web}:${number}`;
  if (active.has(key)) throw new Error('A merge is already in progress.');
  active.add(key);
  try {
    const offer = await readMergeOffer(ctx, number);
    // Merged already, by hand or by an ask whose answer was lost: the store is asked again (below) and says so.
    if (offer.pr.state === 'merged') return false;
    assertMergeOffer(ctx, offer);
    if (expectedHead && offer.pr.headSha !== expectedHead) return false;
    const method = offer.methods[0];
    if (!method || !offer.pr.headSha || !offer.pr.baseBranch) throw new Error('No merge method is available for this repository.');
    const stillWanted = async () => (!granted || (await granted())) && (!runId || (await finalMergeCheck(workspace, sessionId, runId, allowed)));
    if (await performMerge(ctx, number, { sha: offer.pr.headSha, base: offer.pr.baseBranch, method: method.id }, undefined, stillWanted) === false) return false;
  } catch (error) {
    throw new Error(hostFailureReason(ctx.host, error));
  } finally {
    active.delete(key);
    store.due(worktreeOwnerId(session));
  }
}
const hostFailureReason = (host: MergeContext['host'], error: unknown): string => (host === 'gitlab' ? glabFailureReason(error) : ghFailureReason(error));

export async function mergePRRoute(parts: readonly string[], method: string, read: () => Promise<Record<string, unknown>>, workspace: Workspace, sample: boolean, store: PullRequestStore) {
  if (method !== 'POST' || parts.length !== 4 || parts[1] !== 'sessions' || !['pr-merge-preview', 'pr-merge'].includes(parts[3]!)) return null;
  if (sample) return { status: 400, body: { error: 'Merging is unavailable for sample sessions.' } };
  let host: MergeContext['host'] = 'github';
  try {
    const body = await read();
    if (!Number.isSafeInteger(body.number) || Number(body.number) < 1) throw new Error('Invalid request number.');
    const number = Number(body.number);
    const found = await mergeContextOf(workspace, parts[2]!, number);
    if (!found) return {status:404,body:{error:'No such session'}};
    const { session, ctx, web } = found;
    host = ctx.host;
    if (parts[3] === 'pr-merge-preview') return {status:200,body:await inspectMerge(ctx, number)};
    if (typeof body.sha !== 'string' || !/^[a-f0-9]{40,64}$/i.test(body.sha) || typeof body.base !== 'string' || typeof body.method !== 'string') throw new Error('Invalid merge confirmation.');
    const key = `${web}:${number}`;
    if (active.has(key)) throw new Error('A merge is already in progress.');
    active.add(key);
    try { return {status:200,body:await performMerge(ctx, number, {sha:body.sha,base:body.base,method:body.method})}; }
    finally { active.delete(key); store.due(worktreeOwnerId(session)); }
  } catch (error) { return {status:400,body:{error:hostFailureReason(host, error)}}; }
}
