// Kestrel Artifacts across computers (artifacts-sync.ts): two computers of one account on one fake service. Saved on
// one, listed and opened on the other; versions made on both while apart; removal; a rotation that re-seals only the
// records; a project kept off that never leaves; a full account that keeps the version here and sends it later.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { artifactsKey } from '../../artifacts/key.ts';
import { ArtifactStore } from '../../artifacts/store.ts';
import { memoryPersistence } from '../../persistence/memory.ts';
import { ARTIFACT_SYNC_WORDS, artifactPlaceLine, keptOffWords } from '../../shared/artifact-manifest.ts';
import { ARTIFACT_CHUNK_BYTES, artifactName, currentVersion, isRemoved, keptVersions, scopeKey, versionNumber, type ArtifactMaker, type ArtifactScope } from '@kestrel/agent-contract/shared/artifacts';
import { resealRecord } from './account-keys.ts';
import { ArtifactsSync, BLOCKED_RETRY_MS } from './artifacts-sync.ts';
import { FakeHeldService } from './connect-fakes.ts';
import { HeldApi } from './held-api.ts';
import { HeldObjects } from './held-objects.ts';
import { WorkflowArtifacts } from '../../artifacts/workflow-artifacts.ts';
import { parseWorkflow, type Workflow } from '@kestrel/agent-contract/shared/workflow';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import { existsSync, readFileSync, statSync } from 'node:fs';

const keys = new Map([[1, Buffer.alloc(32, 1)], [2, Buffer.alloc(32, 3)]]);
const idKey = Buffer.alloc(32, 2);
const by: ArtifactMaker = { kind: 'session', session: 's1', agent: 'claude', title: 'Weekly report' };
const project: ArtifactScope = { kind: 'project', project: 'account|example.test/team/app' };
const syncs: ArtifactsSync[] = [];
/** The computers of each service's account, as its computers see it; a test takes one out to remove it. */
const members = new WeakMap<FakeHeldService, Set<string>>();
const membersOf = (held: FakeHeldService) => members.get(held) ?? members.set(held, new Set()).get(held)!;
/** When each device was last let into each service's keyring: letting one in again gives it a new membership. */
const addedAt = new WeakMap<FakeHeldService, Map<string, number>>();
const addedOf = (held: FakeHeldService) => addedAt.get(held) ?? addedAt.set(held, new Map()).get(held)!;
const name = (held: FakeHeldService, device: string) => `${device}@${addedOf(held).get(device) ?? 0}`;
/** The keyring's version as a computer last accepted it: one more for every change of the memberships it saw. */
function ringOf(held: FakeHeldService, device: string, seen: string[], state: { ring: { key: string; version: number }; heldAs: Map<string, string> }) {
  // What this computer last read of each device's membership: one it does not see now keeps what it read before.
  for (const d of seen) state.heldAs.set(d, name(held, d));
  const devices = seen.map((d) => state.heldAs.get(d)!);
  const key = [...devices].sort().join(',');
  if (key !== state.ring.key) state.ring = { key, version: state.ring.version + 1 };
  return { devices, self: name(held, device), generation: 1, version: state.ring.version };
}

function service(): FakeHeldService {
  const held = new FakeHeldService();
  held.generation = 1;
  return held;
}

interface Options {
  /** The account key generations this computer can open. */
  generations?: number[];
  /** Fails the object upload with this number (counted from 1) as a network that went away would. */
  failPut?: number;
  /** This upload (counted from 1) reaches the service and is kept there, but its answer is lost on the way back. */
  loseAck?: number;
  /** Fails the piece delete with this number (counted from 1) as a network that went away would. */
  failDelete?: number;
  /** Fails the record delete with this number (counted from 1) before it reaches the service. */
  failRecordDelete?: number;
  /** What this computer fetches ahead whatever its size (a computer that takes factory work). */
  wanted?: ConstructorParameters<typeof ArtifactsSync>[0]['wanted'];
}

function computer(held: FakeHeldService, device: string, options: Options = {}) {
  held.addDevice(device, device, 'desktop');
  membersOf(held).add(device);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `kestrel-artifacts-${device}-`)));
  const db = memoryPersistence();
  let clock = 1_000;
  let wall = 1_000_000;
  const store = new ArtifactStore(db, dir, artifactsKey(dir, null), () => (clock += 10));
  const generations = new Set(options.generations ?? [1, 2]);
  const state = { connected: true, account: true, keptOff: new Set<string>(), puts: 0, deletes: 0, recordDeletes: 0, rosterUnknown: false, unseen: new Set<string>(), ring: { key: '', version: 0 }, heldAs: new Map<string, string>(), rollback: null as null | { devices: string[]; version: number }, afterFeed: null as null | (() => Promise<void>) };
  const api = new HeldApi(async (method, path, body) => {
    if (method === 'DELETE' && path.startsWith('/held/records/')) {
      state.recordDeletes += 1;
      if (state.recordDeletes === options.failRecordDelete) throw new Error('fetch failed');
    }
    const answer = await held.call(device, method, path, body);
    // Once armed: the world moves on between reading the feed and acting on what it said.
    if (method === 'GET' && path.startsWith('/held/changes') && state.afterFeed) {
      const then = state.afterFeed;
      state.afterFeed = null;
      await then();
    }
    return answer;
  });
  const objects = new HeldObjects(async (method, path, body) => {
    if (method === 'PUT') {
      state.puts += 1;
      if (state.puts === options.failPut) throw new Error('fetch failed');
      if (state.puts === options.loseAck) {
        await held.callBytes(device, method, path, body);
        throw new Error('fetch failed');
      }
    }
    return held.callBytes(device, method, path, body);
  }, async (method, path, body) => {
    if (path === '/held/objects/delete') {
      state.deletes += 1;
      if (state.deletes === options.failDelete) throw new Error('fetch failed');
    }
    return held.call(device, method, path, body);
  });
  const sync = new ArtifactsSync({
    registry: null,
    store,
    settings: db,
    debounceMs: 3_600_000,
    link: () => (state.connected ? { api, objects, key: { generation: held.generation!, adk: keys.get(held.generation!)!, idKey } } : null),
    account: () => state.account,
    keyFor: (generation) => {
      if (!generations.has(generation)) throw new Error(`No key for generation ${generation}.`);
      return keys.get(generation)!;
    },
    placement: async (scope) => ({ keptOff: state.keptOff.has(scopeKey(scope)) ? keptOffWords(scope) : null, project: scope.kind === 'project' ? 'p1' : null }),
    device: () => device,
    computers: () => {
      if (state.rosterUnknown) return null;
      // A late answer accepted again: an older keyring, as it was.
      if (state.rollback) return { devices: state.rollback.devices.map((d) => name(held, d)), self: name(held, device), generation: 1, version: state.rollback.version };
      return ringOf(held, device, [...membersOf(held)].filter((d) => !state.unseen.has(d)), state);
    },
    objectStore: async () => (held.holdsObjects ? { maxBytes: held.objectBytes } : null),
    now: () => wall,
    ...(options.wanted ? { wanted: options.wanted } : {}),
  });
  syncs.push(sync);
  /** One artifact by name, as this computer lists it. */
  const named = async (name: string) => (await store.list()).find((r) => artifactName(r) === name) ?? null;
  /** Moves the sync's clock on: an artifact that could not be sent is tried again once its wait is over. */
  const later = (ms: number) => (wall += ms);
  return { store, sync, db, state, named, time: (at: number) => (clock = at), later };
}

/** Runs passes until neither has more to do (bounded). */
async function settle(...computers: { sync: ArtifactsSync }[]) {
  for (let round = 0; round < 6; round++) for (const c of computers) { let n = 0; while (await c.sync.pass()) if (++n > 20) throw new Error("a pass never settles"); }
}

afterEach(async () => {
  for (const sync of syncs.splice(0)) await sync.close();
});

describe('artifacts across computers', () => {
  it('saves on one computer and lists and opens it on the other, the service seeing no name or content', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    const text = Buffer.from('# Week 51\n\nEvery check passed on the second run.\n');
    const big = randomBytes(ARTIFACT_CHUNK_BYTES + 1_000);
    await left.store.save({ scope: project, name: 'reports/week-51.md', bytes: text, by });
    await left.store.save({ scope: { kind: 'account' }, name: 'export.bin', bytes: big, by });
    await settle(left, right);

    const report = (await right.named('reports/week-51.md'))!;
    expect(report.scope).toEqual(project);
    // Small: fetched in the background. Large: fetched when it is opened.
    expect(right.store.hasBytes(currentVersion(report)!)).toBe(true);
    const exported = (await right.named('export.bin'))!;
    expect(right.store.hasBytes(currentVersion(exported)!)).toBe(false);
    expect(artifactPlaceLine(await right.store.place(exported))).toBe('Not on this computer · Downloads when opened');
    expect((await right.store.read(exported, currentVersion(exported)!)).equals(big)).toBe(true);
    expect(right.store.hasBytes(currentVersion(exported)!)).toBe(true);
    expect(artifactPlaceLine(await right.store.place(exported))).toBeNull();
    expect((await right.store.read(report, currentVersion(report)!)).equals(text)).toBe(true);

    // The service holds two records and three pieces, by opaque id; nothing of a name, a scope or the text.
    expect([...held.records.values()].filter((r) => r.list)).toHaveLength(2);
    expect(held.objects.size).toBe(3);
    const everything = [...[...held.records.values()].map((r) => `${r.id} ${r.body} ${r.project}`), ...[...held.objects].map(([id, o]) => `${id} ${o.bytes.toString('latin1')}`)].join('\n');
    for (const secret of ['week-51', 'reports', 'example.test', 'Every check', report.id, currentVersion(report)!.id]) expect(everything.includes(secret)).toBe(false);
    expect(await right.sync.read()).toBe(true);
  });

  it('keeps versions made on both computers while apart, with one current and the same numbers everywhere', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    await left.store.save({ scope: project, name: 'triage.sh', bytes: Buffer.from('echo one\n'), by });
    await settle(left, right);
    left.time(5_000);
    right.time(6_000);
    await left.store.save({ scope: project, name: 'triage.sh', bytes: Buffer.from('echo left\n'), by });
    await right.store.save({ scope: project, name: 'triage.sh', bytes: Buffer.from('echo right\n'), by });
    await settle(left, right);
    const a = (await left.named('triage.sh'))!;
    const b = (await right.named('triage.sh'))!;
    expect(a.id).toBe(b.id);
    expect(keptVersions(a).map((v) => v.id)).toEqual(keptVersions(b).map((v) => v.id));
    expect(keptVersions(a)).toHaveLength(3);
    expect(currentVersion(a)!.id).toBe(currentVersion(b)!.id);
    expect((await left.store.read(a, currentVersion(a)!)).toString()).toBe('echo right\n');
    for (const v of keptVersions(a)) expect(versionNumber(a, v.id)).toBe(versionNumber(b, v.id));
    // Each version's pieces were sent once, by the computer that made it.
    expect(held.objects.size).toBe(3);
  });

  it('carries a removal, and a dropped version takes its pieces off the service', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    for (let n = 0; n < 11; n++) await left.store.save({ scope: project, name: 'log.txt', bytes: Buffer.from(`run ${n}\n`), by });
    await settle(left, right);
    const log = (await right.named('log.txt'))!;
    expect(keptVersions(log)).toHaveLength(10);
    expect(held.objects.size).toBe(10);
    await right.store.save({ scope: project, name: 'log.txt', bytes: Buffer.from('run 11\n'), by });
    await settle(right, left);
    expect(held.objects.size).toBe(10);
    expect(keptVersions((await left.named('log.txt'))!)).toHaveLength(10);
    expect(versionNumber((await left.named('log.txt'))!, currentVersion((await left.named('log.txt'))!)!.id)).toBe(12);
    await left.store.remove((await left.named('log.txt'))!.id);
    await settle(left, right);
    expect(isRemoved((await right.store.get(log.id))!)).toBe(true);
  });

  it('re-seals only the records when the account key rotates; the pieces are never touched', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    await left.store.save({ scope: project, name: 'notes.md', bytes: Buffer.from('# Notes\n'), by });
    await left.store.save({ scope: project, name: 'large.bin', bytes: randomBytes(2 * 1024 * 1024), by });
    await settle(left, right);
    const pieces = new Map([...held.objects].map(([id, o]) => [id, Buffer.from(o.bytes)]));
    const objectCalls = held.objectCalls.length;

    // What account-keys.ts `reseal` does to every held record below the new generation, through its own function.
    held.generation = 2;
    const api = new HeldApi((method, path, body) => held.call('left', method, path, body));
    for (const record of await api.recordsBelow(2, 50)) await resealRecord(api, record, { generation: 2, adk: keys.get(2)! }, (g) => keys.get(g)!);
    expect([...held.records.values()].every((r) => r.generation === 2 && r.list)).toBe(true);
    expect(held.objectCalls.length).toBe(objectCalls);
    expect([...held.objects.keys()]).toEqual([...pieces.keys()]);
    for (const [id, o] of held.objects) expect(o.bytes.equals(pieces.get(id)!)).toBe(true);

    // A computer that read them before still lists both (none of them reads as deleted), and opens the large one.
    await settle(right);
    const kept = (await right.named('large.bin'))!;
    expect((await right.store.read(kept, currentVersion(kept)!)).length).toBe(2 * 1024 * 1024);
    // A computer that only ever had the new key lists and opens both.
    const fresh = computer(held, 'fresh', { generations: [2] });
    await settle(fresh);
    const large = (await fresh.named('large.bin'))!;
    expect((await fresh.store.read(large, currentVersion(large)!)).length).toBe(2 * 1024 * 1024);
    expect((await fresh.named('notes.md'))).not.toBeNull();
  });

  it('never sends what is kept off, says so, and withdraws what was sent before it was kept off', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    left.state.keptOff.add(scopeKey(project));
    await left.store.save({ scope: project, name: 'private.md', bytes: Buffer.from('# Kept here\n'), by });
    await settle(left, right);
    expect(held.records.size).toBe(0);
    expect(held.objects.size).toBe(0);
    expect(await right.named('private.md')).toBeNull();
    const kept = (await left.named('private.md'))!;
    expect(artifactPlaceLine(await left.store.place(kept))).toBe('Only here · Project kept off Kestrel Connect');

    // Sent, then kept off: its record and pieces leave the service, and the other computer forgets what it cannot open.
    const other: ArtifactScope = { kind: 'project', project: 'account|example.test/team/other' };
    await left.store.save({ scope: other, name: 'large.bin', bytes: randomBytes(2 * 1024 * 1024), by });
    await settle(left, right);
    expect(await right.named('large.bin')).not.toBeNull();
    left.state.keptOff.add(scopeKey(other));
    await settle(left, right);
    expect([...held.records.values()].filter((r) => r.list)).toHaveLength(0);
    expect(held.objects.size).toBe(0);
    expect(await right.named('large.bin')).toBeNull();
    expect(await left.named('large.bin')).not.toBeNull();
  });

  it('keeps a version here, not synced with the reason, while the account is full, and sends it when there is room', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    held.limit = 1_000;
    await left.store.save({ scope: project, name: 'big.bin', bytes: randomBytes(4_000), by });
    await settle(left, right);
    const big = (await left.named('big.bin'))!;
    expect(artifactPlaceLine(await left.store.place(big))).toBe(`Not synced · ${ARTIFACT_SYNC_WORDS.full}`);
    expect((await left.store.syncState(big.id)).pending).toBe(true);
    expect((await left.store.storage()).notSynced).toEqual({ count: 1, reason: ARTIFACT_SYNC_WORDS.full });
    // The record still travels, so the other computer lists it, and says why it cannot be opened yet.
    const there = await right.named('big.bin');
    expect(there === null || keptVersions(there).length === 0).toBe(true);

    held.limit = 512 * 1024 * 1024;
    // Tried again once its wait is over.
    left.later(BLOCKED_RETRY_MS);
    await settle(left, right);
    expect(artifactPlaceLine(await left.store.place((await left.named('big.bin'))!))).toBeNull();
    const arrived = (await right.named('big.bin'))!;
    expect((await right.store.read(arrived, currentVersion(arrived)!)).length).toBe(4_000);
  });

  it('with a service that keeps no files yet, sends the record and keeps every version here, saying why', async () => {
    const held = service();
    held.holdsObjects = false;
    const left = computer(held, 'left');
    await left.store.save({ scope: project, name: 'notes.md', bytes: Buffer.from('# Notes\n'), by });
    await settle(left);
    expect(held.objects.size).toBe(0);
    expect([...held.records.values()].filter((r) => r.list)).toHaveLength(1);
    expect(artifactPlaceLine(await left.store.place((await left.named('notes.md'))!))).toBe(`Not synced · ${ARTIFACT_SYNC_WORDS.noObjects}`);
    held.holdsObjects = true;
    left.later(BLOCKED_RETRY_MS);
    await settle(left);
    expect(held.objects.size).toBe(1);
    expect(artifactPlaceLine(await left.store.place((await left.named('notes.md'))!))).toBeNull();
  });

  it('never lets artifacts that cannot be sent hold up the ones behind them', async () => {
    const held = service();
    held.objectBytes = 200;
    const left = computer(held, 'left');
    // Nine whose pieces the service will not take, saved first, then one small enough.
    for (let n = 0; n < 9; n++) await left.store.save({ scope: project, name: `big-${n}.bin`, bytes: randomBytes(1_000), by });
    await left.store.save({ scope: project, name: 'small.md', bytes: Buffer.from('# Small\n'), by });
    await settle(left);
    expect(artifactPlaceLine(await left.store.place((await left.named('small.md'))!))).toBeNull();
    expect(artifactPlaceLine(await left.store.place((await left.named('big-0.bin'))!))).toBe(`Not synced · ${ARTIFACT_SYNC_WORDS.noObjects}`);
    // Waiting, they are not written again on every pass.
    const versions = () => [...held.records.values()].map((r) => r.version).join(',');
    const before = versions();
    await settle(left);
    expect(versions()).toBe(before);
  });

  it('takes a partly sent version\'s pieces off the service when it is withdrawn', async () => {
    const held = service();
    const left = computer(held, 'left', { failPut: 2 });
    await left.store.save({ scope: project, name: 'video.bin', bytes: randomBytes(2 * ARTIFACT_CHUNK_BYTES + 10), by });
    await expect(left.sync.pass()).rejects.toThrow('fetch failed');
    expect(held.objects.size).toBe(1);
    left.state.keptOff.add(scopeKey(project));
    await settle(left);
    expect(held.objects.size).toBe(0);
    expect((await left.store.syncState((await left.named('video.bin'))!.id)).sent).toEqual({});
  });

  it('takes a partly sent version\'s pieces off the service when the version is dropped', async () => {
    const held = service();
    const left = computer(held, 'left', { failPut: 2 });
    await left.store.save({ scope: project, name: 'notes.bin', bytes: randomBytes(2 * ARTIFACT_CHUNK_BYTES + 10), by });
    await expect(left.sync.pass()).rejects.toThrow('fetch failed');
    expect(held.objects.size).toBe(1);
    // Ten newer versions: the partly sent one is past the tenth and dropped before it finished going up.
    for (let n = 0; n < 10; n++) await left.store.save({ scope: project, name: 'notes.bin', bytes: Buffer.from(`version ${n}`), by });
    await settle(left);
    const notes = (await left.named('notes.bin'))!;
    expect(keptVersions(notes)).toHaveLength(10);
    expect(held.objects.size).toBe(10);
  });

  it('takes off the service a first piece it kept while its answer was lost, when the version is withdrawn or dropped', async () => {
    for (const how of ['withdrawn', 'dropped'] as const) {
      const held = service();
      const left = computer(held, 'left', { loseAck: 1 });
      await left.store.save({ scope: project, name: 'video.bin', bytes: randomBytes(2 * ARTIFACT_CHUNK_BYTES + 10), by });
      await expect(left.sync.pass()).rejects.toThrow('fetch failed');
      // The service has the first piece; this computer never heard it arrive.
      expect(held.objects.size).toBe(1);
      if (how === 'withdrawn') left.state.keptOff.add(scopeKey(project));
      else for (let n = 0; n < 10; n++) await left.store.save({ scope: project, name: 'video.bin', bytes: Buffer.from(`version ${n}`), by });
      await settle(left);
      expect(held.objects.size, how).toBe(how === 'withdrawn' ? 0 : 10);
    }
  });

  it('finishes a withdrawal whose piece delete failed, after the feed brings back the record\'s departure', async () => {
    for (const bytesHere of [true, false]) {
      const held = service();
      const left = computer(held, 'left', { failDelete: 1 });
      await left.store.save({ scope: project, name: 'video.bin', bytes: randomBytes(2 * ARTIFACT_CHUNK_BYTES + 10), by });
      await settle(left);
      expect(held.objects.size).toBe(3);
      left.state.keptOff.add(scopeKey(project));
      // The record is deleted, then the piece delete fails: the pieces are still held and still listed here.
      await expect(left.sync.pass()).rejects.toThrow('fetch failed');
      expect([...held.records.values()].filter((r) => r.list)).toHaveLength(0);
      expect(held.objects.size).toBe(3);
      const id = (await left.named('video.bin'))!.id;
      expect((await left.store.syncState(id)).orphans).toHaveLength(3);
      // The next pass reads the departure first, with or without the bytes here, and still deletes every piece.
      // Without them it is forgotten here, which once lost the list with it.
      if (!bytesHere) left.store.hasBytes = () => false;
      await settle(left);
      expect(held.objects.size, `bytes here: ${bytesHere}`).toBe(0);
      if (bytesHere) expect(await left.named('video.bin')).not.toBeNull();
      else expect(await left.named('video.bin')).toBeNull();
    }
  });

  it('shared again after a withdrawal whose record delete failed, keeps every piece its record points to', async () => {
    const held = service();
    const left = computer(held, 'left', { failRecordDelete: 1 });
    const right = computer(held, 'right');
    const bytes = randomBytes(2 * ARTIFACT_CHUNK_BYTES + 10);
    await left.store.save({ scope: project, name: 'video.bin', bytes, by });
    await settle(left);
    expect(held.objects.size).toBe(3);
    left.state.keptOff.add(scopeKey(project));
    // The record delete fails before it reaches the service: record and pieces still there, the pieces listed here.
    await expect(left.sync.pass()).rejects.toThrow('fetch failed');
    expect([...held.records.values()].filter((r) => r.list)).toHaveLength(1);
    expect(held.objects.size).toBe(3);
    // Shared again before the withdrawal is tried again: the artifact goes up as before and its pieces stay.
    left.state.keptOff.delete(scopeKey(project));
    await settle(left, right);
    expect(held.objects.size).toBe(3);
    const there = (await right.named('video.bin'))!;
    expect((await right.store.read(there, currentVersion(there)!)).equals(bytes)).toBe(true);
    expect((await left.store.syncState(there.id)).orphans).toEqual([]);
  });

  it('shared again after a withdrawal whose record delete failed, keeps a version whose bytes are no longer here', async () => {
    const held = service();
    const left = computer(held, 'left', { failRecordDelete: 1 });
    const right = computer(held, 'right');
    const bytes = randomBytes(2 * ARTIFACT_CHUNK_BYTES + 10);
    await left.store.save({ scope: project, name: 'video.bin', bytes, by });
    await settle(left);
    left.state.keptOff.add(scopeKey(project));
    await expect(left.sync.pass()).rejects.toThrow('fetch failed');
    // Its bytes dropped here meanwhile (the service holds them), then shared again, with a newer version saved.
    const first = currentVersion((await left.named('video.bin'))!)!;
    const hasBytes = left.store.hasBytes.bind(left.store);
    left.store.hasBytes = (v) => v.id !== first.id && hasBytes(v);
    left.state.keptOff.delete(scopeKey(project));
    await left.store.save({ scope: project, name: 'video.bin', bytes: Buffer.from('version two'), by });
    await settle(left, right);
    // The first version is still listed with all its pieces, and opens on the other computer.
    expect(held.objects.size).toBe(4);
    const there = (await right.named('video.bin'))!;
    const old = keptVersions(there).find((v) => v.id === first.id)!;
    expect((await right.store.read(there, old)).equals(bytes)).toBe(true);
  });

  it('a departure read late never deletes the pieces another computer has published again', async () => {
    const held = service();
    const left = computer(held, 'left', { failDelete: 1 });
    const right = computer(held, 'right');
    const bytes = Buffer.from('# Shared from both\n');
    await left.store.save({ scope: project, name: 'notes.md', bytes, by });
    await settle(left, right);
    // Small: the other computer has the bytes too.
    expect(right.store.hasBytes(currentVersion((await right.named('notes.md'))!)!)).toBe(true);
    left.state.keptOff.add(scopeKey(project));
    // The record leaves the service; this computer's piece delete fails, so its departure is still to be taken here.
    await expect(left.sync.pass()).rejects.toThrow('fetch failed');
    // Shared again here meanwhile. This computer reads the feed (the departure); before it acts on it, the other computer
    // reads the same departure and publishes the artifact again; then this one takes the departure it read.
    left.state.keptOff.delete(scopeKey(project));
    left.state.afterFeed = () => settle(right);
    await settle(left);
    await settle(right, left);
    expect([...held.records.values()].filter((r) => r.list)).toHaveLength(1);
    const fresh = computer(held, 'fresh');
    await settle(fresh);
    const there = (await fresh.named('notes.md'))!;
    expect((await fresh.store.read(there, currentVersion(there)!)).equals(bytes)).toBe(true);
    // Only the other computer's piece is held: this computer's own, left from the withdrawal, is gone.
    expect(held.objects.size).toBe(1);
  });

  it('deletes its own pieces when it first sees another computer\'s pieces in their place, having missed the departure', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    const bytes = Buffer.from('# Published twice\n');
    await left.store.save({ scope: project, name: 'notes.md', bytes, by });
    await settle(left, right);
    expect(held.objects.size).toBe(1);
    // Away while the other computer withdraws it (leaving this one's piece to this one) and then publishes it again.
    left.state.connected = false;
    right.state.keptOff.add(scopeKey(project));
    await settle(right);
    expect([...held.records.values()].filter((r) => r.list)).toHaveLength(0);
    expect(held.objects.size).toBe(1);
    right.state.keptOff.delete(scopeKey(project));
    await settle(right);
    expect(held.objects.size).toBe(2);
    // Back: the feed has only the new record. Its own piece, replaced, leaves the service; the other's stays and opens.
    left.state.connected = true;
    await settle(left, right);
    expect(held.objects.size).toBe(1);
    const fresh = computer(held, 'fresh');
    await settle(fresh);
    const there = (await fresh.named('notes.md'))!;
    expect((await fresh.store.read(there, currentVersion(there)!)).equals(bytes)).toBe(true);
    expect((await left.store.syncState(there.id)).orphans).toEqual([]);
  });

  it('takes off the service the pieces of a computer that will never come back, once it has left the account', async () => {
    for (const removedFirst of [false, true]) {
      const held = service();
      const left = computer(held, 'left');
      const right = computer(held, 'right');
      await left.store.save({ scope: project, name: 'notes.md', bytes: Buffer.from('# From a retired computer\n'), by });
      await settle(left, right);
      expect(held.objects.size).toBe(1);
      // The computer that uploaded it is gone for good: offline, and (first or later) removed from the account.
      left.state.connected = false;
      if (removedFirst) membersOf(held).delete('left');
      right.state.keptOff.add(scopeKey(project));
      await settle(right);
      expect([...held.records.values()].filter((r) => r.list)).toHaveLength(0);
      if (!removedFirst) {
        // Still in the account: its piece is left to it, and written down here.
        expect(held.objects.size).toBe(1);
        membersOf(held).delete('left');
        await right.sync.pass();
      }
      expect(held.objects.size, `removed first: ${removedFirst}`).toBe(0);
    }
  });

  it('works out later whose a piece is when the account\'s computers were not known as it was let go', async () => {
    for (const removed of [true, false]) {
      const held = service();
      const left = computer(held, 'left');
      const right = computer(held, 'right');
      await left.store.save({ scope: project, name: 'notes.md', bytes: Buffer.from('# Let go early\n'), by });
      await settle(left, right);
      left.state.connected = false;
      if (removed) membersOf(held).delete('left');
      // Withdrawn while this computer does not yet know the account's computers: nothing of another's is deleted.
      right.state.rosterUnknown = true;
      right.state.keptOff.add(scopeKey(project));
      await settle(right);
      expect([...held.records.values()].filter((r) => r.list)).toHaveLength(0);
      expect(held.objects.size).toBe(1);
      // Known now: a computer that has left has its piece deleted; one still in the account keeps it until it leaves.
      right.state.rosterUnknown = false;
      await right.sync.pass();
      expect(held.objects.size, `removed: ${removed}`).toBe(removed ? 0 : 1);
      if (!removed) {
        membersOf(held).delete('left');
        await right.sync.pass();
        expect(held.objects.size).toBe(0);
      }
    }
  });

  it('never deletes the pieces of a computer that joined but is not in the keyring here yet', async () => {
    const held = service();
    const newcomer = computer(held, 'newcomer');
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    // The keyring here has not caught up with the computer that just joined, and published.
    right.state.unseen.add('newcomer');
    const bytes = Buffer.from('# From the newest computer\n');
    await newcomer.store.save({ scope: project, name: 'notes.md', bytes, by });
    await settle(newcomer, left, right);
    // Withdrawn by another computer, which then goes away.
    left.state.keptOff.add(scopeKey(project));
    await settle(left);
    left.state.connected = false;
    // This computer reads the departure; before it acts on it, the newcomer reads it too and publishes again.
    right.state.afterFeed = () => settle(newcomer);
    await settle(right);
    await settle(newcomer, right);
    const fresh = computer(held, 'fresh');
    await settle(fresh);
    const there = (await fresh.named('notes.md'))!;
    expect((await fresh.store.read(there, currentVersion(there)!)).equals(bytes)).toBe(true);
  });

  it('never takes a computer for gone because an older keyring was read again', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    right.state.unseen.add('newcomer');
    const newcomer = computer(held, 'newcomer');
    await settle(left, right);
    const older = { devices: ['left', 'right'], version: right.state.ring.version };
    // This computer then sees the newcomer in a newer keyring, and the newcomer publishes.
    right.state.unseen.delete('newcomer');
    const bytes = Buffer.from('# Kept through a late answer\n');
    await newcomer.store.save({ scope: project, name: 'notes.md', bytes, by });
    await settle(newcomer, left, right);
    // A late answer puts the older keyring back here, without the newcomer; the record is withdrawn meanwhile.
    right.state.rollback = older;
    left.state.keptOff.add(scopeKey(project));
    await settle(left);
    left.state.connected = false;
    right.state.afterFeed = () => settle(newcomer);
    await settle(right);
    await settle(newcomer, right);
    const fresh = computer(held, 'fresh');
    await settle(fresh);
    const there = (await fresh.named('notes.md'))!;
    expect((await fresh.store.read(there, currentVersion(there)!)).equals(bytes)).toBe(true);
  });

  it('never deletes the pieces a device let in again publishes, while the removal of its earlier membership is all that is known', async () => {
    const held = service();
    const newcomer = computer(held, 'newcomer');
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    await settle(newcomer, left, right);
    // Taken out of the keyring (this computer reads that), then let in again under the same device id (not read here).
    right.state.unseen.add('newcomer');
    await settle(right);
    addedOf(held).set('newcomer', 2);
    const bytes = Buffer.from('# Let in again\n');
    await newcomer.store.save({ scope: project, name: 'notes.md', bytes, by });
    await settle(newcomer, left, right);
    // Withdrawn by another computer; while this one takes that departure, the device publishes again.
    left.state.keptOff.add(scopeKey(project));
    await settle(left);
    left.state.connected = false;
    right.state.afterFeed = () => settle(newcomer);
    await settle(right);
    await settle(newcomer, right);
    const fresh = computer(held, 'fresh');
    await settle(fresh);
    const there = (await fresh.named('notes.md'))!;
    expect((await fresh.store.read(there, currentVersion(there)!)).equals(bytes)).toBe(true);
  });

  it('sends its own pieces again under its new membership when it is let in again, and lets the old ones go', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    const bytes = Buffer.from('# Moved to a new name\n');
    await left.store.save({ scope: project, name: 'notes.md', bytes, by });
    await settle(left, right);
    const before = [...held.objects.keys()];
    addedOf(held).set('left', 2);
    await settle(left, right);
    await settle(left, right);
    // One piece, under the new name; the old one gone once the other computer sees the old membership has ended.
    expect(held.objects.size).toBe(1);
    expect(held.objects.has(before[0]!)).toBe(false);
    const there = (await right.named('notes.md'))!;
    const fresh = computer(held, 'fresh');
    await settle(fresh);
    expect((await fresh.store.read((await fresh.named('notes.md'))!, currentVersion(there)!)).equals(bytes)).toBe(true);
  });

  it('keeps a version on the service when it is let in again and there is no room for a second copy', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    const bytes = randomBytes(2_000);
    await left.store.save({ scope: project, name: 'data.bin', bytes, by });
    await settle(left, right);
    const before = [...held.objects.keys()];
    // Room for what is there (and a record a little larger), not for the pieces a second time.
    held.limit = (await held.call('left', 'GET', '/held/usage') as { bytes: number }).bytes + 500;
    addedOf(held).set('left', 2);
    await settle(left, right);
    // The version stays where it was, and opens on a computer that never had it.
    expect([...held.objects.keys()]).toEqual(before);
    const fresh = computer(held, 'fresh');
    await settle(fresh);
    const there = (await fresh.named('data.bin'))!;
    expect((await fresh.store.read(there, currentVersion(there)!)).equals(bytes)).toBe(true);
    // With room again it moves under the new name, and the old piece goes.
    held.limit = 512 * 1024 * 1024;
    left.later(BLOCKED_RETRY_MS);
    await settle(left, right);
    await settle(left, right);
    expect(held.objects.size).toBe(1);
    expect(held.objects.has(before[0]!)).toBe(false);
    const again = computer(held, 'again');
    await settle(again);
    expect((await again.store.read((await again.named('data.bin'))!, currentVersion(there)!)).equals(bytes)).toBe(true);
  });

  it('takes an artifact off the service at once when its project is kept off, even while an upload of it waits', async () => {
    const held = service();
    held.objectBytes = 200;
    const left = computer(held, 'left');
    await left.store.save({ scope: project, name: 'notes.md', bytes: Buffer.from('# One\n'), by });
    await settle(left);
    expect(held.objects.size).toBe(1);
    // A newer version the service will not take: the artifact waits before it is tried again.
    await left.store.save({ scope: project, name: 'notes.md', bytes: randomBytes(1_000), by });
    await settle(left);
    expect(artifactPlaceLine(await left.store.place((await left.named('notes.md'))!))).toBe(`Not synced · ${ARTIFACT_SYNC_WORDS.noObjects}`);
    // Kept off during that wait: record and pieces leave the service on the next pass, not after the wait.
    left.state.keptOff.add(scopeKey(project));
    await settle(left);
    expect([...held.records.values()].filter((r) => r.list)).toHaveLength(0);
    expect(held.objects.size).toBe(0);
  });

  it('goes on uploading where it stopped', async () => {
    const held = service();
    const left = computer(held, 'left', { failPut: 2 });
    await left.store.save({ scope: project, name: 'video.bin', bytes: randomBytes(2 * ARTIFACT_CHUNK_BYTES + 10), by });
    await expect(left.sync.pass()).rejects.toThrow('fetch failed');
    const video = (await left.named('video.bin'))!;
    expect((await left.store.syncState(video.id)).sent[currentVersion(video)!.id]).toBe(1);
    await settle(left);
    // Three pieces: one, the failed one, then the second and the third. The first was not sent again.
    expect(left.state.puts).toBe(4);
    expect(held.objects.size).toBe(3);
  });

  it('with no account keeps everything here and says why a version from elsewhere cannot be opened', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    await left.store.save({ scope: project, name: 'large.bin', bytes: randomBytes(2 * 1024 * 1024), by });
    await settle(left, right);
    right.state.account = false;
    right.state.connected = false;
    const large = (await right.named('large.bin'))!;
    expect(artifactPlaceLine(await right.store.place(large))).toBeNull();
    await expect(right.store.read(large, currentVersion(large)!)).rejects.toThrow(ARTIFACT_SYNC_WORDS.noAccount);
    right.state.account = true;
    await expect(right.store.read(large, currentVersion(large)!)).rejects.toThrow(ARTIFACT_SYNC_WORDS.offline);
    expect((await right.store.storage()).read).toBe(false);
  });
});

describe('the user’s rename, removal and restore across computers (step 2)', () => {
  it('carries a rename, a removal and a restore made on either computer to the other', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    const saved = await left.store.save({ scope: project, name: 'reports/week-51.md', bytes: Buffer.from('# Week 51\n'), by });
    await settle(left, right);
    left.time(20_000);
    await left.store.rename(saved.record.id, 'reports/week-51-final.md');
    await settle(left, right);
    expect(artifactName((await right.store.get(saved.record.id))!)).toBe('reports/week-51-final.md');
    // Removed on one, restored on the other: the later word wins everywhere, and it opens.
    left.time(30_000);
    await left.store.remove(saved.record.id);
    await settle(left, right);
    expect(isRemoved((await right.store.get(saved.record.id))!)).toBe(true);
    right.time(40_000);
    await right.store.restore(saved.record.id);
    await settle(right, left);
    const back = (await left.store.get(saved.record.id))!;
    expect(isRemoved(back)).toBe(false);
    expect(artifactName(back)).toBe('reports/week-51-final.md');
    expect((await left.store.read(back, currentVersion(back)!)).toString()).toBe('# Week 51\n');
    // A rename on one while the other renames later: the later name, on both.
    left.time(50_000);
    right.time(60_000);
    await left.store.rename(saved.record.id, 'a.md');
    await right.store.rename(saved.record.id, 'b.md');
    await settle(left, right);
    expect(artifactName((await left.store.get(saved.record.id))!)).toBe('b.md');
    expect(artifactName((await right.store.get(saved.record.id))!)).toBe('b.md');
  });

  it('refuses to restore once the 30 days have passed and it was purged, on the other computer too', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    const saved = await left.store.save({ scope: project, name: 'old.md', bytes: Buffer.from('# Old\n'), by });
    await settle(left, right);
    left.time(10_000);
    await left.store.remove(saved.record.id);
    left.time(10_000 + 31 * 24 * 3600_000);
    await settle(left, right);
    await expect(right.store.restore(saved.record.id)).rejects.toThrow(/more than 30 days ago/);
    await expect(left.store.restore(saved.record.id)).rejects.toThrow(/more than 30 days ago/);
  });
});

describe('a script saved on one computer, run by a stage on another', () => {
  const parsed = parseWorkflow({ name: 'Release checks', start: 'triage', stages: { triage: { does: { command: 'sh "$KESTREL_ARTIFACTS_DIR/triage.sh"' }, artifacts: ['triage.sh'], to: [{ stage: 'end', when: 'pass', on: 'pass' }] } } }, { roles: [...BUILT_IN_ROLES], agents: [] });
  if (!parsed.ok) throw new Error(parsed.problem);
  const def: Workflow = parsed.workflow;
  const scope: ArtifactScope = { kind: 'factory', factory: 'f1' };
  const workflowsOf = async () => [{ id: 'w1', factory: 'f1', def }];

  it('pins the version on the other computer and fetches it from Kestrel Connect when the stage needs it', async () => {
    const held = service();
    const desk = computer(held, 'desk');
    const node = computer(held, 'node');
    const script = Buffer.concat([Buffer.from('#!/bin/sh\necho triage\n'), Buffer.alloc(ARTIFACT_CHUNK_BYTES, 0x23)]);
    await desk.store.save({ scope, name: 'triage.sh', bytes: script, by: { kind: 'user' }, runnable: true });
    await settle(desk, node);
    const onNode = new WorkflowArtifacts({ store: node.store, workflows: workflowsOf, computer: () => 'kestrel-node01', factoriesOn: () => true });
    const record = (await node.named('triage.sh'))!;
    // Over the small-version bound, so not fetched in the background: only listed until a stage needs it.
    expect(node.store.hasBytes(currentVersion(record)!)).toBe(false);
    const run = { id: 'run-1', def, inFactory: { id: 'f1', name: 'Release engineering' } } as unknown as Run;
    const pins = await onNode.pin(run);
    expect(pins).toEqual({ 'triage.sh': { artifact: record.id, version: currentVersion(record)!.id, number: 1 } });
    const folder = join(realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-stage-'))), 'artifacts');
    await onNode.supply({ ...run, artifacts: pins }, ['triage.sh'], folder);
    expect(readFileSync(join(folder, 'triage.sh')).equals(script)).toBe(true);
    if (process.platform !== 'win32') expect(statSync(join(folder, 'triage.sh')).mode & 0o777).toBe(0o700);
  });

  it('fetches the scripts workflows name ahead on a computer that takes factory work, and says why when it cannot', async () => {
    const held = service();
    const desk = computer(held, 'desk');
    let onNode: WorkflowArtifacts | null = null;
    const node = computer(held, 'node', { wanted: () => onNode!.wanted() });
    onNode = new WorkflowArtifacts({ store: node.store, workflows: workflowsOf, computer: () => 'kestrel-node01', factoriesOn: () => true });
    const script = Buffer.concat([Buffer.from('echo\n'), Buffer.alloc(ARTIFACT_CHUNK_BYTES, 0x23)]);
    await desk.store.save({ scope, name: 'triage.sh', bytes: script, by: { kind: 'user' } });
    await settle(desk, node);
    expect(node.store.hasBytes(currentVersion((await node.named('triage.sh'))!)!)).toBe(true);

    // A version not sent yet by the computer that saved it: the stage is stopped naming it and this computer.
    const third = computer(held, 'third');
    desk.state.connected = false;
    await desk.store.save({ scope, name: 'triage.sh', bytes: Buffer.from('echo two\n'), by: { kind: 'user' } });
    const onThird = new WorkflowArtifacts({ store: third.store, workflows: workflowsOf, computer: () => 'kestrel-node02', factoriesOn: () => true });
    await settle(third);
    const run = { id: 'run-2', def, inFactory: { id: 'f1', name: 'Release engineering' } } as unknown as Run;
    third.state.connected = false;
    const folder = join(realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-stage-'))), 'artifacts');
    await expect(onThird.supply({ ...run, artifacts: await onThird.pin(run) }, ['triage.sh'], folder)).rejects.toThrow(/version 1 of “triage\.sh”, which cannot be supplied on kestrel-node02/);
    expect(existsSync(join(folder, 'triage.sh'))).toBe(false);
  });
});

describe('room and pruning across computers (step 6)', () => {
  it('purges an artifact removed over 30 days ago, here and on the service, and no computer sends it back', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    const saved = await left.store.save({ scope: project, name: 'old.md', bytes: Buffer.from('# Old\n'), by });
    await settle(left, right);
    expect(right.store.hasBytes(saved.version)).toBe(true);
    expect(held.objects.size).toBe(1);
    left.time(10_000);
    await left.store.remove(saved.record.id);
    await settle(left, right);
    // Within the 30 days nothing goes: it can be restored.
    left.time(10_000 + 29 * 24 * 3600_000);
    expect(await left.store.purgeExpired()).toBe(0);
    left.time(10_000 + 31 * 24 * 3600_000);
    await settle(left, right);
    const purged = (await left.store.get(saved.record.id))!;
    expect(keptVersions(purged)).toEqual([]);
    expect(purged.dropped).toEqual([saved.version.id]);
    expect(left.store.hasBytes(saved.version)).toBe(false);
    expect(held.objects.size).toBe(0);
    // The other computer, which still had the bytes, deletes its copy and key when it takes the tombstone in.
    const there = (await right.store.get(saved.record.id))!;
    expect(keptVersions(there)).toEqual([]);
    expect(right.store.hasBytes(saved.version)).toBe(false);
    await expect(right.store.contentKey(there, saved.version)).rejects.toThrow();
    // And nothing comes back on later passes.
    await settle(left, right);
    expect(held.objects.size).toBe(0);
    expect(keptVersions((await left.store.get(saved.record.id))!)).toEqual([]);
  });

  it('drops versions past the tenth on the service too', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    for (let n = 0; n < 12; n++) {
      await left.store.save({ scope: project, name: 'log.txt', bytes: Buffer.from(`run ${n}\n`), by });
      await settle(left);
    }
    await settle(left, right);
    expect(keptVersions((await right.named('log.txt'))!)).toHaveLength(10);
    expect(held.objects.size).toBe(10);
  });

  it('on low disk drops only the local pieces it can fetch again, never what is only here, never one in use, and opens it again', async () => {
    const held = service();
    const left = computer(held, 'left');
    const big = randomBytes(2 * 1024 * 1024);
    const sent = await left.store.save({ scope: project, name: 'export.bin', bytes: big, by });
    const small = await left.store.save({ scope: project, name: 'notes.md', bytes: Buffer.from('# Notes\n'), by });
    await settle(left);
    // Only here: a project kept off, and a version not sent yet.
    left.state.keptOff.add(scopeKey({ kind: 'account' }));
    const kept = await left.store.save({ scope: { kind: 'account' }, name: 'private.bin', bytes: randomBytes(2 * 1024 * 1024), by });
    left.state.connected = false;
    const unsent = await left.store.save({ scope: project, name: 'fresh.bin', bytes: randomBytes(2 * 1024 * 1024), by });
    left.state.connected = true;

    // A dry run says what would go and drops nothing.
    expect(await left.store.dropFetchable({ enough: () => false, dryRun: true })).toEqual({ versions: 1, bytes: big.length + 16 });
    expect(left.store.hasBytes(sent.version)).toBe(true);

    const dropped = await left.store.dropFetchable({ enough: () => false });
    expect(dropped).toEqual({ versions: 1, bytes: big.length + 16 });
    expect(left.store.hasBytes(sent.version)).toBe(false);
    for (const v of [small.version, kept.version, unsent.version]) expect(left.store.hasBytes(v)).toBe(true);
    // It downloads again when opened.
    expect((await left.store.read(sent.record, sent.version)).equals(big)).toBe(true);

    // Enough room already: nothing goes.
    expect(await left.store.dropFetchable({ enough: () => true })).toEqual({ versions: 0, bytes: 0 });
    // A piece the service no longer has is never dropped here.
    held.objects.clear();
    expect(await left.store.dropFetchable({ enough: () => false })).toEqual({ versions: 0, bytes: 0 });
    expect(left.store.hasBytes(sent.version)).toBe(true);
    // No link: nothing.
    left.state.connected = false;
    expect(await left.store.dropFetchable({ enough: () => false })).toEqual({ versions: 0, bytes: 0 });
  });

  it('never drops a version being read, nor one a workflow runs', async () => {
    const held = service();
    let wantedNow: { record: Awaited<ReturnType<ArtifactStore['get']>>; version: ReturnType<typeof currentVersion> }[] = [];
    const left = computer(held, 'left', { wanted: async () => wantedNow as never });
    const a = await left.store.save({ scope: project, name: 'a.bin', bytes: randomBytes(2 * 1024 * 1024), by });
    const b = await left.store.save({ scope: project, name: 'b.bin', bytes: randomBytes(2 * 1024 * 1024), by });
    await settle(left);
    wantedNow = [{ record: a.record, version: a.version }];
    // b is being read while the pass runs.
    const reading = left.store.read(b.record, b.version);
    expect(left.store.inUse(b.version.id)).toBe(true);
    expect(left.store.dropLocal(b.version)).toBe(0);
    await reading;
    expect(left.store.inUse(b.version.id)).toBe(false);
    expect(await left.store.dropFetchable({ enough: () => false })).toMatchObject({ versions: 1 });
    expect(left.store.hasBytes(a.version)).toBe(true);
    expect(left.store.hasBytes(b.version)).toBe(false);
  });
});
