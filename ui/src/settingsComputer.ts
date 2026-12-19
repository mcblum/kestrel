// Which computer Settings shows (worker-nodes.md section 18): this one, or another desktop or worker node of the
// account, picked in the switcher at the top of Settings' list. The choice is kept per account (account-storage.ts)
// and survives navigation, reloads and restarts; with no account there is no switcher and Settings is this computer's.
import { useMemo } from 'react';
import { isComputerKind } from '@kestrel/agent-contract/shared/connect';
import { saveCardSetting, useCardSetting } from './cardMinimized.ts';
import { useConnect } from './connectStore.ts';

const PICKED = 'settings-computer';

export interface SettingsComputer {
  id: string;
  name: string;
  kind: 'desktop' | 'node';
  here: boolean;
  /** It has a channel open to this computer now. */
  connected: boolean;
}

export interface SettingsComputers {
  /** This computer first, then the account's other computers by name; empty with no account. */
  list: readonly SettingsComputer[];
  /** The computer Settings shows; null with no account (this computer, as before). */
  picked: SettingsComputer | null;
}

/** The account's computers and the one picked. A choice of a computer no longer in the account falls back to this one. */
export function useSettingsComputers(): SettingsComputers {
  const view = useConnect();
  const pickedId = useCardSetting(PICKED, '');
  const devices = view?.account.state === 'signed-in' ? view.devices : null;
  return useMemo(() => {
    if (!devices) return { list: [], picked: null };
    const computers = devices
      .filter((d) => d.inAccount && isComputerKind(d.kind))
      .map((d): SettingsComputer => ({ id: d.id, name: d.name, kind: d.kind === 'node' ? 'node' : 'desktop', here: d.here, connected: d.here || d.connected }));
    const here = computers.find((c) => c.here);
    if (!here) return { list: [], picked: null };
    const list = [here, ...computers.filter((c) => !c.here).sort((a, b) => a.name.localeCompare(b.name))];
    return { list, picked: list.find((c) => c.id === pickedId) ?? here };
  }, [devices, pickedId]);
}

/** Pick the computer Settings shows. */
export const pickSettingsComputer = (id: string): void => saveCardSetting(PICKED, id);

/** What a computer is, as the switcher says it under its name. */
export function computerDetail(c: SettingsComputer): string {
  const kind = c.kind === 'node' ? 'Worker node' : 'Desktop';
  return `${kind} · ${c.here ? 'This computer' : c.connected ? 'Online' : 'Offline'}`;
}
