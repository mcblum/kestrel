// Load-based routing's switch as the window holds it (server: load-routing/api.ts), once in the app store like every
// setting: Settings → Workflow changes it, and a job's computers say what it does to their order.
import { ready, type Sourced } from '@kestrel/agent-contract/core';
import { LOAD_ROUTING_PATH, sanitizeLoadRouting, type LoadRoutingPrefs } from '@kestrel/settings';
import { useResource } from '../data/resources.ts';
import { act, call, putResource } from '../store.ts';

const asPrefs = (raw: unknown): Sourced<LoadRoutingPrefs> => ready(sanitizeLoadRouting(raw));

export const useLoadRouting = (): Sourced<LoadRoutingPrefs> => useResource(LOAD_ROUTING_PATH, asPrefs).value;

export async function setLoadRouting(on: boolean): Promise<void> {
  const prefs = await act(() => call<LoadRoutingPrefs>(LOAD_ROUTING_PATH, { method: 'PATCH', body: JSON.stringify({ on }) }));
  if (prefs) putResource(LOAD_ROUTING_PATH, ready(prefs));
}
