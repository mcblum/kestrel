// Settings → Notifications → Account channels (components/AccountChannels.tsx; design/notify-channels/): the list with
// Kestrel first, what a test came to (one toast, and a failure kept beside its channel), and a channel's page whose typed fields are a draft under the one Save bar, with
// Send test using what was typed and nothing stored until Save. The server is a fake behind fetch.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement as h, Fragment } from 'react';
import { parseViewPath, viewPath } from '@kestrel/navigation';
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
/** The channels' pages with the window's toasts, all from one load of the app's modules. */
async function page(vite: Parameters<Parameters<typeof withDesktopDOM>[0]>[0]) {
  const { AccountChannels, ChannelPage } = await vite.ssrLoadModule('/src/components/AccountChannels.tsx');
  const { ToastHost } = await vite.ssrLoadModule('/src/components/ToastHost.tsx');
  const { SaveBar } = await vite.ssrLoadModule('/src/components/SaveBar.tsx');
  const { toasts } = await vite.ssrLoadModule('/src/toasts.ts');
  return { AccountChannels, ChannelPage, ToastHost, SaveBar, toasts };
}
const toastTexts = () => [...document.querySelectorAll('.toast .toast-text')].map((el) => el.textContent);
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const button = (text: string | RegExp) => [...document.querySelectorAll('button')].find((b) => (typeof text === 'string' ? b.textContent === text || b.getAttribute('aria-label') === text : text.test(b.textContent ?? ''))) as unknown as HTMLButtonElement;

test('a channel page has an address that survives a reload, under Notifications or Factories', () => {
  for (const path of ['#/settings/notifications/channel/new', '#/settings/notifications/channel/On%20call', '#/settings/factories/channel/new']) assert.equal(viewPath(parseViewPath(path)), path);
  assert.deepEqual(parseViewPath('#/settings/notifications/channel/On%20call'), { kind: 'settings', section: 'notifications/channel/On call' });
});

test('the list shows Kestrel first, what each channel needs and who uses it, and tells a test that went through in a toast alone', async () => {
  await withDOM(async (vite, root) => {
    setUp();
    const sent = fakeServer({
      'GET /api/notify-channels': () => ({ rows: ROWS, tests: [] }),
      'POST /api/notify-channels/test': (body) => ({ result: { ok: true, title: 'Test accepted.', ...(body!.name === 'Kestrel' ? { title: 'Test sent.', detail: 'Not shown? Turn on desktop notifications.' } : {}) }, view: { rows: ROWS, tests: [] } }),
    });
    const { AccountChannels, ToastHost } = await page(vite);
    await act(() => root.render(h(Fragment, null, h(AccountChannels, { home: 'notifications' }), h(ToastHost))));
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
    assert.deepEqual(toastTexts(), ['Engineering: Test accepted.']);
    assert.equal(document.querySelector('.channel-result'), null, 'nothing is added to the list');

    // Kestrel's own test is told the same way: its notification shows nothing where desktop notifications are off.
    await act(() => button('Send test to Kestrel').click());
    await settle();
    assert.deepEqual(sent.at(-1)!.body, { name: 'Kestrel' });
    assert.deepEqual(toastTexts().sort(), ['Engineering: Test accepted.', 'Kestrel: Test sent. Not shown? Turn on desktop notifications.']);
    assert.equal(document.querySelector('.channel-result'), null);
  });
});

const PAGER_ROW = { name: 'Pager', builtIn: false, kind: 'pagerduty', channel: { name: 'Pager', kind: 'pagerduty', region: 'eu', secret: 'notify-channel-pager' }, status: { ready: true }, workflows: [] };
const REJECTED = { ok: false, title: 'PagerDuty rejected the event for Pager.', detail: 'Check the integration key and the service region on the channel’s page.' };

test('a failed test is told once and stays beside its channel, in the list and on its page, until it is tested again or saved', async () => {
  await withDOM(async (vite, root) => {
    setUp();
    const rows = [...ROWS, PAGER_ROW];
    let answer: () => unknown = () => REJECTED;
    fakeServer({
      'GET /api/notify-channels': () => ({ rows, tests: [] }),
      'POST /api/notify-channels/test': () => ({ result: answer(), view: { rows, tests: [] } }),
      'PUT /api/notify-channels/Pager': () => ({ rows, tests: [] }),
    });
    const { AccountChannels, ChannelPage, ToastHost, SaveBar, toasts } = await page(vite);
    const list = () => act(() => root.render(h(Fragment, null, h(AccountChannels, { home: 'notifications' }), h(ToastHost))));
    const editor = () => act(() => root.render(h(Fragment, null, h(ChannelPage, { name: 'Pager', home: 'notifications' }), h(SaveBar), h(ToastHost))));
    const failure = () => document.querySelector('.test-result')?.textContent ?? null;
    const words = `${REJECTED.title}${REJECTED.detail}`;
    await list();
    await settle();
    await act(() => button('Send test to Pager').click());
    await settle();
    assert.deepEqual(toastTexts(), ['Pager: Test failed. PagerDuty rejected the event for Pager.']);
    assert.equal(failure(), words);
    const live = [...document.querySelectorAll('[role="alert"], [role="status"], [aria-live]')].filter((el) => el.textContent!.includes(REJECTED.title));
    assert.equal(live.length, 1, 'announced once');
    assert.ok(live[0]!.classList.contains('toast'), 'by the toast');

    // The page that corrects it still says why, while a field is changed; a test there that fails for another reason says that one.
    await editor();
    await settle();
    assert.equal(failure(), words);
    await act(() => type(document.getElementById('channel-secret')!, 'abcd1234'.repeat(4)));
    assert.equal(failure(), words);
    answer = () => ({ ok: false, title: 'PagerDuty did not answer in time.' });
    await act(() => button(/^Send test/).click());
    await settle();
    assert.equal(failure(), 'PagerDuty did not answer in time.');
    // That was of the draft: discarding it brings back what the saved channel came to.
    await act(() => button('Discard').click());
    assert.equal(failure(), words);

    // Saving takes it away.
    await act(() => type(document.getElementById('channel-secret')!, 'abcd1234'.repeat(4)));
    await act(() => button('Save changes').click());
    await settle();
    await list();
    await settle();
    assert.equal(failure(), null);

    // So does another test, from the moment it is sent; one that goes through leaves only its toast, with what to check.
    answer = () => REJECTED;
    await act(() => button('Send test to Pager').click());
    await settle();
    assert.equal(failure(), words);
    act(() => [1, 2, 3, 4, 5].forEach((id) => toasts.dismiss(id)));
    answer = () => ({ ok: true, title: 'Test accepted.', detail: 'No alert? Check the key and region.' });
    act(() => button('Send test to Pager').click());
    assert.equal(failure(), null);
    assert.equal(button('Send test to Pager').textContent, 'Sending…');
    await settle();
    assert.equal(button('Send test to Pager').textContent, 'Send test');
    assert.deepEqual(toastTexts(), ['Pager: Test accepted. No alert? Check the key and region.']);
    assert.equal(failure(), null);
  });
});

test('several channels tested at once get one toast that sums up, and each failure stays beside its own', async () => {
  await withDOM(async (vite, root) => {
    setUp();
    const rows = [...ROWS.slice(0, 2), PAGER_ROW];
    const sent = fakeServer({
      'GET /api/notify-channels': () => ({ rows, tests: [] }),
      'POST /api/notify-channels/test': (body) => ({ result: body!.name === 'Pager' ? REJECTED : { ok: true, title: 'Test accepted.' }, view: { rows, tests: [] } }),
    });
    const { AccountChannels, ToastHost } = await page(vite);
    await act(() => root.render(h(Fragment, null, h(AccountChannels, { home: 'notifications' }), h(ToastHost))));
    await settle();
    for (const row of [...document.querySelectorAll('.channel-table tbody tr')]) await act(() => (row as unknown as HTMLElement).click());
    await act(() => button('Send test').click());
    for (let n = 0; n < 5; n++) await settle();
    assert.deepEqual(sent.filter((s) => s.method === 'POST').map((s) => s.body!.name), ['Kestrel', 'Engineering', 'Pager']);
    assert.deepEqual(toastTexts(), ['1 of 3 channel tests failed: Pager']);
    assert.equal(document.querySelectorAll('.channel-result').length, 1);
  });
});

test('a channel being tested cannot be tested again from its row, the selection bar or its page until its result is in', async () => {
  await withDOM(async (vite, root) => {
    setUp();
    const rows = [...ROWS.slice(0, 2), PAGER_ROW];
    const sent = fakeServer({
      'GET /api/notify-channels': () => ({ rows, tests: [] }),
      'POST /api/notify-channels/test': () => ({ result: { ok: true, title: 'Test accepted.' }, view: { rows, tests: [] } }),
    });
    const answered = globalThis.fetch;
    let release: () => void = () => {};
    let held = new Promise<void>((resolve) => { release = resolve; });
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const answer = await answered(url, init);
      if (init?.method === 'POST') await held;
      return answer;
    }) as typeof fetch;
    const { AccountChannels, ChannelPage, ToastHost } = await page(vite);
    const list = () => act(() => root.render(h(Fragment, null, h(AccountChannels, { home: 'notifications' }), h(ToastHost))));
    const editor = () => act(() => root.render(h(Fragment, null, h(ChannelPage, { name: 'Pager', home: 'notifications' }), h(ToastHost))));
    await list();
    await settle();
    const posts = () => sent.filter((s) => s.method === 'POST').length;
    await act(() => ([...document.querySelectorAll('.channel-table tbody tr')].at(-1) as unknown as HTMLElement).click());
    const pressed = button('Send test');
    // Two presses before the window has drawn the first, then one after.
    act(() => { pressed.click(); pressed.click(); });
    await settle();
    assert.equal(posts(), 1);
    assert.ok(button('Send test').disabled, 'the selection bar waits');
    assert.ok(button('Send test to Pager').disabled, 'so does the row');
    assert.ok(!button('Send test to Engineering').disabled, 'another channel can still be tested');
    // Going to the channel's page does not lose sight of it.
    await editor();
    await settle();
    assert.ok(button('Sending…').disabled, 'nor from its page');
    release();
    for (let n = 0; n < 3; n++) await settle();
    held = new Promise<void>((resolve) => { release = resolve; });
    await act(() => button('Send test').click());
    await settle();
    assert.equal(posts(), 2);
    // Nor does leaving the page while its own test is out.
    await list();
    await settle();
    assert.ok(button('Send test to Pager').disabled);
    assert.ok(button('Send test').disabled);
    release();
    for (let n = 0; n < 3; n++) await settle();
    assert.ok(!button('Send test to Pager').disabled);
    assert.ok(!button('Send test').disabled);
  });
});

test('a test that fails after its channel’s page was opened, or left, shows what to do there', async () => {
  await withDOM(async (vite, root) => {
    setUp();
    const rows = [...ROWS, PAGER_ROW];
    const OPEN = { ok: false, title: 'The test alert is still open.', detail: 'Resolve it in PagerDuty.' };
    fakeServer({
      'GET /api/notify-channels': () => ({ rows, tests: [] }),
      'POST /api/notify-channels/test': () => ({ result: OPEN, view: { rows, tests: [] } }),
    });
    const answered = globalThis.fetch;
    let release: () => void = () => {};
    let held = Promise.resolve();
    const hold = () => { held = new Promise<void>((resolve) => { release = resolve; }); };
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const answer = await answered(url, init);
      if (init?.method === 'POST') await held;
      return answer;
    }) as typeof fetch;
    const { AccountChannels, ChannelPage } = await page(vite);
    const list = () => act(() => root.render(h(AccountChannels, { home: 'notifications' })));
    const editor = () => act(() => root.render(h(ChannelPage, { name: 'Pager', home: 'notifications' })));
    const failure = () => document.querySelector('.test-result')?.textContent ?? null;
    const words = `${OPEN.title}${OPEN.detail}`;
    await list();
    await settle();
    // Sent from the list, answered on the page.
    hold();
    await act(() => button('Send test to Pager').click());
    await editor();
    await settle();
    assert.equal(failure(), null);
    release();
    for (let n = 0; n < 3; n++) await settle();
    assert.equal(failure(), words);
    // Sent from the page, answered in the list.
    hold();
    await act(() => button('Send test').click());
    assert.equal(failure(), null, 'taken away from the moment it is tested again');
    await list();
    await settle();
    assert.equal(failure(), null);
    release();
    for (let n = 0; n < 3; n++) await settle();
    assert.equal(failure(), words);
  });
});

test('the toast of a test names the channel and keeps what to check in reach of a long name', async () => {
  await withDOM(async (vite) => {
    setUp();
    const { testToast } = await vite.ssrLoadModule('/src/notify-channels/channelTests.ts');
    const ok = { ok: true, title: 'Test accepted.' };
    const told = (name: string, kind: string, result: unknown = ok) => ({ name, kind, result });
    assert.equal(testToast([told('N'.repeat(60), 'pagerduty', { ...ok, detail: 'No alert? Check the key and region.' })]), `${'N'.repeat(27)}…: Test accepted. No alert? Check the key and region.`);
    assert.equal(testToast([told('A', 'slack'), told('B', 'webhook'), told('Kestrel', 'kestrel')]), '3 channels accepted the test.');
    assert.equal(testToast([told('A', 'slack'), told('B', 'pagerduty')]), '2 channels accepted the test. No alert? Check the key and region.');
    assert.equal(testToast([told('A', 'slack', null)]), null, 'the window already says why it was refused');
    assert.equal(testToast([told('A', 'slack', null), told('B', 'slack')]), '1 of 2 channel tests failed: A');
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
    const failure = document.querySelector('.channel-editor .test-result')!;
    assert.equal(failure.querySelector('strong')?.textContent, 'The mail server rejected the sign-in.');
    assert.match(failure.textContent!, /Your provider may require an app password\./);

    // The reason stays while a field is changed, and goes when the channel is saved; Save sends the password once, with the channel.
    await act(() => type(field('to'), 'team@example.org'));
    assert.ok(document.querySelector('.channel-editor .test-result'));
    await act(() => button('Save changes').click());
    await settle();
    const saved = sent.find((s) => s.method === 'PUT')!;
    assert.equal(saved.path, '/api/notify-channels/Release notes');
    assert.equal(saved.body!.value, 'app-password');
  });
});

test('a PagerDuty channel asks for a region and an integration key, and says a test may notify whoever is on call', async () => {
  await withDOM(async (vite, root) => {
    setUp();
    const rows = [...ROWS, { name: 'Pager', builtIn: false, kind: 'pagerduty', channel: { name: 'Pager', kind: 'pagerduty', region: 'eu', secret: 'notify-channel-pager' }, status: { ready: true }, workflows: [] }];
    const sent = fakeServer({
      'GET /api/notify-channels': () => ({ rows, tests: [] }),
      'PUT /api/notify-channels/On call': () => ({ rows, tests: [] }),
    });
    const { ChannelPage, AccountChannels } = await vite.ssrLoadModule('/src/components/AccountChannels.tsx');
    const { SaveBar } = await vite.ssrLoadModule('/src/components/SaveBar.tsx');
    await act(() => root.render(h(AccountChannels, { home: 'notifications' })));
    await settle();
    assert.match(document.querySelector('.channels')!.textContent!, /may briefly notify whoever is on call/);
    await act(() => root.render(h(ChannelPage, { name: 'Pager', home: 'notifications' })));
    await settle();
    const region = document.getElementById('channel-region') as unknown as Record<string, { value?: string }>;
    assert.equal(region[Object.keys(region).find((k) => k.startsWith('__reactProps'))!]!.value, 'eu', 'the saved region is what the page shows');

    await act(() => root.render(h(Fragment, null, h(ChannelPage, { name: 'new', home: 'notifications' }), h(SaveBar))));
    await settle();
    const field = (id: string) => document.getElementById(`channel-${id}`)!;
    const pick = (id: string, value: string) => act(() => (field(id) as unknown as Record<string, { onChange(e: unknown): void }>)[Object.keys(field(id)).find((k) => k.startsWith('__reactProps'))!]!.onChange({ target: { value } }));
    await act(() => type(field('name'), 'On call'));
    await pick('kind', 'pagerduty');
    assert.match(document.querySelector('.channel-test')!.textContent!, /lowest severity and resolves it straight away.*whoever is on call/);
    assert.equal(document.querySelector('.save-bar-status')?.textContent, 'Enter the PagerDuty integration key: 32 letters and digits.');
    await act(() => type(field('secret'), 'https://hooks.example.org/a'));
    assert.ok(button('Save changes').disabled, 'an address is not an integration key');
    await act(() => type(field('secret'), 'abcd1234'.repeat(4)));
    await pick('region', 'eu');
    await act(() => button('Save changes').click());
    await settle();
    assert.deepEqual(sent.find((s) => s.method === 'PUT')!.body, { channel: { name: 'On call', kind: 'pagerduty', region: 'eu' }, value: 'abcd1234'.repeat(4) });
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
