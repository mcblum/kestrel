// Where Bearings' settings are kept, behind one small interface. Stage 1 keeps them in their own record through
// the persistence facade; stage 5 moves them onto the arrangement's `b|set|<name>` fields (docs/designs/bearings.md,
// section 16), and only this file changes.
import type { Persistence } from '../persistence/types.ts';
import { sanitizeBearingsSettings, type BearingsSettings } from '../shared/bearings-settings.ts';

export interface BearingsSettingsStore {
  read(): Promise<BearingsSettings>;
  write(next: BearingsSettings): Promise<void>;
}

export function storedBearingsSettings(db: Pick<Persistence, 'getBearingsSettings' | 'putBearingsSettings'>): BearingsSettingsStore {
  return {
    async read() {
      const raw = await db.getBearingsSettings();
      if (raw === null) return sanitizeBearingsSettings(null);
      try {
        return sanitizeBearingsSettings(JSON.parse(raw));
      } catch {
        return sanitizeBearingsSettings(null);
      }
    },
    write: (next) => db.putBearingsSettings(JSON.stringify(next)),
  };
}
