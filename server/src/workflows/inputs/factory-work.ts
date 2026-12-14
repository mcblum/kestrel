// This computer's "Takes factory work" (Settings → Factories → Computers; Factories design, section 15), kept here
// through the Persistence facade as one small setting, on by default. It is this computer's own, not the account's:
// each computer publishes it in its offers record (a node's `node.settings`, a desktop's `desktopUpdate`), another
// computer changes it only through `node.settings.set` (node-settings/service.ts), and the intake reads it before it
// claims anything (intake.ts).
import type { SettingStore } from '../../suggestions/prefs.ts';

export const FACTORY_WORK_KEY = 'factory-work';

export class FactoryWorkStore {
  private writes: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly store: SettingStore) {}

  /** Whether this computer takes factory work: on unless it was switched off. */
  async current(): Promise<boolean> {
    const raw = await this.store.getSetting(FACTORY_WORK_KEY);
    return raw !== 'false';
  }

  set(on: boolean): Promise<boolean> {
    const work = this.writes.then(async () => {
      await this.store.putSetting(FACTORY_WORK_KEY, on ? 'true' : 'false');
      for (const listener of this.listeners) listener();
      return on;
    });
    this.writes = work.catch(() => undefined);
    return work;
  }

  /** Told when it changed. Returns the undo. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
}
