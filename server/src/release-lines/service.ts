// Release lines on this computer (release-lines-plan.md, section B): the settings (the account's), the views, backports,
// cuts and new lines (carried out here when this computer holds the project's checkout), put together from what the
// server gives it (`ReleaseLinesHost`). Routes and tools never call this directly for a project's work: they go through
// the funnel (held-ops.ts), which calls `here`'s functions on the computer that holds it.
import { Refused } from '@kestrel/agent-contract/core';
import type { HostKind } from '@kestrel/agent-contract/core';
import { ACTIVITY_MAX, LINES_MAX, type BackportActivity, type BackportRequest, type BackportStarted, type CutActivity, type CutRequest, type CutStarted, type LineStartRequest, type LineStarted, type ReleaseSetup, type SetupStartRequest, type SourceCheck, type SourceCheckRequest, type TagPushed, type TagPushRequest, type ReleaseActivity, type ReleaseLineConfig, type ReleaseLineView } from '@kestrel/agent-contract/projects';
import type { Sourced } from '@kestrel/agent-contract/core';
import { Runner } from '../background/runner.ts';
import type { Background } from '../background/registry.ts';
import type { MergedRequest } from '../pull-requests/merged.ts';
import type { SettingStore } from '../suggestions/prefs.ts';
import type { ProjectNames } from '../shared/account-settings.ts';
import { Backports, type BackportSessions, type SessionRequest } from './backport.ts';
import { ReleaseLineSettings, noRepository } from './config-store.ts';
import { Cuts, writePatchBump } from './cut.ts';
import { commitOf, developBranchOf, fetchOrigin, fetchOriginOrLast, originDefaultBranch, remoteBranches, remoteRef, repoGit } from './git.ts';
import { compareVersionText, isLineBranch, listLines } from '@kestrel/release-lines';
import { resolveRequestBase } from '@kestrel/agent-contract/workflows';
import { BackportLedger } from './ledger.ts';
import { checkSource } from './check.ts';
import { ProjectVersions } from './project-versions.ts';
import { SourceSetups, type SetupSessions } from './setup.ts';
import { TagCuts } from './tag-cut.ts';
import { releasePushGuard, type PushGuard } from './push-guard.ts';
import { startLine } from './start-line.ts';
import { readLineViews } from './views.ts';

/** Newer versions first; two that nothing orders, by their text. */
const byVersionDesc = (a: string, b: string): number => {
  const order = compareVersionText(b, a);
  return order ?? (a < b ? 1 : a > b ? -1 : 0);
};

/** How long after a change of the workspace unfinished backports are looked at again. */
const ADVANCE_AFTER_MS = 1_000;

/** What the server gives release lines. */
export interface ReleaseLinesHost {
  /** The account's settings as the settings' own stores see them (settings/book.ts). */
  accountSettings: SettingStore;
  /** This computer's own settings table (the Persistence facade), for what only it keeps: its backports and cuts. */
  localSettings: SettingStore;
  names(): Promise<ProjectNames>;
  /** This computer's own project named `projectId` (any name the view lists it under) and its checkout's folder. */
  checkout(projectId: string): Promise<{ projectId: string; path: string }>;
  baseBranch(projectId: string): Promise<string>;
  host(cwd: string): Promise<HostKind | null>;
  merged(cwd: string, host: HostKind, number: number): Promise<Sourced<MergedRequest | null>>;
  openCut(cwd: string, host: HostKind, line: string): Promise<string | null>;
  prefix(): Promise<string>;
  sessions: BackportSessions;
  /** Where scratch copies of projects are made (scratch.ts): a folder of this computer's own. */
  scratchDir: string;
  /** The session an agent inspects a project in, to propose its version source (setup.ts). */
  setupSessions: SetupSessions;
  /** Told when the workspace changes (a session's turn ended): unfinished backports are looked at again. */
  onChange(listener: () => void): () => void;
  /** The server's registry of background work, so a test can wait it out. */
  background: Background | null;
}

/** Why a cut whose session was deleted before its request opened did not open one. */
export const cutSessionGone = (line: string): string => `Its session was deleted before the request opened, so ${line} may be cut again.`;

export class ReleaseLines {
  readonly settings: ReleaseLineSettings;
  readonly backports: Backports;
  readonly cuts: Cuts;
  readonly versions: ProjectVersions;
  private readonly tags: TagCuts;
  private readonly setups: SourceSetups;
  private readonly ledger: BackportLedger;
  /** Why a branch of a project's checkout must not be pushed (push-guard.ts). */
  readonly pushRefusal: PushGuard;
  private readonly runner: Runner;
  private readonly off: () => void;
  private unfinished = true;

  constructor(private readonly host: ReleaseLinesHost) {
    this.settings = new ReleaseLineSettings({ settings: host.accountSettings, names: () => host.names() });
    const config = (projectId: string) => this.requiredConfig(projectId);
    this.versions = new ProjectVersions(host.scratchDir);
    const ledger = this.ledger = new BackportLedger(host.localSettings);
    const common = { config, checkout: (id: string) => host.checkout(id), baseBranch: (id: string) => host.baseBranch(id), host: (cwd: string) => host.host(cwd), prefix: () => host.prefix(), versions: this.versions };
    this.backports = new Backports({
      ...common,
      ledger,
      merged: (cwd, kind, number) => host.merged(cwd, kind, number),
      sessions: host.sessions,
      patchBump: async (worktree, projectId, line) => {
        const c = await this.configOf(projectId);
        if (!c) throw new Refused(noRepository);
        await writePatchBump(repoGit(worktree), worktree, c, line, this.versions);
      },
    });
    this.cuts = new Cuts({ ...common, openCut: (cwd, kind, line) => host.openCut(cwd, kind, line), sessions: host.sessions, store: host.localSettings });
    this.tags = new TagCuts(common);
    this.setups = new SourceSetups({ sessions: host.setupSessions, check: (req) => this.checkSource(req) });
    this.pushRefusal = releasePushGuard({ config: (id) => this.configOf(id), baseBranch: (id) => host.baseBranch(id), hostDefault: (cwd) => originDefaultBranch(repoGit(cwd)) });
    this.runner = new Runner({
      name: 'release-backports',
      failure: 'carrying release-line backports on',
      registry: host.background,
      pass: async () => {
        await this.backports.advance();
        const extra = await Promise.all(this.extras.map((work) => work()));
        this.unfinished = Object.values(await ledger.all()).some((e) => e.state !== 'open') || extra.some(Boolean);
      },
    });
    this.off = host.onChange(() => {
      if (this.unfinished) this.runner.later(ADVANCE_AFTER_MS, undefined);
    });
  }

  private readonly extras: (() => Promise<boolean>)[] = [];

  /** More work the same pass carries on after a change (backport targets at merge); it answers whether it still waits. */
  alsoPass(work: () => Promise<boolean>): void {
    this.extras.push(work);
    this.unfinished = true;
  }

  /** The project's develop branch and release lines on the host now; null when it has no release lines. */
  async linesNow(projectId: string): Promise<{ develop: string; lines: string[] } | null> {
    const config = await this.configOf(projectId);
    if (!config?.enabled) return null;
    const checkout = await this.host.checkout(projectId);
    const git = repoGit(checkout.path);
    await fetchOriginOrLast(git);
    const develop = await developBranchOf(git, config.developBranch, await this.host.baseBranch(checkout.projectId));
    return { develop, lines: listLines(config.branchPattern, await remoteBranches(git)).map((l) => l.branch).filter((b) => b !== develop) };
  }

  /** At start: carry on what a restart cut short. */
  start(): Promise<void> {
    void this.versions.sweep().catch((error: unknown) => console.error('[kestrel] could not clear scratch copies of projects', error));
    return this.runner.run(undefined);
  }

  async close(): Promise<void> {
    this.off();
    await this.setups.close();
    await this.runner.close();
    await this.versions.settled();
  }

  /** A backport was started: look at it again after the next change. */
  private noteStarted<T>(work: Promise<T>): Promise<T> {
    return work.finally(() => {
      this.unfinished = true;
    });
  }

  configOf(projectId: string): Promise<ReleaseLineConfig | null> {
    return this.settings.of(projectId);
  }

  /** `configOf` for work on the project: settings a newer Kestrel made are said, not taken as none. */
  private async requiredConfig(projectId: string): Promise<ReleaseLineConfig | null> {
    const { config, problem } = await this.settings.look(projectId);
    if (problem) throw new Refused(problem);
    return config;
  }

  // ---- What the funnel carries out on the computer that holds the project (held-ops.ts) --------------------------

  async views(projectId: string): Promise<ReleaseLineView[]> {
    const config = await this.requiredConfig(projectId);
    if (!config?.enabled) throw new Refused('This project has no release lines. Turn them on in the project\'s Settings tab first.');
    const checkout = await this.host.checkout(projectId);
    const git = repoGit(checkout.path);
    await fetchOriginOrLast(git);
    const develop = await developBranchOf(git, config.developBranch, await this.host.baseBranch(checkout.projectId));
    return readLineViews(git, config, develop, await this.host.host(checkout.path), this.versions.command(checkout.path, config.version, 'peek'));
  }

  /**
   * The branch a workflow's request stage opens against (B.5): its `base` resolved against the project's lines now and
   * the run's answers. Refused, with why, for a base that is not a line of the project or its develop branch.
   */
  async requestBase(projectId: string, base: string, options: Readonly<Record<string, unknown>>, opts: { mustFetch?: boolean } = {}): Promise<string> {
    const config = await this.configOf(projectId);
    const checkout = await this.host.checkout(projectId);
    const git = repoGit(checkout.path);
    const unfetched = await fetchOrigin(git);
    // Pinning a lead to a branch's commit needs the branch as the host has it now (round 4, finding 17): a cached ref
    // can be a tip the host has since rewound.
    if (unfetched && opts.mustFetch) throw new Refused(`Kestrel could not fetch the project's origin, so it does not start the run's lead from a branch it cannot see as it is now: ${unfetched}`);
    const develop = await developBranchOf(git, config?.developBranch ?? '', await this.host.baseBranch(checkout.projectId));
    const pattern = config?.enabled ? config.branchPattern : null;
    const lines = pattern ? listLines(pattern, await remoteBranches(git)).map((l) => l.branch).filter((b) => b !== develop) : [];
    const resolved = resolveRequestBase(base, { develop, lines, isLine: (b) => !!pattern && isLineBranch(pattern, b) }, options);
    if (!resolved.ok) throw new Refused(resolved.reason);
    return resolved.value;
  }

  /**
   * `requestBase`, with the commit the host's branch is at now (round 3, finding 16): a run's lead is cut from exactly
   * that commit, never from a local branch of the same name or another remote.
   */
  async requestBaseAt(projectId: string, base: string, options: Readonly<Record<string, unknown>>): Promise<{ branch: string; sha: string }> {
    const branch = await this.requestBase(projectId, base, options, { mustFetch: true });
    const sha = await commitOf(repoGit((await this.host.checkout(projectId)).path), remoteRef(branch));
    if (!sha) throw new Refused(`There is no branch ${branch} on the project's host, so the run's lead cannot be cut from it.`);
    return { branch, sha };
  }

  /** The request a backport's or cut's session opened from `branch`, once there (the workflow actions wait on it). */
  requestOf(sessionId: string, branch: string, opts?: { fresh?: boolean }): Promise<SessionRequest | null> {
    return this.host.sessions.requestOf(sessionId, branch, opts);
  }

  /** Why a release session's PR workflow ended without opening its request; null while it runs. */
  workflowEnded(sessionId: string, branch: string): Promise<string | null> {
    return this.host.sessions.workflowEnded(sessionId, branch);
  }

  /**
   * What the project's backports and cuts came to (after a reload, or on another computer), from this computer's durable
   * records, newest backports first, at most `ACTIVITY_MAX`. A backport or cut whose request is there says whether it is
   * open, merged or closed, from the PR store's last answer.
   */
  async activity(projectId: string): Promise<ReleaseActivity> {
    const own = Object.values(await this.ledger.all()).filter((e) => e.projectId === projectId).sort((a, b) => b.at - a.at).slice(0, ACTIVITY_MAX);
    type Seen = { state: 'open' | 'merged' | 'closed'; request: { url: string; number: number } };
    const stateOf = async (sessionId: string | null, branch: string | null): Promise<Seen | null> => {
      if (!sessionId || !branch) return null;
      const r = await this.host.sessions.requestOf(sessionId, branch, { saved: true });
      return r ? { state: r.state === 'merged' ? 'merged' : r.state === 'closed' ? 'closed' : 'open', request: { url: r.url, number: r.number } } : null;
    };
    const backports = await Promise.all(own.map(async (e): Promise<BackportActivity> => {
      const base = { source: { host: e.request.host, number: e.request.number }, line: e.line, sessionId: e.sessionId, at: e.at };
      const kept = e.requestUrl && e.requestNumber ? { url: e.requestUrl, number: e.requestNumber } : null;
      if (e.state === 'failed') return { ...base, state: 'failed', request: kept, ...(e.reason ? { reason: e.reason } : {}) };
      if (e.state === 'resolving') return { ...base, state: 'resolving', request: null };
      const now = await stateOf(e.sessionId, e.branch);
      // What the host says now is kept with the record (round 1, finding 2): after a restart, or with nothing in the PR
      // store for the session, the last word stands rather than falling back to opening.
      if (now && (now.state !== e.requestState || now.request.url !== e.requestUrl)) await this.ledger.update(e.key, { requestState: now.state, requestUrl: now.request.url, requestNumber: now.request.number }, { sessionId: e.sessionId });
      if (now) return { ...base, ...now };
      if (kept && e.requestState) return { ...base, state: e.requestState, request: kept };
      return { ...base, state: e.state === 'open' ? 'open' : 'opening', request: kept };
    }));
    const prefix = `${projectId}|`;
    const lineCuts = Object.entries(await this.cuts.list()).filter(([key]) => key.startsWith(prefix));
    // Bounded as the reader bounds it (round 1, finding 4): the newest versions first, at most `LINES_MAX`.
    const newest = lineCuts.sort(([, a], [, b]) => byVersionDesc(a.version, b.version)).slice(0, LINES_MAX);
    const cuts = await Promise.all(newest.map(async ([key, e]): Promise<CutActivity> => {
      const line = key.slice(prefix.length);
      const base = { line, version: e.version, sessionId: e.sessionId };
      const now = await stateOf(e.sessionId, e.branch);
      if (now) {
        if (now.state !== e.requestState || now.request.url !== e.request?.url) await this.cuts.observe(key, e.sessionId, now.request, now.state);
        return { ...base, ...now };
      }
      if (e.request && e.requestState) return { ...base, state: e.requestState, request: e.request };
      // A cut still being made here is opening, whatever its workflow (not there yet) looks like (round 2, finding 7);
      // one whose workflow ended before opening a request says so, as the cut guard does (round 1, finding 3); and so
      // does one whose session was deleted first, which the guard lets go too (`earlierCut`), so the line may be cut again.
      if (this.cuts.isStarting(key)) return { ...base, state: 'opening', request: null };
      if (!(await this.host.sessions.exists(e.sessionId))) return { ...base, state: 'failed', request: null, reason: cutSessionGone(line) };
      const ended = await this.host.sessions.workflowEnded(e.sessionId, e.branch);
      return ended ? { ...base, state: 'failed', request: null, reason: ended } : { ...base, state: 'opening', request: null };
    }));
    return { backports, cuts };
  }


  backport(req: BackportRequest, by: string | null): Promise<BackportStarted> {
    return this.noteStarted(this.backports.start(req, by));
  }

  cut(req: CutRequest, by: string | null): Promise<CutStarted> {
    return this.cuts.start(req, by);
  }

  startLine(req: LineStartRequest): Promise<LineStarted> {
    return startLine({ config: (id) => this.requiredConfig(id), checkout: (id) => this.host.checkout(id), baseBranch: (id) => this.host.baseBranch(id), versions: this.versions }, req);
  }

  pushTag(req: TagPushRequest): Promise<TagPushed> {
    return this.tags.push(req);
  }

  checkSource(req: SourceCheckRequest): Promise<SourceCheck> {
    return checkSource({ checkout: (id) => this.host.checkout(id), baseBranch: (id) => this.host.baseBranch(id), versions: this.versions }, req);
  }

  setupStart(req: SetupStartRequest): Promise<ReleaseSetup> {
    return this.setups.start(req);
  }

  setupRead(projectId: string, id: string): ReleaseSetup {
    return this.setups.read(projectId, id);
  }

  setupCancel(projectId: string, id: string): Promise<ReleaseSetup> {
    return this.setups.cancel(projectId, id);
  }
}
