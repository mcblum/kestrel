// Releasing a project whose version is a Git tag (release-lines-plan.md, B.13): the tag is created on the host at the
// exact commit a person confirmed, and nothing else happens: no commit, no notes, no request. Pushing it may publish at
// once, so everything is checked again right before the push, against the host itself: the commit is still on the line,
// and no such tag is there. The push names the tag as absent (`--force-with-lease=<ref>:`), so one made meanwhile is
// never moved or replaced, and it writes the host's tag straight from the commit, so a push that fails leaves no local
// tag behind. When git cannot say whether the push landed, the host is asked; when it does not answer, that is said as
// not known, never as a failure. Every look and the push name one address (`publishTo`), never `origin`, which can push elsewhere.
import { isDeepStrictEqual } from 'node:util';
import { Refused } from '@kestrel/agent-contract/core';
import { NotAnswered } from '@kestrel/held';
import { notALine, notATagProject, noSuchLine, releaseLinesOff, type ReleaseLineConfig, type TagPushed, type TagPushRequest } from '@kestrel/agent-contract/projects';
import { releaseLineOf, tagForText } from '@kestrel/release-lines';
import { commitOf, developBranchOf, fetchOrigin, fetchOriginOrRefuse, isInHistory, onHost, publishTo, remoteRef, repoGit, type RepoGit } from './git.ts';
import { refuseTag, short, tagRef } from './tag-rules.ts';
import { versionRefused } from './version-refusal.ts';

export interface TagCutDeps {
  config(projectId: string): Promise<ReleaseLineConfig | null>;
  checkout(projectId: string): Promise<{ projectId: string; path: string }>;
  baseBranch(projectId: string): Promise<string>;
  git?(cwd: string): RepoGit;
  turnWaitMs?: number;
}

/** How long a push waits for the ones before it: with its own work after that, inside its deadline (held-ops.ts). */
const TURN_WAIT_MS = 120_000;

const elsewhere = (tag: string, at: string): string => `The tag ${tag} is already on the host at ${short(at)}. Kestrel never moves or replaces a tag; choose another version.`;

export class TagCuts {
  private readonly inFlight = new Set<string>();
  /** Ends with the last push asked for: the next one judges its tag only then. */
  private last: Promise<void> = Promise.resolve();

  constructor(private readonly deps: TagCutDeps) {}

  async push(req: TagPushRequest): Promise<TagPushed> {
    const key = `${req.projectId}|${req.tag}`;
    if (this.inFlight.has(key)) throw new Refused(`${req.tag} is being pushed already. Wait for it.`);
    this.inFlight.add(key);
    try {
      return await this.inTurn(() => this.pushOnce(req));
    } finally {
      this.inFlight.delete(key);
    }
  }

  /**
   * One at a time on this computer, so a tag is judged against every one before it. Not one lane per repository: nothing
   * local says that two addresses are not one repository (a server's web and SSH addresses, a renamed one, a link). One
   * that waits too long is refused with nothing done, well before its asker stops waiting, and never runs later.
   */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    let late = false;
    let timer: ReturnType<typeof setTimeout>;
    const waited = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        late = true;
        reject(new Refused('Kestrel is still pushing another release tag, and pushes them one at a time. This tag was not pushed. Try again when that one has ended.'));
      }, this.deps.turnWaitMs ?? TURN_WAIT_MS);
    });
    const mine = this.last.then(() => {
      clearTimeout(timer);
      return late ? waited : work();
    });
    this.last = mine.then(() => undefined, () => undefined);
    return Promise.race([mine, waited]);
  }

  /** The settings as they are saved now, for a project released by tags. */
  private async settings(projectId: string): Promise<{ config: ReleaseLineConfig; pattern: string }> {
    const config = await this.deps.config(projectId);
    if (!config?.enabled) throw new Refused(releaseLinesOff);
    if (config.version.from !== 'tag') throw new Refused(notATagProject);
    return { config, pattern: config.version.pattern };
  }

  /** In its turn, so the settings, the checkout and the host are all read after any wait. */
  private async pushOnce(req: TagPushRequest): Promise<TagPushed> {
    const { config, pattern } = await this.settings(req.projectId);
    const { projectId, path } = await this.deps.checkout(req.projectId);
    const git = (this.deps.git ?? repoGit)(path);
    await fetchOriginOrRefuse(git, 'push a tag');
    const develop = await developBranchOf(git, config.developBranch, await this.deps.baseBranch(projectId));
    const target = req.line === develop ? null : releaseLineOf(config.branchPattern, req.line);
    if (req.line !== develop && !target) throw new Refused(notALine(req.line));
    const tip = await commitOf(git, remoteRef(req.line));
    if (!tip) throw new Refused(noSuchLine(req.line));
    // The tag confirmed is the one this version makes here, so settings changed since the dialog opened are caught.
    const named = tagForText(pattern, req.version);
    if (!named.ok) throw versionRefused(named.reason);
    if (named.value !== req.tag) throw new Refused(`The project's tag for ${req.version} is ${named.value}, not ${req.tag}. Check the tag pattern and confirm again.`);
    const done: TagPushed = { tag: req.tag, sha: req.sha, version: req.version, existed: false };
    const address = await publishTo(git);
    const before = await onHost(git, address, req.tag, req.line);
    if (before.tag === req.sha) return { ...done, existed: true };
    if (before.tag) throw versionRefused(elsewhere(req.tag, before.tag));
    if (!(await commitOf(git, req.sha)) || !(await isInHistory(git, req.sha, remoteRef(req.line)))) throw new Refused(`${short(req.sha)} is not on ${req.line} any more, so it is not tagged. Choose the commit again.`);
    await refuseTag(git, config, pattern, { branch: req.line, target, tip }, req);
    if (await this.recheck(git, address, req, (now) => refuseTag(git, config, pattern, { branch: req.line, target, tip: now }, req))) return { ...done, existed: true };
    // Judging takes a while: settings saved meanwhile (turned off, another pattern) are not the ones it went by.
    if (!isDeepStrictEqual((await this.settings(req.projectId)).config, config)) throw new Refused(`The project's release settings changed while ${req.tag} was being checked, so it was not pushed. Confirm it again.`);
    await this.pushTag(git, address, req);
    await fetchOrigin(git);
    return done;
  }

  /**
   * The last look, right before the push: the host's branches and tags fetched again and judged again (`judge`, for the
   * branch as it is now), since anyone may have tagged a release meanwhile; the tag still absent, and the commit still on
   * the line there. True when the host has this very tag by now.
   */
  private async recheck(git: RepoGit, address: string, req: TagPushRequest, judge: (tip: string) => Promise<void>): Promise<boolean> {
    await fetchOriginOrRefuse(git, 'push a tag');
    const now = await onHost(git, address, req.tag, req.line);
    if (now.tag === req.sha) return true;
    if (now.tag) throw versionRefused(elsewhere(req.tag, now.tag));
    if (!now.branch) throw new Refused(noSuchLine(req.line));
    if (!(await commitOf(git, now.branch))) await fetchOriginOrRefuse(git, 'push a tag');
    if (!(await isInHistory(git, req.sha, now.branch))) throw new Refused(`${short(req.sha)} is not on ${req.line} any more, so it is not tagged. Choose the commit again.`);
    await judge(now.branch);
    return false;
  }

  private async pushTag(git: RepoGit, address: string, req: TagPushRequest): Promise<void> {
    try {
      await git(['push', '--quiet', '--no-follow-tags', '--recurse-submodules=no', `--force-with-lease=${tagRef(req.tag)}:`, address, `${req.sha}:${tagRef(req.tag)}`]);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      const now = await onHost(git, address, req.tag, req.line).catch(() => null);
      if (!now) throw new NotAnswered(`Kestrel cannot tell whether ${req.tag} was pushed: the push did not finish and the host does not answer. Check the project's tags on the host before trying again. ${why}`, true);
      if (now.tag === req.sha) return;
      throw now.tag ? versionRefused(elsewhere(req.tag, now.tag)) : new Refused(`The tag was not pushed, and ${req.tag} is not on the host. ${why}`);
    }
  }
}
