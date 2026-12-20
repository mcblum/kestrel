// Letting a device into the account and the encrypted channel end to end, with no network: the desk's
// Connect module (its link on a fake relay socket, the real dispatcher over a real runtime), a phone
// stand-in that keeps the account key the way the iPhone app does (the same AccountKeys and AccountJoin),
// and an in-memory relay between them that sees, and can change, every frame (account stage 1, protocol 3).
import { connectLists } from '../lists.ts';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentAdapter } from '@kestrel/agent-contract';
import { memoryPersistence } from '../../persistence/memory.ts';
import { SessionRuntime } from '../../runtime.ts';
import { memorySettings } from '../../suggestions/prefs.ts';
import { FakeAgents, type Quiescent, until, whenQuiet } from '../../test-agent.ts';
import { ServiceRefusal } from './service.ts';
import { Workspace } from '../../workspace.ts';
import { ConnectDispatcher } from '../dispatcher.ts';
import { wireElsewhere } from '../../delegate-elsewhere/wire.ts';
import { JobsService } from '../../jobs/service.ts';
import { NEVER_REMOTE } from '@kestrel/agent-contract/shared/connect-ops';
import { newIdentity, newJoinNonce, publicIdentity, signJoinWelcome, type Identity } from '../keys.ts';
import { AccountKeys, type KeysTrust } from './account-keys.ts';
import { connectRoute } from './api.ts';
import { FakeIdentity, FakeService, fakeListener, tokensFor, type FakeSocket } from './connect-fakes.ts';
import { CONNECT_PREFS_KEY, KestrelConnect, type ConnectDeps } from './connect.ts';
import { HeldApi } from './held-api.ts';
import { AccountJoin } from './join.ts';
import { JoinApi } from './join-api.ts';
import type { ServiceMethod } from './service.ts';
import { PhoneChannel, type KnownDesk } from './phone.ts';
import { memoryVault } from './vault.ts';
import { pushSource } from './push.ts';
import { heldSource } from './held.ts';
import { seenSource } from './seen-sync.ts';
import { arrangementSource } from './arrangement-sync.ts';
import { followupsSource } from './followups-sync.ts';
import { offersSource, offersWatch } from '../../remote-starts/offers.ts';
import { offersLabel } from '@kestrel/agent-contract/shared/machine-offers';
import { arrangementLabel } from '@kestrel/agent-contract/shared/arrangement';
import { seenLabel } from '@kestrel/agent-contract/shared/account-seen';
import { FollowupsService } from '../../followups/service.ts';
import { headLabel } from '@kestrel/agent-contract/shared/machines';
import { followupsLabel } from '../../shared/account-followups.ts';
import { memoryQueueStore } from './held-queue.ts';
import { openRecord, sealRecord, tagOf } from '../account-key.ts';
import { setupLabel, SETUP_RECORD_VERSION, type SetupRecord } from '@kestrel/agent-contract/shared/setup-record';
import { defaultComputer, projectOn } from '@kestrel/agent-contract/shared/start-computer';
import { createKestrelServer } from '../../http.ts';
import type { AddressInfo } from 'node:net';
import { createProject } from '../../project-store.ts';
import { keptOffWith, type ConnectJoinRequest } from '@kestrel/agent-contract/shared/connect';

const PHONE = 'phone-1';
let cleanup: Array<() => Promise<void> | void> = [];
/** Every desk of the test and its agents: what `quiet` waits out. */
let quiets: Quiescent[] = [];
/** The desks' background work waited out, then `check` must hold (test-agent.ts `whenQuiet`). */
const quiet = (check: () => boolean | Promise<boolean>, what = 'condition') => whenQuiet(check, what, ...quiets);
afterEach(async () => {
  for (const c of cleanup) await c();
  cleanup = [];
  quiets = [];
});

/** The relay: every frame goes to the device named in `to`; `tamper` changes the next phone frame on its way. */
function relay(service: FakeService) {
  const carried: string[] = [];
  const phones = new Map<string, (text: string) => void>();
  const lost: Array<(text: string) => boolean> = [];
  const wired = new Set<FakeSocket>();
  const deliver = (text: string) => {
    const to = (JSON.parse(text) as { to?: string }).to ?? '';
    const phone = phones.get(to);
    if (phone) return queueMicrotask(() => phone(text));
    const socket = [...service.sockets].reverse().find((s) => s.deviceId === to && s.closedWith === null);
    if (socket) queueMicrotask(() => socket.events.message(text));
  };
  /** Wires and welcomes every socket the desks opened since the last call. */
  const wire = () => {
    for (const socket of service.sockets) {
      if (wired.has(socket)) continue;
      wired.add(socket);
      const send = socket.send;
      socket.send = (text: string) => {
        send(text);
        carried.push(text);
        if (!lost.some((l) => l(text))) deliver(text);
      };
      service.welcome(socket, Date.now() + 3_600_000);
    }
  };
  return { carried, phones, wire, deliver, lose: (l: (text: string) => boolean) => lost.push(l) };
}

type Relay = ReturnType<typeof relay>;

/** Claude, Codex and OpenCode, each a fake adapter under its own name. */
function agents(fake: FakeAgents): Record<'claude' | 'codex' | 'opencode', AgentAdapter> {
  return { claude: fake.adapter(), codex: { ...fake.adapter(), agent: 'codex' }, opencode: { ...fake.adapter(), agent: 'opencode' } } as Record<'claude' | 'codex' | 'opencode', AgentAdapter>;
}

async function newDesk(service: FakeService, wires: Relay, name = 'Desk', setup?: ConnectDeps['setup'], account?: { subject: string; setupRequired?: boolean }) {
  const workspace = new Workspace(memoryPersistence());
  const fake = new FakeAgents();
  const runtime = new SessionRuntime(workspace, agents(fake), realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-join-'))));
  const settings = memorySettings();
  await settings.putSetting(CONNECT_PREFS_KEY, JSON.stringify({ enabled: true }));
  const tokens = tokensFor(0, Date.now(), account?.subject, account ? `${account.subject}@example.test` : undefined);
  if (account) tokens.accessToken = `access-${account.subject}`;
  const vault = memoryVault({ tokens, device: null });
  const here = name === 'Desk' ? 'your Mac' : name;
  const desk = new KestrelConnect({
    background: workspace.background,
    vault,
    identity: new FakeIdentity(),
    service,
    settings,
    remoteStarts: runtime.remoteStarts,
    computerName: name,
    listen: fakeListener().listen,
    here,
    withdrawRetryMs: 20,
    dispatch: (deviceId, send, desk) => new ConnectDispatcher({ workspace, runtime, deviceId, here, send, keptOff: () => [], ...(desk ? { desk } : {}) }),
    held: { source: heldSource(workspace, runtime, connectLists(runtime.reviewPrefs, null, null)), queue: memoryQueueStore() },
    push: { source: pushSource(workspace, runtime, null, null) },
    ...(setup ? { setup } : {}),
    ...(account ? {
      setupRequired: account.setupRequired,
      replica: workspace.account,
      projects: workspace.accountProjects,
      seen: seenSource(workspace),
      arrangement: arrangementSource(workspace),
      followups: followupsSource(workspace),
      offers: { source: offersSource(runtime, workspace, here), store: workspace.accountOffers, watch: offersWatch(runtime, workspace) },
    } : {}),
  });
  cleanup.push(() => desk.close());
  // As start-server.ts does: the funnel (@kestrel/held) reaches the account's other computers through this desk.
  cleanup.push(wireElsewhere(runtime, workspace, desk));
  quiets.push(workspace, fake);
  const count = service.sockets.length;
  await desk.start();
  await quiet(() => service.sockets.length > count, 'the desk dials');
  wires.wire();
  await quiet(() => desk.view().link.state === 'connected', 'the desk connects');
  return { workspace, runtime, fake, settings, vault, desk, socket: service.last(), id: () => desk.device()!.id };
}

/** The phone stand-in: its channel, and the key and joining it keeps as the iPhone app does. */
async function newPhone(service: FakeService, wires: Relay, id = PHONE, tamper?: { next: ((frame: Record<string, unknown>) => Record<string, unknown>) | null }) {
  const identity: Identity = newIdentity();
  service.held.addDevice(id, 'Test phone', 'phone');
  const call = (method: ServiceMethod, path: string, body?: unknown) => service.call(`token-${id}`, id, method, path, body);
  let trust: KeysTrust | null = null;
  const keys = new AccountKeys({
    api: () => new HeldApi(call),
    me: () => ({ id, name: 'Test phone', kind: 'phone', identity }),
    trust: () => trust,
    saveTrust: async (next) => void (trust = next),
    changed: () => undefined,
  });
  const channel = new PhoneChannel({
    id,
    name: 'Test phone',
    identity,
    timeoutMs: 5_000,
    send: (text) => {
      let out = text;
      if (tamper?.next) {
        out = JSON.stringify(tamper.next(JSON.parse(text)));
        tamper.next = null;
      }
      wires.deliver(out);
    },
  });
  const joining = new AccountJoin({
    api: () => new JoinApi(call),
    me: () => ({ id, name: 'Test phone', kind: 'phone', identity }),
    keys,
    hello: (to, body) => channel.sendHello(to, body),
    changed: () => undefined,
  });
  channel.onJoin((from, body) => joining.receive(from, body));
  wires.phones.set(id, (text) => channel.receive(text));
  await new JoinApi(call).putKeys(publicIdentity(identity));
  return { id, identity, keys, channel, joining };
}

type Desk = Awaited<ReturnType<typeof newDesk>>;
type Phone = Awaited<ReturnType<typeof newPhone>>;

/** The six digits the new device shows. */
const codeOn = (j: AccountJoin): string => {
  const view = j.joining();
  if (view?.state !== 'code') throw new Error(`no code is shown (${view?.state ?? 'nothing'})`);
  return view.code;
};

/** The second code the approving device shows for a request it let in (step 8a). */
const secondOn = (requests: ConnectJoinRequest[], id: string): string => {
  const request = requests.find((r) => r.id === id);
  if (request?.state !== 'showing' || !request.code) throw new Error(`no second code is shown (${request?.state ?? 'no request'})`);
  return request.code;
};

/** The phone asks, the person opens its request on the desk and types the code; the phone is shown who let it in. */
async function phoneAsksDesk(desk: Desk, phone: Phone): Promise<string> {
  await phone.joining.ask();
  await quiet(() => desk.desk.view().requests.length === 1, 'the desk hears of the request');
  const request = desk.desk.view().requests[0]!;
  expect(request).toMatchObject({ name: 'Test phone', kind: 'phone', state: 'waiting' });
  await desk.desk.openRequest(request.id);
  await quiet(() => phone.joining.joining()?.state === 'code', 'the phone shows a code');
  await quiet(() => desk.desk.view().requests[0]?.state === 'typing', 'the desk asks for the code');
  return request.id;
}

/** The desk dials again after its socket dropped; the relay wires the new socket. */
function relinker(service: FakeService, wires: Relay) {
  return async (lose?: (text: string) => boolean) => {
    if (lose) wires.lose(lose);
    const count = service.sockets.length;
    await until(() => service.sockets.length > count, 'the desk dials again');
    wires.wire();
  };
}

/** The desk alone: the account's first device. */
async function alone() {
  const service = new FakeService();
  const wires = relay(service);
  const d = await newDesk(service, wires);
  await quiet(() => d.desk.keys.ready() !== null, 'the account key is made');
  return { ...d, service, wires, carried: wires.carried, relinked: relinker(service, wires) };
}

/** The desk is the account's first device; the phone is let in by it and opens a channel to it. */
async function joined() {
  const service = new FakeService();
  const wires = relay(service);
  const tamper = { next: null as ((frame: Record<string, unknown>) => Record<string, unknown>) | null };
  const desk = await newDesk(service, wires);
  await quiet(() => desk.desk.keys.ready() !== null, 'the account key is made');
  const phone = await newPhone(service, wires, PHONE, tamper);
  const id = await phoneAsksDesk(desk, phone);
  await desk.desk.typeCode(id, codeOn(phone.joining));
  await quiet(() => phone.joining.joining()?.state === 'confirm', 'the phone asks for the second code');
  await phone.joining.confirm(secondOn(desk.desk.view().requests, id));
  expect(phone.joining.joining()).toEqual({ state: 'in', by: 'Desk' });
  const deskKeys: KnownDesk = { id: desk.id(), signing: phone.keys.member(desk.id())! };
  await phone.channel.open(deskKeys);
  return { ...desk, service, wires, phone: phone.channel, member: phone, deskKeys, carried: wires.carried, relinked: relinker(service, wires), tamperNext: (f: typeof tamper.next) => (tamper.next = f) };
}

describe('letting a phone in', () => {
  it('the desk types the code the phone shows, and the phone keeps the key once the person says yes', async () => {
    const t = await joined();
    expect(t.member.keys.ready()!.adk.equals(t.desk.keys.ready()!.adk)).toBe(true);
    await quiet(() => t.desk.view().devices.find((d) => d.id === PHONE)?.connected === true, 'the channel opens');
    expect(t.desk.view().devices).toEqual(expect.arrayContaining([expect.objectContaining({ id: PHONE, name: 'Test phone', inAccount: true })]));
    // The phone said it joined: the desk says so until Done (step 8c).
    await quiet(() => t.desk.view().requests[0]?.state === 'done', 'the desk hears the phone joined');
    expect(t.desk.view().requests).toEqual([expect.objectContaining({ name: 'Test phone', state: 'done', code: null, outcome: 'Test phone is in your account.' })]);
    t.desk.dismissRequest(t.desk.view().requests[0]!.id);
    expect(t.desk.view().requests).toEqual([]);
    expect(t.service.held.keyring!.version).toBe(2);
  });

  it('the phone is told the name the user gave the desk, and a phone renamed at the service shows by its new name (a label only)', async () => {
    const service = new FakeService();
    const wires = relay(service);
    const desk = await newDesk(service, wires);
    await quiet(() => desk.desk.keys.ready() !== null, 'the account key is made');
    await desk.desk.setComputerName('Work Laptop');
    const phone = await newPhone(service, wires);
    const id = await phoneAsksDesk(desk, phone);
    await desk.desk.typeCode(id, codeOn(phone.joining));
    await quiet(() => phone.joining.joining()?.state === 'confirm', 'the phone asks for the second code');
    expect(phone.joining.joining()).toMatchObject({ by: 'Work Laptop' });
    await phone.joining.confirm(secondOn(desk.desk.view().requests, id));
    expect(phone.joining.joining()).toEqual({ state: 'in', by: 'Work Laptop' });
    // Renaming the phone changes nothing about trust: it stays in the keyring under its id.
    await desk.desk.renameDevice(PHONE, 'Pocket');
    expect(desk.desk.view().devices.find((d) => d.id === PHONE)).toMatchObject({ name: 'Pocket', inAccount: true });
    expect(desk.desk.keys.member(PHONE)).not.toBeNull();
  });

  it('a wrong code is refused with tries left, and the right one still works', async () => {
    const service = new FakeService();
    const wires = relay(service);
    const desk = await newDesk(service, wires);
    await quiet(() => desk.desk.keys.ready() !== null, 'the account key is made');
    const phone = await newPhone(service, wires);
    const id = await phoneAsksDesk(desk, phone);
    const right = codeOn(phone.joining).replace(/\D/g, '');
    const wrong = right === '000000' ? '000001' : '000000';
    await expect(desk.desk.typeCode(id, wrong)).rejects.toThrow('2 tries left');
    expect(desk.desk.view().requests[0]).toMatchObject({ wrong: 1, problem: expect.stringContaining('not the code') });
    await desk.desk.typeCode(id, right);
    await quiet(() => phone.joining.joining()?.state === 'confirm', 'the welcome');
  });

  it('three wrong codes refuse the request, and the phone is told', async () => {
    const service = new FakeService();
    const wires = relay(service);
    const desk = await newDesk(service, wires);
    await quiet(() => desk.desk.keys.ready() !== null, 'the account key is made');
    const phone = await newPhone(service, wires);
    const id = await phoneAsksDesk(desk, phone);
    const wrong = codeOn(phone.joining).replace(/\D/g, '') === '000000' ? '000001' : '000000';
    await expect(desk.desk.typeCode(id, wrong)).rejects.toThrow();
    await expect(desk.desk.typeCode(id, wrong)).rejects.toThrow();
    await expect(desk.desk.typeCode(id, wrong)).rejects.toThrow('third wrong code');
    await quiet(() => phone.joining.joining()?.state === 'ended', 'the phone hears');
    expect(phone.joining.joining()).toMatchObject({ reason: expect.stringContaining('Three wrong codes') });
    expect(service.held.copies.has(PHONE)).toBe(false);
    expect(service.held.joins.size).toBe(0);
  });

  it('Not me refuses it, and nothing is given', async () => {
    const service = new FakeService();
    const wires = relay(service);
    const desk = await newDesk(service, wires);
    await quiet(() => desk.desk.keys.ready() !== null, 'the account key is made');
    const phone = await newPhone(service, wires);
    await phone.joining.ask();
    await quiet(() => desk.desk.view().requests.length === 1, 'the request');
    const answer = await connectRoute(['api', 'connect', 'requests', desk.desk.view().requests[0]!.id, 'refuse'], 'POST', async () => ({}), desk.desk);
    expect(answer).toMatchObject({ status: 200, body: { requests: [] } });
    expect(service.held.copies.has(PHONE)).toBe(false);
  });

  it('a relay that swaps the phone’s reveal is caught by the commitment, and nothing is given', async () => {
    const service = new FakeService();
    const wires = relay(service);
    const tamper = { next: null as ((frame: Record<string, unknown>) => Record<string, unknown>) | null };
    const desk = await newDesk(service, wires);
    await quiet(() => desk.desk.keys.ready() !== null, 'the account key is made');
    const phone = await newPhone(service, wires, PHONE, tamper);
    await phone.joining.ask();
    await quiet(() => desk.desk.view().requests.length === 1, 'the request');
    const swapped = publicIdentity(newIdentity());
    tamper.next = (frame) => {
      const body = frame.body as { join: Record<string, unknown> };
      return { ...frame, body: { join: { ...body.join, keys: swapped } } };
    };
    await desk.desk.openRequest(desk.desk.view().requests[0]!.id);
    await quiet(() => desk.desk.view().requests.length === 0, 'the request is refused');
    expect(service.held.copies.has(PHONE)).toBe(false);
  });

  it('a second device that opens the request is told it is taken', async () => {
    const service = new FakeService();
    const wires = relay(service);
    const desk = await newDesk(service, wires);
    await quiet(() => desk.desk.keys.ready() !== null, 'the account key is made');
    const other = await newDesk(service, wires, 'Mac mini');
    const phone = await newPhone(service, wires);
    // The Mac mini is let in first, by the desk.
    const miniId = await (async () => {
      await quiet(() => desk.desk.view().requests.length === 1, 'the Mac mini asks on its own');
      const id = desk.desk.view().requests[0]!.id;
      await desk.desk.openRequest(id);
      await quiet(() => other.desk.view().joining?.state === 'code', 'the Mac mini shows a code');
      await desk.desk.typeCode(id, (other.desk.view().joining as { code: string }).code);
      await quiet(() => other.desk.view().joining?.state === 'confirm', 'the Mac mini asks');
      await other.desk.confirmJoin(secondOn(desk.desk.view().requests, id));
      return other.id();
    })();
    expect(other.desk.view().keys.state).toBe('ready');
    await phone.joining.ask();
    const waiting = (d: Desk) => d.desk.view().requests.filter((r) => r.state !== 'showing' && r.state !== 'done');
    await quiet(() => waiting(desk).length === 1 && waiting(other).length === 1, 'both hear');
    const id = waiting(desk)[0]!.id;
    await desk.desk.openRequest(id);
    await quiet(() => phone.joining.joining()?.state === 'code', 'the phone revealed to the desk');
    await other.desk.openRequest(id);
    await quiet(() => other.desk.view().requests[0]?.state === 'waiting' && other.desk.view().requests[0]?.problem !== null, 'the Mac mini is told');
    expect(other.desk.view().requests[0]!.problem).toContain('already being let in');
    void miniId;
  });

  it('a welcome from a device the phone did not reveal to is ignored', async () => {
    const service = new FakeService();
    const wires = relay(service);
    const desk = await newDesk(service, wires);
    await quiet(() => desk.desk.keys.ready() !== null, 'the account key is made');
    const phone = await newPhone(service, wires);
    await phoneAsksDesk(desk, phone);
    const request = phone.joining.joining();
    phone.joining.receive('stranger', { step: 'welcome', id: service.held.joins.keys().next().value, generation: 1, keyringVersion: 2, signature: 'x'.repeat(86) });
    expect(phone.joining.joining()).toEqual(request);
  });

  it('the second code: a wrong one leaves tries, three discard the key, and nothing is kept', async () => {
    const service = new FakeService();
    const wires = relay(service);
    const desk = await newDesk(service, wires);
    await quiet(() => desk.desk.keys.ready() !== null, 'the account key is made');
    const phone = await newPhone(service, wires);
    const id = await phoneAsksDesk(desk, phone);
    await desk.desk.typeCode(id, codeOn(phone.joining));
    await quiet(() => phone.joining.joining()?.state === 'confirm', 'the phone asks');
    const second = secondOn(desk.desk.view().requests, id);
    const wrong = second.replace(/\D/g, '') === '000000' ? '000001' : '000000';
    await expect(phone.joining.confirm(wrong)).rejects.toThrow('2 tries left');
    expect(phone.joining.joining()).toMatchObject({ state: 'confirm', by: 'Desk', wrong: 1 });
    await expect(phone.joining.confirm(wrong)).rejects.toThrow('1 try left');
    await expect(phone.joining.confirm(wrong)).rejects.toThrow('did not keep the key');
    expect(phone.keys.ready()).toBeNull();
    // Step 8b: the phone deleted its copy, told the desk, and the desk withdrew it from the keyring without a rotation.
    expect(service.held.copies.has(PHONE)).toBe(false);
    await quiet(() => service.held.withdrawn.includes(PHONE), 'the desk withdraws the phone');
    await quiet(() => desk.desk.keys.member(PHONE) === null, 'the desk no longer trusts the phone');
    expect(service.held.generation).toBe(1);
    await quiet(() => desk.desk.view().requests[0]?.state === 'done', 'the desk says what happened');
    expect(desk.desk.view().requests[0]!.outcome).toBe('Test phone was not let in: the second code typed there was wrong.');
    expect(phone.joining.joining()).toMatchObject({ state: 'ended', reason: expect.stringContaining('someone has your sign-in') });
    await expect(phone.joining.confirm(second)).rejects.toThrow('Nothing is waiting');
    // It can ask again from the start.
    await phone.joining.ask();
    expect(phone.joining.joining()).toMatchObject({ state: 'asking' });
  });

  it('cancelling at the second code keeps nothing; the desk stops showing it when told', async () => {
    const service = new FakeService();
    const wires = relay(service);
    const desk = await newDesk(service, wires);
    await quiet(() => desk.desk.keys.ready() !== null, 'the account key is made');
    const phone = await newPhone(service, wires);
    const id = await phoneAsksDesk(desk, phone);
    await desk.desk.typeCode(id, codeOn(phone.joining));
    await quiet(() => phone.joining.joining()?.state === 'confirm', 'the phone asks');
    await phone.joining.cancel();
    expect(phone.keys.ready()).toBeNull();
    expect(phone.joining.joining()).toMatchObject({ state: 'ended' });
    await quiet(() => desk.desk.view().requests[0]?.outcome === 'Test phone was not let in: it was cancelled there.', 'the desk hears');
    await quiet(() => service.held.withdrawn.includes(PHONE), 'withdrawn');
    const answer = await connectRoute(['api', 'connect', 'requests', id, 'dismiss'], 'POST', async () => ({}), desk.desk);
    expect(answer).toMatchObject({ status: 200, body: { requests: [] } });
  });

  it('a relay that plays the approver gets as far as a welcome, and no further: the phone waits for a code nobody showed the person', async () => {
    const service = new FakeService();
    const wires = relay(service);
    const desk = await newDesk(service, wires);
    await quiet(() => desk.desk.keys.ready() !== null, 'the account key is made');
    const phone = await newPhone(service, wires);
    await phone.joining.ask();
    const id = [...service.held.joins.keys()][0]!;
    // The relay opens the request itself, works out the first code (it has both nonces) and welcomes with its own key.
    const rogue = newIdentity();
    const rogueNonce = newJoinNonce();
    const sent: Record<string, unknown>[] = [];
    wires.phones.set('rogue', (text) => sent.push(JSON.parse(text)));
    phone.joining.receive('rogue', { step: 'open', id, nonce: rogueNonce.toString('base64url'), keys: publicIdentity(rogue), name: 'Desk' });
    await quiet(() => sent.length === 1, 'the phone reveals to whoever opened first');
    const signature = signJoinWelcome(rogue, id, PHONE, 'rogue', publicIdentity(phone.identity), 1, 2);
    phone.joining.receive('rogue', { step: 'welcome', id, generation: 1, keyringVersion: 2, signature });
    expect(phone.joining.joining()).toMatchObject({ state: 'confirm', by: 'Desk' });
    // The person's own desk never opened this request, so it shows no second code to type.
    expect(desk.desk.view().requests.find((r) => r.id === id)?.state).toBe('waiting');
    await expect(phone.joining.confirm('000000')).rejects.toThrow('2 tries left');
    expect(phone.keys.ready()).toBeNull();
  });
});

describe('a grant the new device did not keep (step 8b)', () => {
  it('a declined that the phone did not sign is ignored, and nothing is withdrawn', async () => {
    const service = new FakeService();
    const wires = relay(service);
    const desk = await newDesk(service, wires);
    await quiet(() => desk.desk.keys.ready() !== null, 'the account key is made');
    const phone = await newPhone(service, wires);
    const id = await phoneAsksDesk(desk, phone);
    await desk.desk.typeCode(id, codeOn(phone.joining));
    await quiet(() => phone.joining.joining()?.state === 'confirm', 'the phone asks');
    wires.deliver(JSON.stringify({ v: 3, from: PHONE, to: desk.id(), kind: 'hello', id: 'forged', body: { join: { step: 'declined', id, reason: 'cancelled', signature: 'A'.repeat(86) } } }));
    await new Promise((r) => setTimeout(r, 20));
    expect(desk.desk.view().requests[0]).toMatchObject({ state: 'showing' });
    expect(service.held.withdrawn).toEqual([]);
  });

  it('with the desk away, the phone’s discarded copy is withdrawn at the desk’s next sync', async () => {
    const service = new FakeService();
    const wires = relay(service);
    const desk = await newDesk(service, wires);
    await quiet(() => desk.desk.keys.ready() !== null, 'the account key is made');
    const phone = await newPhone(service, wires);
    const id = await phoneAsksDesk(desk, phone);
    await desk.desk.typeCode(id, codeOn(phone.joining));
    await quiet(() => phone.joining.joining()?.state === 'confirm', 'the phone asks');
    wires.lose(() => true); // the desk hears nothing more
    wires.phones.delete(PHONE);
    await phone.joining.cancel();
    expect(service.held.copies.has(PHONE)).toBe(false);
    expect(service.held.withdrawn).toEqual([]);
    await desk.desk.keys.sync();
    expect(service.held.withdrawn).toEqual([PHONE]);
    expect(service.held.generation).toBe(1);
  });

  it('a computer closed part-way through comes back out of the account and asks again', async () => {
    const service = new FakeService();
    const wires = relay(service);
    const phone = await newPhone(service, wires);
    const first = await newDesk(service, wires);
    await quiet(() => first.desk.keys.ready() !== null, 'the account key is made');
    const mini = await newDesk(service, wires, 'Mac mini');
    await quiet(() => first.desk.view().requests.length === 1, 'the Mac mini asks');
    const id = first.desk.view().requests[0]!.id;
    await first.desk.openRequest(id);
    await quiet(() => mini.desk.view().joining?.state === 'code', 'a code');
    await first.desk.typeCode(id, (mini.desk.view().joining as { code: string }).code);
    await quiet(() => mini.desk.view().joining?.state === 'confirm', 'the Mac mini asks for the second code');
    expect(service.held.copies.has(mini.id())).toBe(true);
    // Closed before the second code was typed: what it was told is gone; it starts again from what the service holds.
    await mini.desk.close();
    const again = new KestrelConnect({ vault: mini.vault, identity: new FakeIdentity(), service, settings: mini.settings, computerName: 'Mac mini', listen: fakeListener().listen, here: 'Mac mini', dispatch: () => null as never });
    cleanup.push(() => again.close());
    quiets.push(again);
    const count = service.sockets.length;
    await again.start();
    await quiet(() => service.sockets.length > count, 'it dials');
    wires.wire();
    await quiet(() => !service.held.copies.has(mini.id()), 'it deletes the copy it cannot open');
    await quiet(() => again.view().joining?.state === 'asking', 'it asks again');
    expect(again.view().keys.state).toBe('locked');
    await first.desk.keys.sync();
    expect(service.held.withdrawn).toContain(mini.id());
    void phone;
  });
});

describe('letting a computer in', () => {
  it('a new computer asks on its own when it finds an account key it does not hold, and is let in by the phone', async () => {
    const service = new FakeService();
    const wires = relay(service);
    const first = await newDesk(service, wires);
    await quiet(() => first.desk.keys.ready() !== null, 'the account key is made');
    const phone = await newPhone(service, wires);
    const id = await phoneAsksDesk(first, phone);
    await first.desk.typeCode(id, codeOn(phone.joining));
    await quiet(() => phone.joining.joining()?.state === 'confirm', 'the phone asks');
    await phone.joining.confirm(secondOn(first.desk.view().requests, id));

    const mini = await newDesk(service, wires, 'Mac mini');
    await quiet(() => mini.desk.view().joining?.state === 'asking', 'the Mac mini asks to join');
    expect(mini.desk.view().keys.state).toBe('locked');
    await phone.joining.refresh();
    const request = phone.joining.requests().find((r) => r.name === 'Mac mini')!;
    phone.joining.open(request.id);
    await quiet(() => mini.desk.view().joining?.state === 'code', 'the Mac mini shows a code');
    await phone.joining.type(request.id, (mini.desk.view().joining as { code: string }).code);
    await quiet(() => mini.desk.view().joining?.state === 'confirm', 'the Mac mini asks');
    expect(mini.desk.view().joining).toEqual({ state: 'confirm', by: 'Test phone', wrong: 0, problem: null });
    const second = secondOn(phone.joining.requests(), request.id);
    const answer = await connectRoute(['api', 'connect', 'join', 'confirm'], 'POST', async () => ({ code: second }), mini.desk);
    expect(answer).toMatchObject({ status: 200, body: { keys: { state: 'ready' }, joining: { state: 'in', by: 'Test phone' } } });

    // The phone reaches the new computer, which knows it from the keyring.
    await phone.keys.sync();
    await phone.channel.open({ id: mini.id(), signing: phone.keys.member(mini.id())! });
    expect(await phone.channel.request('state.read', {})).toMatchObject({ ok: true });
  });

  it('a computer not yet in the account takes no connections', async () => {
    const service = new FakeService();
    const wires = relay(service);
    const first = await newDesk(service, wires);
    await quiet(() => first.desk.keys.ready() !== null, 'the account key is made');
    const mini = await newDesk(service, wires, 'Mac mini');
    const phone = await newPhone(service, wires);
    await expect(phone.channel.open({ id: mini.id(), signing: publicIdentity(newIdentity()).signing })).rejects.toThrow('Mac mini cannot take connections until it is let into your account');
  });

  it('the join routes refuse what does not fit', async () => {
    const service = new FakeService();
    const wires = relay(service);
    const desk = await newDesk(service, wires);
    await quiet(() => desk.desk.keys.ready() !== null, 'the account key is made');
    const route = (parts: string[], body: Record<string, unknown> = {}) => connectRoute(['api', 'connect', ...parts], 'POST', async () => body, desk.desk);
    expect(await route(['join'])).toEqual({ status: 409, body: { error: 'This computer is in your account already.' } });
    expect(await route(['join', 'confirm'], { code: 123456 })).toMatchObject({ status: 400 });
    expect(await route(['join', 'confirm'], { code: '123456' })).toEqual({ status: 409, body: { error: 'Nothing is waiting to be confirmed.' } });
    expect(await route(['join', 'cancel'])).toEqual({ status: 409, body: { error: 'Nothing is waiting to be confirmed.' } });
    expect(await route(['requests', 'nope', 'dismiss'])).toMatchObject({ status: 409 });
    expect(await route(['requests', 'nope', 'open'])).toMatchObject({ status: 409, body: { error: expect.stringContaining('has ended') } });
    expect(await route(['requests', 'nope', 'code'], {})).toMatchObject({ status: 400 });
  });
});

// A desktop's Try job on a worker node was refused with "Ask for a job test run from a computer.": the node let the
// desktop's channel in by the keyring it last accepted, but read the desktop's kind only from an open account key.
describe('a desk-only request while the account key here is not open', () => {
  async function twoComputers() {
    const service = new FakeService();
    const wires = relay(service);
    const laptop = await newDesk(service, wires, 'Laptop');
    await quiet(() => laptop.desk.keys.ready() !== null, 'the account key is made');
    const node = await newDesk(service, wires, 'Worker node');
    await quiet(() => laptop.desk.view().requests.length === 1, 'the worker asks on its own');
    const id = laptop.desk.view().requests[0]!.id;
    await laptop.desk.openRequest(id);
    await quiet(() => node.desk.view().joining?.state === 'code', 'the worker shows a code');
    await laptop.desk.typeCode(id, (node.desk.view().joining as { code: string }).code);
    await quiet(() => node.desk.view().joining?.state === 'confirm', 'the worker asks');
    await node.desk.confirmJoin(secondOn(laptop.desk.view().requests, id));
    await quiet(() => node.desk.keys.ready() !== null, 'the worker holds the key');
    const jobs = new JobsService(node.workspace.jobs, () => node.id());
    jobs.preflightHere = async (jobId) => [{ check: jobId, ok: true, detail: 'Ready' }];
    const ran: string[] = [];
    jobs.runHere = async (jobId, runId) => (ran.push(`${jobId}:${runId}`), { sessionId: 's-1' });
    node.runtime.jobActions = jobs;
    return { service, laptop, node, ran };
  }

  /** The worker as one from before kinds were stored, its key closed, and its next key read held until `open()`. */
  function heldKeyRead(node: Desk, confirmKindMs: number) {
    const data = (node.desk as unknown as { data: { keys: KeysTrust } }).data;
    data.keys = { ...data.keys, devices: data.keys.devices.map(({ id, signing }) => ({ id, signing })) };
    (node.desk as unknown as { deps: ConnectDeps }).deps.confirmKindMs = confirmKindMs;
    node.desk.keys.reset();
    const keys = node.desk.keys;
    const realSync = keys.sync.bind(keys);
    let open!: () => void;
    let asked = false;
    const gate = new Promise<void>((resolve) => (open = resolve));
    let read: Promise<void> | null = null;
    keys.sync = () => ((asked = true), (read ??= gate.then(realSync)));
    return { asked: () => asked, open: async () => { open(); await read; } };
  }

  it('a desktop of the keyring last accepted is still a computer, by the kinds the protected store kept', async () => {
    const { laptop, node } = await twoComputers();
    node.desk.keys.reset();
    expect(node.desk.keys.ready()).toBeNull();
    const answer = await laptop.desk.remote.ask(node.id(), 'job.preflight', { jobId: 'health' });
    expect(answer).toEqual({ ok: true, result: [{ check: 'health', ok: true, detail: 'Ready' }] });
  });

  it('with a store kept before kinds were, the key is opened again and the desktop is let through, never told it is a phone', async () => {
    const { laptop, node } = await twoComputers();
    const data = (node.desk as unknown as { data: { keys: KeysTrust } }).data;
    data.keys = { ...data.keys, devices: data.keys.devices.map(({ id, signing }) => ({ id, signing })) };
    node.desk.keys.reset();
    const answer = await laptop.desk.remote.ask(node.id(), 'job.preflight', { jobId: 'health' });
    expect(answer).toEqual({ ok: true, result: [{ check: 'health', ok: true, detail: 'Ready' }] });
    expect(answer).not.toMatchObject({ reason: NEVER_REMOTE['job.preflight'] });
    expect(node.desk.keys.ready()).not.toBeNull();
  });

  it('a key read slower than the asker waits is refused in time, and the job never starts after it', async () => {
    const { laptop, node, ran } = await twoComputers();
    const held = heldKeyRead(node, 50);
    const answer = await laptop.desk.remote.ask(node.id(), 'job.run', { jobId: 'health', runId: 'test-1' });
    expect(answer).toEqual({ ok: false, reached: true, reason: expect.stringContaining('has not opened your account key in time') });
    await held.open();
    expect(node.desk.keys.ready()).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ran).toEqual([]);
  });

  it('a desktop removed here while the key read is under way is refused, and no job starts', async () => {
    const { service, laptop, node, ran } = await twoComputers();
    const held = heldKeyRead(node, 5_000);
    const asked = laptop.desk.remote.ask(node.id(), 'job.run', { jobId: 'health', runId: 'test-1' });
    // The request is held on the key read, a tracked wait, so `quiet` would wait for it.
    await until(() => held.asked(), 'the request waits on the key');
    // The service cannot be told, so the keyring still lists the desktop: only this computer's removal stops it.
    service.removeDevice = async () => { throw new Error('Connect is down'); };
    await expect(node.desk.removeDevice(laptop.id())).rejects.toThrow('can no longer reach this computer');
    await held.open();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ran).toEqual([]);
    // The removed desktop's channel is gone, so it hears nothing back; whatever it ends with, it is not a run.
    void asked.then((answer) => expect(answer.ok).toBe(false), () => undefined);
  });
});

describe('the channel', () => {
  it('carries requests to the dispatcher and back, and the relay sees only ciphertext', async () => {
    const { phone, workspace, runtime, fake, carried } = await joined();
    fake.script = (turn) => {
      fake.hold = true;
      turn.emit({ type: 'needs-input', request: { id: 'ask-1', kind: 'approval', title: 'Run the secret command', detail: 'make', tool: 'Bash', options: [{ id: 'allow', label: 'Allow', role: 'allow' }, { id: 'deny', label: 'Deny', role: 'deny' }] } });
    };
    const session = await runtime.start({ agent: 'claude', projectId: null, prompt: 'deploy the secret project' });
    await quiet(() => runtime.overlay(session.id)?.messages.some((m) => m.input && !m.input.resolved) ?? false, 'a card');

    const state = await phone.request('state.read', {});
    expect(state).toMatchObject({ ok: true, result: { sessions: [expect.objectContaining({ id: session.id })] } });
    void workspace;
    const read = await phone.request('session.read', { sessionId: session.id });
    expect(read.ok && JSON.stringify(read.result)).toContain('Run the secret command');
    expect(await phone.request('session.answer', { sessionId: session.id, requestId: 'ask-1', optionId: 'allow' })).toEqual({ ok: true, result: { answered: true } });
    expect(await phone.request('session.rename', {})).toMatchObject({ ok: false, reason: expect.stringContaining('renamed at the desk') });

    const relayed = carried.join('\n');
    expect(relayed).not.toContain('secret');
    expect(relayed).not.toContain(session.id);
  });

  it('refuses a tampered frame and drops it; the real phone carries on', async () => {
    const { desk, phone, tamperNext } = await joined();
    tamperNext((frame) => {
      const body = Buffer.from(String(frame.body), 'base64url');
      body.writeUInt8(body.readUInt8(body.length - 1) ^ 1, body.length - 1);
      return { ...frame, body: body.toString('base64url') };
    });
    expect(await phone.request('state.read', {})).toEqual({ ok: false, reason: 'A frame could not be read and was ignored. Try again.' });
    expect(desk.view().devices.find((d) => d.id === PHONE)?.connected).toBe(true);
    expect(await phone.request('state.read', {})).toMatchObject({ ok: true });
  });

  it('refuses a frame replayed by the relay', async () => {
    const { phone, carried } = await joined();
    const frame = phone.sealedRequest('state.read', {});
    phone.sendRaw(frame);
    await quiet(() => carried.some((t) => t.includes('"replyTo"')), 'the first answer');
    const answers = carried.length;
    phone.sendRaw(frame);
    await quiet(() => carried.length > answers, 'the second answer');
    expect(JSON.parse(carried.at(-1)!).body).toEqual({ ok: false, reason: 'A frame could not be read and was ignored. Try again.' });
  });

  it('refuses a recorded hello replayed by the relay, and keeps the real channel', async () => {
    const t = await joined();
    let hello: Record<string, unknown> | null = null;
    t.tamperNext((frame) => ((hello = frame), frame));
    await t.phone.open(t.deskKeys);
    const before = t.carried.length;
    t.wires.deliver(JSON.stringify(hello));
    await quiet(() => t.carried.length > before, 'the desk answers');
    expect(t.carried.at(-1)).toContain('stale');
    expect(await t.phone.request('state.read', {})).toMatchObject({ ok: true });
  });

  it('a frame of another protocol version is refused in the clear and never reaches the dispatcher', async () => {
    const { phone, carried } = await joined();
    phone.sendRaw({ v: 99, from: PHONE, to: 'device-1', kind: 'request', id: 'x1', body: { op: 'state.read', args: {} } });
    await quiet(() => carried.at(-1)?.includes('"replyTo":"x1"') ?? false, 'the refusal');
    expect(JSON.parse(carried.at(-1)!).body).toEqual({ ok: false, reason: expect.stringContaining('Update Kestrel on your Mac') });
  });

  it('refuses a device that is not in the account, in plain words and nothing else', async () => {
    const t = await joined();
    const stranger = new PhoneChannel({ id: 'stranger', name: 'x', identity: newIdentity(), timeoutMs: 2_000, send: (text) => t.wires.deliver(text) });
    t.wires.phones.set('stranger', (text) => stranger.receive(text));
    await expect(stranger.open({ id: t.id(), signing: publicIdentity(newIdentity()).signing })).rejects.toThrow('Your Mac does not know this device');
    const sealed = t.phone.sealedRequest('state.read', {});
    stranger.sendRaw({ ...sealed, from: 'stranger' });
    await quiet(() => t.carried.at(-1)?.includes('"to":"stranger"') ?? false, 'the refusal');
    expect(t.carried.at(-1)).toContain('does not know this device');
  });

  it('runs a Claude, a Codex and an OpenCode session’s card from the phone', async () => {
    const t = await joined();
    t.fake.script = (turn) => {
      t.fake.hold = true;
      turn.emit({ type: 'needs-input', request: { id: 'ask-1', kind: 'approval', title: 'Run it', detail: 'make', tool: 'Bash', options: [{ id: 'allow', label: 'Allow', role: 'allow' }, { id: 'deny', label: 'Deny', role: 'deny' }] } });
    };
    for (const agent of ['claude', 'codex', 'opencode'] as const) {
      const session = await t.runtime.start({ agent, projectId: null, prompt: `work in ${agent}` });
      await quiet(() => t.runtime.overlay(session.id)?.messages.some((m) => m.input && !m.input.resolved) ?? false, `a ${agent} card`);
      const state = await t.phone.request('state.read', {});
      expect(state).toMatchObject({ ok: true, result: { sessions: expect.arrayContaining([expect.objectContaining({ id: session.id, agent })]) } });
      expect(await t.phone.request('session.answer', { sessionId: session.id, requestId: 'ask-1', optionId: 'allow' })).toEqual({ ok: true, result: { answered: true } });
    }
  });
});

describe('the desk’s link drops under a live phone channel', () => {
  // 2026-11-23: an edge restart closed the desk's socket (1006). The desk drops every channel with its
  // link; when it is back it tells each phone to say hello again, and the phone reads the state anew.
  it('the phone is told to say hello again when the desk is back, and then reads the state', async () => {
    const { phone, socket, relinked, desk, runtime, carried } = await joined();
    const session = await runtime.start({ agent: 'claude', projectId: null, prompt: 'write the release notes' });
    expect(await phone.request('session.watch', { sessionId: session.id })).toMatchObject({ ok: true });
    socket.events.closed(1006, '');
    expect(desk.view().devices.find((d) => d.id === PHONE)?.connected).not.toBe(true);
    await relinked();
    await quiet(() => phone.reopening !== null, 'the desk tells the phone');
    expect(phone.lastBye).toContain('Say hello again');
    await phone.reopening;
    expect(desk.view().devices.find((d) => d.id === PHONE)?.connected).toBe(true);
    const state = await phone.request('state.read', {});
    expect(state).toMatchObject({ ok: true, result: { sessions: [expect.objectContaining({ id: session.id })] } });
    // Nothing sealed under the old channel crossed the new socket: the first frame after it is the bye.
    const afterDrop = carried.slice(carried.findIndex((t) => t.includes('"again":true')));
    expect(JSON.parse(afterDrop[0]!)).toMatchObject({ kind: 'bye', body: { again: true } });
  });

  it('a request on a channel the desk no longer has is answered, and the phone is told to say hello again', async () => {
    const { phone, socket, relinked } = await joined();
    socket.events.closed(1006, '');
    // The bye the desk sends when it is back is lost on the way: the phone still holds its old channel.
    let lostOne = false;
    await relinked((text) => !lostOne && text.includes('"again":true') && (lostOne = true));
    expect(lostOne).toBe(true);
    expect(await phone.request('state.read', {})).toEqual({ ok: false, reason: 'Say hello again first: the connection to this computer was renewed.' });
    await quiet(() => phone.reopening !== null, 'the desk tells the phone');
    await phone.reopening;
    expect(await phone.request('state.read', {})).toMatchObject({ ok: true });
  });
});

/** Well under any timer the link keeps, and well over one turn of the event loop on a busy machine. */
const NO_TIMER_MS = 1000;

describe('a phone comes back on a new socket (2026-11-24: the Mac shows offline for up to a minute)', () => {
  /** Frames the desk sent to the phone after `from` (an index into `carried`). */
  const toPhone = (carried: string[], from: number) => carried.slice(from).map((t) => JSON.parse(t) as { from: string; to: string; kind: string; body: unknown }).filter((f) => f.to === PHONE);

  it('a hello on the new socket, while the desk still holds the old channel, is answered with one hello and at once', async () => {
    const { phone, deskKeys, carried, desk } = await joined();
    // The phone was put away and opened again: its relay socket is new, and it says hello with fresh keys.
    const before = carried.length;
    const started = performance.now();
    await phone.open(deskKeys);
    const helloMs = performance.now() - started;
    expect(toPhone(carried, before).map((f) => [f.kind, Object.keys(f.body as object)])).toEqual([['hello', ['session']]]);
    expect(desk.view().devices.find((d) => d.id === PHONE)?.connected).toBe(true);
    const asked = performance.now();
    expect(await phone.request('state.read', {})).toMatchObject({ ok: true });
    const stateMs = performance.now() - asked;
    // Nothing waits on a timer: both are one turn of the desk's event loop. The timers this guards against are
    // seconds long (the Mac showed offline for up to a minute), so the bound leaves room for a loaded CI runner,
    // where the whole suite runs at once and 100 ms was missed by 10.
    expect(helloMs).toBeLessThan(NO_TIMER_MS);
    expect(stateMs).toBeLessThan(NO_TIMER_MS);
  });

  it('a request on the old channel from the new socket needs no hello: the channel does not belong to a socket', async () => {
    const { phone, carried } = await joined();
    const before = carried.length;
    expect(await phone.request('state.read', {})).toMatchObject({ ok: true });
    expect(toPhone(carried, before).map((f) => f.kind)).toEqual(['response']);
  });

  it('a hello replayed or sent twice is refused as stale in one hello frame, and the next fresh hello is taken at once', async () => {
    const { phone, deskKeys, carried, tamperNext } = await joined();
    let replay: Record<string, unknown> | null = null;
    tamperNext((frame) => (replay = frame));
    await phone.open(deskKeys);
    const before = carried.length;
    phone.sendRaw(replay!);
    await quiet(() => toPhone(carried, before).length > 0, 'an answer');
    expect(toPhone(carried, before).map((f) => [f.kind, f.body])).toEqual([['hello', { refused: 'That connection request is stale. Check the clock on this device and connect again.' }]]);
    await phone.open(deskKeys);
    expect(await phone.request('state.read', {})).toMatchObject({ ok: true });
  });

  it('the desk’s own renewal keeps every channel and sends phones nothing', async () => {
    const { phone, deskKeys, carried, service, wires, desk, socket } = await joined();
    const sockets = service.sockets.length;
    const states: string[] = [];
    const stop = setInterval(() => states.push(desk.view().link.state), 1);
    // The sign-in has a minute and a little left: the desk renews its socket now.
    service.welcome(socket, Date.now() + 60_000 + 20);
    await until(() => service.sockets.length > sockets, 'the desk renews');
    const before = carried.length;
    wires.wire();
    await quiet(() => socket.closedWith !== null, 'the old socket is let go');
    clearInterval(stop);
    expect(new Set(states)).toEqual(new Set(['connected']));
    expect(toPhone(carried, before)).toEqual([]);
    // The phone, which may have been away all along, carries on with the channel it had, or a new one.
    expect(await phone.request('state.read', {})).toMatchObject({ ok: true });
    await phone.open(deskKeys);
    expect(await phone.request('state.read', {})).toMatchObject({ ok: true });
  });

  // The relay routes a frame to the old socket just before the new one replaces it, and it reaches the desk
  // after the desk switched: the desk reads the old socket until it has closed, so the frame is answered.
  it('a hello that reaches the old socket just after the renewal is still answered', async () => {
    const { phone, deskKeys, carried, service, wires, socket, tamperNext } = await joined();
    const sockets = service.sockets.length;
    service.welcome(socket, Date.now() + 60_000 + 20);
    await until(() => service.sockets.length > sockets, 'the desk renews');
    wires.wire();
    await quiet(() => socket.closedWith !== null, 'the desk switched to the new socket');
    // The relay routed the hello to the old socket before the new one replaced it; it lands now.
    let hello: Record<string, unknown> | null = null;
    tamperNext((frame) => ((hello = frame), { ...frame, to: 'nobody' }));
    const before = carried.length;
    void phone.open(deskKeys).catch(() => undefined);
    await quiet(() => hello !== null, 'the phone says hello');
    socket.events.message(JSON.stringify(hello));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(toPhone(carried, before).map((f) => f.kind)).toEqual(['hello']);
    // Once the old socket has closed, nothing more is read from it.
    socket.events.closed(1000, 'renewed');
    const after = carried.length;
    socket.events.message(JSON.stringify(hello));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(toPhone(carried, after)).toEqual([]);
  });
});

describe('removing a device', () => {
  it('ends its access at once: its channel closes and every later frame is refused', async () => {
    const { desk, phone, deskKeys } = await joined();
    const answer = await connectRoute(['api', 'connect', 'devices', PHONE], 'DELETE', async () => ({}), desk);
    expect(answer?.status).toBe(200);
    expect((answer!.body as { devices: { id: string }[] }).devices.map((d) => d.id)).not.toContain(PHONE);
    await quiet(() => phone.lastBye !== null, 'the phone hears');
    expect(phone.lastBye).toContain('removed');
    await expect(phone.request('state.read', {})).rejects.toThrow('Open the channel first.');
    await expect(phone.open(deskKeys)).rejects.toThrow('Your Mac does not know this device');
    expect(await connectRoute(['api', 'connect', 'devices', PHONE], 'DELETE', async () => ({}), desk)).toEqual({ status: 409, body: { error: 'That device is not on your account.' } });
    expect(await connectRoute(['api', 'connect', 'devices', desk.device()!.id], 'DELETE', async () => ({}), desk)).toMatchObject({ status: 409, body: { error: expect.stringContaining('cannot remove itself') } });
  });

  it('a removed phone’s old sealed frame is refused too', async () => {
    const { desk, phone, carried } = await joined();
    const frame = phone.sealedRequest('state.read', {});
    await desk.removeDevice(PHONE);
    const before = carried.length;
    phone.sendRaw(frame);
    await quiet(() => carried.length > before, 'an answer');
    expect(carried.at(-1)).toContain('Your Mac does not know this device');
  });
});

describe('the account data key and held conversations, through the module', () => {
  it('makes the key when connected, and gives it to the phone it lets in', async () => {
    const t = await joined();
    await quiet(() => t.service.held.copies.has(PHONE), 'the phone is given the key');
    expect(t.desk.view().keys).toMatchObject({ state: 'ready', generation: 1, wordsToShow: true });
    expect(t.service.held.keyring!.version).toBe(2);
  });

  it('removing the phone removes it from the account and rotates the key without it', async () => {
    const t = await joined();
    await quiet(() => t.service.held.copies.has(PHONE), 'the phone is given the key');
    await t.desk.recoveryPutAway();
    await t.desk.removeDevice(PHONE);
    expect(t.service.removed).toEqual([PHONE]);
    await quiet(() => t.service.held.generation === 2, 'the key is rotated');
    expect(t.service.held.copies.has(PHONE)).toBe(false);
    await quiet(() => t.desk.view().keys.state === 'ready' && (t.desk.view().keys as { generation: number }).generation === 2, 'the new key is open');
    expect(t.desk.view().keys).toMatchObject({ wordsToShow: true, changedBecause: ['Test phone'] });
  });

  it('takes a waiting message when the service says one arrived', async () => {
    const t = await alone();
    await quiet(() => t.desk.keys.ready() !== null, 'the key is open');
    const session = await t.runtime.start({ agent: 'claude', projectId: null, prompt: 'hello' });
    await quiet(() => t.fake.turns.length === 1, 'the first turn');
    const key = t.desk.keys.ready()!;
    const deskId = t.desk.device()!.id;
    t.service.held.post({ id: 'w1', from: PHONE, to: deskId, generation: key.generation, body: sealRecord(key.adk, 'message', 'w1', key.generation, { v: 1, sessionId: session.id, text: 'sent while away', sentAt: 1, from: { id: PHONE, name: 'Test phone' } }) });
    t.socket.events.message(JSON.stringify({ service: 'held-messages', count: 1 }));
    await quiet(() => t.fake.turns.some((turn) => turn.text.includes('sent while away')), 'the waiting message is sent into its session');
    expect(t.service.held.messages.size).toBe(0);
  });

  it('tells a phone that registered for notifications, read again when the service says one did', async () => {
    const t = await alone();
    await quiet(() => t.desk.keys.ready() !== null, 'the key is open');
    expect(t.desk.view().push.phones).toEqual([]);
    t.service.held.addDevice(PHONE, 'Test phone', 'phone');
    t.service.held.registerPhone(PHONE, 'token-1');
    t.socket.events.message(JSON.stringify({ service: 'push-devices' }));
    await quiet(() => t.desk.view().push.phones.length === 1, 'the phone is read');
    expect(t.desk.view().push.phones).toEqual(['Test phone']);
    const session = await t.runtime.start({ agent: 'claude', projectId: null, prompt: 'hello' });
    await until(() => t.fake.turns.length === 1, 'the first turn');
    await t.runtime.idle(session.id);
    await t.desk.push!.settle();
    // The sign-in expired between the key read and the push: the push is sent again with a renewed one, not lost.
    const stale = (await t.vault.read()).tokens!.accessToken;
    t.service.rejected.add(stale);
    t.fake.hold = true;
    t.fake.script = (turn) => turn.emit({ type: 'needs-input', request: { id: 'r1', kind: 'approval', title: 'Run', detail: 'ls', tool: 'Bash', options: [{ id: 'y', label: 'Allow', role: 'allow' }, { id: 'n', label: 'Deny', role: 'deny' }] } });
    await t.runtime.reply(session.id, 'go on', {});
    await until(async () => (await t.workspace.state()).sessions.some((s) => s.state === 'attention'), 'the session asks');
    await t.desk.push!.settle();
    expect(t.service.held.pushed.map((p) => p.deviceId)).toEqual([PHONE]);
    const posts = t.service.seen.filter((c) => c.startsWith('POST /push '));
    expect(posts).toHaveLength(2);
    expect(posts[0]).toBe(`POST /push ${stale}`);
    expect(posts[1]).not.toContain(stale);
  });

  it('removing a device is retried once with a renewed sign-in when the service refuses the old one', async () => {
    const t = await joined();
    await quiet(() => t.service.held.copies.has(PHONE), 'the phone is given the key');
    t.service.rejected.add((await t.vault.read()).tokens!.accessToken);
    await t.desk.removeDevice(PHONE);
    expect(t.service.removed).toEqual([PHONE]);
    expect(t.service.seen.filter((c) => c.startsWith(`DELETE /devices/${PHONE}`))).toHaveLength(2);
  });

  it('opens the key again when the service says its copy changed', async () => {
    const t = await alone();
    await quiet(() => t.desk.keys.ready() !== null, 'the key is open');
    const reads = () => t.service.held.calls.filter((c) => c === 'GET /keys').length;
    const before = reads();
    t.socket.events.message(JSON.stringify({ service: 'key-changed', generation: 1 }));
    await quiet(() => reads() > before, 'the key is read again');
  });

  it('keeps a project off from either place through one list, and deletes what was held of it', async () => {
    const t = await alone();
    await quiet(() => t.desk.keys.ready() !== null, 'the key is open');
    const project = await createProject(t.workspace, { name: 'Shop' });
    await t.runtime.start({ agent: 'claude', projectId: project.id, prompt: 'set it up' });
    // The index and the Code reviews and Tickets lists are always held: three records before any session.
    await quiet(() => t.service.held.records.size > 4, 'the session is held');
    const pushed: string[][] = [];
    t.desk.onChange((view) => pushed.push(view.held.keptOff));
    const route = (keptOff: string[]) => connectRoute(['api', 'connect', 'held'], 'PATCH', async () => ({ keptOff }), t.desk);
    // The project's Settings tab and Settings → Connections both send the list keptOffWith makes.
    await route(keptOffWith(t.desk.view().held.keptOff, project.id, true));
    expect(t.desk.view().held.keptOff).toEqual([project.id]);
    expect(pushed.at(-1)).toEqual([project.id]); // what every window's other place shows
    await quiet(() => t.service.held.records.size === 4, 'what was held of it is deleted, the index and the lists alone left');
    await route(keptOffWith(t.desk.view().held.keptOff, project.id, false));
    expect(t.desk.view().held.keptOff).toEqual([]);
    await quiet(() => t.service.held.records.size > 4, 'held again');
  });

  it('saves the held-conversation choices as changed, and shows and puts away the recovery words', async () => {
    const t = await alone();
    await quiet(() => t.desk.keys.ready() !== null, 'the key is open');
    const route = (parts: string[], method: string, body: Record<string, unknown> = {}) => connectRoute(['api', 'connect', ...parts], method, async () => body, t.desk);
    expect(await route(['held'], 'PATCH', { keptOff: 'p1' })).toMatchObject({ status: 400 });
    const changed = await route(['held'], 'PATCH', { keptOff: ['p1'], attachments: true });
    expect(changed).toMatchObject({ status: 200, body: { held: { keptOff: ['p1'], attachments: true } } });
    expect(t.vault.current().sharing).toEqual({ keptOff: ['p1'], attachments: true });
    const words = await route(['recovery'], 'GET');
    expect((words!.body as { words: string[] }).words).toHaveLength(24);
    expect(await route(['recovery', 'put-away'], 'POST')).toMatchObject({ status: 200, body: { keys: { wordsToShow: false } } });
    expect(await route(['recovery'], 'POST', { words: 'not right' })).toMatchObject({ status: 409, body: { error: expect.stringMatching(/24 recovery words/) } });
  });
});

describe('waiting out the link coming up (quiesce)', () => {
  it('counts the account devices and phones read as the link comes up, even when the service is slow to answer', async () => {
    const service = new FakeService();
    const wires = relay(service);
    const call = service.call.bind(service);
    let asked = 0;
    let answered = 0;
    // Every read of the account's devices is answered late, as a slow service would.
    vi.spyOn(service, 'call').mockImplementation(async (...args) => {
      if (args[2] !== 'GET' || args[3] !== '/devices') return call(...args);
      asked++;
      await new Promise((resolve) => setTimeout(resolve, 300));
      const answer = await call(...args);
      answered++;
      return answer;
    });
    // newDesk ends by waiting until all is quiet: what the link coming up set going is part of that.
    const desk = await newDesk(service, wires);
    expect(asked).toBeGreaterThan(0);
    expect(answered).toBe(asked);
    expect(desk.desk.view().link.state).toBe('connected');
  });

  it('counts this computer\'s set-up record, written as the link comes up, even when reading the machine is slow', async () => {
    const service = new FakeService();
    const wires = relay(service);
    let read = false;
    // Reading this machine takes a while, as the real inventory does; the record is written to the service after it.
    const inventory = async (): Promise<SetupRecord> => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      read = true;
      return {
        v: SETUP_RECORD_VERSION,
        kind: 'setup',
        machine: { id: 'desk', name: 'Desk', platform: 'mac' },
        readAt: 1,
        agents: [],
        hosts: [],
        git: { name: null, email: null, signs: false, format: null, signingKey: null },
        ssh: { hosts: [], keyFiles: [] },
        mcp: [],
        files: [],
        tools: [],
        projects: [],
        problems: [],
      };
    };
    const desk = await newDesk(service, wires, 'Desk', { inventory, checks: { tool: () => true } });
    expect(desk.desk.keys.ready()).not.toBeNull();
    // newDesk ends by waiting until all is quiet: the machine was read and its record written.
    expect(read).toBe(true);
    const tag = tagOf(desk.desk.keys.ready()!.idKey, setupLabel(desk.id()));
    expect(service.held.calls).toContain(`PUT /held/records/${encodeURIComponent(tag)}`);
  });
});


it('keeps two accounts apart while a new store joins and later reads its own account', async () => {
  // Each lane models the service's isolated keyring, device IDs, records and relay for one account.
  const work = new FakeService('access-work');
  const home = new FakeService('access-home');
  const workRelay = relay(work);
  const homeRelay = relay(home);
  const setup: ConnectDeps['setup'] = {
    checks: { tool: () => true },
    inventory: async (desk) => ({
      v: SETUP_RECORD_VERSION, kind: 'setup', machine: { ...desk, platform: 'mac' },
      readAt: 1, agents: [], hosts: [], git: { name: null, email: null, signs: false, format: null, signingKey: null },
      ssh: { hosts: [], keyFiles: [] }, mcp: [], files: [], tools: [], projects: [], problems: [],
    }),
  };
  const first = await newDesk(work, workRelay, 'Desk', setup, { subject: 'work' });
  const project = await createProject(first.workspace, { name: 'Work project' });
  const group = await first.workspace.addGroup('Work group');
  const session = await first.runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Working across the switch' });
  await first.workspace.tagSession(session.id, 'work-only');
  await first.workspace.setPinned('session', session.id, true);
  await first.workspace.seen.mark([session.id]);
  await first.settings.putSetting('test-account-setting', 'work');
  const workFollowups = new FollowupsService({ book: first.workspace.followups, workspace: first.workspace, runtime: first.runtime });
  cleanup.push(() => workFollowups.close());
  await workFollowups.saveManual(null, { title: 'Work checklist', items: [{ text: 'A work followup', checked: false }] });
  await quiet(() => first.fake.turns.length === 1, 'the work turn starts');

  const joinedHome = await newDesk(home, homeRelay, 'Other home computer', setup, { subject: 'home' });
  await joinedHome.desk.setSetupPermissions({ syncSettings: true });
  const homeProject = await createProject(joinedHome.workspace, { name: 'Home project' });
  const homeSession = await joinedHome.runtime.start({ agent: 'claude', projectId: homeProject.id, prompt: 'Home turn' });
  await quiet(() => joinedHome.fake.turns.length === 1, 'the home turn starts');
  joinedHome.fake.turns[0]!.done();

  const requestsBefore = home.seen.length;
  const pending = await newDesk(home, homeRelay, 'Desk', setup, { subject: 'home', setupRequired: true });
  const permissionRoute = (path: string, method: string, body: Record<string, boolean>) =>
    connectRoute(['api', 'connect', path], method, async () => body, pending.desk);
  expect(await permissionRoute('setup-finished', 'POST', { allowJobs: false })).toMatchObject({ status: 409 });
  const pendingRequests = () => home.requests.filter(({ deviceId }) => deviceId === pending.id());
  await quiet(() => joinedHome.desk.view().requests.length === 1, 'home desktop hears the join');
  const request = joinedHome.desk.view().requests[0]!.id;
  await joinedHome.desk.openRequest(request);
  await quiet(() => pending.desk.view().joining?.state === 'code', 'the new store shows its code');
  await joinedHome.desk.typeCode(request, codeOn(pending.desk.join));
  await quiet(() => pending.desk.view().joining?.state === 'confirm', 'the new store can confirm');
  await pending.desk.confirmJoin(secondOn(joinedHome.desk.view().requests, request));
  await quiet(() => pending.desk.inAccount(), 'the new store is in its own account');
  expect(home.seen.slice(requestsBefore).some((call) => call.startsWith('POST /join '))).toBe(true);
  expect(pending.desk.mayAdoptProjects()).toBe(false);
  expect(await pending.workspace.accountProjects.list()).toEqual([]);

  const labels = [setupLabel, offersLabel, arrangementLabel, seenLabel, followupsLabel];
  const tags = (desk: typeof first) => labels.map((label) => tagOf(desk.desk.keys.ready()!.idKey, label(desk.id())));
  expect(tags(pending).some((id) => home.held.records.has(id))).toBe(false);
  expect(tags(first).some((id) => home.held.records.has(id))).toBe(false);
  expect(pendingRequests().map(({ path }) => path).filter((path) => !/^\/(?:keys(?:\/copy)?|join(?:\/.*)?|devices(?:\/.*)?)$/.test(path))).toEqual([]);

  const off = { adoptProjects: false, syncSettings: false, allowJobs: false };
  expect(await permissionRoute('setup-finished', 'POST', off)).toMatchObject({ status: 200, body: { setupPermissions: off } });
  await quiet(async () => {
    const view = await pending.workspace.view();
    return view.projects.some(({ name, away }) => name === homeProject.name && away)
      && view.sessions.some(({ id }) => id === homeSession.id);
  }, 'the home project and session arrive without local project setup');
  const state = await pending.workspace.state();
  expect(state.projects).toEqual([]);
  expect(state.groups.map(({ id }) => id)).not.toContain(group.id);
  expect(state.sessions.map(({ id }) => id)).not.toContain(session.id);
  expect(await pending.workspace.seen.view()).not.toHaveProperty(session.id);
  expect(await pending.workspace.followups.book()).toEqual({});
  expect(await pending.workspace.pinsState()).not.toEqual(await first.workspace.pinsState());
  expect(await pending.settings.getSetting('test-account-setting')).toBeNull();
  expect((await pending.workspace.accountProjects.list()).some((row) => row.project.id === project.id)).toBe(false);
  expect(pending.desk.mayAdoptProjects()).toBe(false);
  expect(tags(first).some((id) => home.held.records.has(id))).toBe(false);
  expect(first.socket.closedWith).toBeNull();
  first.fake.turns[0]!.done();
  await quiet(async () => (await first.workspace.state()).sessions.some((row) => row.id === session.id && row.state === 'done'), 'the work turn finishes');
  const workHead = tagOf(first.desk.keys.ready()!.idKey, headLabel(session.id));
  const homeHead = tagOf(pending.desk.keys.ready()!.idKey, headLabel(homeSession.id));
  await quiet(() => work.held.records.has(workHead) && home.held.records.has(homeHead), 'both accounts publish their own session heads');
  await expect(home.call('access-work', pending.id(), 'GET', '/held/changes')).rejects.toMatchObject({ status: 401 });
  expect(home.held.records.has(workHead)).toBe(false);
  expect(work.held.records.has(homeHead)).toBe(false);

  const [setupTag, offerTag] = tags(pending);
  expect(home.held.records.has(setupTag!)).toBe(false);
  await expect(pending.desk.setupList()).rejects.toThrow('Configuration sync is off');
  await quiet(() => home.held.records.has(offerTag!), 'the first offers arrive');
  const offer = home.held.records.get(offerTag!)!;
  const key = pending.desk.keys.ready()!;
  expect(openRecord(key.adk, offer.body!, 'record', offerTag!, offer.generation)).toMatchObject({ offers: { allowed: false, presets: [] } });

  const away = (await pending.workspace.view()).projects.find(({ name }) => name === homeProject.name)!;
  expect(projectOn(away, null)).toBeUndefined();
  const machine = defaultComputer(away);
  expect(machine).toBe(joinedHome.id());
  const policy = { token: 'test-token', allowedOrigins: [], port: 0 };
  const app = createKestrelServer(pending.workspace, policy, pending.runtime, { connect: pending.desk });
  await app.listen();
  cleanup.unshift(() => app.close());
  policy.port = (app.server.address() as AddressInfo).port;
  const started = await fetch(`http://127.0.0.1:${policy.port}/api/sessions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${policy.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ machine, projectId: away.id, agent: 'claude', prompt: 'Run on the other home computer', permission: 'ask' }),
  });
  expect(started.status).toBe(201);
  const sessionId = (await started.json()).id;
  expect((await joinedHome.workspace.state()).sessions.some(({ id, startedIn }) => id === sessionId && startedIn === homeProject.id)).toBe(true);
  expect((await pending.workspace.state()).sessions.some(({ id }) => id === sessionId)).toBe(false);

  const on = { adoptProjects: true, syncSettings: true, allowJobs: true };
  expect(await permissionRoute('setup-permissions', 'PATCH', on)).toMatchObject({ status: 200, body: { setupPermissions: on } });
  expect(pending.desk.mayAdoptProjects()).toBe(true);
  expect((await pending.runtime.remoteStarts.prefs()).allowed).toBe(true);
  await quiet(() => home.held.records.has(setupTag!), 'configuration is published after enabling sync');
  expect(await permissionRoute('setup-permissions', 'PATCH', off)).toMatchObject({ status: 200, body: { setupPermissions: off } });
  expect(pending.desk.mayAdoptProjects()).toBe(false);
  expect((await pending.runtime.remoteStarts.prefs()).allowed).toBe(false);
  await quiet(() => !home.held.records.has(setupTag!), 'turning off sync withdraws the published setup inventory');

  // A withdrawal that fails once is made again by itself, with the link up throughout: nothing else would ask.
  expect(await permissionRoute('setup-permissions', 'PATCH', on)).toMatchObject({ status: 200 });
  await quiet(() => home.held.records.has(setupTag!), 'configuration is published again');
  const socket = home.sockets.at(-1)!;
  const call = home.held.call.bind(home.held);
  const publishedAtWithdrawal: boolean[] = [];
  home.held.call = async (deviceId, method, path, body) => {
    if (deviceId === pending.id() && method === 'DELETE' && path === `/held/records/${encodeURIComponent(setupTag!)}`) {
      publishedAtWithdrawal.push(home.held.records.has(setupTag!));
      if (publishedAtWithdrawal.length === 1) throw new ServiceRefusal(503, 'unavailable', 'The service is busy.');
    }
    return call(deviceId, method, path, body);
  };
  expect(await permissionRoute('setup-permissions', 'PATCH', off)).toMatchObject({ status: 200 });
  await until(() => !home.held.records.has(setupTag!), 'the withdrawal is made again by itself');
  // Observe the record at each request, even when the retry completes before the test resumes.
  expect(publishedAtWithdrawal).toEqual([true, true]);
  expect(socket.closedWith).toBeNull();
  expect(home.sockets.at(-1)).toBe(socket);
});
