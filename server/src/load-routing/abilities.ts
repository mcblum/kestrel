// What this computer can do that not every computer can (agent-contract computers/abilities.ts). Xcode is asked of
// `xcrun`, which finds `simctl` only with the whole of Xcode, not its command line tools. A yes is kept; a no is asked
// again, since Xcode may be installed while Kestrel runs.
import { commandAnswer } from '@kestrel/agent-host/commands';
import { abilitiesOf, type Ability } from '@kestrel/agent-contract/computers';
import { platformOf } from '@kestrel/agent-contract/core';

const XCODE_TIMEOUT_MS = 5000;

const findSimctl = (): Promise<boolean> => commandAnswer('xcrun', ['--find', 'simctl'], { timeout: XCODE_TIMEOUT_MS }).then(({ error }) => !error);

export function abilitiesHere(nodePlatform: string = process.platform, hasXcode: () => Promise<boolean> = findSimctl): () => Promise<Ability[]> {
  const platform = platformOf(nodePlatform);
  let xcode = false;
  return async () => {
    if (platform === 'mac' && !xcode) xcode = await hasXcode();
    return abilitiesOf(platform, xcode);
  };
}
