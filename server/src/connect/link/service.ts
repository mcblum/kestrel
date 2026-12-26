// The Kestrel Connect service as the desktop uses it: its public config, the device API, and the
// relay socket. Behind interfaces so tests never reach the network (connect-fakes.ts). The wire
// contract is the service's (kestrel/connect, ARCHITECTURE.md): `GET /api/v1/config`, `POST
// /api/v1/devices`, and the relay at `/api/v1/relay` with `Authorization` and `Kestrel-Device`.
import { readAttention } from './attention-reader.ts';
import WebSocket from 'ws';
import type { PublicIdentity } from '../keys.ts';
import { openPageOf } from '@kestrel/agent-contract/artifacts';
import type { DeviceKind } from '@kestrel/agent-contract/connect';

export interface ServiceConfig {
  issuer: string;
  relayPath: string;
  /** Where senders post to an incoming hook (`config hooks.path`; `/h` when the service does not say). */
  hooksPath?: string;
  /** How many incoming hooks the service keeps for one account (`hooksPerAccount`), when it says. */
  hooksPerAccount?: number;
  pagedChanges?: boolean;
  /**
   * The service never gives a record a version it had before, not even when it was deleted and written again
   * (`config held.versionsNeverReused`), so `ifVersion` names one write for good. An older service does not say it.
   */
  versionsNeverReused?: boolean;
  /** The service keeps held objects (Kestrel Artifacts' sealed pieces): `config held.objects`. */
  objects?: { maxBytes: number; idsPerRequest: number };
  /** The service keeps public links to artifacts (`config held.links`), and the origin their pages are served from. */
  links?: { publicOrigin: string | null };
  /** The page that opens Kestrel at what its address names after the `#` (artifact-open-link.ts), when the service has one. */
  openPage?: string;
}

export interface RegisteredDevice {
  id: string;
  name: string;
}

/** A refusal from the service, as it worded it. */
export class ServiceRefusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    reason: string,
    /** Which of the account's allowances is full, from a service that has more than one (`expectations-limit`). */
    readonly allowance?: string,
  ) {
    super(reason);
  }
}

// Kestrel Connect answering 429 without a code of its own is busy, not refusing (busy.ts holds off and tries again).
/** No wait, said or worked out, is longer than this. */
export const BUSY_WAIT_MAX_MS = 60_000;

export const BUSY_REASON = 'Kestrel Connect is busy. Kestrel tries again shortly.';

/** The service (or its edge) is busy: try again after `retryAfterMs`, or after a backoff when it did not say. */
export class ServiceBusy extends ServiceRefusal {
  constructor(readonly retryAfterMs: number | null) {
    super(429, 'busy', BUSY_REASON);
  }
}

/**
 * Whether a 429 means busy. The service's own limits answer 429 with a code ending in `-limit` (`push-limit`,
 * `held-messages-limit`): those are refusals with words for the person. Anything else (the edge's rate limit answers
 * with no code of the service's) is busy.
 */
export const isBusy = (status: number, code: string): boolean => status === 429 && !code.endsWith('-limit');

/** `Retry-After` as seconds or an HTTP date, in milliseconds from `now`, at most `BUSY_WAIT_MAX_MS`; null when absent or unreadable. */
export function retryAfterOf(header: string | null | undefined, now: number): number | null {
  if (!header) return null;
  const text = header.trim();
  const seconds = /^\d+(\.\d+)?$/.test(text) ? Number(text) * 1000 : NaN;
  const ms = Number.isFinite(seconds) ? seconds : Date.parse(text) - now;
  if (!Number.isFinite(ms)) return null;
  return Math.min(BUSY_WAIT_MAX_MS, Math.max(0, Math.round(ms)));
}

export interface ConnectService {
  /** What the service says of itself, asked once; `again` asks anew (it may have been updated since), keeping the last answer when that fails. */
  config(again?: boolean): Promise<ServiceConfig>;
  /** The service's own origin, for an incoming hook's address (`<origin><hooks.path>/<id>/<secret>`). */
  origin?(): string;
  readAttention?(token: string): Promise<boolean | null>;
  /** Registers a device with its public keys (shown to whoever lets it in; trusted by nobody for being there). */
  registerDevice(accessToken: string, name: string, kind?: DeviceKind, keys?: PublicIdentity): Promise<RegisteredDevice>;
  /**
   * One call to the service's API for a device (`/api/v1` + `path`): the account data key, held
   * records and waiting messages. The JSON answer, null for 204, or throws `ServiceRefusal`. `signal` gives the call
   * up before its time limit: the account changed, and nothing waits for an answer nobody will use.
   */
  call(accessToken: string, deviceId: string, method: ServiceMethod, path: string, body?: unknown, signal?: AbortSignal): Promise<unknown>;
  /**
   * One call whose request or answer is raw bytes: the object store's sealed pieces (`/held/objects/:id`). The bytes
   * answered, null for 204, or throws `ServiceRefusal`. A service without it holds no artifacts' pieces.
   */
  callBytes?(accessToken: string, deviceId: string, method: ServiceMethod, path: string, body?: Buffer, headers?: Record<string, string>, signal?: AbortSignal): Promise<Buffer | null>;
  /** Removes a device from the account (`DELETE /api/v1/devices/:id`). */
  removeDevice(accessToken: string, deviceId: string): Promise<void>;
  /** Opens the relay socket; the caller watches it through `RelayEvents`. */
  openRelay(accessToken: string, deviceId: string, events: RelayEvents): RelaySocket;
}

export interface RelaySocket {
  send(text: string): void;
  ping(): void;
  close(code?: number, reason?: string): void;
}

export interface RelayEvents {
  open(): void;
  message(text: string): void;
  pong(): void;
  /** The upgrade was refused: HTTP status and the service's code and reason. */
  refused(refusal: ServiceRefusal): void;
  closed(code: number, reason: string): void;
  error(error: Error): void;
}

export type ServiceMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const TIMEOUT_MS = 15_000;
/** A held record can be tens of megabytes. */
const CALL_TIMEOUT_MS = 120_000;

/** A call's time limit, ended sooner when the caller gives it up. */
const within = (ms: number, signal?: AbortSignal): AbortSignal => (signal ? AbortSignal.any([AbortSignal.timeout(ms), signal]) : AbortSignal.timeout(ms));

async function refusalOf(res: Response): Promise<ServiceRefusal> {
  const body = (await res.json().catch(() => ({}))) as { code?: unknown; reason?: unknown; allowance?: unknown };
  // Busy, not refused: the caller holds off and tries again (busy.ts).
  if (isBusy(res.status, typeof body.code === 'string' ? body.code : 'http')) return new ServiceBusy(retryAfterOf(res.headers.get('retry-after'), Date.now()));
  return new ServiceRefusal(res.status, typeof body.code === 'string' ? body.code : 'http', typeof body.reason === 'string' ? body.reason : `The service answered ${res.status}.`, typeof body.allowance === 'string' ? body.allowance : undefined);
}

export class HttpConnectService implements ConnectService {
  private found: Promise<ServiceConfig> | null = null;
  private relayPath = '/api/v1/relay';

  constructor(
    private readonly baseUrl: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  origin(): string {
    return new URL(this.baseUrl).origin;
  }

  config(again = false): Promise<ServiceConfig> {
    if (this.found && again) {
      const asked = this.askConfig();
      void asked.then(() => (this.found = asked), () => undefined);
      return asked;
    }
    if (this.found) return this.found;
    const asked = this.askConfig();
    this.found = asked;
    asked.catch(() => (this.found = null));
    return asked;
  }

  private async askConfig(): Promise<ServiceConfig> {
    const res = await this.fetcher(`${this.baseUrl}/api/v1/config`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw await refusalOf(res);
    const body = (await res.json()) as { relay?: { path?: unknown }; oidc?: { issuer?: unknown }; hooks?: { path?: unknown; hooksPerAccount?: unknown }; hooksPerAccount?: unknown; held?: { pagedChanges?: unknown; versionsNeverReused?: unknown; objects?: { maxBytes?: unknown; idsPerRequest?: unknown }; links?: { publicOrigin?: unknown } }; openPage?: unknown };
    if (typeof body.oidc?.issuer !== 'string' || typeof body.relay?.path !== 'string' || !body.relay.path.startsWith('/')) throw new Error('The Kestrel Connect service did not say how to sign in.');
    this.relayPath = body.relay.path;
    const hooksPath = typeof body.hooks?.path === 'string' && /^\/[A-Za-z0-9_/-]*$/.test(body.hooks.path) ? body.hooks.path : undefined;
    const perAccount = body.hooksPerAccount ?? body.hooks?.hooksPerAccount;
    const hooksPerAccount = typeof perAccount === 'number' && Number.isInteger(perAccount) && perAccount >= 0 ? perAccount : undefined;
    const objects = body.held?.objects;
    const heldObjects = objects && typeof objects.maxBytes === 'number' && objects.maxBytes > 0 ? { maxBytes: objects.maxBytes, idsPerRequest: typeof objects.idsPerRequest === 'number' && objects.idsPerRequest > 0 ? objects.idsPerRequest : 100 } : undefined;
    const links = body.held?.links;
    const publicOrigin = typeof links?.publicOrigin === 'string' && /^https:\/\/[A-Za-z0-9.-]+(:\d+)?$/.test(links.publicOrigin) ? links.publicOrigin : null;
    const openPage = openPageOf(body.openPage);
    return { ...(openPage ? { openPage } : {}), ...(links && typeof links === 'object' ? { links: { publicOrigin } } : {}), issuer: body.oidc.issuer, relayPath: body.relay.path, ...(hooksPath ? { hooksPath } : {}), ...(hooksPerAccount !== undefined ? { hooksPerAccount } : {}), ...(body.held?.pagedChanges === true ? { pagedChanges: true } : {}), ...(body.held?.versionsNeverReused === true ? { versionsNeverReused: true } : {}), ...(heldObjects ? { objects: heldObjects } : {}) };
  }

  readAttention(token: string): Promise<boolean | null> {
    return readAttention(this.baseUrl, token, this.fetcher);
  }

  async registerDevice(accessToken: string, name: string, kind: DeviceKind = 'desktop', keys?: PublicIdentity): Promise<RegisteredDevice> {
    const res = await this.fetcher(`${this.baseUrl}/api/v1/devices`, { method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ name, kind, ...(keys ? { keys } : {}) }), signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status !== 201 && res.status !== 200) throw await refusalOf(res);
    const body = (await res.json()) as { device?: { id?: unknown; name?: unknown } };
    if (typeof body.device?.id !== 'string') throw new Error('The Kestrel Connect service did not give this computer an id.');
    return { id: body.device.id, name: typeof body.device.name === 'string' ? body.device.name : name };
  }

  async call(accessToken: string, deviceId: string, method: ServiceMethod, path: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
    const headers: Record<string, string> = { Authorization: `Bearer ${accessToken}`, 'Kestrel-Device': deviceId };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const attention = path === '/attention' || path === '/attention/subscription';
    const res = await this.fetcher(`${this.baseUrl}/api/v1${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), ...(attention ? { redirect: 'error' } : {}), signal: within(attention ? TIMEOUT_MS : CALL_TIMEOUT_MS, signal) });
    if (!res.ok) throw await refusalOf(res);
    return res.status === 204 ? null : res.json();
  }

  async callBytes(accessToken: string, deviceId: string, method: ServiceMethod, path: string, body?: Buffer, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<Buffer | null> {
    const res = await this.fetcher(`${this.baseUrl}/api/v1${path}`, { method, headers: { ...headers, Authorization: `Bearer ${accessToken}`, 'Kestrel-Device': deviceId }, ...(body !== undefined ? { body: new Uint8Array(body) } : {}), signal: within(CALL_TIMEOUT_MS, signal) });
    if (!res.ok) throw await refusalOf(res);
    return res.status === 204 ? null : Buffer.from(await res.arrayBuffer());
  }

  async removeDevice(accessToken: string, deviceId: string): Promise<void> {
    const res = await this.fetcher(`${this.baseUrl}/api/v1/devices/${encodeURIComponent(deviceId)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    // Already gone is what was asked for.
    if (!res.ok && res.status !== 404) throw await refusalOf(res);
  }

  openRelay(accessToken: string, deviceId: string, events: RelayEvents): RelaySocket {
    // The relay path comes from config, which is read before any link is opened.
    const url = `${this.baseUrl.replace(/^http/, 'ws')}${this.relayPath}`;
    const socket = new WebSocket(url, { headers: { Authorization: `Bearer ${accessToken}`, 'Kestrel-Device': deviceId }, handshakeTimeout: TIMEOUT_MS, maxPayload: 40 * 1024 * 1024 });
    let refused = false;
    socket.on('open', () => events.open());
    socket.on('message', (data, isBinary) => {
      if (!isBinary) events.message(data.toString());
    });
    socket.on('pong', () => events.pong());
    socket.on('unexpected-response', (_req, res) => {
      refused = true;
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        let body: { code?: unknown; reason?: unknown } = {};
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          // not JSON: the status says enough
        }
        events.refused(new ServiceRefusal(res.statusCode ?? 0, typeof body.code === 'string' ? body.code : 'http', typeof body.reason === 'string' ? body.reason : `The service answered ${res.statusCode}.`));
        socket.terminate();
      });
    });
    socket.on('close', (code, reason) => {
      if (!refused) events.closed(code, reason.toString());
    });
    socket.on('error', (error) => {
      if (!refused) events.error(error);
    });
    return {
      send: (text) => socket.readyState === WebSocket.OPEN && socket.send(text),
      ping: () => socket.readyState === WebSocket.OPEN && socket.ping(),
      close: (code, reason) => (socket.readyState === WebSocket.CONNECTING ? socket.terminate() : socket.close(code, reason)),
    };
  }
}
