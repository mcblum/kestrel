import { useEffect } from 'react';
import { ready } from '@kestrel/server/sourced';
import type { CliUpdatesView, UpdatedProvider } from '@kestrel/server/cli-updates';
import { fetchResource, useResource } from './data/resources.ts';
import { openView } from './route.ts';
import { call, cliUpdatesSocket } from './store.ts';
import { useTabs } from './tabsStore.ts';

const path = '/api/cli-updates';
const parse = (value: unknown) => ready(value as CliUpdatesView);
const shell = () => window.kestrelShell?.app?.packaged && window.kestrelShell.relaunchForCli;

function refreshUpdates() {
  if (shell()) void fetchResource(path, parse);
}

cliUpdatesSocket.register({
  opened: refreshUpdates,
  message: refreshUpdates,
});

export function useCliUpdates(activityKey = '') {
  return useResource(shell() ? path : null, parse, activityKey, undefined, true);
}

export function useUpdateNavigation() {
  const { value } = useCliUpdates();
  const loaded = useTabs((state) => state.loaded);
  const startup = value.state === 'ready' && value.value.startup;
  useEffect(() => {
    if (!shell()) return;
    window.addEventListener('focus', refreshUpdates);
    return () => window.removeEventListener('focus', refreshUpdates);
  }, []);
  useEffect(() => {
    if (loaded && startup) openView({ kind: 'updates' });
  }, [loaded, startup]);
}

export function updateCount(view: CliUpdatesView | undefined) {
  return view?.rows.filter(({ available, receipt }) => available || (receipt && receipt.phase !== 'done')).length ?? 0;
}

export async function cliAction(action: string, agent?: UpdatedProvider) {
  await call(path, { method: 'POST', body: JSON.stringify({ action, agent }) });
  await fetchResource(path, parse);
}
