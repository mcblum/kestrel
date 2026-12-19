// Settings → Factories → Learning (docs/designs/factories.md section 4): how every agent of the account learns, unless
// its own page says otherwise. It travels with the agents' book, so it is the same on every computer. Saved as it is
// changed, as every select in Settings is.
import type { LearningMode } from '@kestrel/agent-contract/shared/account-agents';
import { SettingSection } from '../components/SettingHelp.tsx';
import { setLearning, useLearning } from './agentsData.ts';

export const LEARNING_LABEL: Record<LearningMode, string> = { ask: 'Ask first', keep: 'Keep, and prune' };

const HELP = (
  <p className="settings-help">
    When an agent is corrected (a design sent back, a review finding it fixed, you telling it so), it may record one
    sentence to do differently from then on. With Ask first, each lesson waits on a card until you keep it. With Keep,
    and prune, it is kept at once and marked new on the agent's page until you have seen it, where you remove what is
    wrong. An agent's own page can choose differently.
  </p>
);

export function LearningSetting() {
  const mode = useLearning();
  return (
    <SettingSection title="Learning" help={HELP}>
      <label className="autopilot-setting-choice">
        How agents learn
        <select aria-label="How agents learn" className="form-control" value={mode} onChange={(e) => void setLearning(e.target.value as LearningMode)}>
          {(Object.keys(LEARNING_LABEL) as LearningMode[]).map((m) => <option key={m} value={m}>{LEARNING_LABEL[m]}</option>)}
        </select>
      </label>
    </SettingSection>
  );
}
