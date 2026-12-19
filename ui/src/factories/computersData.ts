// Which computers take factory work, as Settings → Factories → Computers and the workflow's page read it (server
// shared/factory-computers.ts). Each computer's own value is read from what it published (its offers record, the store's
// `machineOffers`, through `useComputerOffers`); this computer's from its own settings route, a resource held once. Never
// a copy of its own: a change goes to the computer (`node.settings.set`, or this computer's settings route) and comes
// back the same way.
import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { isComputerKind } from '@kestrel/agent-contract/shared/connect';
import { factoryWorkOf, type FactoryComputer } from '@kestrel/server/factory-computers';
import { asDesktopUpdateSettings, FACTORY_WORK_SETTING, THIS_COMPUTER_SETTINGS } from '@kestrel/agent-contract/shared/computer-settings';
import { ready, unavailable } from '@kestrel/agent-contract/shared/sourced';
import { ASKING } from '@kestrel/agent-contract/shared/start-computer';
import { useResource } from '../data/resources.ts';
import { connectActions, useConnect } from '../connectStore.ts';
import { useComputerOffers } from '../startComputers.ts';
import { act, call, useApp } from '../store.ts';

/** One computer's row: the rule's fields, whether it is this one, and why its switch cannot be changed now. */
export interface FactoryComputerRow extends FactoryComputer {
  here: boolean;
  /** Why it cannot be read or changed from here now (it cannot be reached, or this computer is off Kestrel Connect). */
  reason: string | null;
}

/** This computer's name while it has no account. */
export const THIS_COMPUTER = 'This computer';

const NOT_CONNECTED = 'This computer is not connected to Kestrel Connect, so this cannot be read or changed now.';

const parseHere = (raw: unknown) => {
  const settings = asDesktopUpdateSettings(raw);
  return settings ? ready(settings) : unavailable('This computer’s server cannot change this yet.');
};

/** Every computer of the account (only this one with no account), each with its "Takes factory work". */
export function useFactoryComputers(): { rows: readonly FactoryComputerRow[]; refresh: () => Promise<void> } {
  const view = useConnect();
  const devices = useApp(useShallow((s) => (s.connect?.devices ?? []).filter((d) => d.inAccount && isComputerKind(d.kind))));
  const revision = useApp((s) => s.computerSettingsRevision);
  const local = useResource(THIS_COMPUTER_SETTINGS, parseHere, String(revision), undefined, true);
  const others = devices.filter((d) => !d.here);
  const status = useComputerOffers(others.map((d) => d.id));
  const connected = view?.link?.state === 'connected';
  const hereValue = local.value.state === 'ready' ? (local.value.value.factoryWork ?? true) : null;
  const hereReason = local.value.state === 'unavailable' ? local.value.reason : null;
  const statuses = others.map((d) => status(d.id));
  const rows = useMemo((): FactoryComputerRow[] => {
    const me = devices.find((d) => d.here);
    const mine: FactoryComputerRow = { id: me?.id ?? 'local', name: me?.name ?? THIS_COMPUTER, takes: hereValue, here: true, reason: hereReason };
    return [mine, ...others.map((d, n): FactoryComputerRow => {
      const s = statuses[n]!;
      const takes = s.state === 'ready' ? factoryWorkOf(s.choices) : null;
      const reason = !connected ? NOT_CONNECTED : s.state === 'unreachable' ? s.reason : s.state === 'ready' ? null : ASKING;
      return { id: d.id, name: d.name, takes, here: false, reason };
    })];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [devices, hereValue, hereReason, connected, JSON.stringify(statuses)]);
  return { rows, refresh: local.refresh };
}

/** A computer's "Takes factory work" switched: this computer through its own settings route, another through `node.settings.set`. */
export async function setFactoryWork(row: Pick<FactoryComputerRow, 'id' | 'here'>, on: boolean, refresh: () => Promise<void>): Promise<void> {
  if (row.here) {
    await act(() => call(THIS_COMPUTER_SETTINGS, { method: 'POST', body: JSON.stringify({ key: FACTORY_WORK_SETTING, value: on }) }));
    await refresh();
    return;
  }
  await act(() => connectActions.setNodeSetting(row.id, FACTORY_WORK_SETTING, on));
}
