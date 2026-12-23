import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectLink } from '@kestrel/agent-contract/connect';
import { FakeService, type FakeSocket } from './connect-fakes.ts';
import { HEARTBEAT_MS, RelayLink } from './relay-link.ts';

const STATUS_MS = 15_000;

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

function linked(status: () => Promise<string | null> = async () => 'sealed-body') {
  const service = new FakeService();
  const notices: [string, Record<string, unknown>][] = [];
  const frames: string[] = [];
  const states: ConnectLink[] = [];
  const link = new RelayLink({
    service,
    token: async () => 'access-0',
    deviceId: async () => 'd-here',
    state: (s) => states.push(s),
    signedOut: () => undefined,
    deviceGone: () => undefined,
    notice: (kind, message) => notices.push([kind, message]),
    frame: (text) => frames.push(text),
    status,
    random: () => 1,
  });
  return { service, link, notices, frames, states };
}

const welcome = (socket: FakeSocket, extra: Record<string, unknown> = {}) => {
  socket.events.open();
  socket.events.message(JSON.stringify({ service: 'welcome', deviceId: socket.deviceId, limits: {}, signInExpiresAt: new Date(Date.now() + 3_600_000).toISOString(), ...extra }));
};
const beats = (socket: FakeSocket) => socket.sent.map((t) => JSON.parse(t) as Record<string, unknown>).filter((m) => m.type === 'status');

beforeEach(() => vi.useFakeTimers({ now: new Date('2026-12-21T12:00:00Z') }));
afterEach(() => vi.useRealTimers());

describe('the status beat on the relay link', () => {
  it('sends nothing when welcome names no statusMs (an older service)', async () => {
    const { service, link } = linked();
    link.start();
    await flush();
    welcome(service.last());
    await vi.advanceTimersByTimeAsync(10 * STATUS_MS);
    expect(beats(service.last())).toEqual([]);
    expect(link.statusMs).toBeNull();
    link.stop();
  });

  it('beats every statusMs after a welcome that names it, with the sealed body only', async () => {
    const { service, link } = linked();
    link.start();
    await flush();
    const socket = service.last();
    welcome(socket, { statusMs: STATUS_MS });
    expect(link.statusMs).toBe(STATUS_MS);
    await vi.advanceTimersByTimeAsync(STATUS_MS - 1);
    expect(beats(socket)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(socket.sent.map((t) => JSON.parse(t)).filter((m) => m.type === 'status')).toEqual([{ type: 'status', body: 'sealed-body' }]);
    await vi.advanceTimersByTimeAsync(2 * STATUS_MS);
    expect(beats(socket)).toHaveLength(3);
    link.stop();
  });

  it('sends nothing on a beat with no body (no ready key), and beats on after', async () => {
    let body: string | null = null;
    const { service, link } = linked(async () => body);
    link.start();
    await flush();
    welcome(service.last(), { statusMs: STATUS_MS });
    await vi.advanceTimersByTimeAsync(STATUS_MS);
    expect(beats(service.last())).toHaveLength(0);
    body = 'now';
    await vi.advanceTimersByTimeAsync(STATUS_MS);
    expect(beats(service.last())).toHaveLength(1);
    link.stop();
  });

  it('stops when the socket closes, and the new socket beats only after its own welcome', async () => {
    const { service, link } = linked();
    link.start();
    await flush();
    const first = service.last();
    welcome(first, { statusMs: STATUS_MS });
    await vi.advanceTimersByTimeAsync(STATUS_MS);
    expect(beats(first)).toHaveLength(1);
    first.events.closed(1006, 'gone');
    await vi.advanceTimersByTimeAsync(5 * STATUS_MS);
    expect(beats(first)).toHaveLength(1);
    const second = service.last();
    expect(second).not.toBe(first);
    expect(beats(second)).toHaveLength(0);
    welcome(second, { statusMs: STATUS_MS });
    await vi.advanceTimersByTimeAsync(STATUS_MS);
    expect(beats(second)).toHaveLength(1);
    link.stop();
    await vi.advanceTimersByTimeAsync(5 * STATUS_MS);
    expect(beats(second)).toHaveLength(1);
  });

  it.each(['status-bad', 'status-too-big'])('after %s it logs one line without the body, stops beating on that socket, and the link carries on', async (code) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { service, link } = linked();
    link.start();
    await flush();
    const socket = service.last();
    welcome(socket, { statusMs: STATUS_MS });
    await vi.advanceTimersByTimeAsync(STATUS_MS);
    socket.events.message(JSON.stringify({ service: 'refused', id: null, code, reason: 'no' }));
    await vi.advanceTimersByTimeAsync(4 * STATUS_MS);
    expect(beats(socket)).toHaveLength(1);
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]?.[0])).toContain(code);
    expect(String(log.mock.calls[0]?.[0])).not.toContain('sealed-body');
    // Still the one socket, connected, and the heartbeat goes on.
    expect(service.sockets).toHaveLength(1);
    expect(socket.closedWith).toBeNull();
    expect(link.link.state).toBe('connected');
    const pings = socket.pings;
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect(socket.pings).toBe(pings + 1);
    log.mockRestore();
    link.stop();
  });

  it('status-too-often does not stop the beat or the link, and is logged once', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { service, link } = linked();
    link.start();
    await flush();
    const socket = service.last();
    welcome(socket, { statusMs: STATUS_MS });
    await vi.advanceTimersByTimeAsync(STATUS_MS);
    socket.events.message(JSON.stringify({ service: 'refused', id: null, code: 'status-too-often', reason: 'slow down' }));
    socket.events.message(JSON.stringify({ service: 'refused', id: null, code: 'status-too-often', reason: 'slow down' }));
    await vi.advanceTimersByTimeAsync(STATUS_MS);
    expect(beats(socket)).toHaveLength(2);
    expect(log).toHaveBeenCalledTimes(1);
    expect(service.sockets).toHaveLength(1);
    expect(link.link.state).toBe('connected');
    log.mockRestore();
    link.stop();
  });

  it('a status refusal while a renewal waits is not taken for the renewal refused', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { service, link } = linked();
    link.start();
    await flush();
    const socket = service.last();
    welcome(socket, { statusMs: STATUS_MS, renew: true, signInExpiresAt: new Date(Date.now() + 120_000).toISOString() });
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(socket.sent.some((t) => JSON.parse(t).service === 'renew')).toBe(true);
    socket.events.message(JSON.stringify({ service: 'refused', id: null, code: 'status-bad', reason: 'no' }));
    await flush();
    expect(service.sockets).toHaveLength(1);
    log.mockRestore();
    link.stop();
  });

  it('hands pushed statuses to the notices as service messages, never as frames', async () => {
    const { service, link, notices, frames } = linked();
    link.start();
    await flush();
    const socket = service.last();
    welcome(socket, { statusMs: STATUS_MS });
    socket.events.message(JSON.stringify({ service: 'statuses', statuses: [] }));
    socket.events.message(JSON.stringify({ service: 'status', device: 'd-mini', body: 'x', at: new Date().toISOString() }));
    expect(notices.map(([kind]) => kind).filter((k) => k !== 'welcome')).toEqual(['statuses', 'status']);
    expect(frames).toHaveLength(0);
    link.stop();
  });
});
