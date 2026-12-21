// A role or agent stage's "Runs on" (the user's decision, 2026-12-20; shared/workflow.ts `WorkflowStage.preset`): the
// agent's own runner (or the role's) first, then the account's presets from Who does what. A preset the definition names
// that is no longer there is kept and said, so opening the stage never changes what it runs on.
import type { WorkflowStage } from '@kestrel/agent-contract/shared/workflow';
import type { WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import type { Choice } from './WorkflowFields.tsx';

export const RUNS_ON_LABEL = 'Runs on';

/** The choices for a stage's Runs on: its own runner (value ''), then every preset, and a gone one it names first. */
export function stagePresetChoices(who: Pick<WhoDoesWhat, 'presets'>, stage: Pick<WorkflowStage, 'does' | 'preset'>): Choice[] {
  const own: Choice = ['', 'agent' in stage.does ? 'The agent’s own' : 'The role’s'];
  const presets = who.presets.map((p): Choice => [p.id, p.name]);
  const gone = stage.preset && !who.presets.some((p) => p.id === stage.preset) ? [[stage.preset, `${stage.preset} (no longer in Who does what)`] as Choice] : [];
  return [...gone, own, ...presets];
}

/** The stage with its Runs on chosen; '' is its own runner, stored as no field. */
export function withStagePreset(stage: WorkflowStage, value: string): WorkflowStage {
  const { preset: _was, ...rest } = stage;
  return value ? { ...rest, preset: value } : rest;
}
