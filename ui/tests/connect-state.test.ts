import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linkText, type ConnectView } from '@kestrel/agent-contract/shared/connect';

class FakeSocket {
  static current: FakeSocket;
  static readonly OPEN = 1;
  onopen!: () => void;
  onmessage!: (event: { data: string }) => void;

  constructor() {
    FakeSocket.current = this;
  }

  push(view: Partial<ConnectView>) {
    this.onmessage({ data: JSON.stringify({ type: 'connect-state', view }) });
  }
}

const requests: ((view: Partial<ConnectView>) => void)[] = [];
const globals = globalThis as Record<string, unknown>;
globals.window = { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };
globals.WebSocket = FakeSocket;
globals.fetch = () => new Promise((resolve) => {
  requests.push((view) => resolve({ ok: true, status: 200, json: async () => view }));
});

const { appStore } = await import('../src/store.ts');
const { connectActions } = await import('../src/connectStore.ts');

const view = (accountRevision: number): Partial<ConnectView> => ({ accountRevision, devices: [] });

test('Connect preserves its display on reconnect and rejects older replies within and across sockets', async () => {
  const socket = FakeSocket.current;
  socket.onopen();
  socket.push(view(10));
  requests.shift()!(view(9));
  const action = connectActions.setSetupPermissions({ allowJobs: false });
  requests.shift()!(view(8));
  await action;
  assert.equal(appStore.get().connect?.accountRevision, 10);

  const previousSocketAction = connectActions.setSetupPermissions({ allowJobs: true });
  const delayed = requests.shift()!;
  socket.onopen();
  assert.equal(appStore.get().connect?.accountRevision, 10);
  socket.push(view(1));
  requests.shift()!(view(0));
  delayed(view(11));
  await previousSocketAction;
  assert.equal(appStore.get().connect?.accountRevision, 1);
});

test('Connect shows whether its offline link will reconnect automatically', () => {
  assert.match(linkText({ state: 'offline', reason: 'Connection lost', retryAt: 1000 }), /^Reconnecting/);
  assert.match(linkText({ state: 'offline', reason: 'Device removed', retryAt: null }), /^Offline/);
});
