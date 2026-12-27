// Overview → Cluster (design/cluster): the third view is remembered like the other two, and draws every computer of
// the account from Kestrel Connect's view, through the store's own receive path: states, dashes for what is missing,
// rows updated in place on a beat, and a lost connection said as paused rather than as an outage.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement as h } from 'react';
import { initialOverviewMode } from '../src/pages/overviewMode.ts';
import { withDesktopDOM } from './desktop-dom.ts';

test('the view is the query’s, else the one remembered, else Dashboard', () => {
  assert.equal(initialOverviewMode('', null), 'dashboard');
  assert.equal(initialOverviewMode('', 'cluster'), 'cluster');
  assert.equal(initialOverviewMode('', 'visualizer'), 'visualizer');
  assert.equal(initialOverviewMode('?view=cluster', 'visualizer'), 'cluster');
  assert.equal(initialOverviewMode('?view=visualizer', 'cluster'), 'visualizer');
  assert.equal(initialOverviewMode('?view=nonsense', 'something-old'), 'dashboard');
});

const GB = 2 ** 30;
const beat = (cpu: number, mem: number, at: number, live = true, load1: number | null = 1.5) =>
  ({ load: { v: 1, cpu, cores: 8, load1, memTotal: 16 * GB, memAvailable: Math.round(16 * GB * (1 - mem)) }, at, live });

test('Cluster is a remembered third tab that draws each computer’s state, and pauses rather than failing when the link drops', async () => {
  await withDesktopDOM(async (vite, root) => {
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    let socket: { onmessage: ((event: { data: unknown }) => void) | null; onopen?: () => void } | null = null;
    Object.assign(globalThis, { WebSocket: class { onmessage = null; constructor() { socket = this; } close() {} send() {} } });
    const w = window as unknown as Record<string, unknown>;
    const stored = new Map<string, string>();
    Object.assign(globalThis, {
      MouseEvent: w.MouseEvent ?? class {}, Element: w.Element, HTMLElement: w.HTMLElement,
      sessionStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v), removeItem: (k: string) => stored.delete(k) },
      fetch: async () => Response.json({}, { status: 404 }),
      location: { search: '', href: 'http://localhost/', pathname: '/' },
    });
    const { OverviewPage } = await vite.ssrLoadModule('/src/pages/OverviewPage.tsx');
    const now = Date.now();
    const session = (id: string, state: string, runsOn?: string) => ({ id, title: id, state, note: '', filing: { projectId: null, status: 'unscoped', discarded: false }, tags: [], updatedAt: now, ...(runsOn ? { runsOn } : {}) });
    const state = {
      projects: [], groups: [], links: [], trees: {}, pins: [], workstreams: [], archivedWorkstreams: [], waits: [],
      sessions: [session('mine', 'running'), session('o1', 'running', 'orion'), session('o2', 'running', 'orion'), session('o3', 'done', 'orion')],
      archived: { sessions: [], projects: [], groups: [] },
    };
    const push = (message: object) => act(async () => socket!.onmessage!({ data: JSON.stringify(message) }));
    const device = (id: string, name: string, kind: string, extra: object) => ({ id, name, kind, inAccount: true, connected: true, here: false, ...extra });
    const view = (at: number, link: object = { state: 'connected', since: now }, devices?: object[]) => ({
      enabled: true, account: { state: 'signed-in', email: 'someone@example.com' }, link, storage: 'keystore', computerName: 'Studio', hostName: 'Studio', givenName: null, nameProblem: null, unavailable: null,
      joining: null, requests: [], keys: { state: 'ready', generation: 1, wordsToShow: false, changedBecause: null }, statusMs: 15_000,
      devices: devices ?? [
        device('studio', 'Studio', 'desktop', { here: true, beat: beat(0.38, 0.58, at), takesWork: true }),
        device('orion', 'Orion', 'node', { beat: beat(0.96, 0.82, at) }),
        device('atlas', 'Atlas', 'node', { beat: beat(0.05, 0.24, at) }),
        device('windows', 'Windows PC', 'desktop', { beat: beat(0.12, 0.41, at, true, null) }),
        device('willow', 'Willow', 'node', { beat: beat(0.32, 0.63, now - 18 * 60_000, false) }),
        device('travel', 'Travel laptop', 'desktop', { beat: null }),
        device('phone', 'Phone', 'phone', {}),
      ],
    });
    const choices = (allowed: boolean) => ({ here: 'x', allowed, agents: ['claude'], presets: [], start: { agent: 'claude', model: 'wren', effort: 'medium', fast: false, permission: 'manual' }, providers: [{ agent: 'claude', name: 'Claude', models: [{ id: 'wren', label: 'Wren' }], default: 'wren' }], missing: [], projects: [] });
    await push({ type: 'state', state });
    await push({ type: 'machine-offers', offers: { orion: { machine: { id: 'orion', name: 'Orion' }, made: now, offers: choices(true) }, windows: { machine: { id: 'windows', name: 'Windows PC' }, made: now, offers: choices(false) } } });
    await push({ type: 'connect-state', view: view(now - 3000) });

    await act(() => root.render(h(OverviewPage, { workspace: state })));
    const tabs = () => [...document.querySelectorAll('.local-tab')] as HTMLButtonElement[];
    assert.deepEqual(tabs().map((t) => t.textContent!.slice(0, t.textContent!.length / 2)), ['Dashboard', 'Visualizer', 'Cluster']);
    assert.equal(tabs()[0]!.getAttribute('aria-pressed'), 'true', 'Dashboard is the default');
    await act(async () => tabs()[2]!.click());
    assert.equal(stored.get('overview-mode'), 'cluster');
    assert.equal(tabs()[2]!.getAttribute('aria-pressed'), 'true');

    const rows = () => [...document.querySelectorAll('.cluster-table tbody tr')] as HTMLElement[];
    const cells = (id: string) => [...document.querySelector(`tr[data-computer="${id}"]`)!.querySelectorAll('td')].map((td) => td.textContent!.trim());
    // Phones are left out; the order is by name, this computer among the others.
    assert.deepEqual(rows().map((r) => r.dataset.computer), ['atlas', 'orion', 'studio', 'travel', 'willow', 'windows']);
    assert.deepEqual(cells('orion').slice(1), ['High CPU', '96%', '82%', '8 of 8', '2', 'Yes', '3s ago']);
    assert.deepEqual(cells('atlas').slice(1, 2), ['Idle']);
    assert.deepEqual(cells('studio').slice(1, 7), ['Online', '38%', '58%', '3 of 8', '1', 'Yes']);
    // Cores in use needs no load average, which Windows lacks; a computer that does not take sessions says No.
    assert.deepEqual(cells('windows').slice(4, 7), ['1 of 8', '0', 'No']);
    assert.deepEqual(cells('willow').slice(1), ['Offline', '32%', '63%', '3 of 8', '—', '—', '18m ago']);
    assert.deepEqual(cells('travel').slice(1), ['No status', '—', '—', '—', '—', '—', 'Never']);
    assert.match(document.querySelector('.cluster-caption')!.textContent!, /Computers · 6\s*4 online · 1 offline · 1 without status/);
    assert.equal(document.querySelector('.cluster-key')!.textContent, 'Reports every 15 seconds. Offline computers show their last readings. No status means no report has arrived.');
    assert.equal(document.querySelector('.cluster-hub small')!.textContent, '4 of 6 online');

    // A beat updates the rows in place: the same elements, in the same order.
    const before = rows();
    await push({ type: 'connect-state', view: view(Date.now()) });
    assert.deepEqual(rows(), before);
    assert.equal(cells('orion').at(-1), '0s ago');

    // Opened again (another navigation, a reload), Overview comes back on Cluster.
    await act(() => root.render(h('div')));
    await act(() => root.render(h(OverviewPage, { workspace: state })));
    assert.equal(tabs()[2]!.getAttribute('aria-pressed'), 'true');
    assert.equal(rows().length, 6);

    // This computer's link drops: the readings stay, said to be paused, and nothing turns offline for it.
    await push({ type: 'connect-state', view: view(now, { state: 'offline', reason: 'The network is down.', retryAt: null }, []) });
    assert.match(document.querySelector('.cluster-paused')!.textContent!, /Updates paused/);
    assert.equal(rows().length, 6);
    assert.deepEqual(cells('orion').slice(1, 2), ['High CPU']);

    // Signed out (Connect off), or with no other computer: it points to Settings → Connections.
    await push({ type: 'connect-state', view: view(now, { state: 'off' }, []) });
    assert.equal(rows().length, 0);
    assert.match(document.body.textContent!, /No other computers on this account yet/);
    assert.ok([...document.querySelectorAll('button')].some((b) => b.textContent === 'Settings → Connections'));

    // Reports received while Dashboard is open, then the link drops, then Cluster is opened for the first time since:
    // the last readings are there, paused, not an empty account (review, finding 3).
    await act(async () => tabs()[0]!.click());
    assert.equal(document.querySelector('.cluster-table'), null, 'Cluster is not mounted on Dashboard');
    await push({ type: 'connect-state', view: view(now - 3000) });
    await push({ type: 'connect-state', view: view(now, { state: 'offline', reason: 'The network is down.', retryAt: null }, []) });
    await act(async () => tabs()[2]!.click());
    assert.match(document.querySelector('.cluster-paused')!.textContent!, /Updates paused/);
    assert.equal(rows().length, 6);
    assert.doesNotMatch(document.body.textContent!, /No other computers on this account yet/);

    // Signed out: nothing kept from that account.
    await push({ type: 'connect-state', view: { ...view(now, { state: 'off' }, []), account: { state: 'signed-out', reason: null } } });
    await push({ type: 'connect-state', view: view(now, { state: 'offline', reason: 'The network is down.', retryAt: null }, []) });
    assert.equal(rows().length, 0);
  });
});
