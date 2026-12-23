// Backport as an action (release-lines-plan.md, B.4): `start` is startBackport(source, line, by), the one function every
// trigger calls (the PR workflow card, a request's row menu, the Releases tab, the agent tool, the workflow action), on
// the computer that holds the project. In order:
//   1. the key (`backportKey`) is written durably first; a repeat answers the backport it names;
//   2. the refusals, in the plan's order, each with its reason (`backportRefusal`), letting the key go;
//   3. the commits from the host's record (picks.ts);
//   4. a session from the line's branch on `backport/<n>-to-<line>` (under the branch prefix), a delegate child of the
//      source session when it is here, never Bypass and never a guest;
//   5. Kestrel itself runs `git cherry-pick -x`, no model: clean, the PR workflow opens the request against the line;
//      a conflict is aborted and the session's first turn goes to Build, and the same workflow opens it once that turn ends.
// `advance` carries every unfinished backport on (after a turn, and after a restart) from what the ledger says.
import { Refused } from '@kestrel/agent-contract/core';
import type { HostKind } from '@kestrel/agent-contract/core';
import { hostTerms, requestNumber } from '@kestrel/agent-contract/core';
import { backportKey, backportRefusal, backportTitle, notTheRequestsCommit, tagLinesReadOnly, type BackportFacts, type BackportRequest, type BackportStarted, type ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import type { Sourced } from '@kestrel/agent-contract/core';
import { backportBranch, matchBranch, patchBumpVersion, type CherryPick } from '@kestrel/release-lines';
import type { PRForm } from '../pull-requests/create.ts';
import type { MergedRequest } from '../pull-requests/merged.ts';
import { commitOf, developBranchOf, fetchOriginOrRefuse, isInHistory, remoteRef, repoGit, type RepoGit } from './git.ts';
import type { BackportLedger, LedgerEntry } from './ledger.ts';
import { cherryPickFor, pickedOnLine } from './picks.ts';
import { versionOfLine } from './versions.ts';

/** The sessions a backport works in, as the runtime makes and runs them. */
export interface BackportSessions {
  /**
   * A new session in the project, its worktree cut from the host's `line` on `branch`, its agent left dormant (no model
   * runs until `wake`). Its runner is Build's; never Bypass, never a guest. `parent`: the session it is a delegate child of.
   */
  start(args: { projectId: string; line: string; at: string; branch: string; title: string; prompt: string; parent: string | null }): Promise<{ sessionId: string; worktree: string; branch: string }>;
  exists(sessionId: string): Promise<boolean>;
  worktreeOf(sessionId: string): Promise<string | null>;
  /** Gives the session its first turn, with `brief`. */
  wake(sessionId: string, brief: string): Promise<void>;
  /** Whether its turn is still going. */
  working(sessionId: string): boolean;
  /** Starts the PR workflow on the session, opening `form` (whose base is the line) from `branch`. A workflow already there is no error. */
  openRequest(sessionId: string, form: PRForm, branch: string, opts: { autoMerge: boolean }): Promise<void>;
  /** The request the session opened from `branch`, once there; `open` while it is open or a draft. */
  /**
   * `fresh`: asked of the host now, never the PR store's held answer (a release stage's last look before it passes).
   * `saved`: with nothing held, the session's saved request link and its last-seen state (for showing activity only;
   * never for a guard that decides, which a stale saved state could block).
   */
  requestOf(sessionId: string, branch: string, opts?: { fresh?: boolean; saved?: boolean }): Promise<SessionRequest | null>;
  /** Why the session's PR workflow for `branch` ended without opening a request; null while it runs or once it opened one. */
  workflowEnded(sessionId: string, branch: string): Promise<string | null>;
  /** Whether the session's PR workflow for `branch` has opened its request (knows its number), whatever the PR store holds now. */
  workflowOpened?(sessionId: string, branch: string): Promise<boolean>;
}

/** A request a release session opened, as the host last said. */
export interface SessionRequest {
  url: string;
  number: number;
  open: boolean;
  state: 'draft' | 'open' | 'merged' | 'closed';
}

export interface BackportDeps {
  ledger: BackportLedger;
  config(projectId: string): Promise<ReleaseLineConfig | null>;
  /** This computer's own project and its checkout (refused when it has none). */
  checkout(projectId: string): Promise<{ projectId: string; path: string }>;
  /** The project's base branch from its Git defaults ('' for automatic). */
  baseBranch(projectId: string): Promise<string>;
  /** The checkout's host, or null when it has none Kestrel can work with. */
  host(cwd: string): Promise<HostKind | null>;
  merged(cwd: string, host: HostKind, number: number): Promise<Sourced<MergedRequest | null>>;
  /** The account's branch prefix ('' for none). */
  prefix(): Promise<string>;
  sessions: BackportSessions;
  /** A second commit with the line's next patch version (B.10, 6), when asked; absent, a bump is refused. */
  patchBump?(worktree: string, projectId: string, line: string): Promise<void>;
  git?(cwd: string): RepoGit;
  clock?(): number;
}

const noHost = 'This project\'s origin is not on GitHub or GitLab, so Kestrel cannot read its requests. Check its origin remote.';
const noRequest = (host: HostKind, number: number): string => `There is no ${hostTerms(host).short} ${requestNumber(hostTerms(host), number)} on the project's host. Check the number.`;

export class Backports {
  private readonly inFlight = new Map<string, Promise<BackportStarted>>();
  private advancing: Promise<void> | null = null;

  constructor(private readonly deps: BackportDeps) {}

  private gitOf(cwd: string): RepoGit {
    return (this.deps.git ?? repoGit)(cwd);
  }

  /** startBackport(source, line, by): one backport per project, request and line, however often it is asked. */
  start(req: BackportRequest, by: string | null): Promise<BackportStarted> {
    const key = backportKey(req.projectId, req.request, req.line);
    const running = this.inFlight.get(key);
    if (running) return running;
    const work = this.startOnce(key, req, by).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, work);
    return work;
  }

  private async startOnce(key: string, req: BackportRequest, by: string | null): Promise<BackportStarted> {
    const held = await this.deps.ledger.get(key);
    if (held?.sessionId && held.state !== 'failed' && (await this.deps.sessions.exists(held.sessionId))) return this.answer(await this.carry(held), true);
    if (held) await this.deps.ledger.release(key);
    const { taken, entry: claimed } = await this.deps.ledger.claim({ key, projectId: req.projectId, line: req.line, request: { ...req.request, title: '', url: '' }, commits: [], mainline: null, state: 'starting', sessionId: null, branch: null, requestUrl: null, requestNumber: null, at: this.deps.clock?.() ?? Date.now(), bump: req.bump, askedBy: by });
    if (!taken) return this.answer(claimed, true);
    try {
      const facts = await this.facts(req);
      const sessionEntry = await this.makeSession(key, req, facts);
      return this.answer(await this.pick(sessionEntry), false);
    } catch (error) {
      const now = await this.deps.ledger.get(key);
      // Nothing made yet: the key goes, so the backport may be asked again once the reason is dealt with.
      if (!now?.sessionId) await this.deps.ledger.release(key);
      throw error;
    }
  }

  /** Steps 1 and 2: what the holder finds out, refused in the plan's order before anything is made. */
  private async facts(req: BackportRequest): Promise<{ request: MergedRequest; pick: CherryPick; projectId: string; lineHead: string }> {
    const config = await this.deps.config(req.projectId);
    const early = (f: Partial<BackportFacts>) => backportRefusal({ config, developBranch: '', line: req.line, lineExists: true, mergedIntoDevelop: true, alreadyOnLine: false, request: req.request, ...f });
    const off = early({});
    if (off && !config?.enabled) throw new Refused(off);
    const checkout = await this.deps.checkout(req.projectId);
    const git = this.gitOf(checkout.path);
    await fetchOriginOrRefuse(git, 'backport a request');
    const develop = await developBranchOf(git, config!.developBranch, await this.deps.baseBranch(checkout.projectId));
    const lineHead = await commitOf(git, remoteRef(req.line));
    const lineExists = lineHead !== null;
    // A patch bump writes the version file: refused before anything is made when the version is a tag (finding 9).
    if (req.bump === 'patch' && config?.version.from !== 'file') throw new Refused(tagLinesReadOnly);
    const before = early({ developBranch: develop, lineExists });
    if (before) throw new Refused(before);
    const host = await this.deps.host(checkout.path);
    if (!host || host !== req.request.host) throw new Refused(host ? `This project's requests are on ${hostTerms(host).service}, not ${hostTerms(req.request.host).service}.` : noHost);
    const read = await this.deps.merged(checkout.path, host, req.request.number);
    if (read.state !== 'ready') throw new Refused(read.state === 'unavailable' ? read.reason : 'The host has not answered yet. Try again.');
    if (!read.value) throw new Refused(noRequest(host, req.request.number));
    const request = read.value;
    const developRef = remoteRef(develop);
    const merged = request.state === 'merged' && request.baseBranch === develop && !!request.mergeSha && (await isInHistory(git, request.mergeSha, developRef));
    const notMerged = backportRefusal({ config, developBranch: develop, line: req.line, lineExists, mergedIntoDevelop: merged, alreadyOnLine: false, request: req.request });
    if (notMerged) throw new Refused(notMerged);
    const pick = await cherryPickFor(git, request);
    if (!pick.ok) throw new Refused(pick.reason);
    // Started from a commit row: that commit must be the request's own change (its merge, or one it picks), not merely a
    // commit whose message names the request.
    if (req.fromCommit && req.fromCommit !== request.mergeSha && !pick.value.commits.includes(req.fromCommit)) throw new Refused(notTheRequestsCommit(req.request, req.fromCommit));
    const already = await pickedOnLine(git, pick.value, remoteRef(req.line), developRef);
    const refusal = backportRefusal({ config, developBranch: develop, line: req.line, lineExists, mergedIntoDevelop: merged, alreadyOnLine: already, request: req.request });
    if (refusal) throw new Refused(refusal);
    if (req.bump === 'patch') await this.refuseBump(git, config!, req.line, lineHead!);
    return { request, pick: pick.value, projectId: checkout.projectId, lineHead: lineHead! };
  }

  /** A patch bump that could not be written is refused here, before a session or a pick is made. */
  private async refuseBump(git: RepoGit, config: ReleaseLineConfig, line: string, lineHead: string): Promise<void> {
    if (!this.deps.patchBump) throw new Refused('A patch bump cannot be added to this backport here. Cut the release separately.');
    const numbers = matchBranch(config.branchPattern, line)!;
    const current = await versionOfLine(git, lineHead, line, config.version, numbers);
    if (current.version === null) throw new Refused(current.problem ?? `${line} has no version Kestrel can read.`);
    const next = patchBumpVersion(current.version, numbers, config);
    if (!next.ok) throw new Refused(next.reason);
  }

  /** Step 4: the session, from the line's branch, recorded before the pick runs. */
  private async makeSession(key: string, req: BackportRequest, facts: { request: MergedRequest; pick: CherryPick; projectId: string; lineHead: string }): Promise<LedgerEntry> {
    const prefix = await this.deps.prefix();
    const leaf = backportBranch(req.request.number, req.line);
    const wanted = prefix ? `${prefix}/${leaf}` : leaf;
    const title = backportTitle(req.request, req.line, facts.request.title);
    const parent = req.fromSession && (await this.deps.sessions.exists(req.fromSession)) ? req.fromSession : null;
    const prompt = `${title}\n\nKestrel cherry-picks ${facts.request.url} onto ${req.line} with \`git cherry-pick -x\` and opens the request against ${req.line}.`;
    // Cut from the exact commit the checks above read (finding 4), never from whatever a local branch holds.
    const made = await this.deps.sessions.start({ projectId: facts.projectId, line: req.line, at: facts.lineHead, branch: wanted, title, prompt, parent });
    const entry = await this.deps.ledger.update(key, { state: 'picking', lineHead: facts.lineHead, sessionId: made.sessionId, branch: made.branch, commits: [...facts.pick.commits], mainline: facts.pick.mainline, request: { ...req.request, title: facts.request.title, url: facts.request.url } });
    if (!entry) throw new Error(`The backport ${key} was let go while its session started.`);
    return entry;
  }

  /** Step 5: Kestrel's own cherry-pick. Clean: open the request. Conflict: abort, and Build's turn. */
  private async pick(entry: LedgerEntry): Promise<LedgerEntry> {
    const worktree = entry.sessionId ? await this.deps.sessions.worktreeOf(entry.sessionId) : null;
    if (!worktree || !entry.sessionId) throw new Refused('The backport\'s session has no worktree, so nothing was picked.');
    const git = this.gitOf(worktree);
    await git(['cherry-pick', '--abort'], { allowFail: true });
    const picked = await git(['rev-list', '--count', `${entry.lineHead ?? remoteRef(entry.line)}..HEAD`]).then((n) => Number(n.trim()), () => 0);
    if (picked === 0) {
      const args = ['cherry-pick', '-x', ...(entry.mainline ? ['-m', String(entry.mainline)] : []), ...entry.commits];
      const clean = await git(args).then(() => true, () => false);
      if (!clean) {
        await git(['cherry-pick', '--abort'], { allowFail: true });
        const resolving = await this.deps.ledger.update(entry.key, { state: 'resolving' });
        await this.deps.sessions.wake(entry.sessionId, this.brief(entry));
        return resolving ?? entry;
      }
    }
    return this.open({ ...entry, state: 'picking' }, worktree);
  }

  /** The Build brief for a conflict (B.4 step 4). */
  private brief(entry: LedgerEntry): string {
    const name = `${hostTerms(entry.request.host).short} ${requestNumber(hostTerms(entry.request.host), entry.request.number)}`;
    const command = `git cherry-pick -x ${entry.mainline ? `-m ${entry.mainline} ` : ''}${entry.commits.join(' ')}`;
    return [
      `Backport ${name} (${entry.request.url}) to ${entry.line}.`,
      `Kestrel ran \`${command}\` in this worktree (branch ${entry.branch}, cut from ${entry.line}) and it conflicted, so it was aborted.`,
      `Cherry-pick these commits with -x, in this order: ${entry.commits.join(', ')}. Resolve each conflict keeping ${entry.line}'s existing behaviour, run the affected tests, commit, and report what you changed and why.`,
      `Do not push and do not open a request: when your turn ends, Kestrel opens it against ${entry.line}.`,
    ].join('\n\n');
  }

  private form(entry: LedgerEntry): PRForm {
    const title = backportTitle(entry.request, entry.line, entry.request.title);
    const body = [`Backport of ${entry.request.url} to \`${entry.line}\`.`, '', `Cherry-picked with \`git cherry-pick -x${entry.mainline ? ` -m ${entry.mainline}` : ''}\`:`, '', ...entry.commits.map((sha) => `- ${sha}`)].join('\n');
    return { title, body, base: entry.line, draft: false };
  }

  /** The patch bump when asked, then the PR workflow, recorded as opening before it starts. */
  private async open(entry: LedgerEntry, worktree: string): Promise<LedgerEntry> {
    if (entry.bump === 'patch' && this.deps.patchBump && entry.state !== 'opening') {
      try {
        await this.deps.patchBump(worktree, entry.projectId, entry.line);
      } catch (error) {
        // Kept with its reason (finding 9): asking again lets the key go and starts over.
        return (await this.deps.ledger.update(entry.key, { state: 'failed', reason: error instanceof Error ? error.message : String(error) })) ?? entry;
      }
    }
    const opening = (await this.deps.ledger.update(entry.key, { state: 'opening' })) ?? entry;
    // A request that sets a version is merged by a person, never by Autopilot (finding 2).
    await this.deps.sessions.openRequest(opening.sessionId!, this.form(opening), opening.branch!, { autoMerge: entry.bump !== 'patch' });
    return (await this.deps.ledger.update(entry.key, { workflowStarted: true })) ?? opening;
  }

  /** Brings an entry up to date: its request once open. */
  private async carry(entry: LedgerEntry): Promise<LedgerEntry> {
    if ((entry.state !== 'opening' && entry.state !== 'open') || !entry.sessionId || !entry.branch) return entry;
    const request = await this.deps.sessions.requestOf(entry.sessionId, entry.branch);
    if (!request) {
      const ended = entry.workflowStarted ? await this.deps.sessions.workflowEnded(entry.sessionId, entry.branch) : null;
      return ended ? ((await this.deps.ledger.update(entry.key, { state: 'failed', reason: ended })) ?? entry) : entry;
    }
    // An open backport is asked again too: a request closed since is a failure, never answered as open (round 2, finding 10).
    if (request.state === 'closed') return (await this.deps.ledger.update(entry.key, { state: 'failed', reason: `${request.url} was closed without merging.` })) ?? entry;
    if (entry.state === 'open') return entry;
    return (await this.deps.ledger.update(entry.key, { state: 'open', requestUrl: request.url, requestNumber: request.number })) ?? entry;
  }

  private answer(entry: LedgerEntry, existing: boolean): BackportStarted {
    const state = entry.state === 'starting' || entry.state === 'picking' ? 'opening' : entry.state;
    const request = entry.requestUrl && entry.requestNumber ? { url: entry.requestUrl, number: entry.requestNumber } : null;
    return { key: entry.key, sessionId: entry.sessionId ?? '', branch: entry.branch ?? '', state, request, existing, ...(entry.reason ? { reason: entry.reason } : {}) };
  }

  /**
   * Carries every unfinished backport on: a pick a restart cut short, a conflict whose Build turn has ended, a request
   * that has opened. Asked after a session's turn and at start. One pass at a time; never throws.
   */
  advance(): Promise<void> {
    this.advancing ??= this.advanceAll().finally(() => {
      this.advancing = null;
    });
    return this.advancing;
  }

  private async advanceAll(): Promise<void> {
    for (const entry of Object.values(await this.deps.ledger.all())) {
      if (this.inFlight.has(entry.key) || entry.state === 'open' || entry.state === 'failed') continue;
      try {
        await this.advanceOne(entry);
      } catch (error) {
        console.log(`[kestrel] backport ${entry.key} waits: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  private async advanceOne(entry: LedgerEntry): Promise<void> {
    if (!entry.sessionId || !(await this.deps.sessions.exists(entry.sessionId))) {
      // Its session never came (a restart while it started), or was deleted: the key goes so it may be asked again.
      await this.deps.ledger.release(entry.key);
      return;
    }
    if (entry.state === 'picking') {
      await this.pick(entry);
      return;
    }
    if (entry.state === 'resolving' && !this.deps.sessions.working(entry.sessionId)) {
      const worktree = await this.deps.sessions.worktreeOf(entry.sessionId);
      if (worktree) await this.open(entry, worktree);
      return;
    }
    if (entry.state === 'opening' && !entry.workflowStarted) {
      // Stopped between recording it and starting the workflow: start it now (`openRequest` takes one already there).
      const worktree = await this.deps.sessions.worktreeOf(entry.sessionId);
      if (worktree) await this.open(entry, worktree);
      return;
    }
    await this.carry(entry);
  }
}
