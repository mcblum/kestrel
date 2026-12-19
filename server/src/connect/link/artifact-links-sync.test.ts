// Public links to artifacts across computers (kestrel-artifacts.md, section 15; artifacts-sync.ts): two computers of
// one account on one fake service. A link made on one, its card sealed under the link key and opened as the page would;
// a later version rewriting the card; the other computer knowing the link and rewriting a card it finds behind; a
// version taken off the card before its pieces go; removal taking the link down and restore bringing the same address
// back; End link; and the refusals.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { artifactsKey } from '../../artifacts/key.ts';
import { openLinkCard } from '../../artifacts/link-seal.ts';
import { openChunk } from '../../artifacts/seal.ts';
import { ArtifactStore } from '../../artifacts/store.ts';
import { memoryPersistence } from '../../persistence/memory.ts';
import { asLinkCard, linkField, LINK_WORDS, type LinkCard } from '@kestrel/agent-contract/shared/artifact-links';
import { keptOffWords } from '../../shared/artifact-manifest.ts';
import { ARTIFACT_VERSIONS_KEPT, artifactName, scopeKey, type ArtifactMaker, type ArtifactScope } from '@kestrel/agent-contract/shared/artifacts';
import { ArtifactsSync, LINK_CHECK_MS } from './artifacts-sync.ts';
import { FakeHeldService } from './connect-fakes.ts';
import { HeldApi } from './held-api.ts';
import { HeldLinks } from './held-links.ts';
import { HeldObjects } from './held-objects.ts';

const keys = new Map([[1, Buffer.alloc(32, 1)]]);
const idKey = Buffer.alloc(32, 2);
const by: ArtifactMaker = { kind: 'session', session: 's1', agent: 'claude', title: 'Weekly report' };
const project: ArtifactScope = { kind: 'project', project: 'account|example.test/team/app' };
const ORIGIN = 'https://share.example.test';
const syncs: ArtifactsSync[] = [];

function service(): FakeHeldService {
  const held = new FakeHeldService();
  held.generation = 1;
  return held;
}

function computer(held: FakeHeldService, device: string) {
  held.addDevice(device, device, 'desktop');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `kestrel-links-${device}-`)));
  const db = memoryPersistence();
  let clock = 1_000;
  const state = { connected: true, account: true, keptOff: new Set<string>(), wall: Date.now(), origin: ORIGIN as string | null, asked: true };
  const store = new ArtifactStore(db, dir, artifactsKey(dir, null), () => (clock += 10));
  const api = new HeldApi((method, path, body) => held.call(device, method, path, body));
  const objects = new HeldObjects((method, path, body) => held.callBytes(device, method, path, body), (method, path, body) => held.call(device, method, path, body));
  const links = new HeldLinks((method, path, body) => held.call(device, method, path, body));
  const sync = new ArtifactsSync({
    registry: null,
    store,
    settings: db,
    debounceMs: 3_600_000,
    link: () => (state.connected ? { api, objects, links, key: { generation: 1, adk: keys.get(1)!, idKey } } : null),
    account: () => state.account,
    keyFor: (generation) => keys.get(generation)!,
    placement: async (scope) => ({ keptOff: state.keptOff.has(scopeKey(scope)) ? keptOffWords(scope) : null, project: scope.kind === 'project' ? 'p1' : null }),
    device: () => device,
    objectStore: async () => ({ maxBytes: held.objectBytes }),
    now: () => state.wall,
    publicOrigin: async () => {
      if (!state.asked) throw new Error('not reached');
      return state.origin;
    },
  });
  syncs.push(sync);
  const named = async (name: string) => (await store.list()).find((r) => artifactName(r) === name) ?? null;
  return { store, sync, db, state, named };
}

async function settle(...computers: { sync: ArtifactsSync }[]) {
  for (let round = 0; round < 4; round++) for (const c of computers) { let n = 0; while (await c.sync.pass()) if (++n > 20) throw new Error('a pass never settles'); }
}

/** The page's read: the card by the link id, opened with the key after `#`. */
function openPage(held: FakeHeldService, address: string): LinkCard | null {
  const url = new URL(address);
  const id = url.pathname.split('/').pop()!;
  const sealed = held.publicCard(id);
  return sealed ? asLinkCard(JSON.parse(openLinkCard(url.hash.slice(1), id, sealed))) : null;
}

/** One version's bytes as the page gets them: each piece through the link, opened under the card's content key. */
function pageBytes(held: FakeHeldService, address: string, card: LinkCard, n: number): Buffer {
  const id = new URL(address).pathname.split('/').pop()!;
  const v = card.versions.find((x) => x.n === n)!;
  return Buffer.concat(v.objects.map((objectId, i) => openChunk(Buffer.from(v.key, 'base64'), v.artifact, v.id, i, v.chunks, held.publicObject(id, objectId)!)));
}

afterEach(async () => {
  for (const sync of syncs.splice(0)) await sync.close();
});

describe('public links to artifacts', () => {
  it('makes a link whose card opens with the key after # and serves every kept version, the service seeing no name or key', async () => {
    const held = service();
    const left = computer(held, 'left');
    await left.store.save({ scope: project, name: 'reports/week-51.md', bytes: Buffer.from('# One\n'), by });
    await left.store.save({ scope: project, name: 'reports/week-51.md', bytes: Buffer.from('# Two\n'), by });
    await settle(left);
    const record = (await left.named('reports/week-51.md'))!;

    const shared = await left.store.makeLink(record.id, 7);
    expect(shared.link!.address!).toMatch(/^https:\/\/share\.example\.test\/a\/[A-Za-z0-9_-]{22}#[A-Za-z0-9_-]{43}$/);
    expect(shared.link!.until).toBe(left.state.wall + 7 * 86_400_000);
    const card = openPage(held, shared.link!.address!)!;
    expect(card.name).toBe('week-51.md');
    expect(card.versions.map((v) => v.n)).toEqual([2, 1]);
    expect(card.current).toBe(card.versions[0]!.id);
    expect(pageBytes(held, shared.link!.address!, card, 1).toString()).toBe('# One\n');
    expect(pageBytes(held, shared.link!.address!, card, 2).toString()).toBe('# Two\n');

    // Beside the card: the objects it may serve, the expiry, the project's tag; never the key, a name or the folders.
    const [id, link] = [...held.links][0]!;
    expect(link.objects).toEqual(card.versions.flatMap((v) => v.objects));
    expect(link.expiresAt).toBe(shared.link!.until);
    expect(link.project).toBeTruthy();
    const key = new URL(shared.link!.address!).hash.slice(1);
    expect(`${id} ${link.card.toString('latin1')} ${link.revision}`).not.toMatch(new RegExp(`${key}|week-51|reports`));
    // The key is not in the database in the clear, and the record says the artifact is shared.
    const kept = (await left.db.getArtifact(record.id))!;
    expect(JSON.stringify(kept)).not.toContain(key);
    expect(linkField(kept)!.id).toBe(id);
    // An object the link does not list is not served through it.
    expect(held.publicObject(id, 'not-one-of-them')).toBeNull();
  });

  it('rewrites the card after a new version, and the other computer knows the link and rewrites a card it finds behind', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    await left.store.save({ scope: project, name: 'notes.md', bytes: Buffer.from('first'), by });
    await settle(left, right);
    const record = (await left.named('notes.md'))!;
    const { link } = await left.store.makeLink(record.id, null);
    expect(link!.until).toBeNull();
    await settle(left, right);

    // The other computer has the same link, its key wrapped under its own artifacts key.
    const there = (await right.named('notes.md'))!;
    expect((await right.store.shareView(there)).link!.address!).toBe(link!.address!);
    expect(JSON.stringify(await right.db.getArtifact(there.id))).not.toContain(new URL(link!.address!).hash.slice(1));

    // A version saved on the other computer: it writes the record, then the card.
    await right.store.save({ scope: project, name: 'notes.md', bytes: Buffer.from('second'), by });
    await settle(right, left);
    const card = openPage(held, link!.address!)!;
    expect(card.versions.map((v) => v.n)).toEqual([2, 1]);
    expect(pageBytes(held, link!.address!, card, 2).toString()).toBe('second');

    // The service's card falls behind (an old one written back): found when the revision is asked, and written again.
    const [id] = [...held.links.keys()];
    held.links.set(id!, { ...held.links.get(id!)!, revision: 'stale' });
    left.state.wall += LINK_CHECK_MS;
    await settle(left);
    expect(held.links.get(id!)!.revision).not.toBe('stale');
  });

  it('takes a version off the card before its pieces are deleted', async () => {
    const held = service();
    const left = computer(held, 'left');
    await left.store.save({ scope: project, name: 'log.txt', bytes: Buffer.from('v1'), by });
    await settle(left);
    const record = (await left.named('log.txt'))!;
    const { link } = await left.store.makeLink(record.id, null);
    const first = openPage(held, link!.address!)!.versions[0]!;
    // Writing the card is watched: when it is written, the oldest version's pieces must still be there.
    const calls: string[] = [];
    const objectsGone = () => first.objects.every((o) => !held.objects.has(o));
    const put = held.call.bind(held);
    held.call = async (device, method, path, body) => {
      if (method === 'PUT' && path.startsWith('/held/links/')) calls.push(objectsGone() ? 'card after delete' : 'card before delete');
      return put(device, method, path, body);
    };
    for (let i = 2; i <= ARTIFACT_VERSIONS_KEPT + 1; i++) await left.store.save({ scope: project, name: 'log.txt', bytes: Buffer.from(`v${i}`), by });
    await settle(left);
    expect(objectsGone()).toBe(true);
    expect(calls).toContain('card before delete');
    expect(calls).not.toContain('card after delete');
    expect(openPage(held, link!.address!)!.versions.some((v) => v.id === first.id)).toBe(false);
  });

  it('keeps the pieces a card lists while the service refuses the card', async () => {
    const held = service();
    const left = computer(held, 'left');
    await left.store.save({ scope: project, name: 'log.txt', bytes: Buffer.from('v1'), by });
    await settle(left);
    const record = (await left.named('log.txt'))!;
    const { link } = await left.store.makeLink(record.id, null);
    const first = openPage(held, link!.address!)!.versions[0]!;
    const put = held.call.bind(held);
    held.call = async (device, method, path, body) => {
      if (method === 'PUT' && path.startsWith('/held/links/')) throw new (await import('./service.ts')).ServiceRefusal(503, 'busy', 'Try again later.');
      return put(device, method, path, body);
    };
    for (let i = 2; i <= ARTIFACT_VERSIONS_KEPT + 1; i++) await left.store.save({ scope: project, name: 'log.txt', bytes: Buffer.from(`v${i}`), by });
    await settle(left);
    expect(first.objects.every((o) => held.objects.has(o))).toBe(true);
    held.call = put;
    await settle(left);
    expect(first.objects.every((o) => !held.objects.has(o))).toBe(true);
  });

  it('removing takes the link down and restore brings the same address back; End link ends it for good', async () => {
    const held = service();
    const left = computer(held, 'left');
    const right = computer(held, 'right');
    await left.store.save({ scope: project, name: 'notes.md', bytes: Buffer.from('text'), by });
    await settle(left, right);
    const record = (await left.named('notes.md'))!;
    const { link } = await left.store.makeLink(record.id, null);
    await settle(left, right);

    await left.store.remove(record.id);
    await settle(left, right);
    expect(openPage(held, link!.address!)).toBeNull();
    expect(held.links.size).toBe(0);
    // Removed on the other computer too, it says nothing is shared.
    expect((await right.store.shareView((await right.named('notes.md'))!)).link).toBeNull();

    // Restored on the other computer: the same address works again.
    await right.store.restore(record.id);
    await settle(right, left);
    expect(openPage(held, link!.address!)!.name).toBe('notes.md');
    expect((await left.store.shareView((await left.named('notes.md'))!)).link!.address!).toBe(link!.address!);

    // A new link ends the old one at once.
    const renewed = await left.store.makeLink(record.id, 1);
    expect(renewed.link!.address!).not.toBe(link!.address!);
    expect(openPage(held, link!.address!)).toBeNull();
    expect(openPage(held, renewed.link!.address!)).not.toBeNull();

    // End link: gone on the service at once, the field cleared on every computer, not brought back by a restore.
    await settle(left, right);
    const ended = await right.store.endLink(record.id);
    expect(ended.link).toBeNull();
    expect(openPage(held, renewed.link!.address!)).toBeNull();
    await settle(right, left);
    expect(linkField((await left.named('notes.md'))!)).toBeNull();
    expect(held.links.size).toBe(0);
  });

  it('takes the link down when the link ends by itself, and when the project is kept off', async () => {
    const held = service();
    const left = computer(held, 'left');
    await left.store.save({ scope: project, name: 'a.md', bytes: Buffer.from('a'), by });
    await left.store.save({ scope: project, name: 'b.md', bytes: Buffer.from('b'), by });
    await settle(left);
    const a = (await left.named('a.md'))!;
    const b = (await left.named('b.md'))!;
    await left.store.makeLink(a.id, 1);
    await left.store.makeLink(b.id, null);
    expect(held.links.size).toBe(2);

    left.state.wall += 2 * 86_400_000;
    await settle(left);
    expect((await left.store.shareView((await left.named('a.md'))!)).link).toBeNull();
    expect([...held.links.values()].every((l) => l.expiresAt === null)).toBe(true);

    left.state.keptOff.add(scopeKey(project));
    await left.store.setFields(b.id, { runnable: false });
    await settle(left);
    expect(held.links.size).toBe(0);
    expect((await left.store.shareView((await left.named('b.md'))!)).blocked).toBe(`Only here · ${keptOffWords(project)}`);
  });

  it('refuses a link for an artifact kept off, removed, with no account, offline or with nothing on the service, and changes nothing', async () => {
    const held = service();
    const left = computer(held, 'left');
    await left.store.save({ scope: project, name: 'a.md', bytes: Buffer.from('a'), by });
    const record = (await left.named('a.md'))!;
    // Nothing on the service yet.
    await expect(left.store.makeLink(record.id, null)).rejects.toThrow(LINK_WORDS.nothingHeld('a.md'));
    await settle(left);
    left.state.keptOff.add(scopeKey(project));
    await expect(left.store.makeLink(record.id, null)).rejects.toThrow(`Only here · ${keptOffWords(project)}`);
    left.state.keptOff.clear();
    left.state.connected = false;
    await expect(left.store.makeLink(record.id, null)).rejects.toThrow(LINK_WORDS.offline);
    left.state.connected = true;
    await expect(left.store.makeLink(record.id, 3)).rejects.toThrow(LINK_WORDS.badDays);
    held.linksPerAccount = 0;
    await expect(left.store.makeLink(record.id, null)).rejects.toThrow(/most it may have/);
    held.linksPerAccount = 100;
    left.state.account = false;
    await expect(left.store.makeLink(record.id, null)).rejects.toThrow(LINK_WORDS.noAccount);
    left.state.account = true;
    await left.store.remove(record.id);
    await expect(left.store.makeLink(record.id, null)).rejects.toThrow(LINK_WORDS.removed('a.md'));
    expect(held.links.size).toBe(0);
    expect(linkField((await left.named('a.md'))!)).toBeNull();
  });

  describe('with public links off on the service (no page origin)', () => {
    it('offers no link, refuses one without writing anything, and never uses another origin', async () => {
      const held = service();
      const left = computer(held, 'left');
      await left.store.save({ scope: project, name: 'notes.md', bytes: Buffer.from('# Notes\n'), by });
      await settle(left);
      const record = (await left.named('notes.md'))!;
      left.state.origin = null;

      expect(await left.store.shareView((await left.named('notes.md'))!)).toEqual({ link: null, blocked: LINK_WORDS.linksOff });
      await expect(left.store.makeLink(record.id, null)).rejects.toThrow(LINK_WORDS.linksOff);
      expect(held.links.size).toBe(0);
      expect(linkField((await left.db.getArtifact(record.id))!)).toBeNull();
    });

    it('keeps an existing link there to end: no address to open or copy, and End link takes it down', async () => {
      const held = service();
      const left = computer(held, 'left');
      await left.store.save({ scope: project, name: 'notes.md', bytes: Buffer.from('# Notes\n'), by });
      await settle(left);
      const record = (await left.named('notes.md'))!;
      await left.store.makeLink(record.id, null);
      left.state.origin = null;

      expect(await left.store.shareView((await left.named('notes.md'))!)).toEqual({ link: { address: null, until: null }, blocked: LINK_WORDS.linksOff });
      await left.store.endLink(record.id);
      expect(held.links.size).toBe(0);
      expect(linkField((await left.db.getArtifact(record.id))!)).toBeNull();
    });

    it('does not call a service it cannot reach off: the link stays, unblocked, and making one says it cannot be reached', async () => {
      const held = service();
      const left = computer(held, 'left');
      await left.store.save({ scope: project, name: 'notes.md', bytes: Buffer.from('# Notes\n'), by });
      await settle(left);
      const record = (await left.named('notes.md'))!;
      left.state.asked = false;

      expect(await left.store.shareView((await left.named('notes.md'))!)).toEqual({ link: null, blocked: null });
      await expect(left.store.makeLink(record.id, null)).rejects.toThrow(LINK_WORDS.offline);
    });
  });
});

