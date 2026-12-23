// Where this computer keeps how Kestrel behaves for the account (worker-nodes.md 18.6, decision 1): one book of stamped
// fields (shared/account-settings.ts, field-book.ts) that the settings' own stores read and write through
// `accountSettingStore`, with or without an account. With one, connect/link/settings-sync.ts merges every computer's book
// into it and sends it on.
//
// What this computer kept before (each setting's own key in the settings table) is taken in once (`ready`), stamped
// with the time it is taken in, and only the fields that differ from the default: a computer with the defaults writes
// nothing, so it cannot overwrite a setting changed on another. The old keys are kept, for a downgrade, and read no more
// (except a setting's `local` properties, which stay this computer's own).
import { stampSet } from '@kestrel/agent-contract/sidebar';
import { changesOfSetting, migrationOfSetting, settingOfFields, type AccountSetting, type ProjectNames } from '../shared/account-settings.ts';
import { DEFAULT_ATTENTION_PREFS } from '@kestrel/agent-contract/sessions';
import { DEFAULT_AUTOPILOT_PREFS } from '@kestrel/agent-contract/reviews';
import { DEFAULT_BRANCH_PREFIX } from '@kestrel/settings';
import { DEFAULT_COMMANDS_KEPT } from '@kestrel/agent-contract';
import { DEFAULT_COMPLETION_PREFS } from '@kestrel/settings';
import { DEFAULT_LIMITS } from '@kestrel/settings';
import { asKnowledgeSettings } from '@kestrel/agent-contract/factories';
import { DEFAULT_PROJECT_EDIT_PREFS } from '@kestrel/setup';
import { DEFAULT_REVIEW_SETTINGS } from '@kestrel/agent-contract/reviews';
import { DEFAULT_REVIEW_ROUNDS } from '@kestrel/factories';
import { DEFAULT_TIMEOUT_MINUTES } from '@kestrel/agent-contract/core';
import { DEFAULT_TAG_PREFS } from '@kestrel/navigation';
import { SESSION_PRESETS_KEY } from '@kestrel/agent-contract';
import { NOBODY } from '@kestrel/agent-contract';
import { FieldBook, type FieldBookDb } from '../field-book.ts';
import type { SettingStore } from '../suggestions/prefs.ts';

/** Where the book is kept. */
export const SETTINGS_BOOK_KEY = 'settings.book';
/** The inactivity timeout's key, which Workspace reads and writes itself. */
export const SESSION_TIMEOUT_KEY = 'session-timeout-minutes';

/**
 * Every setting that is the account's, by the key it was stored under. Adding one is a design change: say it in
 * worker-nodes.md 18.6 and CLAUDE.md.
 */
export const ACCOUNT_SETTINGS: readonly AccountSetting[] = [
  // Settings → Models & roles: the model presets and Who does what (and "Check a design before it is built on").
  { key: 'who-does-what', area: 'models', shape: 'object', fallback: NOBODY },
  // Settings → Workflow.
  { key: 'project-edits', area: 'workflow', shape: 'object', fallback: DEFAULT_PROJECT_EDIT_PREFS },
  { key: 'completion-prefs', area: 'workflow', shape: 'object', fallback: DEFAULT_COMPLETION_PREFS },
  { key: SESSION_TIMEOUT_KEY, area: 'workflow', shape: 'value', fallback: DEFAULT_TIMEOUT_MINUTES },
  { key: 'delegation-limits', area: 'workflow', shape: 'object', fallback: DEFAULT_LIMITS },
  { key: 'review-rounds', area: 'workflow', shape: 'object', fallback: { rounds: DEFAULT_REVIEW_ROUNDS } },
  { key: 'commands-kept', area: 'workflow', shape: 'value', fallback: DEFAULT_COMMANDS_KEPT },
  { key: 'tag-suggestions', area: 'workflow', shape: 'object', fallback: DEFAULT_TAG_PREFS },
  { key: 'knowledge-base', area: 'workflow', shape: 'object', fallback: asKnowledgeSettings(null), projects: { prop: 'projectId', kind: 'one' } },
  // New session's session presets, one field per preset; a plain folder's stay on their computer.
  { key: SESSION_PRESETS_KEY, area: 'workflow', shape: 'object', fallback: {}, scopeProp: 'project' },
  // Settings → Git: the branch prefix, start from latest, Pull requests that need you, Autopilot.
  { key: 'git', area: 'git', shape: 'object', fallback: { branchPrefix: DEFAULT_BRANCH_PREFIX, startFromLatest: true, requestAttention: DEFAULT_ATTENTION_PREFS, autopilot: DEFAULT_AUTOPILOT_PREFS } },
  // A project's release lines (release-lines/config-store.ts): one property per project, named by its repository, so a
  // project kept off Kestrel Connect and a plain folder stay on their computer.
  { key: 'release-lines', area: 'git', shape: 'object', fallback: {}, scopeProp: 'project' },
  // What of them a Kestrel from before other version sources cannot read, kept apart so it never writes over it.
  { key: 'release-line-sources', area: 'git', shape: 'object', fallback: {}, scopeProp: 'project' },
  // Settings → Code reviews. Whether reviews start on their own stays each computer's (`mode`): with it on the account,
  // every computer would start the same review.
  { key: 'review-requests', area: 'reviews', shape: 'object', fallback: DEFAULT_REVIEW_SETTINGS, local: ['mode'], projects: { prop: 'projects', kind: 'list' } },
];

const ENTRY = new Map(ACCOUNT_SETTINGS.map((e) => [e.key, e]));

const parse = (raw: string | null): unknown => {
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

/** The project names a pass works with, read once. */
export type Names = () => Promise<ProjectNames>;

export class SettingsBook extends FieldBook {
  private taken: Promise<void> | null = null;
  private readonly accountListeners = new Set<() => void>();

  constructor(private readonly store: FieldBookDb, clock: () => number = Date.now) {
    super(store, SETTINGS_BOOK_KEY, clock);
  }

  /** Told after a change that came from the account (not one made here): the settings' readers read again. */
  onAccountChange(listener: () => void): () => void {
    this.accountListeners.add(listener);
    return () => this.accountListeners.delete(listener);
  }

  protected override told(own: boolean): void {
    super.told(own);
    if (!own) for (const listener of this.accountListeners) listener();
  }

  /** Resolves once the old values are in the book. */
  ready(names: Names): Promise<void> {
    this.taken ??= this.takeOld(names).catch((error: unknown) => {
      this.taken = null;
      throw error;
    });
    return this.taken;
  }

  private async takeOld(names: Names): Promise<void> {
    if ((await this.store.getSetting(SETTINGS_BOOK_KEY)) !== null) return;
    const known = await names();
    const values = Object.assign({}, ...(await Promise.all(ACCOUNT_SETTINGS.map(async (e) => migrationOfSetting(e, parse(await this.store.getSetting(e.key)), known)))));
    // Kept even when empty, so this is done once.
    await this.change((book, now) => ({ book: Object.keys(values).length ? stampSet(book, values, now) : { ...book }, answer: undefined }));
  }
}

/**
 * The settings table as the settings' own stores see it: the keys of `ACCOUNT_SETTINGS` read from and written to the
 * book, everything else from `db` as before. A setting's `local` properties are also written to `db`, where they stay.
 */
export function accountSettingStore(db: SettingStore, book: SettingsBook, names: Names): SettingStore {
  return {
    getSetting: async (key) => {
      const entry = ENTRY.get(key);
      if (!entry) return db.getSetting(key);
      await book.ready(names);
      const [fields, known, local] = await Promise.all([book.book(), names(), entry.local ? db.getSetting(key).then(parse) : null]);
      const value = settingOfFields(entry, fields, known, local);
      return value === null ? null : JSON.stringify(value);
    },
    putSetting: async (key, raw) => {
      const entry = ENTRY.get(key);
      if (!entry) return db.putSetting(key, raw);
      await book.ready(names);
      const next = parse(raw);
      const known = await names();
      if (entry.local) await db.putSetting(key, raw);
      await book.change((fields, now) => {
        const changes = changesOfSetting(entry, fields, next, known);
        return { book: Object.keys(changes).length ? stampSet(fields, changes, now) : fields, answer: undefined };
      });
    },
  };
}
