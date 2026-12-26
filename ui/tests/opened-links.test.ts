// A kestrel:// address handed to the app (openedLinks.ts): it opens the artifact's tab at exactly the version it names, says
// so when that version or artifact is not here, and does nothing else whatever a web page sends.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { artifactAppLink } from '@kestrel/agent-contract/artifacts';

const ARTIFACT = '11111111-1111-4111-8111-111111111111';
const PINNED = '22222222-2222-4222-8222-222222222222';
const NEWEST = '33333333-3333-4333-8333-333333333333';
const asked: string[] = [];
let versions: string[] | null = [];
const version = (id: string, n: number) => ({ id, version: n, at: n, size: 1, kind: 'markdown', mediaType: 'text/markdown', by: 'Daily', session: null });
const g = globalThis as Record<string, unknown>;
g.window = { __KESTREL__: { port: 1, token: 't' }, location: { hash: '' }, addEventListener() {}, removeEventListener() {} };
g.WebSocket = class {};
g.fetch = async (url: string, init?: RequestInit) => {
  const path = new URL(url).pathname;
  if ((init?.method ?? 'GET') === 'GET') asked.push(path);
  if (!path.endsWith('/view')) return { ok: true, status: 204, json: async () => undefined };
  return versions
    ? { ok: true, status: 200, json: async () => ({ id: ARTIFACT, name: 'report.md', scope: 'Account', scopeKind: 'account', current: NEWEST, runnable: false, removed: false, versions: versions!.map((id, i) => version(id, versions!.length - i)) }) }
    : { ok: false, status: 404, json: async () => ({ error: 'There is no such artifact.' }) };
};

const { openAppLink, OPENED_LINK_WORDS } = await import('../src/artifacts/openedLinks.ts');
const { tabKeys, LIBRARY_SOURCE } = await import('../src/artifacts/tabChoice.ts');
const { readCardSetting } = await import('../src/cardMinimized.ts');
const { tabActions, tabsView } = await import('../src/tabsStore.ts');
const { toasts } = await import('../src/toasts.ts');
const shown: string[] = [];
toasts.show = (message) => shown.push(message);
const front = () => { const { tabs, activeId } = tabsView().state; const tab = tabs.find((t) => t.id === activeId); return tab?.kind === 'page' ? tab.path : null; };
const LINK = artifactAppLink({ artifactId: ARTIFACT, versionId: PINNED });

beforeEach(() => {
  asked.length = shown.length = 0;
  versions = [NEWEST, PINNED];
  tabActions.open({ kind: 'page', path: '#/' });
});

test('opens the artifact at the version the link names, not the newest', async () => {
  await openAppLink(LINK);
  assert.equal(front(), `#/artifact/${ARTIFACT}`);
  assert.equal(readCardSetting(tabKeys(LIBRARY_SOURCE, ARTIFACT).version, ''), PINNED);
  assert.deepEqual(shown, []);
});

test('a version not here is said, and stays chosen so the tab turns to it once it arrives', async () => {
  versions = [NEWEST];
  await openAppLink(LINK);
  assert.equal(front(), `#/artifact/${ARTIFACT}`);
  assert.equal(readCardSetting(tabKeys(LIBRARY_SOURCE, ARTIFACT).version, ''), PINNED);
  assert.deepEqual(shown, [OPENED_LINK_WORDS.noVersion]);
});

test('an artifact this account does not have opens nothing and says why', async () => {
  versions = null;
  await openAppLink(LINK);
  assert.equal(front(), '#/');
  assert.deepEqual(shown, [OPENED_LINK_WORDS.noArtifact]);
});

test('any other address asks for nothing and opens nothing', async () => {
  for (const link of ['kestrel://open/settings', `${LINK}/../../../sessions`, 'kestrel://open/artifact/../view']) await openAppLink(link);
  assert.equal(front(), '#/');
  assert.deepEqual(asked, []);
  assert.deepEqual(shown, Array(3).fill(OPENED_LINK_WORDS.unknown));
});
