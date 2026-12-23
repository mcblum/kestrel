// The models a choice is named, ticked and fitted by, wherever a screen shows one: what the agent offers here, or,
// for a session or setting held on another computer, what that computer published. The rules are the contract's
// (model-choice.ts); these hooks only hand them the right list.
import { modelLabel, type ModelList, type ModelNamer } from '@kestrel/agent-contract';
import type { Agent } from '@kestrel/agent-contract/core';
import { modelsThere } from '@kestrel/agent-contract/delegation';
import { useComputerOffers } from '../../startComputers.ts';
import { useCapabilities } from './useCapabilities.ts';

/** An agent's models: here, or on the computer `runsOn` names. */
export function useModelsOf(agent: Agent, runsOn?: string): ModelList {
  const here = useCapabilities(agent);
  const status = useComputerOffers(runsOn ? [runsOn] : [])(runsOn ?? '');
  if (!runsOn) return here;
  return modelsThere(status.state === 'ready' ? status.choices.providers.find((p) => p.agent === agent) : undefined, here.models);
}

/** Every agent's models here, for a screen whose choices are of more than one. */
export function useModelsByAgent(): Record<Agent, ModelList> {
  return { claude: useCapabilities('claude'), codex: useCapabilities('codex'), opencode: useCapabilities('opencode') };
}

/** What any agent's saved model is called here; never its id. */
export function useModelNames(): ModelNamer {
  const caps = useModelsByAgent();
  return (agent, model) => modelLabel(caps[agent].models, model, caps[agent].fromSdk);
}
