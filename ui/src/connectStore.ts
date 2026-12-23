import { useMemo } from 'react';
import { askDialog } from './components/askDialog.ts';
// Kestrel Connect outside React. Its state is the store's `connect` slice (this module owns the
// writes), filled from the server's `connect-state` push and from the answer to each action; the
// server holds the one copy (server/src/connect/link/connect.ts). Registered on import.
import type { ConnectView, SetupPermissions } from '@kestrel/agent-contract/connect';
import type { UpdateNowAnswer } from '@kestrel/agent-contract/computers';
import { computerSettingsPath, computerWorktreesPath, type ComputerSettingKey, type NodeRestartAnswer } from '@kestrel/agent-contract/computers';
import { act, appStore, call, connectSocket, setApp, useApp, type ConnectLastSeen } from './store.ts';
import { DEFAULT_STATUS_MS } from '@kestrel/agent-contract/connect';
import { toasts } from './toasts.ts';

export const CONNECT_PATH = '/api/connect';

let epoch = 0;
let revision: number | undefined;

async function requestView(...args: Parameters<typeof call<ConnectView>>): Promise<ConnectView | undefined> {
  const requested = epoch;
  const view = await call<ConnectView>(...args);
  return requested === epoch ? view : undefined;
}

const put = (view: ConnectView | undefined) => {
  if (!view) return;
  const before = appStore.get().connect;
  if (view.accountRevision !== undefined && revision !== undefined && view.accountRevision < revision) return;
  revision = view.accountRevision;
  // A device that was not in the account a moment ago and is now: say so.
  if (before && before.accounts?.find((account) => account.active)?.id === view.accounts?.find((account) => account.active)?.id) for (const device of view.devices) if (device.inAccount && !device.here && before.devices.some((d) => d.id === device.id && !d.inAccount)) toasts.show(`${device.name} is in your account`);
  setApp({ connect: view, connectLastSeen: lastSeenOf(view, appStore.get().connectLastSeen) });
};

/** The active account's identity in a view: its id among the accounts, else the signed-in address; null when signed out. */
const accountOf = (view: ConnectView): string | null =>
  view.accounts?.find((account) => account.active)?.id ?? (view.account?.state === 'signed-in' ? view.account.email : null);

/**
 * What Overview → Cluster keeps through a lost connection: replaced by every connected view, kept while the same account
 * is merely disconnected, dropped on sign-out or another account. Taken here, on every push, whichever page is open.
 */
export function lastSeenOf(view: ConnectView, before: ConnectLastSeen | null): ConnectLastSeen | null {
  const account = accountOf(view);
  // Signed out, or Connect switched off: nothing to keep.
  if (!account || !view.link || view.link.state === 'off') return null;
  if (view.link.state === 'connected') return { account, devices: view.devices ?? [], statusMs: view.statusMs ?? DEFAULT_STATUS_MS };
  return before?.account === account ? before : null;
}

connectSocket.register({
  message: (message) => {
    if (message.type === 'connect-state') put(message.view as ConnectView);
  },
  // The push on connect may have come before this module was loaded: ask once.
  closed: () => { epoch++; },
  opened: () => {
    epoch++;
    revision = undefined;
    void requestView(CONNECT_PATH).then(put, () => undefined);
    void refreshAccounts().catch(() => undefined);
  },
});

const activeAccountId = () => appStore.get().connect?.accounts?.find((account) => account.active)?.id ?? null;

// The shell exposes only account summaries. A server still pushes the selected account's view.
async function refreshAccounts() {
  if (!window.kestrelShell?.accounts) return;
  setApp({ desktopAccounts: await window.kestrelShell.accounts() });
}
if (window.kestrelShell?.accounts) {
  window.setInterval(() => void refreshAccounts().catch(() => undefined), 4000);
}

export const useConnect = (): ConnectView | null => {
  const view = useApp((s) => s.connect);
  const desktopAccounts = useApp((s) => s.desktopAccounts);
  return useMemo(() => {
    if (!view || !desktopAccounts) return view;
    const local = new Set(view.accounts?.map(({ id }) => id));
    return {
      ...view,
      accounts: [...(view.accounts ?? []), ...desktopAccounts.choices.filter(({ id }) => !local.has(id))],
      accountSignIn: desktopAccounts.signIn ?? view.accountSignIn,
      accountError: desktopAccounts.error ?? view.accountError,
    };
  }, [view, desktopAccounts]);
};

export const connectActions = {
  setEnabled: async (enabled: boolean) => put(await act(() => requestView(CONNECT_PATH, { method: 'PATCH', body: JSON.stringify({ enabled, accountId: activeAccountId() }) }))),
  /** Starts a sign-in and opens the sign-in page in the browser. */
  signIn: async () => {
    const answer = await act(() => call<{ url: string }>(`${CONNECT_PATH}/sign-in`, { method: 'POST' }));
    if (answer) window.open(answer.url, '_blank', 'noopener');
  },
  signInFromSidebar: async (email?: string) => {
    if (window.kestrelShell?.addAccount) {
      await window.kestrelShell.addAccount(email);
      await refreshAccounts();
      return;
    }
    if (!email && appStore.get().connect?.accounts?.length) throw new Error('This browser uses one local server. Add accounts in the Kestrel desktop app.');
    const { url } = await call<{ url: string }>(`${CONNECT_PATH}/sign-in/add`, { method: 'POST', body: JSON.stringify({ email }) });
    window.open(url, '_blank', 'noopener');
  },
  selectAccount: async (id: string) => window.kestrelShell?.selectAccount?.(id),
  finishSetup: async (choices: SetupPermissions, finished: () => void) => {
    const view = await act(() => requestView(`${CONNECT_PATH}/setup-finished`, { method: 'POST', body: JSON.stringify(choices) }));
    if (view?.setupFinished) finished();
    put(view);
  },
  setSetupPermissions: async (choices: Partial<SetupPermissions>) => put(await act(() => requestView(
    `${CONNECT_PATH}/setup-permissions`, { method: 'PATCH', body: JSON.stringify(choices) },
  ))),
  setAccountNickname: async (id: string, nickname: string) => {
    if (activeAccountId() !== id || appStore.get().connect?.accountSwitching) return false;
    const view = await act(() => requestView(`${CONNECT_PATH}/accounts/nickname`, { method: 'PATCH', body: JSON.stringify({ id, nickname }) }));
    put(view);
    return view !== undefined;
  },
  cancelSignIn: () => act(async () => {
    if (window.kestrelShell?.cancelAccount) {
      await window.kestrelShell.cancelAccount();
      await refreshAccounts();
    }
    if (appStore.get().connect?.accountSignIn) await call(`${CONNECT_PATH}/sign-in`, { method: 'DELETE' });
  }),
  signOut: async () => put(await act(() => requestView(`${CONNECT_PATH}/sign-out`, { method: 'POST' }))),
  /** This computer asks again to be let into the account. */
  askToJoin: async () => put(await act(() => requestView(`${CONNECT_PATH}/join`, { method: 'POST' }))),
  /** The second code, shown on the device that let this computer in; true when it was right. */
  confirmJoin: async (code: string) => {
    const view = await act(() => requestView(`${CONNECT_PATH}/join/confirm`, { method: 'POST', body: JSON.stringify({ code }) }));
    put(view);
    return view !== undefined && view !== null;
  },
  /** The key offered is not kept. */
  cancelJoin: async () => put(await act(() => requestView(`${CONNECT_PATH}/join/cancel`, { method: 'POST' }))),
  /** The second code was typed on the other device: stop showing it. */
  dismissRequest: async (id: string) => put(await act(() => requestView(`${CONNECT_PATH}/requests/${encodeURIComponent(id)}/dismiss`, { method: 'POST' }))),
  /** Starts letting another device in; its code is typed next. */
  openRequest: async (id: string) => put(await act(() => requestView(`${CONNECT_PATH}/requests/${encodeURIComponent(id)}/open`, { method: 'POST' }))),
  /** The code the other device shows; true when it was right. A wrong one's reason shows on the request and in the toast stack. */
  typeCode: async (id: string, code: string) => {
    const view = await act(() => requestView(`${CONNECT_PATH}/requests/${encodeURIComponent(id)}/code`, { method: 'POST', body: JSON.stringify({ code }) }));
    put(view);
    return view !== undefined && view !== null;
  },
  /** Not me: the request is refused, and the device is told. */
  refuseRequest: async (id: string) => put(await act(() => requestView(`${CONNECT_PATH}/requests/${encodeURIComponent(id)}/refuse`, { method: 'POST' }))),
  /** Which projects are kept off Kestrel Connect, and whether attachments are held. Saved as changed; true when it was saved. */
  setHeld: async (change: { keptOff?: string[]; attachments?: boolean; projectSharing?: Record<string, boolean> }, accountId = activeAccountId()) => {
    const view = await act(() => requestView(`${CONNECT_PATH}/held`, { method: 'PATCH', body: JSON.stringify({ ...change, accountId }) }));
    put(view);
    return view !== undefined;
  },
  /** The recovery words: the answer to this one action, kept by the page that asked, never in the store. */
  recoveryWords: async () => (await act(() => call<{ words: string[] }>(`${CONNECT_PATH}/recovery`)))?.words ?? null,
  recoveryPutAway: async () => put(await act(() => requestView(`${CONNECT_PATH}/recovery/put-away`, { method: 'POST' }))),
  /** Lets this computer in with the 24 words; true when it was. */
  recover: async (words: string) => {
    const view = await act(() => requestView(`${CONNECT_PATH}/recovery`, { method: 'POST', body: JSON.stringify({ words }) }));
    put(view);
    return view !== undefined && view !== null;
  },
  /** Names this computer ('' is its host name); true when it was stored. */
  setName: async (name: string) => {
    const view = await act(() => requestView(`${CONNECT_PATH}/name`, { method: 'PATCH', body: JSON.stringify({ name }) }));
    put(view);
    return view !== undefined && view !== null;
  },
  /** Renames a device of the account (a label only); true when the service took it. */
  renameDevice: async (id: string, name: string) => {
    const view = await act(() => requestView(`${CONNECT_PATH}/devices/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ name }) }));
    put(view);
    return view !== undefined && view !== null;
  },
  /**
   * Update now on a worker node (worker-nodes.md 4.2): the node updates to its desktops' version, waiting only for
   * running turns, and says so. Its new line arrives with its offers record; the toast says what it answered.
   */
  updateNode: async (id: string) => {
    const answer = await act(() => call<UpdateNowAnswer>(`${CONNECT_PATH}/devices/${encodeURIComponent(id)}/update`, { method: 'POST' }));
    if (answer?.text) toasts.show(answer.text);
  },
  /**
   * One setting of a worker node, from its page (worker-nodes.md section 10): the node carries it out or refuses. Its
   * answer reaches the page through the store (the server holds it in the node's offers record); a refusal throws its
   * reason, for the page's `act` to show in the toast stack.
   */
  setNodeSetting: async (id: string, key: ComputerSettingKey, value: unknown): Promise<void> => {
    await call<unknown>(computerSettingsPath(id), { method: 'POST', body: JSON.stringify({ key, value }) });
  },
  /**
   * Settings → Storage's Remove with a computer picked (worker-nodes.md 18.3): that computer removes those of the chosen
   * worktrees that lose nothing and says why it kept the rest, which shows in the toast stack.
   */
  removeComputerWorktrees: async (id: string, sessionIds: readonly string[]): Promise<void> => {
    const answer = await act(() => call<{ removed: number; failed: { title: string; reason: string }[] }>(computerWorktreesPath(id), { method: 'POST', body: JSON.stringify({ sessionIds }) }));
    if (!answer) return;
    const first = answer.failed[0];
    if (first) await act(() => Promise.reject(new Error(`${answer.failed.length === 1 ? `“${first.title}” was` : `${answer.failed.length} worktrees were`} not removed: ${first.reason}`)));
  },
  /** Restart a worker node; refused there while a turn runs. What it answered shows as a toast; a refusal throws its reason. */
  restartNode: async (id: string): Promise<void> => {
    const answer = await call<NodeRestartAnswer>(`${CONNECT_PATH}/devices/${encodeURIComponent(id)}/restart`, { method: 'POST' });
    if (answer?.text) toasts.show(answer.text);
  },
  /** Ends a device's access at once, removes it from the account and changes the account key. It cannot be undone, so it asks first. True when it was removed. */
  removeDevice: async (id: string, name: string): Promise<boolean> => {
    if (!(await askDialog(`Remove ${name} from your Kestrel Connect account? It can no longer reach this computer, and your account key and recovery key are replaced so it cannot read what is held from now on. To use it again, let it in again.`, 'Remove device'))) return false;
    const view = await act(() => requestView(`${CONNECT_PATH}/devices/${encodeURIComponent(id)}`, { method: 'DELETE' }));
    if (!view) return false;
    put(view);
    toasts.show(`Removed ${name}`);
    return true;
  },
};
