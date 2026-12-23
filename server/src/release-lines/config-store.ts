// Where each project's release-line settings are kept (release-lines-plan.md, B.2): one setting of the account's
// settings book (settings/book.ts, `ACCOUNT_SETTINGS`), so every computer of the account has the same ones. Each
// project's settings are one property, named by the name every computer knows the project by (`account|<repository
// key>`, shared/account-projects.ts) and carrying it again as `project`, so a project kept off Kestrel Connect never
// leaves this computer (account-settings.ts, `scopeProp`). A folder with no repository has no such name and no Git host,
// so it has no release lines. Unlike Git defaults (git-defaults/prefs.ts, each computer's own), these are the account's:
// a line is the same branch wherever the project is cloned.
//
// Two settings hold them (B.13). `release-lines` is the first shape: a JSON file or tags, on numbered lines. Everything
// added since (other files, commands, one named release branch) is kept whole in `release-line-sources`, a setting a
// Kestrel from before then does not know: it leaves fields of settings it does not know alone, so it can neither misread
// nor lose them. For it, the first setting holds a stand-in it can read, whose missing version file says to update. Where
// both hold a project, the newer setting is the one that counts.
import { Refused } from '@kestrel/agent-contract/core';
import { readReleaseLineConfig, releaseLineConfigProblem, type ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import { isFirstFormatConfig, isFixedBranch } from '@kestrel/release-lines';
import type { ProjectNames } from '../shared/account-settings.ts';
import type { SettingStore } from '../suggestions/prefs.ts';

export const RELEASE_LINES_KEY = 'release-lines';
export const RELEASE_SOURCES_KEY = 'release-line-sources';
/** The shape of what `RELEASE_SOURCES_KEY` holds; a higher one is a newer Kestrel's, kept and never written over. */
export const SOURCES_FORMAT = 2;
/** What an older Kestrel is given as the version file, so its own words say what to do: "There is no Update Kestrel on this computer on main". */
export const OLDER_KESTREL_SAYS = 'Update Kestrel on this computer';
export const setUpByNewer = 'This project\'s release lines were set up with a newer Kestrel. Update Kestrel on this computer to see or change them.';

/** What the book holds for one project. */
interface Kept {
  project: string;
  config: unknown;
  /** Only in `RELEASE_SOURCES_KEY`. */
  format?: number;
}

/** A project's settings as this computer can read them. */
export interface KeptSettings {
  config: ReleaseLineConfig | null;
  /** Why settings that are there cannot be read here. */
  problem: string | null;
}

/** The settings as a Kestrel from before `RELEASE_SOURCES_KEY` is given them: readable, on lines it cannot act on. */
export function standInFor(config: ReleaseLineConfig): ReleaseLineConfig {
  return {
    ...config,
    branchPattern: isFixedBranch(config.branchPattern) ? 'update-kestrel/{major}.{minor}' : config.branchPattern,
    version: { from: 'file', path: OLDER_KESTREL_SAYS, field: 'version' },
  };
}

type Stored = Readonly<Record<string, Kept>>;

export const noRepository = 'Release lines need the project\'s repository on a Git host (an origin remote GitHub or GitLab serves). Add the remote first.';

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export interface ReleaseLineSettingsDeps {
  /** The account's settings as the settings' own stores see them (`accountSettingStore`). */
  settings: SettingStore;
  /** This computer's projects by the names the account knows them by. */
  names: () => Promise<ProjectNames>;
}

export class ReleaseLineSettings {
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: ReleaseLineSettingsDeps) {}

  /** The account's name for a project: its own when it is one of this computer's clones, else the name it was given as. */
  private async scopeOf(projectId: string): Promise<string | null> {
    const scope = projectId.startsWith('account|') ? projectId : (await this.deps.names()).scopeOf(projectId);
    return scope?.startsWith('account|') ? scope : null;
  }

  private async stored(key: string): Promise<Stored> {
    const raw = await this.deps.settings.getSetting(key);
    if (!raw) return {};
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isObject(parsed)) return {};
      return Object.fromEntries(Object.entries(parsed).filter(([scope, kept]) => isObject(kept) && kept.project === scope)) as Stored;
    } catch {
      return {}; // unreadable: no project has release lines, and the next write replaces it
    }
  }

  /** The project's settings, or why the ones it has cannot be read here (a newer Kestrel's). */
  async look(projectId: string): Promise<KeptSettings> {
    const scope = await this.scopeOf(projectId);
    if (!scope) return { config: null, problem: null };
    const added = (await this.stored(RELEASE_SOURCES_KEY))[scope];
    if (added) {
      const read = added.format === SOURCES_FORMAT ? readReleaseLineConfig(added.config) : null;
      return read?.ok ? { config: read.value, problem: null } : { config: null, problem: setUpByNewer };
    }
    const kept = (await this.stored(RELEASE_LINES_KEY))[scope];
    const read = kept ? readReleaseLineConfig(kept.config) : null;
    return { config: read?.ok ? read.value : null, problem: null };
  }

  /** The project's settings; null when it has none, or none this version can read (a newer one's, or a broken one). */
  async of(projectId: string): Promise<ReleaseLineConfig | null> {
    return (await this.look(projectId)).config;
  }

  /** Keeps `raw` as the project's settings once the library accepts it, and answers them as kept. Refused with its reason. */
  set(projectId: string, raw: unknown): Promise<ReleaseLineConfig> {
    return this.write(async () => {
      const scope = await this.scopeOf(projectId);
      if (!scope) throw new Refused(noRepository);
      // Saving takes the save check; what is kept is read back by the reading rules (`of`), which stay looser so
      // settings saved under older rules still read.
      const problem = releaseLineConfigProblem(raw);
      if (problem) throw new Refused(problem);
      const read = readReleaseLineConfig(raw);
      if (!read.ok) throw new Refused(read.reason);
      // Checked inside the write: settings this Kestrel cannot read are another's, and stay as they are.
      const { problem: unreadable } = await this.look(projectId);
      if (unreadable) throw new Refused(unreadable);
      if (isFirstFormatConfig(read.value)) {
        // The setting that counts goes last: until it is cleared, the earlier settings stand whole.
        await this.put(RELEASE_LINES_KEY, scope, { project: scope, config: read.value });
        await this.put(RELEASE_SOURCES_KEY, scope, null);
      } else {
        await this.put(RELEASE_SOURCES_KEY, scope, { project: scope, config: read.value, format: SOURCES_FORMAT });
        await this.put(RELEASE_LINES_KEY, scope, { project: scope, config: standInFor(read.value) });
      }
      return read.value;
    });
  }

  /** Forgets the project's settings: it has no release lines on any computer of the account. */
  remove(projectId: string): Promise<void> {
    return this.write(async () => {
      const scope = await this.scopeOf(projectId);
      if (!scope) return;
      const { problem } = await this.look(projectId);
      if (problem) throw new Refused(problem);
      await this.put(RELEASE_LINES_KEY, scope, null);
      await this.put(RELEASE_SOURCES_KEY, scope, null);
    });
  }

  /** Sets or clears one project's entry; every other project's stays as it is, whatever format it is in. */
  private async put(key: string, scope: string, kept: Kept | null): Promise<void> {
    const { [scope]: earlier, ...rest } = await this.stored(key);
    if (!kept && !earlier) return;
    await this.deps.settings.putSetting(key, JSON.stringify(kept ? { ...rest, [scope]: kept } : rest));
  }

  private write<T>(work: () => Promise<T>): Promise<T> {
    const next = this.writes.then(work);
    this.writes = next.catch(() => undefined);
    return next;
  }
}
