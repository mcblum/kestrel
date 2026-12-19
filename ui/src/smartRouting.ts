// Smart routing at the moment a draft is sent (server: shared/smart-routing.ts). The agent control routes a draft as
// it is drawn, but a draft left open while a plan resets, or figures that arrive while the start-base dialog is up,
// would be sent on the agent an earlier draw chose. So the start asks the rule again, from what the store holds now.
import type { AgentStatus } from './labels.ts';
import { switchAgent } from '@kestrel/server/model-picker';
import { draftRoute } from '@kestrel/server/smart-routing';
import type { Sourced } from '@kestrel/agent-contract/shared/sourced';
import type { Controls } from '@kestrel/agent-contract/shared/tabs';
import { NOBODY, type WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import { AGENTS_PATH } from './components/useAgents.ts';
import { appStore } from './store.ts';
import { tabsView } from './tabsStore.ts';
import { WHO_DOES_WHAT_PATH } from './whoDoesWhat.ts';

const held = <T>(path: string): T | null => {
  const entry = appStore.get().resources.get(path) as Sourced<T> | undefined;
  return entry?.state === 'ready' ? entry.value : null;
};

/** The controls a Smart-routed draft is sent with now: on the agent the rule picks, with that agent's remembered model, effort and mode. Others as they are. */
export function routedNow(controls: Controls, now = Date.now()): Controls {
  const status = held<AgentStatus>(AGENTS_PATH);
  if (!controls.smart || controls.machine || !status || status.available.length === 0) return controls;
  const remembered = tabsView().remembered;
  const route = draftRoute(controls, status.available, appStore.get().planUsage, now, held<WhoDoesWhat>(WHO_DOES_WHAT_PATH) ?? NOBODY, remembered);
  return route && route.agent !== controls.agent ? switchAgent(controls, route.agent, remembered) : controls;
}
