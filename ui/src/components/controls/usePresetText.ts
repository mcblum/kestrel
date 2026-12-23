// A preset said in full ("Claude · Sonnet 5.5 · High effort"): the model by the name its agent
// gives it, which only the agent's own list knows (server: shared/who-does-what.ts `presetDetail`).
// One hook for every place a preset is named: the Preset menu, the roles table, the review row.
import { presetDetail, type ModelPreset } from '@kestrel/agent-contract';
import { useModelNames } from './useModelChoice.ts';

export function usePresetText(): (preset: Pick<ModelPreset, 'agent' | 'model' | 'effort' | 'fast'>) => string {
  const nameOf = useModelNames();
  return (preset) => presetDetail(preset, nameOf(preset.agent, preset.model));
}
