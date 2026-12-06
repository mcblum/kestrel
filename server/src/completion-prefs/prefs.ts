// Where Settings → Workflow → Completing a session is kept (shared/completion-prefs.ts): one small named setting in
// the store, so both persistence backends keep it. Shaped like project-edits/prefs.ts: writes run one after another.
import { sanitizeCompletionPrefs, type CompletionPrefs } from '../shared/completion-prefs.ts';
import { memorySettings, type SettingStore } from '../suggestions/prefs.ts';

export const COMPLETION_PREFS_KEY = 'completion-prefs';

export class CompletionPrefsStore {
  private writes: Promise<unknown> = Promise.resolve();
  private readonly store: SettingStore;

  constructor(opts: { settings?: SettingStore } = {}) {
    this.store = opts.settings ?? memorySettings();
  }

  async prefs(): Promise<CompletionPrefs> {
    const raw = await this.store.getSetting(COMPLETION_PREFS_KEY);
    if (!raw) return sanitizeCompletionPrefs(null);
    try {
      return sanitizeCompletionPrefs(JSON.parse(raw));
    } catch {
      return sanitizeCompletionPrefs(null); // unreadable: the defaults, and the next write replaces it
    }
  }

  change(change: Partial<CompletionPrefs>): Promise<CompletionPrefs> {
    const work = this.writes.then(async () => {
      const updated = sanitizeCompletionPrefs({ ...(await this.prefs()), ...change });
      await this.store.putSetting(COMPLETION_PREFS_KEY, JSON.stringify(updated));
      return updated;
    });
    this.writes = work.catch(() => undefined);
    return work;
  }
}
