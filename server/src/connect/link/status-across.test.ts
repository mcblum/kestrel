// Two desks of one account: a computer's status beat, pushed by the service, is what the other holds (machine-status.ts).
import { afterEach, describe, expect, it } from 'vitest';
import type { MachineLoad } from '@kestrel/agent-contract/connect';
import { until } from '../../test-agent.ts';
import { openStatus, sealStatus } from './machine-status.ts';
import { account, closeDesks } from './two-desks.ts';

const LOAD: MachineLoad = { v: 1, cpu: 0.2, cores: 8, load1: 1.1, memTotal: 16e9, memAvailable: 8e9 };

afterEach(closeDesks);

describe("another computer's status beat", () => {
  it('a status the service pushes is held by the other desk, for loads() and its view, and another binding is not', async () => {
    const { laptop, mini, service } = await account();
    const socket = [...service.sockets].reverse().find((s) => s.deviceId === laptop.id() && s.closedWith === null)!;
    const key = mini.desk.keys.ready()!;
    const at = new Date().toISOString();
    socket.events.message(JSON.stringify({ service: 'statuses', statuses: [{ device: mini.id(), body: sealStatus(key, mini.id(), LOAD), at }] }));
    expect(laptop.desk.loads().get(mini.id())).toEqual({ load: LOAD, at: Date.parse(at), live: true });
    await until(() => laptop.desk.view().devices.find((d) => d.id === mini.id())?.beat?.load.cpu === 0.2, 'the view carries it');

    // Sealed for the laptop's id, sent as the mini's: not the mini's status.
    socket.events.message(JSON.stringify({ service: 'status', device: mini.id(), body: sealStatus(key, laptop.id(), { ...LOAD, cpu: 0.9 }), at }));
    expect(laptop.desk.loads().get(mini.id())).toBeNull();
  }, 30_000);

  it("a desk beats with its real load, sealed so the account's other desk opens it as that desk's", async () => {
    const { laptop, mini, service } = await account();
    const socket = [...service.sockets].reverse().find((s) => s.deviceId === mini.id() && s.closedWith === null)!;
    socket.events.message(JSON.stringify({ service: 'welcome', deviceId: mini.id(), limits: {}, statusMs: 1_000, signInExpiresAt: new Date(Date.now() + 3_600_000).toISOString() }));
    const beat = () => socket.sent.map((t) => JSON.parse(t) as { type?: string; body?: string }).find((m) => m.type === 'status');
    await until(() => beat() !== undefined, 'the Mac mini beats');
    const body = beat()!.body!;
    const load = openStatus((g) => laptop.desk.keys.keyFor(g), mini.id(), body);
    expect(load).toMatchObject({ v: 1 });
    expect(load!.memAvailable).toBeGreaterThan(0);
    expect(load!.memAvailable).toBeLessThanOrEqual(load!.memTotal);
    expect(openStatus((g) => laptop.desk.keys.keyFor(g), laptop.id(), body)).toBeNull();
  }, 30_000);

  it("a desk's own row in its view carries what it measured and sent, live, though the service never pushes it back", async () => {
    const { mini, service } = await account();
    const socket = [...service.sockets].reverse().find((s) => s.deviceId === mini.id() && s.closedWith === null)!;
    const own = () => mini.desk.view().devices.find((d) => d.here);
    expect(own()?.beat ?? null).toBeNull();
    socket.events.message(JSON.stringify({ service: 'welcome', deviceId: mini.id(), limits: {}, statusMs: 1_000, signInExpiresAt: new Date(Date.now() + 3_600_000).toISOString() }));
    await until(() => own()?.beat != null, "the Mac mini's own row has its beat");
    const beat = own()!.beat!;
    expect(beat.live).toBe(true);
    expect(beat.load).toMatchObject({ v: 1 });
    expect(beat.load.memAvailable).toBeLessThanOrEqual(beat.load.memTotal);
    expect(Math.abs(Date.now() - beat.at)).toBeLessThan(10_000);
    expect(mini.desk.view().statusMs).toBe(1_000);
  }, 30_000);

  it("a desk whose own beat stops, link still up and quiet, pushes its own row as not live (review, finding 2)", async () => {
    const { mini, service } = await account();
    const socket = [...service.sockets].reverse().find((s) => s.deviceId === mini.id() && s.closedWith === null)!;
    const pushed: boolean[] = [];
    mini.desk.onChange((view) => {
      const live = view.devices.find((d) => d.here)?.beat?.live;
      if (live !== undefined) pushed.push(live);
    });
    socket.events.message(JSON.stringify({ service: 'welcome', deviceId: mini.id(), limits: {}, statusMs: 1_000, signInExpiresAt: new Date(Date.now() + 3_600_000).toISOString() }));
    await until(() => pushed.includes(true), 'its own beat is pushed live');
    // The service refuses the beat: this socket sends no more, and nothing else happens on the account.
    socket.events.message(JSON.stringify({ service: 'refused', id: null, code: 'status-bad', reason: 'no' }));
    await until(() => pushed.at(-1) === false, 'its own row is pushed not live once the beat is 2.5 beats old');
    expect(socket.closedWith).toBeNull();
  }, 30_000);
});
