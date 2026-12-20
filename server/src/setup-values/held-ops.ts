// Copying set-up values (docs/designs/onboarding.md, 19.4 to 19.6): the computer that has the values is asked by name
// (`by: AT`) through the funnel (@kestrel/held), and its person's Allow answers it (setup-values/requests.ts). The
// request card shows who asked, so the asking device (`from`) is required; the answer travels in the sealed reply
// alone and is never logged, so every failure here is a refusal in fixed words.
import { Refused } from '@kestrel/agent-contract/refused';
import type { HeldFunnel } from '@kestrel/held';
import type { ValueRequests } from './requests.ts';

export interface SetupValueOpsDeps {
  here(): string;
  /** This computer's request cards (set by its Connect dispatcher); null where Set up this computer is not available. */
  values(): Pick<ValueRequests, 'ask' | 'withdraw'> | null;
}

const askedByAnother = (from: string | null): string => {
  if (!from) throw new Refused('Set-up values are copied from another computer of the account. Choose one that has them.');
  return from;
};

export function registerSetupValueOps(held: HeldFunnel, deps: SetupValueOpsDeps): void {
  held
    .handle('setup.values', async (args, from) => {
      const device = askedByAnother(from);
      const values = deps.values();
      if (!values) throw new Refused(`${deps.here()} cannot copy set-up values: Set up this computer is not available there.`);
      try {
        return await values.ask(device, args);
      } catch (error) {
        throw error instanceof Refused ? error : new Refused(`${deps.here()} could not answer.`);
      }
    })
    .handle('setup.values.withdraw', async (args, from) => {
      deps.values()?.withdraw(askedByAnother(from), args.requestId);
      return {};
    });
}
