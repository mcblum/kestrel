import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { accountServers } from './account-servers.mjs';

test('selecting the second store leaves the first server and its work running', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kestrel-account-servers-'));
  let port = 30000;
  const processes = new Map();
  const supervisor = accountServers({
    root,
    freePort: async () => ++port,
    start: async (launch) => {
      const child = { launch, running: true, turns: 0, id: launch.dataDir === root ? 'original' : null };
      processes.set(launch.port, child);
      return { stop: async () => { child.running = false; } };
    },
    fetch: async (url, request) => {
      const { port, pathname } = new URL(url);
      const child = processes.get(Number(port));
      assert.equal(request.headers.Authorization, `Bearer ${child.launch.token}`);
      if (pathname.endsWith('/sign-in/add')) {
        child.pending = true;
        return Response.json({ url: 'https://id.example.test' });
      }
      return Response.json({ account: { state: child.id ? 'signed-in' : 'signed-out' }, accountSignIn: child.pending ? { url: 'https://id.example.test' } : undefined, accounts: child.id ? [{ id: child.id, needsAttention: child.id === 'original' }] : [] });
    },
  });
  try {
    const original = await supervisor.start();
    const originalServer = processes.get(original.launch.port);
    originalServer.turns++;
    await supervisor.add();
    assert.equal(supervisor.current, original);
    assert.ok((await supervisor.status()).signIn);
    const added = [...processes.values()].find((process) => process.pending);
    added.id = 'second';
    added.pending = false;
    const { selected: second } = await supervisor.status();
    assert.notEqual(original.launch.port, second.launch.port);
    assert.notEqual(original.launch.token, second.launch.token);
    assert.equal(supervisor.current, second);
    assert.equal(originalServer.running, true);
    originalServer.turns++;
    assert.equal((await supervisor.status()).choices.find(({ id }) => id === 'original').needsAttention, true);
    assert.equal(await supervisor.select('original'), original);
    assert.equal(originalServer.turns, 2);
    assert.notEqual(processes.get(second.launch.port).launch.dataDir, originalServer.launch.dataDir);
  } finally {
    await supervisor.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test('an account store that will not start is said, and every other account still opens', async () => {
  const { mkdir } = await import('node:fs/promises');
  const root = await mkdtemp(join(tmpdir(), 'kestrel-account-servers-'));
  const broken = join(root, 'desktop-accounts', '11111111-1111-4111-8111-111111111111');
  const healthy = join(root, 'desktop-accounts', '22222222-2222-4222-8222-222222222222');
  await mkdir(broken, { recursive: true });
  await mkdir(healthy, { recursive: true });
  let port = 31000;
  const running = new Map();
  const supervisor = accountServers({
    root,
    freePort: async () => ++port,
    start: async (launch) => {
      if (launch.dataDir === broken) throw new Error('its database could not be opened');
      running.set(launch.dataDir, true);
      return { stop: async () => { running.set(launch.dataDir, false); } };
    },
    fetch: async (url) => {
      const dataDir = [...running.keys()][Number(new URL(url).port) === 31001 ? 0 : 1];
      return Response.json({ account: { state: 'signed-in' }, accounts: [{ id: dataDir, email: 'person@example.com' }] });
    },
  });
  try {
    const original = await supervisor.start();
    assert.equal(original.dataDir, root);
    assert.deepEqual([...running.keys()].sort(), [root, healthy].sort());
    const status = await supervisor.status();
    assert.match(status.error, /An account on this computer could not be opened: its database could not be opened/);
    assert.equal(status.choices.length, 2);
  } finally {
    await supervisor.stop();
    assert.deepEqual([...running.values()], [false, false]);
    await rm(root, { recursive: true, force: true });
  }
});

test('going to sleep tells every account server, and one that cannot answer holds up none of the others', async () => {
  const { mkdir } = await import('node:fs/promises');
  const root = await mkdtemp(join(tmpdir(), 'kestrel-account-servers-'));
  await mkdir(join(root, 'desktop-accounts', '22222222-2222-4222-8222-222222222222'), { recursive: true });
  let port = 31000;
  const told = [];
  const supervisor = accountServers({
    root,
    freePort: async () => ++port,
    start: async () => ({ stop: async () => undefined }),
    fetch: async (url, request) => {
      const { port, pathname } = new URL(url);
      if (pathname !== '/api/connect/sleeping') return Response.json({});
      assert.equal(request.method, 'POST');
      told.push(Number(port));
      if (Number(port) === 31001) throw new Error('not answering');
      return new Response(null, { status: 204 });
    },
  });
  try {
    await supervisor.start();
    await supervisor.sleeping();
    assert.deepEqual(told.sort(), [31001, 31002]);
  } finally {
    await supervisor.stop();
    await rm(root, { recursive: true, force: true });
  }
});
