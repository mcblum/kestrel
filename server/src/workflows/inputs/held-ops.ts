// A factory address's signing secret from any computer of the account (one account, one view; Matt, 2026-12-20): the
// secret is kept only in the sealed store of the computer that holds the address's secrets (`HookInput.heldOn`), so a
// Replace or Clear on another computer is carried to that one by the funnel (@kestrel/held, `hook.signing`, asked of
// it by name) and done there by the same `configure` its own page calls. Nothing of the secret is answered back.
import { Refused } from '@kestrel/agent-contract/refused';
import type { HeldFunnel } from '@kestrel/held';
import type { FactoryHooks } from './hooks-service.ts';

export interface HookOpsDeps {
  /** This computer's factory addresses; null where it has none (no Kestrel Connect, a test copy). */
  hooks(): Pick<FactoryHooks, 'configure'> | null;
  here(): string;
}

export function registerHookOps(held: HeldFunnel, deps: HookOpsDeps): void {
  held.handle('hook.signing', async ({ factoryId, inputId, signing }) => {
    const hooks = deps.hooks();
    if (!hooks) throw new Refused(`${deps.here()} has no factory addresses: Kestrel Connect is not running there.`);
    const state = await hooks.configure(factoryId, inputId, { signing });
    return { signing: state.signing };
  });
}
