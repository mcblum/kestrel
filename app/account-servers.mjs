import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { askServer, askUpdateRestart } from './quit-guard.mjs';

const STORE = /^(?:[a-f0-9]{64}|[a-f0-9-]{36})$/;

export function accountServers({ root, start, freePort, fetch = globalThis.fetch }) {
  const directory = join(root, 'desktop-accounts');
  const servers = new Map();
  let current = null;
  let stopping = false;
  let adding = null;
  let pending = null;
  // An added account whose server would not start: said in the account menu, and the other accounts go on working.
  let unavailable = [];

  async function open(key, dataDir) {
    if (key) await mkdir(dataDir, { recursive: true, mode: 0o700 });
    const launch = { port: await freePort(), token: randomBytes(32).toString('hex'), accountStore: key };
    const process = await start({ ...launch, dataDir, desktopRoot: root, setupRequired: key !== '' });
    const entry = { launch, process, dataDir };
    servers.set(key, entry);
    return entry;
  }

  async function connect(entry, route = '', options = {}) {
    const { port, token } = entry.launch;
    const res = await fetch(`http://127.0.0.1:${port}/api/connect${route}`, {
      ...options,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 204) return null;
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? 'The account server could not answer.');
    return body;
  }

  async function entries() {
    return Promise.all([...servers.values()].map(async (entry) => ({
      entry, view: await connect(entry, '/desktop-summary').catch(() => null),
    })));
  }

  return {
    get current() { return current; },
    ownsPort: (port) => [...servers.values()].some(({ launch }) => launch.port === port),
    async start() {
      current = await open('', root);
      try {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        for (const entry of await readdir(directory, { withFileTypes: true })) {
          if (!entry.isDirectory() || !STORE.test(entry.name)) continue;
          // One account's store that will not open never keeps the others from opening.
          try {
            await open(entry.name, join(directory, entry.name));
          } catch (error) {
            unavailable.push(String(error?.message ?? error));
          }
        }
      } catch (error) {
        unavailable.push(String(error?.message ?? error));
      }
      return current;
    },
    async status() {
      const rows = await entries();
      const attempted = pending && rows.find(({ entry }) => entry === pending);
      const view = attempted?.view;
      let selected;
      let signIn;
      let error;
      if (view?.account.state === 'signed-in' && !view.accountSignIn) {
        selected = attempted.entry;
        current = selected;
        pending = null;
      } else if (view?.accountSignIn) {
        signIn = view.accountSignIn;
      } else if (view?.accountError) {
        error = view.accountError;
      }
      const choices = rows.flatMap(({ entry, view }) => (view?.accounts ?? []).map((account) => ({
        ...account, active: entry === current && !account.expired,
      })));
      // What the person tried last is said first; else an account that could not be opened.
      const closed = unavailable.length === 0 ? undefined
        : `${unavailable.length === 1 ? 'An account on this computer' : `${unavailable.length} accounts on this computer`} could not be opened: ${unavailable[0]}`;
      return { choices, selected, signIn, error: error ?? closed };
    },
    async cancel() {
      if (pending) await connect(pending, '/sign-in', { method: 'DELETE' });
      pending = null;
    },
    async select(id) {
      if (stopping || adding) throw new Error('An account change is already under way.');
      const target = (await entries()).find(({ view }) => view?.accounts?.some((account) => account.id === id));
      if (!target) throw new Error('This account is unavailable.');
      current = target.entry;
      return current;
    },
    async add(email) {
      if (stopping || adding) throw new Error('An account change is already under way.');
      adding = (async () => {
        const rows = await entries();
        const signedOut = rows.find(({ view }) => email && view?.accounts?.some((account) => account.email === email && account.expired));
        const unused = rows.find(({ view }) => view && !view.accounts?.length);
        const target = signedOut?.entry ?? unused?.entry ?? await (async () => {
          const lock = join(root, 'cli-install.lock');
          try { await mkdir(lock); }
          catch (error) {
            if (error.code === 'EEXIST') throw new Error('Wait until CLI maintenance finishes before adding an account.');
            throw error;
          }
          const owner = join(lock, 'owner');
          try {
            await writeFile(owner, String(globalThis.process.pid), { flag: 'wx' });
            const key = randomUUID();
            return await open(key, join(directory, key));
          } finally {
            await unlink(owner).catch((error) => { if (error.code !== 'ENOENT') throw error; });
            await rmdir(lock);
          }
        })();
        const answer = await connect(target, '/sign-in/add', { method: 'POST', body: JSON.stringify({ email }) });
        pending = target;
        return answer;
      })();
      try {
        return await adding;
      } finally {
        adding = null;
      }
    },
    async quitCheck() {
      const checks = (await Promise.all([...servers.values()].map(({ launch }) => askServer(launch)))).filter(Boolean);
      return { working: checks.flatMap((check) => check.working), waiting: checks.flatMap((check) => check.waiting) };
    },
    async cliInstalling() {
      const checks = await Promise.all([...servers.values()].map(({ launch }) => askUpdateRestart(launch, 'cli-installing')));
      return checks.some(Boolean);
    },
    async canRestart(route) {
      if (adding || stopping) return false;
      const launches = [...servers.values()].map(({ launch }) => launch);
      const checks = await Promise.all(launches.map((launch) => askUpdateRestart(launch, route)));
      const safe = checks.every(Boolean) && !adding && !stopping && launches.length === servers.size;
      if (!safe && route === 'cli-restart-check') {
        await Promise.all(launches.map((launch) => askUpdateRestart(launch, route, 'DELETE')));
      }
      return safe;
    },
    // The computer is going to sleep: each account's server writes what its phone reads while it is away. Best effort:
    // a server that cannot answer in time is left, and sleep is never held up for long.
    async sleeping() {
      await Promise.all([...servers.values()].map((entry) => connect(entry, '/sleeping', { method: 'POST' }).catch(() => undefined)));
    },
    async stop() {
      stopping = true;
      await adding?.catch(() => undefined);
      await Promise.all([...servers.values()].map(({ process }) => process.stop()));
    },
  };
}
