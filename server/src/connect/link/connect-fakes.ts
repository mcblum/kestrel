import { sealHookFrame, secretHash } from '../hook-frames.ts';
import type { JobVerdict } from '@kestrel/factories';
// Stand-ins for the identity provider and the Connect service, so tests never reach the network.
import type { CallbackResult, LoopbackCallback } from './loopback.ts';
import { DEVICE_CODE_EXPIRED, DEVICE_SIGN_IN_DENIED, DeviceGrantEnded, SignInEnded, type AuthorizationRequest, type DeviceAuthorization, type DevicePoll, type IdentityProvider } from './identity.ts';
import { isComputerKind, type DeviceKind } from '@kestrel/agent-contract/connect';
import { ServiceRefusal, type ConnectService, type RegisteredDevice, type RelayEvents, type RelaySocket, type ServiceConfig, type ServiceMethod } from './service.ts';
import type { StoredTokens } from './vault.ts';
import type { PublicIdentity } from '../keys.ts';

export function tokensFor(n: number, now: number, subject = 'sub-1', email = 'person@example.com'): StoredTokens {
  return { accessToken: `access-${n}`, refreshToken: `refresh-${n}`, accessExpiresAt: now + 300_000, idToken: null, subject, email };
}

export class FakeIdentity implements IdentityProvider {
  issued = 0;
  refreshes = 0;
  revoked: string[] = [];
  /** Set to make the next refresh fail: 'ended' (invalid_grant) or 'network'. */
  failRefresh: 'ended' | 'network' | null = null;
  failExchange: string | null = null;
  subject = 'sub-1';
  email = 'person@example.com';

  /** The device grant (RFC 8628): what the person did on the other device, as a test says it. */
  device: 'waiting' | 'signed-in' | 'denied' | 'expired' = 'waiting';
  /** The next polls answer slow_down. */
  slowDowns = 0;
  /** Every device poll, with the time it was made. */
  polls: number[] = [];
  /** Device authorizations started. */
  deviceStarts = 0;
  /** The wait between polls the provider asks for; tests make it short. */
  deviceIntervalMs = 5_000;

  constructor(private readonly now: () => number = Date.now) {}

  async deviceAuthorize(): Promise<DeviceAuthorization> {
    this.deviceStarts += 1;
    this.device = this.device === 'signed-in' ? 'waiting' : this.device;
    return { verificationUri: 'https://id.example.test/device', verificationUriComplete: `https://id.example.test/device?user_code=WDJB-MJHT`, userCode: 'WDJB-MJHT', intervalMs: this.deviceIntervalMs, expiresAt: this.now() + 600_000, deviceCode: `device-code-${this.deviceStarts}`, verifier: 'verifier' };
  }

  async devicePoll(request: DeviceAuthorization): Promise<DevicePoll> {
    this.polls.push(this.now());
    if (this.device === 'denied') throw new DeviceGrantEnded(DEVICE_SIGN_IN_DENIED);
    if (this.device === 'expired' || this.now() >= request.expiresAt) throw new DeviceGrantEnded(DEVICE_CODE_EXPIRED);
    if (this.slowDowns > 0) {
      this.slowDowns -= 1;
      return { state: 'slow-down' };
    }
    if (this.device !== 'signed-in') return { state: 'pending' };
    this.issued += 1;
    return { state: 'signed-in', tokens: tokensFor(this.issued, this.now(), this.subject, this.email) };
  }

  async authorize(redirectUri: string): Promise<AuthorizationRequest> {
    return { url: `https://id.example.test/auth?redirect_uri=${encodeURIComponent(redirectUri)}&state=s1`, state: 's1', verifier: 'v1', redirectUri };
  }

  async exchange(code: string): Promise<StoredTokens> {
    if (this.failExchange) throw new Error(this.failExchange);
    if (code !== 'good-code') throw new Error('Sign-in was refused: Code not valid.');
    this.issued += 1;
    return tokensFor(this.issued, this.now(), this.subject, this.email);
  }

  async refresh(tokens: StoredTokens): Promise<StoredTokens> {
    this.refreshes += 1;
    if (this.failRefresh === 'ended') throw new SignInEnded('Token is not active');
    if (this.failRefresh === 'network') throw new Error('fetch failed');
    this.issued += 1;
    return { ...tokensFor(this.issued, this.now(), tokens.subject, tokens.email) };
  }

  async revoke(tokens: StoredTokens): Promise<void> {
    this.revoked.push(tokens.refreshToken);
  }
}

/** A loopback listener the test completes by hand. */
export function fakeListener(): { listen: () => Promise<LoopbackCallback>; complete(result: CallbackResult): void; closed(): boolean } {
  let settle: (result: CallbackResult) => void = () => undefined;
  let isClosed = false;
  return {
    listen: async () => {
      const result = new Promise<CallbackResult>((resolve) => (settle = resolve));
      return {
        redirectUri: 'http://127.0.0.1:50000/callback',
        result,
        close: () => {
          isClosed = true;
          settle({ error: 'Sign-in was cancelled.' });
        },
      };
    },
    complete: (result) => settle(result),
    closed: () => isClosed,
  };
}

export interface FakeSocket extends RelaySocket {
  token: string;
  deviceId: string;
  events: RelayEvents;
  sent: string[];
  pings: number;
  closedWith: number | null;
  /** The service answers pings (a pong) unless this is turned off. */
  answersPings: boolean;
  /** The `seq` of the last `changed` notice with entries sent on this socket (the next one's `after`). */
  lastChanged?: number;
}

/** What one write or delete adds to the next `changed` notice: a held entry, or a feed to read. */
export interface FakeChange {
  held?: { list: string; id: string; seq: number; version: number | null; writer: string | null; deleted: boolean; generation?: number; body?: string };
  read?: 'held' | 'expectations' | 'hooks';
}

/** The largest sealed body that rides a notice, and the most a notice may hold (kestrel-connect.md, "Small sealed bodies ride the notice"). */
export const NOTICE_BODY_BYTES = 64 * 1024;
export const NOTICE_BYTES = 1024 * 1024;

type NoticeHeld = NonNullable<FakeChange['held']>;

/** The entries as the service sends them: bodies only when `push`, in seq order, while each fits and the notice stays in bounds. */
function noticeHeld(held: readonly NoticeHeld[], push: boolean): Record<string, unknown>[] {
  const bare = held.map(({ body: _body, generation: _generation, ...entry }) => entry);
  if (!push) return bare;
  let size = Buffer.byteLength(JSON.stringify(bare));
  return held.map((entry, i) => {
    const plain = bare[i]!;
    if (entry.deleted || entry.body === undefined || entry.generation === undefined) return plain;
    const bytes = Buffer.byteLength(entry.body);
    const extra = bytes + 40;
    if (bytes > NOTICE_BODY_BYTES || size + extra > NOTICE_BYTES) return { ...plain, generation: entry.generation };
    size += extra;
    return { ...plain, generation: entry.generation, body: entry.body };
  });
}

/** A notice carries at most this many held entries; past it, it says to read the held lists. */
const NOTICE_ENTRIES_MAX = 100;

export class FakeService implements ConnectService {
  sockets: FakeSocket[] = [];
  private nextId = 1;
  registered: RegisteredDevice[] = [];
  registerFails: Error | null = null;
  /** The account's keys, held records and waiting messages. */
  held = new FakeHeldService();
  removed: string[] = [];
  /** Access tokens the service refuses with 401, as it does an expired or revoked one. */
  rejected = new Set<string>();
  /** Every HTTP call, with the token it carried: `METHOD path token`. */
  seen: string[] = [];
  requests: { deviceId: string; method: ServiceMethod; path: string }[] = [];

  /** Set an accepted token to model one isolated account on a service shared by multiple accounts. */
  constructor(private readonly acceptedToken?: string) {}

  private checkAccess(token: string): void {
    if ((this.acceptedToken && token !== this.acceptedToken) || this.rejected.has(token)) throw new ServiceRefusal(401, 'sign-in', 'Your sign-in has expired. Sign in again.');
  }

  private check(token: string, what: string): void {
    this.seen.push(`${what} ${token}`);
    this.checkAccess(token);
  }

  /** The service's `hooksPerAccount`, when a test sets one; the held service refuses a hook past it as the service does. */
  get hooksPerAccount(): number | undefined {
    return this.held.hooksPerAccount;
  }
  set hooksPerAccount(n: number | undefined) {
    this.held.hooksPerAccount = n;
  }

  /** The page that opens Kestrel, when a test's service has one. */
  openPage: string | undefined;

  async config(_again?: boolean): Promise<ServiceConfig> {
    return { ...(this.openPage ? { openPage: this.openPage } : {}), issuer: 'https://id.example.test/realms/kestrel', relayPath: '/api/v1/relay', hooksPath: '/h', ...(this.held.versionsNeverReused ? { versionsNeverReused: true } : {}), ...(this.hooksPerAccount !== undefined ? { hooksPerAccount: this.hooksPerAccount } : {}), ...(this.held.holdsObjects ? { objects: { maxBytes: this.held.objectBytes, idsPerRequest: 100 } } : {}), ...(this.held.holdsLinks ? { links: { publicOrigin: 'https://share.example.test' } } : {}) };
  }

  origin(): string {
    return 'https://connect.example.test';
  }

  async registerDevice(accessToken: string, name: string, kind: DeviceKind = 'desktop', keys?: PublicIdentity): Promise<RegisteredDevice> {
    this.check(accessToken, 'POST /devices');
    if (this.registerFails) throw this.registerFails;
    const device = { id: `device-${this.nextId++}`, name };
    this.registered.push(device);
    this.held.addDevice(device.id, name, kind, keys ?? null);
    return device;
  }

  async call(token: string, deviceId: string, method: ServiceMethod, path: string, body?: unknown): Promise<unknown> {
    this.check(token, `${method} ${path}`);
    this.requests.push({ deviceId, method, path });
    const answer = await this.held.call(deviceId, method, path, body);
    this.tell();
    return answer;
  }

  /** A call whose request or answer is raw bytes: the object store's pieces. */
  async callBytes(token: string, deviceId: string, method: ServiceMethod, path: string, body?: Buffer): Promise<Buffer | null> {
    this.check(token, `${method} ${path}`);
    this.requests.push({ deviceId, method, path });
    return this.held.callBytes(deviceId, method, path, body);
  }

  /**
   * What the service says on the sockets after a call (join, join-ended, key-changed, changed), to the devices
   * connected. The `changed` notices of one call go as one per socket: the old notice (`seq` only), or, with
   * `held.changeNotices`, the new one with `after`, the held entries and the feeds to read.
   */
  tell(): void {
    const pending = this.held.notices.splice(0);
    for (const notice of pending.filter((n) => !n.change)) {
      for (const socket of this.sockets) {
        if (socket.closedWith !== null || !notice.to.includes(socket.deviceId)) continue;
        queueMicrotask(() => socket.events.message(JSON.stringify(notice.message)));
      }
    }
    const changes = pending.filter((n) => n.change);
    if (changes.length === 0) return;
    for (const socket of this.sockets) {
      const mine = changes.filter((n) => socket.closedWith === null && n.to.includes(socket.deviceId));
      if (mine.length === 0) continue;
      const seq = Math.max(...mine.map((n) => Number(n.message.seq)));
      let message: Record<string, unknown> = { service: 'changed', seq };
      if (this.held.changeNotices) {
        const held = mine.flatMap((n) => (n.change?.held ? [n.change.held] : []));
        const read = new Set(mine.flatMap((n) => (n.change?.read ? [n.change.read] : [])));
        if (held.length > NOTICE_ENTRIES_MAX) read.add('held');
        message = { ...message, after: socket.lastChanged ?? null, held: noticeHeld(held.slice(0, NOTICE_ENTRIES_MAX), this.held.pushBodies), read: [...read] };
        socket.lastChanged = seq;
      }
      const sent = this.held.noticeOverride?.(message, socket.deviceId) ?? message;
      queueMicrotask(() => socket.events.message(JSON.stringify(sent)));
    }
  }

  async removeDevice(token: string, deviceId: string): Promise<void> {
    this.check(token, `DELETE /devices/${deviceId}`);
    this.removed.push(deviceId);
    this.held.removeDevice(deviceId);
  }

  openRelay(token: string, deviceId: string, events: RelayEvents): RelaySocket {
    if (this.acceptedToken) this.checkAccess(token);
    const socket: FakeSocket = {
      token,
      deviceId,
      events,
      sent: [],
      pings: 0,
      closedWith: null,
      answersPings: true,
      send: (text) => void socket.sent.push(text),
      ping: () => {
        socket.pings += 1;
        if (socket.answersPings) queueMicrotask(() => events.pong());
      },
      close: (code) => {
        socket.closedWith = code ?? 1000;
      },
    };
    this.sockets.push(socket);
    return socket;
  }

  last(): FakeSocket {
    const socket = this.sockets.at(-1);
    if (!socket) throw new Error('no socket was opened');
    return socket;
  }

  /** The service accepts the socket and welcomes it. */
  welcome(socket: FakeSocket, expiresAt: number): void {
    socket.events.open();
    socket.events.message(JSON.stringify({ service: 'welcome', deviceId: socket.deviceId, limits: {}, signInExpiresAt: new Date(expiresAt).toISOString() }));
  }
}

type Row = Record<string, unknown>;

/**
 * The service's key and held-conversation API (the contract in kestrel-connect.md, "Phase 5 as
 * built"), in memory, for one account. Sealed strings are kept as given and never opened, as the
 * real service does; tests read `records` to check nothing in them is plaintext.
 */
export class FakeHeldService {
  devices = new Map<string, { id: string; name: string; kind: DeviceKind; keys: PublicIdentity | null }>();
  /** Requests to be let in (account stage 1). */
  joins = new Map<string, { id: string; device: string; commitment: string; createdAt: number; expiresAt: number }>();
  private joinCount = 0;
  /** What the service would say on the socket after the last call: `to` the device ids; `change` for a `changed` notice. */
  notices: { to: string[]; message: Record<string, unknown>; change?: FakeChange }[] = [];
  /** Sends the `changed` notice with the entries (the service after 2026-12-16); off, the old one with `seq` only. */
  changeNotices = true;
  /** Small sealed bodies ride the `changed` notice's entries (the service after 2026-12-20); off, entries carry none. */
  pushBodies = false;
  /** Changes a `changed` notice before it is sent (a test of a broken chain or a notice that says to read). */
  noticeOverride: ((message: Record<string, unknown>, deviceId: string) => Record<string, unknown>) | null = null;
  generation: number | null = null;
  keyring: { version: number; text: string } | null = null;
  copies = new Map<string, { generation: number; wrapped: string }>();
  recovery: { generation: number; wrapped: string } | null = null;
  previous: { generation: number; sealed: string }[] = [];
  rotationDue: { name: string; removedAt: string }[] | null = null;
  records = new Map<string, { id: string; generation: number; session: string | null; project: string | null; body: string; bytes: number; seq: number; version: number; writer: string | null; list: string | null }>();
  /** The account's number for the last write or delete of a record, and the listed records deleted (the change feed). */
  seq = 0;
  /** A listing of what is under an older key says where the rest begins (`next`) and can begin there; false: a service from before it. */
  listsBehind = true;
  /** Records a read answers as missing, as if still on their way (a test of an upload that lags its head). */
  withhold: ((record: { list: string | null }) => boolean) | null = null;
  tombstones = new Map<string, { list: string; seq: number }>();
  messages = new Map<string, { id: string; from: string; to: string; generation: number; body: string; bytes: number; createdAt: number }>();
  limit = 512 * 1024 * 1024;
  /**
   * The plain object store (kestrel-connect.md, "Artifacts held on Kestrel Connect"): bytes as given, never opened, by
   * opaque id, with the project's tag. Not in the change feed. Counts in the account's usage.
   */
  objects = new Map<string, { bytes: Buffer; project: string | null; writer: string }>();
  /** Every object call: `METHOD id`. */
  objectCalls: string[] = [];
  /** The largest object (`LIMIT_OBJECT_BYTES`): one sealed piece. */
  objectBytes = 4 * 1024 * 1024 + 16;
  /** The service has the object store (`config held.objects`); false is a service from before it. */
  holdsObjects = true;
  /**
   * Public links to artifacts (kestrel-artifacts.md, section 15): the sealed card as given, the object ids it may serve,
   * its expiry, the project's tag and the revision. Never opened.
   */
  links = new Map<string, { card: Buffer; objects: string[]; expiresAt: number | null; project: string | null; revision: string }>();
  /** Every link call: `METHOD id`. */
  linkCalls: string[] = [];
  /** Live links an account may have (`config held.links.perAccount`). */
  linksPerAccount = 100;
  /** The service's public links (`config held.links`); false is a service from before them. */
  holdsLinks = true;
  /** Phones' push tokens and sealed choices (phase 6). */
  push = new Map<string, { token: string | null; generation: number | null; prefs: string | null }>();
  /** What was handed to Apple: one entry per device a push went to. */
  pushed: { deviceId: string; id: string; generation: number; body: string }[] = [];
  calls: string[] = [];
  /** Devices withdrawn from the keyring (step 8b), in order. */
  withdrawn: string[] = [];
  /** Makes every call fail as if the service could not be reached. */
  down = false;
  /** A service from before the change feed: a record with a list is a request it does not know, and it has no feed. */
  beforeFeed = false;
  /** A service from before `POST /held/records/write`: it answers 404 and writers put records one at a time. */
  beforeBatchWrites = false;
  /**
   * A record that is not there starts at the version of its write's number plus one, above every version it ever had,
   * and the config says so (`held.versionsNeverReused`). False is a service from before that: it starts at 1 again.
   */
  versionsNeverReused = true;
  /** Called before a record is written, alone or in a batch: a test refuses it by throwing the service's refusal. */
  onWrite: ((id: string) => void) | null = null;
  /** Records whose next batch write fails unexpectedly, by whether it was stored first: `outcome-unknown`, and `not-written` for the rest. */
  outcomeUnknown = new Map<string, boolean>();
  /** The service takes renames (`PATCH /devices/:id`); false is a service from before that route. */
  renames = true;

  /** What the service does with `PATCH /devices/:id`: the name only, for any device of the account, then tells the others. */
  private rename(from: string, id: string, name: unknown): unknown {
    if (!this.renames) this.refuse(404, 'not-found', 'Cannot PATCH /api/v1/devices.');
    const device = this.devices.get(id);
    if (!device) this.refuse(404, 'unknown-device', 'No device on your account has that id. It may have been removed already.');
    const text = typeof name === 'string' ? name.trim() : '';
    if (!text || text.length > 64 || /\p{Cc}/u.test(text)) this.refuse(400, 'bad-request', 'A device needs a name of at most 64 characters.');
    device.name = text;
    this.notices.push({ to: [...this.devices.keys()].filter((d) => d !== from), message: { service: 'devices-changed' } });
    return { device };
  }

  addDevice(id: string, name: string, kind: DeviceKind, keys: PublicIdentity | null = null): void {
    this.devices.set(id, { id, name, kind, keys });
  }

  private joinView(j: { id: string; device: string; commitment: string; createdAt: number; expiresAt: number }) {
    const d = this.devices.get(j.device);
    return { id: j.id, device: { id: j.device, name: d?.name ?? 'gone', kind: d?.kind ?? 'desktop' }, commitment: j.commitment, createdAt: new Date(j.createdAt).toISOString(), expiresAt: new Date(j.expiresAt).toISOString() };
  }

  private endJoin(id: string): void {
    if (!this.joins.delete(id)) return;
    this.notices.push({ to: [...this.devices.keys()], message: { service: 'join-ended', id } });
  }

  removeDevice(id: string): void {
    const device = this.devices.get(id);
    if (!device) return;
    this.devices.delete(id);
    this.copies.delete(id);
    // As the service's foreign key does: a record it wrote stays, with no writer, and no write is numbered for it.
    for (const [key, r] of this.records) if (r.writer === id) this.records.set(key, { ...r, writer: null });
    for (const [key, j] of this.joins) if (j.device === id) this.joins.delete(key);
    this.push.delete(id);
    for (const [key, m] of this.messages) if (m.to === id) this.messages.delete(key);
    if (this.generation !== null) this.rotationDue = [...(this.rotationDue ?? []), { name: device.name, removedAt: new Date(0).toISOString() }];
  }

  private used(): number {
    let n = 0;
    for (const r of this.records.values()) n += r.bytes;
    for (const m of this.messages.values()) n += m.bytes;
    for (const o of this.objects.values()) n += o.bytes.length;
    return n;
  }

  /** Each record exactly as its own PUT, in order, independent of the others (Kestrel Connect's batch write). */
  private async writeMany(deviceId: string, b: Row): Promise<unknown> {
    if (this.beforeBatchWrites) this.refuse(404, 'not-found', 'No such route.');
    const records = b.records as Row[];
    if (!Array.isArray(records) || records.length > 100) this.refuse(413, 'write-too-big', 'At most 100 records in one write.');
    const results: unknown[] = [];
    let stopped = false;
    for (const { id, ...body } of records) {
      if (stopped) {
        results.push({ id, error: { code: 'not-written', message: 'Not tried.' } });
        continue;
      }
      const mark = this.calls.length;
      const stored = this.outcomeUnknown.get(id as string);
      if (stored !== undefined) {
        this.outcomeUnknown.delete(id as string);
        if (stored) await this.call(deviceId, 'PUT', `/held/records/${encodeURIComponent(id as string)}`, body);
        this.calls.splice(mark);
        results.push({ id, error: { code: 'outcome-unknown', message: 'It may have been written.' } });
        stopped = true;
        continue;
      }
      try {
        const answer = await this.call(deviceId, 'PUT', `/held/records/${encodeURIComponent(id as string)}`, body) as { record: unknown };
        results.push({ id, record: answer.record });
      } catch (error) {
        if (!(error instanceof ServiceRefusal)) throw error;
        results.push({ id, error: { code: error.code, message: error.message } });
      }
      this.calls.splice(mark);
    }
    return { results, usage: { bytes: this.used(), limit: this.limit } };
  }

  private refuse(status: number, code: string, reason: string, allowance?: string): never {
    throw new ServiceRefusal(status, code, reason, allowance);
  }

  private current(generation: unknown): void {
    if (generation !== this.generation) this.refuse(409, 'key-changed', 'The account key changed. Read it again.');
  }

  /** A message a phone posts for a desk (what the iPhone app does). */
  post(message: { id: string; from: string; to: string; generation: number; body: string }): void {
    this.messages.set(message.id, { ...message, bytes: message.body.length, createdAt: Date.now() });
  }

  /** What a phone does when it registers for notifications, with its choices sealed (or none). */
  /** Deletes a record; a listed one leaves a tombstone with a number of its own, and the other devices are told. */
  private forget(id: string, by: string, bulk = false): void {
    const record = this.records.get(id);
    this.records.delete(id);
    if (!record?.list) return;
    const seq = ++this.seq;
    this.tombstones.set(id, { list: record.list, seq });
    this.changed(by, bulk ? { read: 'held' } : { held: { list: record.list, id, seq, version: null, writer: null, deleted: true } });
  }

  /** The `changed` notice, to every device of the account but the writer. */
  private changed(by: string, change: FakeChange): void {
    this.notices.push({ to: [...this.devices.keys()].filter((d) => d !== by), message: { service: 'changed', seq: this.seq }, change });
  }

  registerPhone(deviceId: string, token: string, prefs: { generation: number; body: string } | null = null): void {
    this.push.set(deviceId, { token, generation: prefs?.generation ?? null, prefs: prefs?.body ?? null });
  }

  private readonly expectations = new Map<string, JobVerdict & { retry: boolean; until: number | null }>();
  private readonly expectationChanges: { seq: number; id: string; expectation: JobVerdict | null }[] = [];
  private readonly priorHolders = new Map<string, Set<string>>();
  expectationNow: () => number = () => Date.now();
  readonly expectationPushes: string[] = [];
  /** A service from before reports carried `skipped`: its report schema is strict and refuses the field. */
  legacyReports = false;
  /** A service from before quiet claims: a claim must carry `notices.expired`, and a failed report its generation and notice. */
  legacyNotices = false;
  /** Rows of one page when the caller asks for no `limit`, and the most it may ask for, as the service's. */
  expectationPages = { size: 500, max: 1000 };
  /** A service that answers every row at once and says no `after`. */
  unpagedExpectations = false;
  /** The account's room: one number for everything open or held (a service before the split), or an allowance for each. */
  expectationRoom: number | { upcoming: number; active: number } = 100;

  /** Refuses with the service's words when the allowance the write counts against is full: an announcement is upcoming only until it opens. */
  private checkExpectationRoom(allowance: 'upcoming' | 'active'): void {
    const now = this.expectationNow();
    const standing = [...this.expectations.values()].filter(({ state }) => state === 'open' || state === 'held');
    const upcoming = standing.filter(({ state, opens }) => state === 'open' && Date.parse(opens!) > now).length;
    const room = this.expectationRoom;
    const reason = 'The account has too many active expectations.';
    if (typeof room === 'number') {
      if (standing.length >= room) this.refuse(409, 'expectations-limit', reason);
    } else if ((allowance === 'upcoming' ? upcoming : standing.length - upcoming) >= room[allowance]) {
      this.refuse(409, 'expectations-limit', reason, allowance);
    }
  }

  private expectationPage(params: URLSearchParams) {
    const rows = [...this.expectations.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
    if (this.unpagedExpectations) return { expectations: rows, next: this.seq };
    const size = Math.min(Number(params.get('limit') ?? this.expectationPages.size), this.expectationPages.max);
    const after = params.get('after');
    const rest = after === null ? rows : rows.filter(({ id }) => id > after);
    const page = rest.slice(0, size);
    return { expectations: page, next: this.seq, after: rest.length > size ? page.at(-1)!.id : null };
  }

  /** The service's strict schemas for what is put on an expectation: an announcement, or a claim. */
  private checkExpectationPut(body: Row): void {
    const bad = (reason: string): never => this.refuse(400, 'bad-request', reason);
    const announces = 'opens' in body || 'claimBy' in body;
    const known = announces ? ['opens', 'claimBy', 'generation', 'notices'] : ['limit', 'retry', 'generation', 'notices'];
    const unknown = Object.keys(body).find((key) => !known.includes(key));
    if (unknown) bad(`Unrecognized key: ${unknown}.`);
    if (!Number.isInteger(body.generation)) bad('generation must be an integer.');
    if (announces) {
      for (const key of ['opens', 'claimBy']) if (typeof body[key] !== 'string' || Number.isNaN(Date.parse(body[key]))) bad(`${key} must be a date.`);
    } else {
      if (!Number.isInteger(body.limit) || Number(body.limit) < 1 || Number(body.limit) > 86_400) bad('limit must be 1 to 86400 seconds.');
      if (typeof body.retry !== 'boolean') bad('retry must be a boolean.');
      if (body.notices === undefined && !this.legacyNotices) return;
    }
    const notice = announces ? 'unclaimed' : 'expired';
    const notices = body.notices as Row | null | undefined;
    if (typeof notices !== 'object' || notices === null || typeof notices[notice] !== 'string') return bad(`notices.${notice} is required.`);
    if (Object.keys(notices).length !== 1) bad('Unrecognized key in notices.');
  }

  /** The service's strict schemas for a report. A failure carries its notice and the key generation it is sealed under, or neither. */
  private checkExpectationReport(body: Row): void {
    const bad = (reason: string): never => this.refuse(400, 'bad-request', reason);
    if (body.outcome !== 'ok' && body.outcome !== 'failed') bad('outcome must be ok or failed.');
    const known = body.outcome === 'failed' ? ['outcome', 'retry', 'generation', 'notice'] : this.legacyReports ? ['outcome'] : ['outcome', 'skipped'];
    const unknown = Object.keys(body).find((key) => !known.includes(key));
    if (unknown) bad(`Unrecognized key: ${unknown}.`);
    for (const key of ['skipped', 'retry']) if (key in body && typeof body[key] !== 'boolean') bad(`${key} must be a boolean.`);
    if (body.outcome === 'ok' || (!this.legacyNotices && !('generation' in body) && !('notice' in body))) return;
    if (!Number.isInteger(body.generation) || typeof body.notice !== 'string') bad('A failure carries its generation and notice.');
  }

  private writeExpectation(id: string, written: (JobVerdict & { retry: boolean; until: number | null }) | null) {
    const row = written && { ...written, updatedAt: new Date(this.expectationNow()).toISOString() };
    if (row) this.expectations.set(id, row);
    else this.expectations.delete(id);
    this.expectationChanges.push({ seq: ++this.seq, id, expectation: row });
    this.notices.push({ to: [...this.devices.keys()], message: { service: 'changed', seq: this.seq }, change: { read: 'expectations' } });
    return { expectation: row };
  }

  /** The service's 30 days after a claim ended: it and who held it are forgotten, but for the newest `keep`. */
  forgetEndedExpectations(keep = 0): number {
    const ended = [...this.expectations].filter(([, { state }]) => state !== 'open' && state !== 'held').map(([id]) => id);
    const forgotten = ended.slice(0, ended.length - keep);
    for (const id of forgotten) {
      this.expectations.delete(id);
      this.priorHolders.delete(id);
    }
    const kept = this.expectationChanges.filter(({ id }) => !forgotten.includes(id));
    this.expectationChanges.splice(0, this.expectationChanges.length, ...kept);
    return forgotten.length;
  }

  private expectationCall(device: string, method: string, parts: string[], params: URLSearchParams, body: Row) {
    const now = this.expectationNow();
    for (const [id, row] of this.expectations) {
      const deadline = row.state === 'open' ? Date.parse(row.claimBy!) : row.state === 'held' ? row.until! : Infinity;
      if (now >= deadline) this.writeExpectation(id, { ...row, state: 'expired' });
    }
    if (method === 'GET') return parts[1] === 'changes'
      ? { changes: this.expectationChanges.filter(({ seq }) => seq > Number(params.get('since'))), next: this.seq, more: false }
      : this.expectationPage(params);
    if (this.devices.get(device)?.kind === 'phone') this.refuse(403, 'not-a-desktop', 'A computer must write expectations.');
    const id = parts[1]!;
    if (method === 'POST') this.checkExpectationReport(body);
    if (method === 'PUT') this.checkExpectationPut(body);
    const old = this.expectations.get(id);
    if (method === 'DELETE') {
      if (!old) this.refuse(404, 'unknown-expectation', 'This expectation is missing.');
      if (old.state !== 'open') this.refuse(409, 'not-open', 'This expectation is not open.');
      this.writeExpectation(id, null);
      return;
    }
    if (method === 'POST') {
      if (!old) this.refuse(404, 'unknown-expectation', 'This expectation is missing.');
      if (old.holder !== device) this.refuse(403, 'not-holder', 'Only the holder may report.');
      if (old.state !== 'held') this.refuse(409, 'done', 'This expectation has ended.');
      if (typeof body.generation === 'number' && body.generation !== this.generation) this.refuse(409, 'key-changed', 'The key changed.');
      if (body.outcome === 'failed' && typeof body.notice === 'string') this.expectationPushes.push(body.notice);
      const { skipped: _was, ...rest } = old;
      return this.writeExpectation(id, { ...rest, state: body.outcome === 'ok' ? 'ok' : 'failed', retry: (body.retry as boolean | undefined) ?? old.retry,
        ...(body.outcome === 'ok' && typeof body.skipped === 'boolean' ? { skipped: body.skipped } : {}) });
    }
    if (body.generation !== this.generation) this.refuse(409, 'key-changed', 'The key changed.');
    const generation = body.generation as number;
    if (typeof body.opens === 'string') {
      const claimBy = body.claimBy as string;
      if (now >= Date.parse(claimBy)) this.refuse(409, 'claim-window-ended', 'The claim window ended.');
      if (old && old.state !== 'open') this.refuse(409, 'done', 'This expectation was already picked up.');
      if (!old) this.checkExpectationRoom(Date.parse(body.opens) > now ? 'upcoming' : 'active');
      return this.writeExpectation(id, { id, state: 'open', opens: body.opens, claimBy, holder: null, previousHolder: null, generation, retry: false, until: null });
    }
    if (old?.state === 'held') {
      if (old.holder === device && old.generation !== generation) return this.writeExpectation(id, { ...old, generation });
      this.refuse(409, 'held', 'A computer holds this expectation.');
    }
    if (old?.state === 'ok' || old?.state === 'failed' && !old.retry) this.refuse(409, 'done', 'This expectation has ended.');
    if (old?.state === 'open' && now < Date.parse(old.opens!)) this.refuse(409, 'not-open', 'The claim window has not opened.');
    const holders = this.priorHolders.get(id) ?? new Set<string>();
    if (holders.has(device)) this.refuse(409, 'already-held', 'This computer already held the expectation.');
    if (old?.state !== 'open') this.checkExpectationRoom('active');
    holders.add(device);
    this.priorHolders.set(id, holders);
    return this.writeExpectation(id, { id, state: 'held', opens: old?.opens ?? null, claimBy: old?.claimBy ?? null,
      holder: device, previousHolder: old?.holder ?? null, generation, retry: body.retry === true, until: now + Number(body.limit) * 1000 });
  }

  // ---- incoming hooks (the service's contract, Factories design section 15) ------------------------------------------

  hookKey: { keyId: string; publicKey: string } | null = null;
  readonly hooksHeld = new Map<string, { secretHash: string; createdAt: number }>();
  /** How many hooks one account may have (the config's `hooksPerAccount`); none when undefined. */
  hooksPerAccount: number | undefined = undefined;
  readonly frames = new Map<string, { id: string; hook: string; keyId: string; bytes: number; seq: number; receivedAt: number; expiresAt: number; sealed: string }>();
  private hookSeq = 0;
  private frameCount = 0;

  /**
   * What `POST /h/<id>/<secret>` does on the service: 404 for an unknown hook or a wrong secret, else the body and
   * headers sealed to the account's hook key at once and only the sealed frame kept. Answers the status.
   */
  receive(hookId: string, secret: string, headers: [string, string][], body: Buffer, now = Date.now()): number {
    const hook = this.hooksHeld.get(hookId);
    if (!hook || hook.secretHash !== secretHash(secret) || !this.hookKey) return 404;
    if (body.length > 256 * 1024) return 413;
    if ([...this.frames.values()].filter((f) => f.hook === hookId).length >= 200) return 429;
    const id = `frame${String(++this.frameCount).padStart(17, '0')}`;
    const sealed = sealHookFrame(Buffer.from(this.hookKey.publicKey, 'base64url'), this.hookKey.keyId, hookId, id, { receivedAt: now, headers: headers.map(([n, v]) => [n.toLowerCase(), v]), body });
    this.frames.set(id, { id, hook: hookId, keyId: this.hookKey.keyId, bytes: sealed.length, seq: ++this.hookSeq, receivedAt: now, expiresAt: now + 7 * 86_400_000, sealed });
    this.notices.push({ to: [...this.devices.keys()], message: { service: 'changed', seq: this.hookSeq }, change: { read: 'hooks' } });
    return 202;
  }

  private hookCall(deviceId: string, method: string, parts: string[], params: URLSearchParams, b: Row): unknown {
    if (method !== 'GET' && !isComputerKind(this.devices.get(deviceId)?.kind)) this.refuse(403, 'not-a-desktop', 'Only a computer changes hooks.');
    const meta = (f: { sealed: string } & Row) => {
      const { sealed: _sealed, ...rest } = f;
      return rest;
    };
    const [, a, c, frame] = parts;
    if (a === 'key' && method === 'PUT') {
      this.hookKey = { keyId: b.keyId as string, publicKey: b.publicKey as string };
      return { key: { ...this.hookKey, updatedAt: new Date().toISOString() } };
    }
    if (!a && method === 'GET') return { key: this.hookKey, hooks: [...this.hooksHeld].map(([id, h]) => ({ id, createdAt: h.createdAt, updatedAt: h.createdAt, waiting: [...this.frames.values()].filter((f) => f.hook === id).length })) };
    if (a === 'changes' && method === 'GET') {
      const since = Number(params.get('since') ?? 0);
      const changes = [...this.frames.values()].filter((f) => f.seq > since).map((f) => ({ seq: f.seq, hook: f.hook, frame: f.id }));
      return { changes, next: Math.max(since, this.hookSeq), more: false };
    }
    if (a && !c && method === 'PUT') {
      if (!this.hookKey) this.refuse(409, 'no-hook-key', 'Publish the hook key first.');
      const fresh = !this.hooksHeld.has(a);
      if (fresh && this.hooksPerAccount !== undefined && this.hooksHeld.size >= this.hooksPerAccount) this.refuse(409, 'too-many-hooks', 'This account has as many hooks as the service keeps.');
      this.hooksHeld.set(a, { secretHash: b.secretHash as string, createdAt: this.hooksHeld.get(a)?.createdAt ?? Date.now() });
      return { hook: { id: a, createdAt: 0, updatedAt: 0, fresh } };
    }
    if (a && !c && method === 'DELETE') {
      if (!this.hooksHeld.delete(a)) this.refuse(404, 'unknown-hook', 'No such hook.');
      for (const [id, f] of this.frames) if (f.hook === a) this.frames.delete(id);
      return null;
    }
    if (a && c === 'frames' && !frame && method === 'GET') {
      const after = Number(params.get('after') ?? 0);
      const list = [...this.frames.values()].filter((f) => f.hook === a && f.seq > after).sort((x, y) => x.seq - y.seq);
      return { frames: list.map(meta), next: list.at(-1)?.seq ?? after, more: false };
    }
    if (a && c === 'frames' && frame) {
      const f = this.frames.get(frame);
      if (!f || f.hook !== a) this.refuse(404, 'unknown-frame', 'No such frame.');
      if (method === 'GET') return { frame: f };
      if (method === 'DELETE') {
        this.frames.delete(frame);
        return null;
      }
    }
    return this.refuse(404, 'not-found', 'No such route.');
  }

  /** `PUT`, `GET` and `DELETE /held/links/:id`, as the service answers a device of the account. */
  private linkCall(method: string, id: string, b: Row): unknown {
    if (!this.holdsLinks) this.refuse(404, 'not-found', 'No such route.');
    if (!/^[A-Za-z0-9_-]{22}$/.test(id)) this.refuse(404, 'unknown-link', 'No such link.');
    this.linkCalls.push(`${method} ${id}`);
    const live = (l: { expiresAt: number | null } | undefined) => !!l && (l.expiresAt === null || l.expiresAt > Date.now());
    if (method === 'GET') {
      const link = this.links.get(id);
      if (!live(link)) this.refuse(404, 'unknown-link', 'No such link.');
      return { link: { id, revision: link!.revision, expiresAt: link!.expiresAt } };
    }
    if (method === 'DELETE') {
      if (!this.links.delete(id)) this.refuse(404, 'unknown-link', 'No such link.');
      return null;
    }
    const objects = Array.isArray(b.objects) ? (b.objects as unknown[]).filter((o): o is string => typeof o === 'string') : [];
    if (typeof b.card !== 'string' || typeof b.revision !== 'string') this.refuse(400, 'bad-request', 'A link needs its card and revision.');
    if (objects.some((o) => !this.objects.has(o))) this.refuse(409, 'unknown-object', 'A link may serve only objects your account holds.');
    if (!this.links.has(id) && this.links.size >= this.linksPerAccount) this.refuse(413, 'links-full', `Your account has ${this.linksPerAccount} public links, the most it may have. End one first.`);
    this.links.set(id, { card: Buffer.from(b.card as string, 'base64'), objects, expiresAt: typeof b.expiresAt === 'number' ? b.expiresAt : null, project: typeof b.project === 'string' ? b.project : null, revision: b.revision as string });
    return { link: { id, revision: b.revision } };
  }

  /** `GET /public/links/:id`: the sealed card, as anyone with the address is answered; null for the one 404. */
  publicCard(id: string): Buffer | null {
    const link = this.links.get(id);
    return link && (link.expiresAt === null || link.expiresAt > Date.now()) ? Buffer.from(link.card) : null;
  }

  /** `GET /public/links/:id/objects/:objectId`: raw bytes, only for an id the link lists; null for the one 404. */
  publicObject(id: string, objectId: string): Buffer | null {
    const link = this.links.get(id);
    if (!link || (link.expiresAt !== null && link.expiresAt <= Date.now()) || !link.objects.includes(objectId)) return null;
    const held = this.objects.get(objectId);
    return held ? Buffer.from(held.bytes) : null;
  }

  /** `PUT`, `GET` and `DELETE /held/objects/:id`: the body and the answer are the object's raw bytes. */
  async callBytes(deviceId: string, method: string, path: string, body?: Buffer): Promise<Buffer | null> {
    this.calls.push(`${method} ${path}`);
    if (this.down) throw new Error('fetch failed');
    if (!this.devices.has(deviceId)) this.refuse(403, 'unknown-device', 'No device on your account has that id.');
    const [route, query = ''] = path.split('?');
    const parts = (route ?? '').split('/').filter(Boolean).map(decodeURIComponent);
    if (!this.holdsObjects || parts[0] !== 'held' || parts[1] !== 'objects' || parts.length !== 3) this.refuse(404, 'not-found', 'No such route.');
    const id = parts[2] as string;
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) this.refuse(404, 'unknown-object', 'No such object.');
    this.objectCalls.push(`${method} ${id}`);
    if (method === 'PUT') {
      const bytes = body ?? Buffer.alloc(0);
      if (bytes.length === 0) this.refuse(400, 'bad-request', 'An object needs a body.');
      if (bytes.length > this.objectBytes) this.refuse(413, 'object-too-big', `That object is ${bytes.length} bytes; one is at most ${this.objectBytes}.`);
      if (this.used() - (this.objects.get(id)?.bytes.length ?? 0) + bytes.length > this.limit) this.refuse(413, 'held-full', 'Your account holds as much as it can. Delete some held conversations.');
      this.objects.set(id, { bytes: Buffer.from(bytes), project: new URLSearchParams(query).get('project'), writer: deviceId });
      return Buffer.from(JSON.stringify({ object: { id, bytes: bytes.length }, usage: { bytes: this.used(), limit: this.limit } }));
    }
    const held = this.objects.get(id);
    if (!held) this.refuse(404, 'unknown-object', 'No such object.');
    if (method === 'GET') return Buffer.from(held.bytes);
    if (method === 'DELETE') {
      this.objects.delete(id);
      return null;
    }
    return this.refuse(405, 'bad-method', 'Not allowed.');
  }

  async call(deviceId: string, method: string, path: string, body?: unknown): Promise<unknown> {
    this.calls.push(`${method} ${path}`);
    if (this.down) throw new Error('fetch failed');
    if (!this.devices.has(deviceId)) this.refuse(403, 'unknown-device', 'No device on your account has that id.');
    const b = (body ?? {}) as Row;
    const [route, query = ''] = path.split('?');
    const params = new URLSearchParams(query);
    const parts = (route ?? '').split('/').filter(Boolean).map(decodeURIComponent);
    if (parts[0] === 'expectations') return this.expectationCall(deviceId, method, parts, params, b);
    if (parts[0] === 'hooks') return this.hookCall(deviceId, method, parts, params, b);
    if (method === 'POST' && path === '/held/records/write') return this.writeMany(deviceId, b);
    const id = parts[2];
    const key = parts[0] === 'held' && id && id !== 'inbox' && id !== 'read' && id !== 'exists' && !(parts[1] === 'objects' && id === 'delete') ? `${method} /held/${parts[1]}/:id` : parts[0] === 'join' && parts[1] ? `${method} /join/:id` : `${method} /${parts.join('/')}`;
    if (method === 'PATCH' && parts[0] === 'devices' && parts.length === 2) return this.rename(deviceId, parts[1] as string, b.name);
    switch (key) {
      case 'GET /devices':
        return { devices: [...this.devices.values()] };
      case 'PUT /devices/keys': {
        const device = this.devices.get(deviceId)!;
        const keys = { signing: b.signing as string, agreement: b.agreement as string };
        if (device.keys && (device.keys.signing !== keys.signing || device.keys.agreement !== keys.agreement)) this.refuse(409, 'keys-set', "This device's keys are already set. Remove it and register it again to change them.");
        device.keys = keys;
        return { device };
      }
      case 'POST /join': {
        if (!this.devices.get(deviceId)?.keys) this.refuse(409, 'no-keys', "Put this device's public keys first.");
        if (this.generation === null) this.refuse(409, 'no-account-key', 'Your account has no key yet: nothing to join.');
        if (this.copies.get(deviceId)?.generation === this.generation) this.refuse(409, 'already-in', 'This device holds your account key already.');
        for (const [id, j] of this.joins) if (j.device === deviceId) this.endJoin(id);
        const now = Date.now();
        const join = { id: `join-${++this.joinCount}`, device: deviceId, commitment: b.commitment as string, createdAt: now, expiresAt: now + 600_000 };
        this.joins.set(join.id, join);
        this.notices.push({ to: [...this.devices.keys()].filter((d) => d !== deviceId), message: { service: 'join', join: this.joinView(join) } });
        return { join: this.joinView(join) };
      }
      case 'GET /join':
        return { joins: [...this.joins.values()].filter((j) => j.expiresAt > Date.now()).map((j) => this.joinView(j)) };
      case 'DELETE /join/:id':
        if (!this.joins.has(parts[1] as string)) this.refuse(404, 'unknown-join', 'No such request. It may have ended already.');
        this.endJoin(parts[1] as string);
        return null;
      case 'GET /push/devices':
        return { devices: [...this.push].map(([id, p]) => ({ deviceId: id, name: this.devices.get(id)?.name ?? 'a phone', environment: 'sandbox', hasToken: p.token !== null, generation: p.generation, prefs: p.prefs, updatedAt: new Date(0).toISOString() })) };
      case 'POST /push': {
        if (!isComputerKind(this.devices.get(deviceId)?.kind)) this.refuse(403, 'not-a-desktop', 'Only a computer sends notifications.');
        this.current(b.generation);
        if (typeof b.body !== 'string' || b.body.length > 3000) this.refuse(413, 'push-too-big', 'A notification is at most 3000 characters.');
        const to = b.to as string[];
        if (to.some((d) => this.devices.get(d)?.kind !== 'phone')) this.refuse(404, 'unknown-device', 'No device on your account has that id.');
        const sent = to.filter((d) => this.push.get(d)?.token);
        for (const d of sent) this.pushed.push({ deviceId: d, id: b.id as string, generation: b.generation as number, body: b.body });
        return { sent, skipped: to.filter((d) => !sent.includes(d)).map((d) => ({ deviceId: d, code: 'no-token' })) };
      }
      case 'GET /keys':
        return { generation: this.generation, keyring: this.keyring, copy: this.copies.get(deviceId) ?? null, recovery: this.recovery, previous: this.previous, rotationDue: this.rotationDue ? { removed: this.rotationDue } : null, holders: [...this.copies].filter(([, c]) => c.generation === this.generation).map(([id]) => id) };
      case 'POST /keys':
        if (this.generation !== null) this.refuse(409, 'key-exists', 'Your account has a key already.');
        this.generation = 1;
        this.keyring = { version: 1, text: b.keyring as string };
        this.recovery = { generation: 1, wrapped: b.recovery as string };
        this.copies.set(deviceId, { generation: 1, wrapped: b.wrapped as string });
        return { generation: 1, keyringVersion: 1 };
      case 'POST /keys/grant':
        this.current(b.generation);
        if (b.keyringVersion !== this.keyring?.version) this.refuse(409, 'key-changed', 'The keyring changed. Read it again.');
        if (!this.devices.has(b.deviceId as string)) this.refuse(404, 'unknown-device', 'No device on your account has that id.');
        this.keyring = { version: (this.keyring?.version ?? 0) + 1, text: b.keyring as string };
        this.copies.set(b.deviceId as string, { generation: this.generation as number, wrapped: b.wrapped as string });
        for (const [id, j] of this.joins) if (j.device === b.deviceId) this.endJoin(id);
        this.notices.push({ to: [b.deviceId as string], message: { service: 'key-changed', generation: this.generation } });
        return { keyringVersion: this.keyring.version };
      case 'POST /keys/withdraw':
        this.current(b.generation);
        if (b.keyringVersion !== this.keyring?.version) this.refuse(409, 'key-changed', 'The keyring changed. Read it again.');
        if (b.deviceId === deviceId) this.refuse(400, 'bad-request', 'A device cannot withdraw itself.');
        if (!this.devices.has(b.deviceId as string)) this.refuse(404, 'unknown-device', 'No device on your account has that id.');
        if (this.copies.get(b.deviceId as string)?.generation === this.generation) this.refuse(409, 'holds-key', 'That device holds your account key. Remove it instead.');
        this.keyring = { version: (this.keyring?.version ?? 0) + 1, text: b.keyring as string };
        this.withdrawn.push(b.deviceId as string);
        return { keyringVersion: this.keyring.version };
      case 'DELETE /keys/copy':
        this.copies.delete(deviceId);
        return null;
      case 'POST /keys/rotate': {
        this.current(b.from);
        const copies = b.copies as { deviceId: string; wrapped: string }[];
        if (!copies.some((c) => c.deviceId === deviceId)) this.refuse(400, 'bad-request', 'copies must include this device.');
        const generation = (this.generation as number) + 1;
        this.generation = generation;
        this.keyring = { version: 1, text: b.keyring as string };
        this.recovery = { generation, wrapped: b.recovery as string };
        this.previous = [...this.previous, { generation, sealed: b.previous as string }];
        this.copies = new Map(copies.filter((c) => this.devices.has(c.deviceId)).map((c) => [c.deviceId, { generation, wrapped: c.wrapped }]));
        this.rotationDue = null;
        for (const [id, p] of this.push) this.push.set(id, { ...p, generation: null, prefs: null });
        return { generation, keyringVersion: 1 };
      }
      case 'DELETE /keys/previous': {
        const stale = [...this.records.values(), ...this.messages.values()].filter((r) => r.generation < (this.generation ?? 0)).length;
        if (stale > 0) this.refuse(409, 'stale-records', `${stale} held records are still sealed under an older key.`);
        this.previous = [];
        return null;
      }
      case 'PUT /held/records/:id': {
        this.current(b.generation);
        const id = parts[2] as string;
        this.onWrite?.(id);
        const bytes = (b.body as string).length;
        if (this.beforeFeed && (b.list !== undefined || b.ifVersion !== undefined)) this.refuse(400, 'bad-request', 'Unrecognized key.');
        const before = this.records.get(id);
        if (b.ifVersion !== undefined && (before?.version ?? null) !== b.ifVersion) this.refuse(409, 'record-changed', 'Another device wrote that record since this one read it. Read it again, merge, and write again.');
        // After the version, as the service checks them.
        if (this.used() - (this.records.get(id)?.bytes ?? 0) + bytes > this.limit) this.refuse(413, 'held-full', 'Your account holds as much as it can. Delete some held conversations.');
        const list = (b.list as string | null) ?? null;
        const record = { id, generation: b.generation as number, session: (b.session as string | null) ?? null, project: (b.project as string | null) ?? null, body: b.body as string, bytes, seq: ++this.seq, version: before ? before.version + 1 : this.versionsNeverReused ? this.seq + 1 : 1, writer: deviceId, list };
        this.records.set(id, record);
        this.tombstones.delete(id);
        // A write that leaves its list out takes the record out of it: that list's feed shows it deleted.
        if (before?.list && before.list !== list) {
          this.tombstones.set(id, { list: before.list, seq: record.seq });
          this.changed(deviceId, { held: { list: before.list, id, seq: record.seq, version: null, writer: null, deleted: true } });
        }
        if (list) this.changed(deviceId, { held: { list, id, seq: record.seq, version: record.version, writer: deviceId, deleted: false, generation: record.generation, body: record.body } });
        return { record: { id, generation: b.generation, bytes, seq: record.seq, version: record.version, list }, usage: { bytes: this.used(), limit: this.limit } };
      }
      case 'GET /held/changes': {
        if (this.beforeFeed) this.refuse(404, 'not-found', 'Not found.');
        const list = params.get('list');
        const since = Number(params.get('since') ?? 0);
        const written = [...this.records.values()].filter((r) => r.list === list && (since === 0 || r.seq > since)).map((r) => ({ id: r.id, seq: r.seq, version: r.version, writer: r.writer, deleted: false }));
        const gone = since === 0 ? [] : [...this.tombstones].filter(([, t]) => t.list === list && t.seq > since).map(([id, t]) => ({ id, seq: t.seq, version: null, writer: null, deleted: true }));
        return { changes: [...written, ...gone].sort((a, b) => a.seq - b.seq), next: Math.max(this.seq, since), more: false };
      }
      case 'POST /held/objects/exists': {
        const ids = [...new Set((b.ids as string[]) ?? [])];
        if (ids.length < 1 || ids.length > 100) this.refuse(400, 'bad-request', 'Name at most 100 objects at a time.');
        const view = (id: string) => ({ id, session: null, project: this.objects.get(id)!.project, bytes: this.objects.get(id)!.bytes.length, updatedAt: new Date(0).toISOString() });
        return { objects: ids.filter((i) => this.objects.has(i)).map(view), missing: ids.filter((i) => !this.objects.has(i)) };
      }
      case 'POST /held/objects/delete': {
        const ids = [...new Set((b.ids as string[]) ?? [])];
        if (ids.length < 1 || ids.length > 100) this.refuse(400, 'bad-request', 'Name at most 100 objects at a time.');
        const deleted = ids.filter((i) => this.objects.has(i));
        const bytes = deleted.reduce((n, i) => n + this.objects.get(i)!.bytes.length, 0);
        for (const i of deleted) {
          this.objects.delete(i);
          this.objectCalls.push(`DELETE ${i}`);
        }
        return { deleted, missing: ids.filter((i) => !deleted.includes(i)), bytes };
      }
      case 'GET /held/records': {
        const below = Number(params.get('below'));
        const limit = Number(params.get('limit') ?? 100);
        if (limit < 1 || limit > 100) this.refuse(400, 'bad-request', 'limit is 1 to 100.');
        // Oldest write first, stopping at the limit or at 32 MB of bodies, always at least one.
        const after = params.get('after');
        const from = after === null ? null : /^(\d+)\|(.+)$/.exec(after);
        if (after !== null && (!from || !this.listsBehind)) this.refuse(400, 'bad-request', 'after is not one the service gave.');
        const due = [...this.records.values()].filter((r) => r.generation < below).sort((a, b) => a.seq - b.seq || (a.id < b.id ? -1 : 1))
          .filter((r) => !from || r.seq > Number(from[1]) || (r.seq === Number(from[1]) && r.id > from[2]!));
        const taken: typeof due = [];
        let total = 0;
        for (const r of due.slice(0, limit)) {
          if (taken.length > 0 && total + r.bytes > 32 * 1024 * 1024) break;
          taken.push(r);
          total += r.bytes;
        }
        const last = taken.at(-1);
        return { records: taken, ...(this.listsBehind ? { next: last && taken.length < due.length ? `${last.seq}|${last.id}` : null } : {}) };
      }
      case 'POST /held/records/read': {
        const ids = b.ids as string[];
        const held = (i: string) => this.records.has(i) && !this.withhold?.(this.records.get(i)!);
        return { records: ids.flatMap((i) => (held(i) ? [this.records.get(i)] : [])), missing: ids.filter((i) => !held(i)) };
      }
      case 'DELETE /held/records/:id':
        if (!this.records.has(parts[2] as string)) this.refuse(404, 'unknown-record', 'No such record.');
        this.forget(parts[2] as string, deviceId);
        return null;
      case 'DELETE /held/records': {
        const session = params.get('session');
        const project = params.get('project');
        let deleted = 0;
        for (const [id, r] of this.records) {
          if ((session && r.session === session) || (project && r.project === project)) {
            this.forget(id, deviceId, true);
            deleted += 1;
          }
        }
        if (project) for (const [id, o] of this.objects) if (o.project === project) this.objects.delete(id);
        if (project) for (const [id, l] of this.links) if (l.project === project) this.links.delete(id);
        return { deleted, bytes: 0 };
      }
      case 'PUT /held/links/:id':
      case 'GET /held/links/:id':
      case 'DELETE /held/links/:id':
        return this.linkCall(method, parts[2] as string, b);
      case 'GET /held/usage':
        return { bytes: this.used(), limit: this.limit, records: this.records.size, messages: this.messages.size };
      case 'GET /held/messages/inbox':
        return { messages: [...this.messages.values()].filter((m) => m.to === deviceId) };
      case 'DELETE /held/messages/:id':
        if (!this.messages.delete(parts[2] as string)) this.refuse(404, 'unknown-message', 'It was delivered, withdrawn, or expired.');
        return null;
      default:
        throw new Error(`the fake service has no ${key}`);
    }
  }
}

/**
 * The relay between the desks of one fake service: every frame a desk sends goes to the open socket of the
 * device named in `to`. A frame for a device with no socket open is answered as the service answers one it
 * cannot carry (`{ service: 'refused', id }`), unless `refuses` is off and it is only dropped. `lose` drops
 * the frames a check picks, as a network that ate them would.
 */
export class FakeRelay {
  readonly carried: string[] = [];
  refuses = true;
  private readonly losses: ((text: string) => boolean)[] = [];
  private readonly wired = new Set<FakeSocket>();

  constructor(private readonly service: FakeService) {}

  lose(check: (text: string) => boolean): void {
    this.losses.push(check);
  }

  /** Wires and welcomes every socket opened since the last call. */
  wire(): void {
    for (const socket of this.service.sockets) {
      if (this.wired.has(socket)) continue;
      this.wired.add(socket);
      const send = socket.send;
      socket.send = (text: string) => {
        send(text);
        this.carried.push(text);
        if (!this.losses.some((l) => l(text))) this.deliver(socket, text);
      };
      this.service.welcome(socket, Date.now() + 3_600_000);
    }
  }

  private deliver(from: FakeSocket, text: string): void {
    const frame = JSON.parse(text) as { to?: string; id?: string };
    const socket = [...this.service.sockets].reverse().find((s) => s.deviceId === frame.to && s.closedWith === null);
    if (socket) return queueMicrotask(() => socket.events.message(text));
    if (this.refuses && from.closedWith === null) queueMicrotask(() => from.events.message(JSON.stringify({ service: 'refused', id: frame.id ?? null, code: 'not-connected', reason: 'That device is not connected.' })));
  }
}
