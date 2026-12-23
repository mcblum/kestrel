// Where each project's release-line settings are kept (release-lines-plan.md, B.2): one setting of the account's
// settings book (settings/book.ts, `ACCOUNT_SETTINGS`), so every computer of the account has the same ones. Each
// project's settings are one property, named by the name every computer knows the project by (`account|<repository
// key>`, shared/account-projects.ts) and carrying it again as `project`, so a project kept off Kestrel Connect never
// leaves this computer (account-settings.ts, `scopeProp`). A folder with no repository has no such name and no Git host,
// so it has no release lines. Unlike Git defaults (git-defaults/prefs.ts, each computer's own), these are the account's:
// a line is the same branch wherever the project is cloned.
import { Refused } from '@kestrel/agent-contract/core';
import { readReleaseLineConfig, releaseLineConfigProblem, type ReleaseLineConfig } from '@kestrel/agent-contract/projects';
import type { ProjectNames } from '../shared/account-settings.ts';
import type { SettingStore } from '../suggestions/prefs.ts';

export const RELEASE_LINES_KEY = 'release-lines';

/** What the book holds for one project. */
interface Kept {
  project: string;
  config: unknown;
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

  private async stored(): Promise<Stored> {
    const raw = await this.deps.settings.getSetting(RELEASE_LINES_KEY);
    if (!raw) return {};
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isObject(parsed)) return {};
      return Object.fromEntries(Object.entries(parsed).filter(([scope, kept]) => isObject(kept) && kept.project === scope)) as Stored;
    } catch {
      return {}; // unreadable: no project has release lines, and the next write replaces it
    }
  }

  /** The project's settings; null when it has none, or none this version can read (a newer one's, or a broken one). */
  async of(projectId: string): Promise<ReleaseLineConfig | null> {
    const scope = await this.scopeOf(projectId);
    if (!scope) return null;
    const kept = (await this.stored())[scope];
    if (!kept) return null;
    const read = readReleaseLineConfig(kept.config);
    return read.ok ? read.value : null;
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
      await this.put({ ...(await this.stored()), [scope]: { project: scope, config: read.value } });
      return read.value;
    });
  }

  /** Forgets the project's settings: it has no release lines on any computer of the account. */
  remove(projectId: string): Promise<void> {
    return this.write(async () => {
      const scope = await this.scopeOf(projectId);
      if (!scope) return;
      const { [scope]: _gone, ...rest } = await this.stored();
      await this.put(rest);
    });
  }

  private put(stored: Stored): Promise<void> {
    return this.deps.settings.putSetting(RELEASE_LINES_KEY, JSON.stringify(stored));
  }

  private write<T>(work: () => Promise<T>): Promise<T> {
    const next = this.writes.then(work);
    this.writes = next.catch(() => undefined);
    return next;
  }
}
