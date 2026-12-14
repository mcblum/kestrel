// "Enable factories" as the window reads it (Settings → Experimental; shared/factories-switch.ts): the account's switch,
// carried whole in the agents' view the server pushes, which says it by the one rule (`factoriesOn`). Off until the first
// push says otherwise, so a window never shows Factories to an account that has not switched it on.
import { act, call, useApp } from './store.ts';

/** Whether Factories is switched on for the account. */
export const useFactoriesOn = (): boolean => useApp((s) => s.agents?.factories ?? false);

/** Whether the switch has been read yet (the agents' view has arrived). */
export const useFactoriesKnown = (): boolean => useApp((s) => s.agents !== null && s.agents !== undefined);

/** Switch Factories on or off for the account; switching it off is refused, with the runs named, while any is under way. */
export const setFactoriesOn = (on: boolean): Promise<{ factories: boolean } | undefined> =>
  act(() => call<{ factories: boolean }>('/api/agent-book/factories', { method: 'PUT', body: JSON.stringify({ on }) }));
