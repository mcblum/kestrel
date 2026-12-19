// Who runs an agent's work, as its pages choose it: a model preset (Settings → Model presets), named by its id, the
// account's, and its name for the words; or the agent, model and effort the definition already names, kept as it is.
// A runner written before ids were the account's names a preset by name alone; it is shown as that preset.
import type { AgentRunner } from '@kestrel/agent-contract/shared/account-agents';
import { presetNamed, type WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';

/** A runner choice: its value in the select, what it says, and the runner it stores. */
export interface RunnerChoice {
  value: string;
  label: string;
  runner: AgentRunner;
}

const line = (runner: Extract<AgentRunner, { agent: unknown }>): string => [runner.agent, runner.model, runner.effort].filter(Boolean).join(' · ');

/** A runner as a choice's value: the preset's id where the preset is there (by id, or by the name a runner from before holds); else its own line. */
export function runnerValue(who: WhoDoesWhat, runner: AgentRunner): string {
  if (!('preset' in runner)) return line(runner);
  return (runner.id !== undefined ? who.presets.find((p) => p.id === runner.id) : presetNamed(who.presets, runner.preset))?.id ?? runner.id ?? runner.preset;
}

/** The choices for a runner: every preset, and the runner it has now when that is not one of them. */
export function runnerChoices(who: WhoDoesWhat, current: AgentRunner | null): RunnerChoice[] {
  const presets = who.presets.map((p): RunnerChoice => ({ value: p.id, label: p.name, runner: { preset: p.name, id: p.id } }));
  if (!current) return presets;
  const value = runnerValue(who, current);
  if (presets.some((p) => p.value === value)) return presets;
  return [{ value, label: 'preset' in current ? current.preset : line(current), runner: current }, ...presets];
}

export function runnerLabel(who: WhoDoesWhat, runner: AgentRunner): string {
  return runnerChoices(who, runner).find(({ value }) => value === runnerValue(who, runner))?.label || 'Default';
}

/** The preset a new agent for a role starts on (shared/account-agents.ts, one definition with the server's). */
export { startingRunner } from '@kestrel/agent-contract/shared/account-agents';
