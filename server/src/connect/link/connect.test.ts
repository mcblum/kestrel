import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { OidcProvider } from './identity.ts';
import { memorySettings } from '../../suggestions/prefs.ts';
import { connectRoute } from './api.ts';
import { FakeIdentity, FakeService, fakeListener, tokensFor } from './connect-fakes.ts';
import { CONNECT_PREFS_KEY, KestrelConnect } from './connect.ts';
import { HeldApi } from './held-api.ts';
import { HeldFeed } from './held-feed.ts';
import { BACKOFF_MAX_MS, HEARTBEAT_MS, REMOVED_REASON, RENEW_AHEAD_MS, RENEW_ANSWER_MS } from './relay-link.ts';
import { HttpConnectService, ServiceBusy, ServiceRefusal, type ConnectService } from './service.ts';
import { memoryVault, type VaultData } from './vault.ts';

const flush = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
};

/** These tests let an hour pass in a moment: measuring this computer's real load all that time would take seconds. */
const NO_LOAD = { sample: async () => null };

function setup(opts: { vault?: VaultData; enabled?: boolean; unavailable?: string; setupRequired?: boolean; service?: FakeService; projectIds?(): Promise<readonly string[]> } = {}) {
  const identity = new FakeIdentity();
  const service = (opts.service ?? new FakeService()) as FakeService & { readAttention?: (token: string) => Promise<boolean | null> };
  const vault = memoryVault(opts.vault);
  const settings = memorySettings();
  const listener = fakeListener();
  if (opts.enabled) void settings.putSetting(CONNECT_PREFS_KEY, JSON.stringify({ enabled: true }));
  const connect = new KestrelConnect({ vault, identity, service, settings, setupRequired: opts.setupRequired, computerName: 'Desk', projectIds: opts.projectIds, listen: listener.listen, unavailable: opts.unavailable ?? null, random: () => 1, loadSampler: NO_LOAD });
  const views: string[] = [];
  connect.onChange((v) => views.push(`${v.account.state}/${v.link.state}`));
  return { identity, service, vault, settings, listener, connect, views };
}

const signedIn = (now = Date.now()): VaultData => ({ tokens: tokensFor(0, now), device: null });

beforeEach(() => vi.useFakeTimers({ now: new Date('2026-11-22T12:00:00Z') }));
afterEach(() => vi.useRealTimers());

describe('sign-in state', () => {
  test('starts signed out and off, and dials nothing', async () => {
    const { connect, service } = setup();
    await connect.start();
    expect(connect.view()).toMatchObject({ enabled: false, account: { state: 'signed-out', reason: null }, link: { state: 'off' }, storage: 'keystore', computerName: 'Desk' });
    await connect.setEnabled(true);
    expect(service.sockets).toHaveLength(0); // on, but nobody signed in
  });

  test('switched off, a signed-in computer with a device opens no socket and reads no account state', async () => {
    const vault = { ...signedIn(), device: { subject: 'sub-1', id: 'device-9', name: 'Desk', ...{ signing: { publicKey: 'x', privateKey: 'y' }, agreement: { publicKey: 'x', privateKey: 'y' } } } } as VaultData;
    const { connect, service } = setup({ vault });
    await connect.start();
    await vi.advanceTimersByTimeAsync(10 * BACKOFF_MAX_MS);
    expect(service.sockets).toHaveLength(0);
    expect(service.seen).toEqual([]); // no HTTP call: no keys, devices, requests to join or held records
    expect(service.held.calls).toEqual([]);
    expect(connect.view()).toMatchObject({ devices: [], joining: null, requests: [], keys: { state: 'unknown' } });
    expect(() => connect.join.open('join-1')).toThrow();
  });

  test('signed in but switched off dials nothing', async () => {
    const { connect, service } = setup({ vault: signedIn() });
    await connect.start();
    expect(connect.view().account).toEqual({ state: 'signed-in', email: 'person@example.com' });
    expect(service.sockets).toHaveLength(0);
  });

  test('the page that opens Kestrel is refused signed out, and asked of the service for every link', async () => {
    const PAGE = 'https://share.example.test/a/_/open';
    const out = setup();
    await out.connect.start();
    out.service.openPage = PAGE;
    await expect(out.connect.openPage()).rejects.toThrow(/Sign in to Kestrel Connect/);

    // The real service client, which keeps what it was told first: found, then unreachable, back, and withdrawn.
    const answer = (openPage?: string) => new Response(JSON.stringify({ relay: { path: '/api/v1/relay' }, oidc: { issuer: 'https://id.example.test' }, ...(openPage ? { openPage } : {}) }));
    let now: () => Response = () => answer(PAGE);
    const http = new HttpConnectService('https://connect.example.test', async () => now());
    const { connect, service } = setup({ vault: signedIn() });
    service.config = (again) => http.config(again);
    await connect.start();
    expect(await connect.openPage()).toBe(PAGE);
    now = () => { throw new TypeError('fetch failed'); };
    await expect(connect.openPage()).rejects.toThrow(/cannot be reached now/);
    now = () => answer(PAGE);
    expect(await connect.openPage()).toBe(PAGE);
    now = () => answer();
    expect(await connect.openPage()).toBeNull();
  });

  test('a sign-in goes through the browser and comes back signed in', async () => {
    const { connect, listener, vault } = setup();
    await connect.start();
    const { url } = await connect.signIn();
    expect(url).toContain('redirect_uri=http%3A%2F%2F127.0.0.1%3A50000%2Fcallback');
    expect(connect.view().account).toEqual({ state: 'signing-in', url });
    expect((await connect.signIn()).url).toBe(url); // asking again joins the one under way
    listener.complete({ code: 'good-code' });
    await flush();
    expect(connect.view().account).toEqual({ state: 'signed-in', email: 'person@example.com' });
    expect(vault.current().tokens?.accessToken).toBe('access-1');
  });


  test('a refused sign-in ends signed out with the reason', async () => {
    const { connect, listener, vault } = setup();
    await connect.start();
    await connect.signIn();
    listener.complete({ code: 'stolen' });
    await flush();
    expect(connect.view().account).toEqual({ state: 'signed-out', reason: 'Sign-in was refused: Code not valid.' });
    expect(vault.current().tokens).toBeNull();
  });

  test('cancelling closes the loopback listener', async () => {
    const { connect, listener } = setup();
    await connect.start();
    await connect.signIn();
    connect.cancelSignIn();
    await flush();
    expect(listener.closed()).toBe(true);
    expect(connect.view().account).toEqual({ state: 'signed-out', reason: null });
  });

  test('signing in twice is refused with the reason', async () => {
    const { connect } = setup({ vault: signedIn() });
    await connect.start();
    await expect(connect.signIn()).rejects.toThrow('Already signed in as person@example.com');
  });

  test('signing out forgets the tokens, keeps the device, stops the link and revokes', async () => {
    const { connect, service, vault, identity } = setup({ vault: signedIn(), enabled: true });
    await connect.start();
    await flush();
    expect(service.sockets).toHaveLength(1);
    await connect.signOut();
    await flush();
    expect(vault.current().tokens).toBeNull();
    expect(vault.current().device?.id).toBe('device-1');
    expect(service.last().closedWith).toBe(1000);
    expect(connect.view()).toMatchObject({ account: { state: 'signed-out' }, link: { state: 'off' } });
    expect(identity.revoked).toEqual(['refresh-0']);
  });

  test('an account change forgets what the changed notices and own writes told of the old account; a reconnect does not', async () => {
    const forgot = vi.spyOn(HeldFeed.prototype, 'forgetAccount');
    try {
      const { connect } = setup({ vault: signedIn(), enabled: true });
      await connect.start();
      await flush();
      expect(forgot).not.toHaveBeenCalled();
      await connect.signOut();
      await flush();
      expect(forgot).toHaveBeenCalledTimes(1);
    } finally {
      forgot.mockRestore();
    }
  });

  test('a copy with sample data refuses, and says why', async () => {
    const { connect } = setup({ unavailable: 'Kestrel Connect is off while Kestrel runs with sample data.' });
    await connect.start();
    expect(connect.view().unavailable).toContain('sample data');
    await expect(connect.setEnabled(true)).rejects.toThrow('sample data');
    await expect(connect.signIn()).rejects.toThrow('sample data');
  });

  test('the routes answer, and refuse with a reason', async () => {
    const { connect } = setup();
    await connect.start();
    const none = async () => ({});
    expect(await connectRoute(['api', 'connect'], 'GET', none, connect)).toMatchObject({ status: 200, body: { enabled: false } });
    expect(await connectRoute(['api', 'connect'], 'PATCH', async () => ({ enabled: 'yes' }), connect)).toEqual({ status: 400, body: { error: 'enabled must be true or false.' } });
    expect(await connectRoute(['api', 'connect'], 'PATCH', async () => ({ enabled: true }), connect)).toMatchObject({ status: 200, body: { enabled: true } });
    expect(await connectRoute(['api', 'connect', 'sign-in'], 'POST', none, connect)).toMatchObject({ status: 200, body: { url: expect.stringContaining('https://') } });
    expect(await connectRoute(['api', 'connect', 'sign-in'], 'DELETE', none, connect)).toEqual({ status: 204 });
    expect(await connectRoute(['api', 'connect', 'pair'], 'POST', none, connect)).toBeNull();
  });
});

describe('the device', () => {
  test('is registered once, with keys, and reused', async () => {
    const { connect, service, vault } = setup({ vault: signedIn(), enabled: true });
    await connect.start();
    await flush();
    expect(service.registered).toEqual([{ id: 'device-1', name: 'Desk' }]);
    const device = vault.current().device;
    expect(device).toMatchObject({ subject: 'sub-1', id: 'device-1' });
    expect(device?.signing.privateKey).toContain('PRIVATE KEY');
    expect(device?.agreement.publicKey).toContain('PUBLIC KEY');
    expect(service.last()).toMatchObject({ token: 'access-0', deviceId: 'device-1' });
    expect(await connect.deviceId()).toBe('device-1');
    expect(service.registered).toHaveLength(1);
  });

  test('a different account registers this computer again', async () => {
    const other = { subject: 'sub-2', id: 'theirs', name: 'Desk', signing: { publicKey: '', privateKey: '' }, agreement: { publicKey: '', privateKey: '' } };
    const { connect, service } = setup({ vault: { ...signedIn(), device: other }, enabled: true });
    await connect.start();
    await flush();
    expect(service.last().deviceId).toBe('device-1');
  });

  test('a full account is said, and not tried again on its own', async () => {
    const { connect, service } = setup({ vault: signedIn(), enabled: true });
    service.registerFails = new ServiceRefusal(409, 'devices-limit', 'This account has 10 devices already. Remove one first.');
    await connect.start();
    await flush();
    expect(connect.view().link).toEqual({ state: 'offline', reason: 'This account has 10 devices already. Remove one first.', retryAt: null });
  });
});

describe('token renewal', () => {
  test('an access token about to expire is renewed before the link dials', async () => {
    const now = Date.now();
    const { connect, service, identity, vault } = setup({ vault: { tokens: { ...tokensFor(0, now), accessExpiresAt: now + 30_000 }, device: null }, enabled: true });
    await connect.start();
    await flush();
    expect(identity.refreshes).toBe(1);
    expect(service.last().token).toBe('access-1');
    expect(vault.current().tokens?.refreshToken).toBe('refresh-1');
  });

  test('renewals at the same moment share one refresh', async () => {
    const now = Date.now();
    const { connect, identity } = setup({ vault: { tokens: { ...tokensFor(0, now), accessExpiresAt: now }, device: null } });
    await connect.start();
    const [a, b] = await Promise.all([connect.accessToken(), connect.accessToken()]);
    expect(a).toBe('access-1');
    expect(b).toBe('access-1');
    expect(identity.refreshes).toBe(1);
  });

  test('a refresh the provider refuses signs out with the reason', async () => {
    const now = Date.now();
    const { connect, identity, vault, service } = setup({ vault: { tokens: { ...tokensFor(0, now), accessExpiresAt: now }, device: null }, enabled: true });
    identity.failRefresh = 'ended';
    await connect.start();
    await flush();
    expect(service.sockets).toHaveLength(0);
    expect(vault.current().tokens).toBeNull();
    expect(connect.view()).toMatchObject({ account: { state: 'signed-out', reason: expect.stringContaining('Token is not active') }, link: { state: 'off' } });
  });

  test('a refresh that cannot reach the provider stays signed in and tries again', async () => {
    const now = Date.now();
    const { connect, identity, service } = setup({ vault: { tokens: { ...tokensFor(0, now), accessExpiresAt: now }, device: null }, enabled: true });
    identity.failRefresh = 'network';
    await connect.start();
    await flush();
    expect(connect.view()).toMatchObject({ account: { state: 'signed-in' }, link: { state: 'offline', reason: expect.stringContaining('fetch failed') } });
    identity.failRefresh = null;
    await vi.advanceTimersByTimeAsync(BACKOFF_MAX_MS);
    expect(service.sockets).toHaveLength(1);
  });
});

describe('the relay link', () => {
  async function linked() {
    const ctx = setup({ vault: signedIn(), enabled: true });
    await ctx.connect.start();
    await flush();
    return ctx;
  }

  test('is connected once the service welcomes it', async () => {
    const { connect, service } = await linked();
    expect(connect.view().link).toEqual({ state: 'connecting' });
    service.welcome(service.last(), Date.now() + 300_000);
    expect(connect.view().link).toMatchObject({ state: 'connected' });
  });

  test('renews its token a minute before the sign-in expires, and the new socket replaces the old', async () => {
    const { connect, service, identity } = await linked();
    const first = service.last();
    service.welcome(first, Date.now() + 300_000);
    await vi.advanceTimersByTimeAsync(300_000 - RENEW_AHEAD_MS - 1);
    expect(service.sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2);
    expect(identity.refreshes).toBe(1);
    const second = service.last();
    expect(second.token).toBe('access-1');
    expect(connect.view().link.state).toBe('connected'); // the old socket carries on until the new one opens
    service.welcome(second, Date.now() + 300_000);
    expect(first.closedWith).toBe(1000);
    first.events.closed(4000, 'replaced'); // the service's own close of the old one is expected
    expect(connect.view().link.state).toBe('connected');
  });

  describe('renewal on the open socket (welcome says renew)', () => {
    const welcomeRenewing = (service: FakeService, socket: ReturnType<FakeService['last']>, expiresAt: number) => {
      socket.events.open();
      socket.events.message(JSON.stringify({ service: 'welcome', deviceId: socket.deviceId, limits: {}, renew: true, signInExpiresAt: new Date(expiresAt).toISOString() }));
    };
    const renewsSent = (socket: ReturnType<FakeService['last']>) => socket.sent.map((t) => JSON.parse(t) as Record<string, unknown>).filter((m) => m.service === 'renew');

    test('sends a fresh token on the open socket, and the answer schedules the next renewal on it', async () => {
      const { connect, service, identity } = await linked();
      const socket = service.last();
      welcomeRenewing(service, socket, Date.now() + 300_000);
      await vi.advanceTimersByTimeAsync(300_000 - RENEW_AHEAD_MS);
      await flush();
      expect(identity.refreshes).toBe(1);
      expect(renewsSent(socket)).toEqual([{ service: 'renew', token: 'access-1' }]);
      expect(service.sockets).toHaveLength(1); // no second socket
      socket.events.message(JSON.stringify({ service: 'renewed', signInExpiresAt: new Date(Date.now() + 300_000).toISOString() }));
      await vi.advanceTimersByTimeAsync(RENEW_ANSWER_MS + 1_000);
      expect(service.sockets).toHaveLength(1); // the answer stopped the fallback
      await vi.advanceTimersByTimeAsync(300_000 - RENEW_AHEAD_MS - (RENEW_ANSWER_MS + 1_000));
      await flush();
      expect(renewsSent(socket)).toHaveLength(2);
      expect(service.sockets).toHaveLength(1);
      expect(socket.closedWith).toBeNull();
      expect(connect.view().link.state).toBe('connected');
    });

    test.each(['sign-in', 'renew-wrong-account', 'sign-in-unavailable', 'bad-renew', 'renew-busy', 'a-code-not-known-yet'])('a refusal (%s) falls back to a new socket that replaces the old', async (code) => {
      const { connect, service } = await linked();
      const first = service.last();
      welcomeRenewing(service, first, Date.now() + 300_000);
      await vi.advanceTimersByTimeAsync(300_000 - RENEW_AHEAD_MS);
      await flush();
      expect(renewsSent(first)).toHaveLength(1);
      first.events.message(JSON.stringify({ service: 'refused', id: null, code, reason: 'no' }));
      await flush();
      expect(service.sockets).toHaveLength(2);
      const second = service.last();
      service.welcome(second, Date.now() + 300_000);
      expect(first.closedWith).toBe(1000);
      expect(connect.view().link.state).toBe('connected');
    });

    test('no answer within ten seconds falls back to a new socket', async () => {
      const { service } = await linked();
      const first = service.last();
      welcomeRenewing(service, first, Date.now() + 300_000);
      await vi.advanceTimersByTimeAsync(300_000 - RENEW_AHEAD_MS);
      await flush();
      expect(renewsSent(first)).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(RENEW_ANSWER_MS - 1);
      expect(service.sockets).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await flush();
      expect(service.sockets).toHaveLength(2);
      // A late answer on the old socket changes nothing.
      first.events.message(JSON.stringify({ service: 'renewed', signInExpiresAt: new Date(Date.now() + 300_000).toISOString() }));
      service.welcome(service.last(), Date.now() + 300_000);
      expect(first.closedWith).toBe(1000);
    });

    test('a refusal for a frame (with an id) is not taken for a refused renewal', async () => {
      const { service } = await linked();
      const first = service.last();
      welcomeRenewing(service, first, Date.now() + 300_000);
      await vi.advanceTimersByTimeAsync(300_000 - RENEW_AHEAD_MS);
      await flush();
      first.events.message(JSON.stringify({ service: 'refused', id: 'frame-1', code: 'sign-in', reason: 'no' }));
      await flush();
      expect(service.sockets).toHaveLength(1);
    });

    test('a welcome without renew keeps renewing by a new socket', async () => {
      const { service } = await linked();
      const first = service.last();
      service.welcome(first, Date.now() + 300_000);
      await vi.advanceTimersByTimeAsync(300_000 - RENEW_AHEAD_MS);
      await flush();
      expect(renewsSent(first)).toEqual([]);
      expect(service.sockets).toHaveLength(2);
    });
  });

  test('dials with a token that outlives the renewal margin, so a new socket is not renewed at once', async () => {
    // 2026-11-23: after an edge restart the desk dialled with 76 s left on its token and renewed 16 s later.
    const now = Date.now();
    const { connect, service, identity } = setup({ vault: { tokens: { ...tokensFor(0, now), accessExpiresAt: now + RENEW_AHEAD_MS + 16_000 }, device: null }, enabled: true });
    await connect.start();
    await flush();
    expect(identity.refreshes).toBe(1);
    expect(service.last().token).toBe('access-1');
    service.welcome(service.last(), Date.now() + 300_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(service.sockets).toHaveLength(1);
    expect(connect.view().link.state).toBe('connected');
  });

  test('the service replacing the old socket before the renewal opens keeps the link up, with no wait', async () => {
    const { connect, service } = await linked();
    const first = service.last();
    service.welcome(first, Date.now() + 300_000);
    await vi.advanceTimersByTimeAsync(300_000 - RENEW_AHEAD_MS);
    await flush();
    const second = service.last();
    expect(second).not.toBe(first);
    const states: string[] = [];
    connect.onChange((v) => states.push(v.link.state));
    first.events.closed(4000, 'replaced'); // the service took the new one first
    expect(connect.view().link.state).toBe('connected');
    service.welcome(second, Date.now() + 300_000);
    expect(connect.view().link.state).toBe('connected');
    expect(states).not.toContain('offline');
    await vi.advanceTimersByTimeAsync(BACKOFF_MAX_MS);
    expect(service.sockets).toHaveLength(2);
  });

  test('a renewal that fails after the old socket was replaced reconnects at once, not in five minutes', async () => {
    const { connect, service } = await linked();
    const first = service.last();
    service.welcome(first, Date.now() + 300_000);
    await vi.advanceTimersByTimeAsync(300_000 - RENEW_AHEAD_MS);
    await flush();
    const second = service.last();
    first.events.closed(4000, 'replaced');
    second.events.closed(1006, '');
    expect(connect.view().link).toMatchObject({ state: 'offline', retryAt: Date.now() + 1000 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(service.sockets).toHaveLength(3);
  });

  test('a 4401 close renews the token and connects again', async () => {
    const { connect, service, identity } = await linked();
    service.welcome(service.last(), Date.now() + 300_000);
    service.last().events.closed(4401, 'sign-in expired');
    expect(connect.view().link).toMatchObject({ state: 'offline' });
    await vi.advanceTimersByTimeAsync(1);
    expect(identity.refreshes).toBe(1);
    expect(service.sockets).toHaveLength(2);
    expect(service.last().token).toBe('access-1');
  });

  test('a dropped connection backs off, says why, and reconnects', async () => {
    const { connect, service } = await linked();
    service.welcome(service.last(), Date.now() + 300_000);
    service.last().events.error(new Error('read ECONNRESET'));
    service.last().events.closed(1006, '');
    expect(connect.view().link).toEqual({ state: 'offline', reason: 'read ECONNRESET', retryAt: Date.now() + 1000 });
    await vi.advanceTimersByTimeAsync(999);
    expect(service.sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(service.sockets).toHaveLength(2);
    service.last().events.closed(1006, '');
    expect(connect.view().link).toMatchObject({ retryAt: Date.now() + 2000 }); // backing off
    await vi.advanceTimersByTimeAsync(2000);
    service.welcome(service.last(), Date.now() + 300_000);
    expect(connect.view().link.state).toBe('connected');
  });

  test('backoff stops growing at its ceiling', async () => {
    const { connect, service } = await linked();
    for (let i = 0; i < 12; i++) {
      service.last().events.closed(1006, 'gone');
      await vi.advanceTimersByTimeAsync(BACKOFF_MAX_MS);
    }
    const link = connect.view().link;
    service.last().events.closed(1006, 'gone');
    expect(connect.view().link).toMatchObject({ retryAt: Date.now() + BACKOFF_MAX_MS });
    expect(link).toBeTruthy();
  });

  test('heartbeats, and a missed pong reconnects', async () => {
    const { connect, service } = await linked();
    const socket = service.last();
    service.welcome(socket, Date.now() + 3_600_000);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect(socket.pings).toBe(1);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect(socket.pings).toBe(2);
    expect(connect.view().link.state).toBe('connected');
    socket.answersPings = false;
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS); // ping 3 goes unanswered
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect(connect.view().link).toMatchObject({ state: 'offline', reason: 'the connection stopped answering' });
    await vi.advanceTimersByTimeAsync(BACKOFF_MAX_MS);
    expect(service.sockets).toHaveLength(2);
  });

  test('removed from the account (4001): forgets the device and waits for the user', async () => {
    const { connect, service, vault } = await linked();
    service.welcome(service.last(), Date.now() + 300_000);
    service.last().events.closed(4001, 'removed');
    await flush();
    expect(connect.view().link).toEqual({ state: 'offline', reason: REMOVED_REASON, retryAt: null });
    expect(vault.current().device).toBeNull();
    await vi.advanceTimersByTimeAsync(10 * BACKOFF_MAX_MS);
    expect(service.sockets).toHaveLength(1);
    await connect.setEnabled(false);
    await connect.setEnabled(true);
    await flush();
    expect(service.registered).toHaveLength(2); // on again: added back as a new device
  });

  test('an upgrade refused as unknown-device is the same as removed', async () => {
    const { connect, service } = await linked();
    service.last().events.refused(new ServiceRefusal(403, 'unknown-device', 'No such device.'));
    expect(connect.view().link).toMatchObject({ state: 'offline', reason: REMOVED_REASON, retryAt: null });
  });

  test('an upgrade refused for too many connects waits, with the service’s words', async () => {
    const { connect, service } = await linked();
    service.last().events.refused(new ServiceRefusal(429, 'too-many-connects', 'Too many connections in the last minute. Try again in 40 seconds.'));
    expect(connect.view().link).toMatchObject({ state: 'offline', reason: 'Too many connections in the last minute. Try again in 40 seconds.' });
  });

  test('switching off closes the socket and stops trying', async () => {
    const { connect, service } = await linked();
    service.last().events.closed(1006, 'gone');
    await connect.setEnabled(false);
    expect(connect.view().link).toEqual({ state: 'off' });
    await vi.advanceTimersByTimeAsync(10 * BACKOFF_MAX_MS);
    expect(service.sockets).toHaveLength(1);
  });
});

describe('every call to the service renews the sign-in once when it is refused (401)', () => {
  test('registering this computer and an API call each retry once with a renewed token', async () => {
    const { connect, service, identity } = setup({ vault: signedIn(), enabled: true });
    service.rejected.add('access-0');
    await connect.start();
    const id = await connect.deviceId();
    expect(service.seen.filter((c) => c.startsWith('POST /devices'))).toEqual(['POST /devices access-0', 'POST /devices access-1']);
    expect(identity.refreshes).toBe(1);

    service.rejected.add('access-1');
    service.held.addDevice('phone-x', 'Phone', 'phone');
    await expect(new HeldApi((m, p, b) => (connect as unknown as { call(): (m: string, p: string, b?: unknown) => Promise<unknown> }).call()(m, p, b)).devices()).resolves.toHaveLength(2);
    expect(service.seen.filter((c) => c.startsWith('GET /devices'))).toEqual(['GET /devices access-1', 'GET /devices access-2']);
    expect(id).toBe('device-1');
  });

  test('a refusal that is not 401 is not retried, and a second 401 is said', async () => {
    const { connect, service } = setup({ vault: signedIn(), enabled: true });
    await connect.start();
    await connect.deviceId();
    service.rejected.add('access-0').add('access-1');
    const call = (connect as unknown as { call(): (m: string, p: string) => Promise<unknown> }).call();
    await expect(call('GET', '/devices')).rejects.toThrow(/expired/);
    expect(service.seen.filter((c) => c.startsWith('GET /devices'))).toHaveLength(2);
  });

  test('a busy answer (429) is waited out, honouring Retry-After, and the call goes through without an error', async () => {
    const { connect, service } = setup({ vault: signedIn(), enabled: true });
    await connect.start();
    await connect.deviceId();
    const real = service.call.bind(service);
    let busy = 1;
    vi.spyOn(service, 'call').mockImplementation(async (...args) => {
      if (args[3] === '/devices' && busy-- > 0) throw new ServiceBusy(4_000);
      return real(...args);
    });
    const call = (connect as unknown as { call(): (m: string, p: string) => Promise<unknown> }).call();
    const done = call('GET', '/devices');
    await vi.advanceTimersByTimeAsync(3_999);
    expect(service.seen.filter((c) => c.startsWith('GET /devices'))).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await expect(done).resolves.toMatchObject({ devices: expect.any(Array) });
  });
});


test('publishes only current-account join requests and revokes on sign-out', async () => {
  const { connect, service, vault } = setup({ vault: signedIn(), enabled: true });
  service.readAttention = async () => false;
  const call = service.call.bind(service);
  const writes: unknown[][] = [];
  vi.spyOn(service, 'call').mockImplementation(async (token, device, method, path, body) => {
    if (!path.startsWith('/attention')) return call(token, device, method, path, body);
    writes.push([token, device, method, path, body]);
    return method === 'POST' ? { token: 'receive-only' } : null;
  });
  await connect.start();
  await flush();
  service.welcome(service.last(), Date.now() + 300_000);
  await flush();
  expect(connect.keys.ready()).not.toBeNull();
  const device = connect.device()!.id;
  expect(vault.current().attentionToken).toBe('receive-only');

  connect.join.noticed({
    id: 'join-other',
    device: { id: 'other-device', name: 'Other desktop', kind: 'desktop' },
    commitment: 'commitment',
    createdAt: Date.now(),
    expiresAt: Date.now() + 25_000,
  });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(writes.at(-1)).toEqual(['access-0', device, 'PUT', '/attention', { needsAttention: true }]);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(writes.at(-1)).toEqual(['access-0', device, 'PUT', '/attention', { needsAttention: false }]);
  const publications = () => writes.filter((write) => write[2] === 'PUT').map((write) => write[4]);
  expect(publications()).toEqual([{ needsAttention: true }, { needsAttention: false }]);
  connect.join.noticed({
    id: 'join-lease',
    device: { id: 'lease-device', name: 'Other desktop', kind: 'desktop' },
    commitment: 'commitment',
    createdAt: Date.now(),
    expiresAt: Date.now() + 80_000,
  });
  await flush();
  await vi.advanceTimersByTimeAsync(29_999);
  expect(publications()).toHaveLength(3);
  await vi.advanceTimersByTimeAsync(1);
  expect(publications()).toEqual([{ needsAttention: true }, { needsAttention: false }, { needsAttention: true }, { needsAttention: true }]);
  await connect.signOut();
  expect(publications().at(-1)).toEqual({ needsAttention: false });
  expect(writes.at(-1)).toEqual(['access-0', device, 'DELETE', '/attention/subscription', undefined]);
  expect(vault.current().attentionToken).toBeUndefined();
  await connect.close();
});

test.each([
  [undefined, true],
  ['["","sub-1"]', true],
  ['["https://other.example","sub-1"]', false],
  ['["","other-subject"]', false],
])('reuses a signed-out device only for matching legacy ownership (%s)', async (deviceAccount, reuse) => {
  const pair = { publicKey: 'public', privateKey: 'private' };
  const device = { subject: 'sub-1', id: 'legacy', name: 'Desk', signing: pair, agreement: pair };
  const { connect, listener, vault } = setup({ vault: { tokens: null, device, deviceAccount, keysPut: device.id } });
  await connect.start();
  await connect.signIn();
  listener.complete({ code: 'good-code' });
  await flush();
  if (reuse) {
    expect(vault.current().device).toEqual(device);
    expect(vault.current().keysPut).toBe(device.id);
  } else {
    expect(vault.current().tokens).toBeNull();
    expect(vault.current().deviceAccount).toBe(deviceAccount);
    expect(connect.view().accountError).toMatch(/belongs to another account/);
  }
  if (reuse) expect(vault.current().deviceAccount).toBe('["","sub-1"]');
  await connect.close();
});


test('a sign-out gives up a call that has not answered, so it never waits out the call\u2019s time limit', async () => {
  const { connect, service, vault } = setup({ vault: signedIn() });
  const given: AbortSignal[] = [];
  // As the real service does: the call ends only when it is given up (or, there, two minutes later).
  const hangs: ConnectService['call'] = (_token, _device, _method, _path, _body, signal) => new Promise((_resolve, reject) => {
    given.push(signal!);
    signal!.addEventListener('abort', () => reject(signal!.reason));
  });
  service.call = hangs;
  await connect.start();
  const call = (connect as unknown as { call(): (method: string, path: string) => Promise<unknown> }).call();
  const writing = expect(call('PUT', '/held/record')).rejects.toThrow(/account changed/);
  await flush();
  expect(given).toHaveLength(1);
  expect(given[0]!.aborted).toBe(false);
  await connect.signOut();
  await writing;
  expect(given[0]!.aborted).toBe(true);
  expect(connect.view().account).toMatchObject({ state: 'signed-out' });
  expect(vault.current().tokens).toBeNull();
  await connect.close();
});

test('discovery mismatch prevents refresh without expiring the account', async () => {
  const tokens = { ...tokensFor(2, Date.now() - 1_000_000, 'other'), issuer: 'https://id.example.test' };
  const vault = memoryVault({ tokens, device: null });
  const fetcher = vi.fn(async (_url: RequestInfo | URL) => Response.json({
    issuer: 'https://untrusted.example.test',
    authorization_endpoint: 'https://untrusted.example.test/auth',
    token_endpoint: 'https://untrusted.example.test/token',
  }));
  const identity = new OidcProvider(async () => tokens.issuer, 'kestrel-desktop', fetcher);
  const connect = new KestrelConnect({ vault, identity, service: new FakeService(), settings: memorySettings(), computerName: 'Desk' });
  await connect.start();
  await expect(connect.accessToken(true)).rejects.toThrow(/issuer/);
  expect(vault.current().tokens).toEqual(tokens);
  expect(connect.view().accounts?.[0]?.active).toBe(true);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['https://id.example.test/.well-known/openid-configuration']);
  await connect.close();
});



test('an account under setup registers and takes keys but cannot transfer any account records', async () => {
  const service = new FakeService();
  const { connect, vault } = setup({ vault: signedIn(), enabled: true, setupRequired: true, service });
  await connect.start();
  await flush();
  service.welcome(service.last(), Date.now() + 300_000);
  await flush();
  expect(connect.view().setupFinished).toBe(false);
  expect(connect.mayAdoptProjects()).toBe(false);
  expect(service.seen.map((call) => call.replace(/ access-\d+$/, ''))).toEqual(expect.arrayContaining(['POST /devices', 'GET /keys', 'POST /keys']));
  const allowed = /^(POST \/devices|GET \/keys|POST \/keys) access-0$/;
  expect(service.seen.filter((call) => !allowed.test(call))).toEqual([]);
  expect(connect.inAccount()).toBe(true);
  const request = (connect as unknown as { call(): (method: string, path: string) => Promise<unknown> }).call();
  for (const path of ['/held/changes', '/held/records', '/held/records/read', '/held/messages/inbox', '/push/devices', '/attention']) {
    await expect(request('GET', path)).rejects.toThrow(/Finish setting up/);
    await expect(request('PUT', path)).rejects.toThrow(/Finish setting up/);
  }
  expect(service.seen.filter((call) => !allowed.test(call))).toEqual([]);
  await connect.finishSetup({ adoptProjects: false });
  expect(vault.current().setupFinished).toBe(true);
  expect(connect.mayAdoptProjects()).toBe(false);
  await expect(request('GET', '/devices')).resolves.toBeDefined();
  await connect.close();
});
