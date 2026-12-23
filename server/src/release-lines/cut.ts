// Cut release (release-lines-plan.md, B.6): on a line (or the develop line), a session from that branch on
// `release-cut/<version>` (under the branch prefix) where Kestrel itself, with no model, writes the version into the
// version file by replacing only the field's value (the library's `writeVersionField`), and the notes stub from its
// template when one is due, as one commit `chore(release): <version>`; the PR workflow then opens it against the line.
// A person merges it and the project's CI does the rest: Kestrel never tags, builds or publishes. A tag-based line is
// read-only in v1 (decision B-4) and says why. One cut per line at a time: while one is open it is refused, linking it.
import { readFile, writeFile } from 'node:fs/promises';
import { Refused } from '@kestrel/agent-contract/core';
import type { HostKind } from '@kestrel/agent-contract/core';
import { cutAlreadyOpen, notALine, noSuchLine, releaseLinesOff, tagLinesReadOnly, type CutRequest, type CutStarted, type ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import { cutBranch, cutVersionProblem, matchBranch, nextVersions, parseVersion, readVersionField, writeVersionField, type CutLine } from '@kestrel/release-lines';
import type { SettingStore } from '../suggestions/prefs.ts';
import type { BackportSessions } from './backport.ts';
import { commitOf, developBranchOf, fetchOriginOrRefuse, remoteRef, repoGit, type RepoGit } from './git.ts';
import { versionOfLine } from './versions.ts';
import { newFileIn, regularFileIn } from './safe-path.ts';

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

/** Whether the notes stub is written for `version`: every cut, each new minor (x.y.0), or never. */
function notesDue(config: ReleaseLineConfig, version: string): boolean {
  if (!config.notes || config.notes.newFileFor === 'none') return false;
  if (config.notes.newFileFor === 'every') return true;
  const parsed = parseVersion(version);
  return parsed.ok && parsed.value.patch === 0 && parsed.value.prerelease.length === 0;
}

const fillNotes = (path: string, version: string): string => {
  const parsed = parseVersion(version);
  const [major, minor] = parsed.ok ? [parsed.value.major, parsed.value.minor] : [0, 0];
  return path.replaceAll('{version}', version).replaceAll('{major}', String(major)).replaceAll('{minor}', String(minor));
};

/**
 * Writes `version` into the worktree's version file (only the field's value changes) and, when due and not there yet,
 * the notes stub, then commits them as `chore(release): <version>`. Answers the files the commit changed.
 */
export async function writeCut(git: RepoGit, worktree: string, config: ReleaseLineConfig, version: string): Promise<string[]> {
  if (config.version.from !== 'file') throw new Refused(tagLinesReadOnly);
  const { path, field } = config.version;
  // Every path is checked before anything is written: no link, nothing outside the worktree (safe-path.ts).
  const target = await regularFileIn(worktree, path);
  const written = writeVersionField(await readFile(target, 'utf8'), field, version);
  if (!written.ok) throw new Refused(written.reason);
  const notes = config.notes && notesDue(config, version) ? fillNotes(config.notes.path, version) : null;
  const notesAt = notes ? await newFileIn(worktree, notes) : null;
  await writeFile(target, written.value);
  const files = [path];
  if (notes && notesAt) {
    await writeFile(notesAt, `# ${version}\n`, { flag: 'wx' });
    files.push(notes);
  }
  await git(['add', '--', ...files]);
  await git(['commit', '--quiet', '-m', `chore(release): ${version}`, '--', ...files]);
  return files;
}

/** The line's next patch version written into a backport's worktree as a second commit (B.10, 6). */
export async function writePatchBump(git: RepoGit, worktree: string, config: ReleaseLineConfig, line: string): Promise<string> {
  if (config.version.from !== 'file') throw new Refused(tagLinesReadOnly);
  const numbers = matchBranch(config.branchPattern, line);
  if (!numbers) throw new Refused(notALine(line));
  const current = readVersionField(await readFile(await regularFileIn(worktree, config.version.path), 'utf8'), config.version.field);
  if (!current.ok) throw new Refused(current.reason);
  const next = nextVersions(current.value, { kind: 'release', ...numbers }, config);
  if (!next.ok) throw new Refused(next.reason);
  const version = next.value[0]!.version;
  await writeCut(git, worktree, config, version);
  return version;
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
    if (config.version.from === 'tag') throw new Refused(tagLinesReadOnly);
    const checkout = await this.deps.checkout(req.projectId);
    const git = this.gitOf(checkout.path);
    await fetchOriginOrRefuse(git, 'cut a release');
    const develop = await developBranchOf(git, config.developBranch, await this.deps.baseBranch(checkout.projectId));
    const numbers = req.line === develop ? null : matchBranch(config.branchPattern, req.line);
    if (req.line !== develop && !numbers) throw new Refused(notALine(req.line));
    const lineHead = await commitOf(git, remoteRef(req.line));
    if (!lineHead) throw new Refused(noSuchLine(req.line));
    const line: CutLine = numbers ? { kind: 'release', ...numbers } : { kind: 'develop' };
    const current = await versionOfLine(git, lineHead, req.line, config.version, numbers);
    if (current.problem) throw new Refused(current.problem);
    const problem = cutVersionProblem(req.version, current.version, line);
    if (problem) throw new Refused(problem);
    await this.earlierCut(key, req.line);
    const host = await this.deps.host(checkout.path);
    const open = host ? await this.deps.openCut(checkout.path, host, req.line) : null;
    if (open) throw new Refused(cutAlreadyOpen(req.line, open));

    const prefix = await this.deps.prefix();
    const leaf = cutBranch(req.version);
    const title = `chore(release): ${req.version}`;
    // Cut from the exact commit whose version was just read (finding 4).
    const made = await this.deps.sessions.start({ projectId: checkout.projectId, line: req.line, at: lineHead, branch: prefix ? `${prefix}/${leaf}` : leaf, title, prompt: `${title}\n\nKestrel sets ${req.line}'s version to ${req.version} and opens the request against ${req.line}.`, parent: null });
    const entry: CutEntry = { sessionId: made.sessionId, branch: made.branch, version: req.version, state: 'committing' };
    await this.keep(key, entry);
    let files: string[];
    try {
      files = await writeCut(this.gitOf(made.worktree), made.worktree, config, req.version);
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
