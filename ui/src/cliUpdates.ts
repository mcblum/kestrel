import { useEffect } from 'react';
import { ready } from '@kestrel/agent-contract/shared/sourced';
import type { CliUpdatesView, UpdatedProvider } from '@kestrel/server/cli-updates';
import { askLatest, fetchResource, useResource } from './data/resources.ts';
import { openView } from './route.ts';
import { call, cliUpdatesSocket, useApp } from './store.ts';
import { useTabs } from './tabsStore.ts';

const path = '/api/cli-updates';
const parse = (value: unknown) => ready(value as CliUpdatesView);
const shell = () => window.kestrelShell?.app?.packaged && window.kestrelShell.relaunchForCli;
let refreshVersion = 0;

function refreshUpdates() {
  if (shell()) return askLatest(path, `updates:${++refreshVersion}`, () => fetchResource(path, parse));
}

cliUpdatesSocket.register({
  opened: refreshUpdates,
  message: refreshUpdates,
});

export function useCliUpdates() {
  const activityKey = useApp((state) => (state.workspace?.sessions ?? [])
    .filter((session) => session.state === 'running' || session.pendingInputIds?.length)
    .map((session) => session.id).join(','));
  return useResource(shell() ? path : null, parse, activityKey, undefined, true);
}

export const cliNames = { codex: 'Codex', opencode: 'OpenCode', claude: 'Claude Code' };

export const awaitingRelaunch = (view: CliUpdatesView | undefined) =>
  view?.rows.filter((row) => row.agent !== 'claude' && row.receipt?.phase === 'relaunch') ?? [];

export function useUpdateNavigation() {
  const { value } = useCliUpdates();
  const loaded = useTabs((state) => state.loaded);
  const startup = value.state === 'ready' && value.value.startup;
  useEffect(() => {
    if (!shell()) return;
    window.addEventListener('focus', refreshUpdates);
    const timer = window.setInterval(refreshUpdates, 30 * 60_000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshUpdates);
    };
  }, []);
  useEffect(() => {
    if (loaded && startup) openView({ kind: 'updates' });
  }, [loaded, startup]);
}

export function updateCount(view: CliUpdatesView | undefined) {
  return view?.rows.filter(({ agent, installed, available, receipt }) => available || (receipt && receipt.phase !== 'done')
    || view.compatibility?.results.some((r) => r.provider === agent && r.version === installed && r.status === 'issue')).length ?? 0;
}

export async function cliAction(action: string, agent?: UpdatedProvider) {
  await call(path, { method: 'POST', body: JSON.stringify({ action, agent }) });
  await refreshUpdates();
}
