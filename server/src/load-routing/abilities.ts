// What this computer can do that not every computer can (agent-contract computers/abilities.ts). Xcode is asked of
// `xcrun`, which finds `simctl` only with the whole of Xcode, not its command line tools. A yes is kept; a no is asked
// again, since Xcode may be installed while Kestrel runs.
import { execFile } from 'node:child_process';
import { abilitiesOf, type Ability } from '@kestrel/agent-contract/computers';
import { platformOf } from '@kestrel/agent-contract/core';

const XCODE_TIMEOUT_MS = 5000;

const findSimctl = (): Promise<boolean> => new Promise((resolve) => execFile('xcrun', ['--find', 'simctl'], { timeout: XCODE_TIMEOUT_MS }, (error) => resolve(!error)));

export function abilitiesHere(nodePlatform: string = process.platform, hasXcode: () => Promise<boolean> = findSimctl): () => Promise<Ability[]> {
  const platform = platformOf(nodePlatform);
  let xcode = false;
  return async () => {
    if (platform === 'mac' && !xcode) xcode = await hasXcode();
    return abilitiesOf(platform, xcode);
  };
}
