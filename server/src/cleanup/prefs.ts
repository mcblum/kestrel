// The cleanup policies (shared/cleanup-policy.ts) and the automatic removal's settings, read and written through the
// account's clean-up book (cleanup/book.ts, shared/account-cleanup.ts; worker-nodes.md 17.1). Callers see the policies
// by `GLOBAL_POLICY` and this computer's project ids, as before; the book names a project by its repository
// (`account|<key>`), so every computer of the account reads the same switches.
import { autoOfBook, bookScopeOf, fieldsOfPolicy, localPolicies, AUTO_FIELD, IDLE_DAYS_FIELD, type AutoRemoval } from '../shared/account-cleanup.ts';
import type { FieldValue } from '@kestrel/agent-contract/shared/arrangement';
import { GLOBAL_POLICY, type CleanupPolicy, type PolicyByScope } from '../shared/cleanup-policy.ts';
import type { KestrelKind } from '@kestrel/agent-contract/shared/host-kind';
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

  /** Changes the automatic removal's settings: a kind's switch, the idle days, or both. Checked by the caller. */
  async setAuto(change: { kind?: KestrelKind; on?: boolean; idleDays?: number }): Promise<AutoRemoval> {
    await this.ready();
    const values: Record<string, FieldValue> = {};
    if (change.kind && typeof change.on === 'boolean') values[AUTO_FIELD[change.kind]] = change.on;
    if (typeof change.idleDays === 'number') values[IDLE_DAYS_FIELD] = change.idleDays;
    if (Object.keys(values).length > 0) await this.book.set(values);
    return this.auto();
  }

  /** Told after every change of the book, here or from the account. */
  onChange(listener: () => void): () => void {
    return this.book.onChange(listener);
  }
}
