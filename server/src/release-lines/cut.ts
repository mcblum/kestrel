// Cut release (release-lines-plan.md, B.6): on a line (or the develop line), a session from that branch on
// `release-cut/<version>` (under the branch prefix) where Kestrel itself, with no model, writes the version (into the
// version file, replacing only the version's own characters, or with the project's set command, run and checked in a
// scratch copy before the session is made: prepare.ts), and the notes stub from its template when one is due, as one
// commit `chore(release): <version>`; the PR workflow then opens it against the line. A person merges it and the
// project's CI does the rest: a cut never tags, builds or publishes. A project whose version is a tag is released by
// pushing one (tag-cut.ts). One cut per line at a time: while one is open it is refused, linking it.
import { Refused } from '@kestrel/agent-contract/core';
import type { HostKind } from '@kestrel/agent-contract/core';
import { cutAlreadyOpen, notALine, noSuchLine, releaseLinesOff, tagLinesNoRequest, tagNoBump, type CutRequest, type CutStarted, type ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import { cutBranch, cutVersionTextProblem, patchBumpVersion, releaseLineOf, type CutLine } from '@kestrel/release-lines';
import type { SettingStore } from '../suggestions/prefs.ts';
import type { BackportSessions } from './backport.ts';
import { commitOf, developBranchOf, fetchOriginOrRefuse, remoteRef, repoGit, type RepoGit } from './git.ts';
import { refuseCutVersion, versionRefused } from './version-refusal.ts';
import { versionOfLine } from './versions.ts';
import { filesBetween, type PreparedVersion, releaseSubject } from './prepare.ts';
import type { ProjectVersions } from './project-versions.ts';

export const CUT_LEDGER_KEY = 'release-lines.cuts';

export type CutSessions = Pick<BackportSessions, 'start' | 'exists' | 'worktreeOf' | 'openRequest' | 'requestOf' | 'workflowEnded' | 'workflowOpened'>;

export interface CutDeps {
  config(projectId: string): Promise<ReleaseLineConfig | null>;
  checkout(projectId: string): Promise<{ projectId: string; path: string }>;
  baseBranch(projectId: string): Promise<string>;
  host(cwd: string): Promise<HostKind | null>;
  /** An open request into `line` from a cut branch on the host, by its address; null when there is none. */
  openCut(cwd: string, host: HostKind, line: string): Promise<string | null>;
  prefix(): Promise<string>;
  sessions: CutSessions;
  versions: ProjectVersions;
  /** Where this computer's cuts are kept, so a second cut of a line waits for the first (the Persistence facade's settings). */
  store: SettingStore;
  git?(cwd: string): RepoGit;
}

export interface CutEntry {
  sessionId: string;
  branch: string;
  version: string;
  /** `committing` until its PR workflow has started; `opening` from then (finding 7). Absent on an entry from before. */
  state?: 'committing' | 'opening';
  /** Its request and what the host last said of it, kept so a restart or an empty PR store still knows (activity). */
  request?: { url: string; number: number };
  requestState?: 'open' | 'merged' | 'closed';
}

/**
 * Commits a version as `chore(release): <version>`, as it was set and checked in a scratch copy of this same commit: the
 * files, lock files and a notes stub among them, come from that copy's Git tree, so what is committed is exactly what was
 * checked, and no command is run again. Answers the files the commit changed.
 */
export async function commitPrepared(git: RepoGit, prepared: PreparedVersion): Promise<string[]> {
  await git(['read-tree', '-m', '-u', 'HEAD', prepared.tree]);
  await git(['commit', '--quiet', '-m', releaseSubject(prepared.version)]);
  const altered = await filesBetween(git, prepared.tree, 'HEAD');
  if (altered.length) throw new Refused(`The release commit is not what was checked: ${altered.slice(0, 5).join(', ')} changed while committing, by a commit hook for example. No request opened.`);
  return prepared.files;
}

/** The line's next patch version, set and checked in a scratch copy of the commit `sha` of the repository at `repo`. */
export async function preparePatchBump(repo: string, sha: string, config: ReleaseLineConfig, line: string, versions: ProjectVersions): Promise<PreparedVersion> {
  const source = config.version;
  if (source.from === 'tag') throw new Refused(tagNoBump);
  const target = releaseLineOf(config.branchPattern, line);
  if (!target) throw new Refused(notALine(line));
  const bump = (current: string): string => {
    const next = patchBumpVersion(current, target, config);
    if (!next.ok) throw new Refused(next.reason);
    return next.value;
  };
  const prepared = await versions.prepare(repo, sha, source, config.notes, bump, { branch: line, outcome: 'No request opened.' });
  if (prepared.version === null) throw new Error('A patch bump always has a version to write.');
  return prepared;
}

/** The line's next patch version written into a backport's worktree as a second commit (B.10, 6), checked on what was picked. */
export async function writePatchBump(git: RepoGit, worktree: string, config: ReleaseLineConfig, line: string, versions: ProjectVersions): Promise<string> {
  const prepared = await preparePatchBump(worktree, (await git(['rev-parse', 'HEAD'])).trim(), config, line, versions);
  await commitPrepared(git, prepared);
  return prepared.version;
}

export class Cuts {
  private readonly inFlight = new Map<string, Promise<CutStarted>>();

  constructor(private readonly deps: CutDeps) {}

  private gitOf(cwd: string): RepoGit {
    return (this.deps.git ?? repoGit)(cwd);
  }

  start(req: CutRequest, by: string | null): Promise<CutStarted> {
    const key = `${req.projectId}|${req.line}`;
    if (this.inFlight.has(key)) return Promise.reject(new Refused(`${req.line} is being cut already. Wait for it to open.`));
    const work = this.startOnce(key, req, by).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, work);
    return work;
  }

  /** Whether the cut of `<projectId>|<line>` is being made by this computer right now. */
  isStarting(key: string): boolean {
    return this.inFlight.has(key);
  }

  /** Keeps what the host said of a cut's request on its record, when that record is still the same cut. */
  observe(key: string, sessionId: string, request: { url: string; number: number }, state: 'open' | 'merged' | 'closed'): Promise<void> {
    const work = this.writes.then(async () => {
      const all = await this.entries();
      const entry = all[key];
      if (!entry || entry.sessionId !== sessionId || (entry.requestState === state && entry.request?.url === request.url)) return;
      await this.deps.store.putSetting(CUT_LEDGER_KEY, JSON.stringify({ ...all, [key]: { ...entry, request, requestState: state } }));
    });
    this.writes = work.catch(() => undefined);
    return work;
  }

  /** This computer's cut records, by `<projectId>|<line>`: each line's open cut, or its last one until it is cut again. */
  list(): Promise<Record<string, CutEntry>> {
    return this.entries();
  }

  private async entries(): Promise<Record<string, CutEntry>> {
    const raw = await this.deps.store.getSetting(CUT_LEDGER_KEY);
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : {};
      return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, CutEntry>) : {};
    } catch {
      return {};
    }
  }

  private writes: Promise<unknown> = Promise.resolve();

  /** One read-change-write at a time for every line's entry, so two lines' cuts never lose each other's (finding 8). */
  private keep(key: string, entry: CutEntry | null): Promise<void> {
    const work = this.writes.then(async () => {
      const { [key]: _old, ...rest } = await this.entries();
      await this.deps.store.putSetting(CUT_LEDGER_KEY, JSON.stringify(entry ? { ...rest, [key]: entry } : rest));
    });
    this.writes = work.catch(() => undefined);
    return work;
  }

  /** A cut of this line made here that is still under way: refused, linking its request (or naming its session). */
  private async earlierCut(key: string, line: string): Promise<void> {
    const entry = (await this.entries())[key];
    if (!entry) return;
    // An entry blocks only while its request is open, or while its PR workflow is still opening one. One whose
    // commit or workflow never got going (a failure, a restart, a cancellation) is let go, so the line may be cut again.
    // A claim still `committing` is checked the same way (round 2, finding 15): a restart can fall between starting its
    // PR workflow and recording that, and the workflow carries on after it.
    if (await this.deps.sessions.exists(entry.sessionId)) {
      const request = await this.deps.sessions.requestOf(entry.sessionId, entry.branch);
      if (request?.open) throw new Refused(cutAlreadyOpen(line, request.url));
      // No request in the PR store: refused only while the workflow has yet to open one. One whose workflow opened its
      // request (the store has lost it) goes on to the host's own check for an open cut (round 4, finding 9).
      if (!request && !(await this.deps.sessions.workflowEnded(entry.sessionId, entry.branch)) && !(await this.deps.sessions.workflowOpened?.(entry.sessionId, entry.branch))) throw new Refused(cutAlreadyOpen(line, `${entry.version}, still opening in its session`));
    }
    await this.keep(key, null);
  }

  private async startOnce(key: string, req: CutRequest, _by: string | null): Promise<CutStarted> {
    const config = await this.deps.config(req.projectId);
    if (!config?.enabled) throw new Refused(releaseLinesOff);
    const source = config.version;
    if (source.from === 'tag') throw new Refused(tagLinesNoRequest);
    const textProblem = cutVersionTextProblem(req.version);
    if (textProblem) throw versionRefused(textProblem);
    const checkout = await this.deps.checkout(req.projectId);
    const git = this.gitOf(checkout.path);
    await fetchOriginOrRefuse(git, 'cut a release');
    const develop = await developBranchOf(git, config.developBranch, await this.deps.baseBranch(checkout.projectId));
    const target = req.line === develop ? null : releaseLineOf(config.branchPattern, req.line);
    if (req.line !== develop && !target) throw new Refused(notALine(req.line));
    const lineHead = await commitOf(git, remoteRef(req.line));
    if (!lineHead) throw new Refused(noSuchLine(req.line));
    const line: CutLine = target ?? { kind: 'develop' };
    const refuseVersion = (current: string | null): void => refuseCutVersion(req.version, current, line, { ...config, branch: req.line });
    if (source.from === 'file') {
      const current = await versionOfLine(git, lineHead, req.line, source, target, this.deps.versions.command(checkout.path, source, 'wait'));
      if (current.problem) throw new Refused(current.problem);
      refuseVersion(current.version);
    }
    await this.earlierCut(key, req.line);
    const host = await this.deps.host(checkout.path);
    const open = host ? await this.deps.openCut(checkout.path, host, req.line) : null;
    if (open) throw new Refused(cutAlreadyOpen(req.line, open));
    // The version is set and read back before a session or a request exists.
    const prepared = await this.deps.versions.prepare(checkout.path, lineHead, source, config.notes, (current) => (refuseVersion(current), req.version), { branch: req.line, outcome: 'No request opened.' });
    if (prepared.version === null) throw new Error('A cut always has a version to write.');

    const prefix = await this.deps.prefix();
    const leaf = cutBranch(req.version);
    const title = releaseSubject(req.version);
    // Cut from the exact commit whose version was just read (finding 4).
    const made = await this.deps.sessions.start({ projectId: checkout.projectId, line: req.line, at: lineHead, branch: prefix ? `${prefix}/${leaf}` : leaf, title, prompt: `${title}\n\nKestrel sets ${req.line}'s version to ${req.version} and opens the request against ${req.line}.`, parent: null });
    const entry: CutEntry = { sessionId: made.sessionId, branch: made.branch, version: req.version, state: 'committing' };
    await this.keep(key, entry);
    let files: string[];
    try {
      files = await commitPrepared(this.gitOf(made.worktree), prepared);
    } catch (error) {
      await this.keep(key, null);
      throw error;
    }
    const body = [`Sets ${req.line}'s version to ${req.version}.`, '', `Changed: ${files.map((f) => `\`${f}\``).join(', ')}.`, '', 'Merging it is the release: the project\'s CI does what it does for this branch. A person merges it.'].join('\n');
    // Merged by a person, never by Autopilot, whatever the account's pull request defaults say (finding 2).
    await this.deps.sessions.openRequest(made.sessionId, { title, body, base: req.line, draft: false }, made.branch, { autoMerge: false });
    await this.keep(key, { ...entry, state: 'opening' });
    return { sessionId: made.sessionId, branch: made.branch, version: req.version, files };
  }
}
