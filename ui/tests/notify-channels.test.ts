// Settings → Notifications → Account channels (components/AccountChannels.tsx; design/notify-channels/): the list with
// Kestrel first and its tests in place, and a channel's page whose typed fields are a draft under the one Save bar, with
// Send test using what was typed and nothing stored until Save. The server is a fake behind fetch.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement as h, Fragment } from 'react';
import { parseViewPath, viewPath } from '@kestrel/server/routes';
import { withDesktopDOM } from './desktop-dom.ts';

/** The harness, saying a failure at once (its teardown can take a while after one). */
const withDOM: typeof withDesktopDOM = (work) => withDesktopDOM(async (vite, root) => {
  try {
    await work(vite, root);
  } catch (error) {
    console.error('FAILED:', error);
    throw error;
  }
});

const ROWS = [
  { name: 'Kestrel', builtIn: true, kind: 'kestrel', channel: null, status: { ready: true }, workflows: ['Bug fix'] },
  { name: 'Engineering', builtIn: false, kind: 'slack', channel: { name: 'Engineering', kind: 'slack', secret: 'notify-channel-engineering' }, status: { ready: true }, workflows: ['Build and test', 'Ship release'] },
  { name: 'Support', builtIn: false, kind: 'teams', channel: { name: 'Support', kind: 'teams', secret: 'notify-channel-support' }, status: { ready: false, needs: 'Needs address', why: 'This computer cannot read the address.' }, workflows: [] },
];

type Sent = { method: string; path: string; body: Record<string, unknown> | null };

function fakeServer(answers: Record<string, (body: Record<string, unknown> | null) => unknown>): Sent[] {
  const sent: Sent[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const path = decodeURIComponent(new URL(url).pathname);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
    sent.push({ method, path, body });
    const answer = answers[`${method} ${path}`];
    return new Response(JSON.stringify(answer ? answer(body) : { error: 'Not found' }), { status: answer ? 200 : 404 });
  }) as typeof fetch;
  return sent;
}

/**
 * Types into a React-controlled field as a person would. linkedom's document has no `oninput`, so React listens for
 * the old fallback events; the field's own change handler is called with it instead, after its value is set.
 */
function type(el: Element, value: string) {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
  const props = (el as unknown as Record<string, { onChange?: (e: unknown) => void }>)[Object.keys(el).find((k) => k.startsWith('__reactProps'))!];
  props!.onChange!({ target: el, currentTarget: el });
}
/** The launch the store reads, and the DOM classes a row's click handler asks about. */
function setUp() {
  const win = globalThis.window as unknown as { __KESTREL__: unknown; Element: unknown; HTMLElement: unknown };
  win.__KESTREL__ = { port: 1, token: 't' };
  // The store dials its server's socket when it has a launch; here nothing answers, and nothing should retry.
  class QuietSocket { binaryType = ''; close() {} send() {} }
  Object.assign(globalThis, { Element: win.Element, HTMLElement: win.HTMLElement, WebSocket: QuietSocket });
}
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const button = (text: string | RegExp) => [...document.querySelectorAll('button')].find((b) => (typeof text === 'string' ? b.textContent === text || b.getAttribute('aria-label') === text : text.test(b.textContent ?? ''))) as unknown as HTMLButtonElement;

test('a channel page has an address that survives a reload, under Notifications or Factories', () => {
  for (const path of ['#/settings/notifications/channel/new', '#/settings/notifications/channel/On%20call', '#/settings/factories/channel/new']) assert.equal(viewPath(parseViewPath(path)), path);
  assert.deepEqual(parseViewPath('#/settings/notifications/channel/On%20call'), { kind: 'settings', section: 'notifications/channel/On call' });
});

test('the list shows Kestrel first, what each channel needs and who uses it, and tests a channel in place', async () => {
  await withDOM(async (vite, root) => {
    setUp();
    const sent = fakeServer({
      'GET /api/notify-channels': () => ({ rows: ROWS, tests: [] }),
      'POST /api/notify-channels/test': (body) => ({ result: { ok: true, title: `${body!.name} accepted the test message.` }, view: { rows: ROWS, tests: [] } }),
    });
    const { AccountChannels } = await vite.ssrLoadModule('/src/components/AccountChannels.tsx');
    await act(() => root.render(h(AccountChannels, { home: 'notifications' })));
    await settle();
    const rows = [...document.querySelectorAll('.channel-table tbody tr')];
    assert.deepEqual(rows.map((r) => r.querySelector('strong')?.textContent), ['Kestrel', 'Engineering', 'Support']);
    assert.match(rows[0]!.textContent!, /Window and phones.*Ready.*Bug fix/);
    assert.equal(rows[0]!.querySelector('[aria-label="Edit Kestrel"]'), null, 'Kestrel is not editable');
    assert.match(rows[1]!.textContent!, /Slack.*Ready.*Build and test, Ship release/);
    assert.match(rows[2]!.textContent!, /Microsoft Teams.*Needs address.*None/);
    assert.equal(rows[2]!.querySelector('.channel-status')?.getAttribute('title'), 'This computer cannot read the address.');
    assert.ok(button('Send test to Support').disabled, 'a channel that needs its address cannot be tested');
    assert.ok(document.querySelector('.listing-bar input[type="search"], .listing-bar input'), 'search sits in the selection bar');

    await act(() => button('Send test to Engineering').click());
    await settle();
    assert.deepEqual(sent.at(-1), { method: 'POST', path: '/api/notify-channels/test', body: { name: 'Engineering' } });
    assert.equal(document.querySelector('.channel-result [role="status"] strong')?.textContent, 'Engineering accepted the test message.');
  });
});

test('Add channel is a draft under the one Save bar; Send test uses the typed password, which is stored only by Save', async () => {
  await withDOM(async (vite, root) => {
    setUp();
    const sent = fakeServer({
      'GET /api/notify-channels': () => ({ rows: ROWS, tests: [] }),
      'POST /api/notify-channels/test': () => ({ result: { ok: false, title: 'The mail server rejected the sign-in.', detail: 'Check the username under Server settings and replace the password. Your provider may require an app password.' }, view: { rows: ROWS, tests: [] } }),
      'PUT /api/notify-channels/Release notes': () => ({ rows: ROWS, tests: [] }),
    });
    const { ChannelPage } = await vite.ssrLoadModule('/src/components/AccountChannels.tsx');
    const { SaveBar } = await vite.ssrLoadModule('/src/components/SaveBar.tsx');
    await act(() => root.render(h(Fragment, null, h(ChannelPage, { name: 'new', home: 'factories' }), h(SaveBar))));
    await settle();
    assert.match(document.querySelector('.mcp-back')!.textContent!, /Back to Factories/);
    assert.equal(document.querySelector('.channel-editor h1')?.textContent, 'Add channel');
    assert.equal(document.querySelector('.channel-editor details')?.hasAttribute('open'), false, 'server settings are folded');
    const field = (id: string) => document.getElementById(`channel-${id}`)!;
    await act(() => type(field('name'), 'Release notes'));
    await act(() => type(field('to'), 'team@example.org, lead@example.org'));
    await act(() => type(field('from'), 'releases@example.org'));
    await act(() => type(field('host'), 'smtp.example.org'));
    assert.equal(document.querySelector('.save-bar-status')?.textContent, 'Enter the mail password.');
    assert.ok(button('Save changes').disabled);
    assert.ok(button(/Send test/).disabled);
    assert.match(document.querySelector('.channel-editor summary')!.textContent!, /Use From address · STARTTLS · Port 587/);

    await act(() => type(field('secret'), 'app-password'));
    assert.equal(document.querySelector('.save-bar-status')?.textContent, 'You have changes that are not saved.');
    await act(() => button(/Send test/).click());
    await settle();
    const tested = sent.find((s) => s.path === '/api/notify-channels/test')!;
    assert.deepEqual(tested.body, { channel: { name: 'Release notes', kind: 'email', to: ['team@example.org', 'lead@example.org'], from: 'releases@example.org', host: 'smtp.example.org', security: 'starttls', port: 587 }, value: 'app-password' });
    assert.ok(!sent.some((s) => s.method === 'PUT'), 'the test stores nothing');
    const failure = document.querySelector('.channel-editor .test-result.failed[role="alert"]')!;
    assert.equal(failure.querySelector('strong')?.textContent, 'The mail server rejected the sign-in.');
    assert.match(failure.textContent!, /Your provider may require an app password\./);

    // Changing a field takes the result away; Save sends the password once, with the channel.
    await act(() => type(field('to'), 'team@example.org'));
    assert.equal(document.querySelector('.channel-editor .test-result'), null);
    await act(() => button('Save changes').click());
    await settle();
    const saved = sent.find((s) => s.method === 'PUT')!;
    assert.equal(saved.path, '/api/notify-channels/Release notes');
    assert.equal(saved.body!.value, 'app-password');
  });
});

test('Discard puts an edit back as it was saved, and the name and kind of a saved channel are fixed', async () => {
  await withDOM(async (vite, root) => {
    setUp();
    fakeServer({ 'GET /api/notify-channels': () => ({ rows: ROWS, tests: [] }) });
    const { ChannelPage } = await vite.ssrLoadModule('/src/components/AccountChannels.tsx');
    const { SaveBar } = await vite.ssrLoadModule('/src/components/SaveBar.tsx');
    await act(() => root.render(h(Fragment, null, h(ChannelPage, { name: 'Support', home: 'notifications' }), h(SaveBar))));
    await settle();
    assert.equal(document.querySelector('.channel-editor h1')?.textContent, 'Edit channel');
    assert.ok((document.getElementById('channel-name') as HTMLInputElement).disabled);
    assert.ok((document.getElementById('channel-kind') as HTMLSelectElement).disabled);
    assert.match((document.getElementById('channel-secret') as HTMLInputElement).getAttribute('placeholder')!, /Not on this computer/);
    await act(() => type(document.getElementById('channel-secret')!, 'http://not-https.example'));
    assert.equal(document.querySelector('.save-bar-status')?.textContent, 'Enter an HTTPS webhook address.');
    await act(() => button('Discard').click());
    assert.equal((document.getElementById('channel-secret') as HTMLInputElement).value, '');
    assert.equal(document.querySelector('.save-bar-status')?.textContent, 'No changes to save.');

    await act(() => root.render(h(ChannelPage, { name: 'Kestrel', home: 'notifications' })));
    await settle();
    assert.match(document.querySelector('.channel-editor')!.textContent!, /Kestrel is built in/);
    assert.equal(document.getElementById('channel-name'), null);
  });
});
