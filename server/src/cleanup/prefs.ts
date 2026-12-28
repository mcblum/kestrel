// The cleanup policies (shared/cleanup-policy.ts) and the automatic removal's settings, read and written through the
// account's clean-up book (cleanup/book.ts, shared/account-cleanup.ts; worker-nodes.md 17.1). Callers see the policies
// by `GLOBAL_POLICY` and this computer's project ids, as before; the book names a project by its repository
// (`account|<key>`), so every computer of the account reads the same switches.
import { autoOfBook, bookScopeOf, fieldsOfPolicy, localPolicies, AUTO_FIELD, FAILED_RUN_DAYS_FIELD, FAILED_RUNS_FIELD, IDLE_DAYS_FIELD, IDLE_FIELD, type AutoRemoval } from '@kestrel/settings';
import type { FieldValue } from '@kestrel/agent-contract/sidebar';
import { GLOBAL_POLICY, type CleanupPolicy, type PolicyByScope } from '@kestrel/settings';
import type { KestrelKind } from '@kestrel/agent-contract/core';
import { memoryPersistence } from '../persistence/memory.ts';
import type { FieldBookDb } from '../field-book.ts';
import { CleanupBook, CLEANUP_KEY } from './book.ts';

export { CLEANUP_KEY };

/** A project as the book names it: its id here and its repository keys. */
export interface CleanupProject {
  id: string;
  repos: readonly string[];
}

export interface CleanupPrefsOptions {
  /** The book; a book of its own in memory when absent (a test). */
  book?: CleanupBook;
  /** Where a book of its own is kept, when no book is given. */
  settings?: FieldBookDb;
  /** This computer's projects with their repository keys; none when absent (each project is then named by its id). */
  projects?: () => Promise<readonly CleanupProject[]>;
}

export class CleanupPrefs {
  readonly book: CleanupBook;
  private readonly projects: () => Promise<readonly CleanupProject[]>;

  constructor(opts: CleanupPrefsOptions = {}) {
    this.book = opts.book ?? new CleanupBook(opts.settings ?? memoryPersistence());
    this.projects = opts.projects ?? (async () => []);
  }

  private async scopeOf(projectId: string): Promise<string | null> {
    const project = (await this.projects()).find((p) => p.id === projectId);
    return project ? bookScopeOf(project) : projectId;
  }

  /** Resolves once what this computer kept before is in the book. */
  async ready(): Promise<void> {
    await this.book.ready((id) => this.scopeOf(id));
  }

  async all(): Promise<PolicyByScope> {
    await this.ready();
    return localPolicies(await this.book.book(), await this.projects());
  }

  /** Sets a scope's policy; null removes a project's own, so it follows the app-wide one again. */
  async set(scope: string, policy: CleanupPolicy | null): Promise<PolicyByScope> {
    await this.ready();
    const named = scope === GLOBAL_POLICY ? GLOBAL_POLICY : (await this.scopeOf(scope)) ?? scope;
    await this.book.set(fieldsOfPolicy(named, policy));
    return this.all();
  }

  /** The automatic removal's settings for the account. */
  async auto(): Promise<AutoRemoval> {
    await this.ready();
    return autoOfBook(await this.book.book());
  }

  /** Changes the automatic removal's settings: a kind's switch, the idle removal and its days, whether and when a failed scheduled run's worktree goes. Checked by the caller. */
  async setAuto(change: { kind?: KestrelKind; on?: boolean; idle?: boolean; idleDays?: number; failedRuns?: boolean; failedRunDays?: number }): Promise<AutoRemoval> {
    await this.ready();
    const values: Record<string, FieldValue> = {};
    if (change.kind && typeof change.on === 'boolean') {
      values[AUTO_FIELD[change.kind]] = change.on;
      // Unset, the idle removal's default reads the switches: written now, so changing one never changes the other.
      values[IDLE_FIELD] = (await this.auto()).idle;
    }
    if (typeof change.idle === 'boolean') values[IDLE_FIELD] = change.idle;
    if (typeof change.failedRuns === 'boolean') values[FAILED_RUNS_FIELD] = change.failedRuns;
    if (typeof change.idleDays === 'number') values[IDLE_DAYS_FIELD] = change.idleDays;
    if (typeof change.failedRunDays === 'number') values[FAILED_RUN_DAYS_FIELD] = change.failedRunDays;
    if (Object.keys(values).length > 0) await this.book.set(values);
    return this.auto();
  }

  /** Told after every change of the book, here or from the account. */
  onChange(listener: () => void): () => void {
    return this.book.onChange(listener);
  }
}
