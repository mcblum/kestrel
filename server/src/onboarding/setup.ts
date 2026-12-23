import type { Persistence } from '../persistence/types.ts';
import { isOnboardingStep, type OnboardingState, type OnboardingStep } from '@kestrel/setup';
import { seedGuide } from './sessions.ts';

const KEY = 'onboarding-v1';
const FIRST_RUN = 'onboarding-first-run-v1';

export class Onboarding {
  constructor(private readonly db: Persistence, private readonly onSeed?: () => void) {}

  read(): Promise<OnboardingState> {
    return this.db.transaction(async (tx) => {
      const saved = await tx.getSetting(KEY);
      if (isOnboardingStep(saved)) return { step: saved };
      // Includes archived projects/sessions. Existing workspaces never get interrupted by setup.
      // Record the first visit so adding projects cannot hide an unfinished wizard on reload.
      const step = await tx.isEmpty() ? 'welcome' : 'complete';
      // Replaying setup from Settings writes 'welcome' directly and never grants this marker.
      if (step === 'welcome' && this.onSeed) await tx.putSetting(FIRST_RUN, '1');
      await tx.putSetting(KEY, step);
      return { step };
    });
  }

  async save(step: OnboardingStep): Promise<OnboardingState> {
    const newGuideId = await this.db.transaction(async tx => {
      await tx.putSetting(KEY, step);
      if (step !== 'complete' || !(await tx.getSetting(FIRST_RUN))) return;
      await tx.deleteSetting(FIRST_RUN);
      if (this.onSeed) return seedGuide(tx, Date.now());
    });
    if (newGuideId) this.onSeed?.();
    return newGuideId ? { step, newGuideId } : { step };
  }
}
