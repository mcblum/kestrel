// Every kind of record read from the account after the account key changed (docs/designs/account-history-sync.md,
// section 4): the laptop re-seals the records of the Mac mini, which is offline and never writes again, and the
// service then names the laptop as their writer. A computer that joins later, and the laptop itself, still take them,
// and nobody takes or deletes a record that is not what it says.
import { afterEach, describe, expect, it } from 'vitest';
import { headLabel, HEADS_LIST, offersLabel, OFFERS_LIST, offersRecordOf, type Machine } from '@kestrel/agent-contract/computers';
import { projectLabel, projectRecordOf, PROJECTS_LIST } from '@kestrel/agent-contract/connect';
import type { Project } from '@kestrel/agent-contract/core';
import { PROJECT_FILES_LIST, projectFileLabel } from '@kestrel/agent-contract/projects';
import { ARRANGEMENT_LIST, arrangementLabel, arrangementRecordOf, seenLabel, SEEN_LIST, seenRecordOf, seenSessionLabel, seenSessionRecordOf, type Fields } from '@kestrel/agent-contract/sidebar';
import { memoryPersistence } from '../../persistence/memory.ts';
import { SeenStore } from '../../seen.ts';
import { Workspace } from '../../workspace.ts';
import { ArrangementSync, arrangementSource } from './arrangement-sync.ts';
import { MOMENTS_LIST, momentsLabel, MomentsSync, type BearingsAcrossSource } from './bearings-sync.ts';
import { BookSync, fieldRecordOf, type BookPart } from './book-sync.ts';
import { FakeHeldService } from './connect-fakes.ts';
import { keyDesks, KeyDesk } from './key-change-desks.ts';
import { OffersSync } from './offers-sync.ts';
import { ProjectSync, ProjectUploader, type ProjectUpload } from './project-sync.ts';
import { ReplicaSync } from './replica-sync.ts';
import { SeenSync } from './seen-sync.ts';
import { ServiceRefusal } from './service.ts';

const LAPTOP: Machine = { id: 'laptop-1', name: 'Laptop' };
const MINI: Machine = { id: 'mini-1', name: 'Mac mini' };
const THIRD: Machine = { id: 'node-1', name: 'Worker' };
const FAR = 4_000_000_000_000;

let closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing) await close();
  closing = [];
});

const common = (desk: KeyDesk) => ({
  api: () => desk.api(), key: () => desk.keys.ready(), keyFor: (g: number) => desk.keys.keyFor(g),
  desk: () => desk.machine, machines: () => desk.others(), keptOff: () => [], headsRead: () => false, settleMs: 60_000,
});

/** A reader as one computer runs it: a pass, and what it then holds of the Mac mini. */
interface Reader { run(): Promise<unknown>; holds(): Promise<unknown> }
interface Kind {
  name: string;
  label: string;
  list: string;
  /** What the Mac mini wrote, `n` telling one write from the next. */
  value(n: number): unknown;
  reader(desk: KeyDesk): Reader;
  /** What a reader holds once it has taken write `n`. */
  held(n: number): unknown;
}

const reading = (sync: { run(): Promise<unknown>; close(): Promise<void> }, holds: () => Promise<unknown>): Reader => {
  closing.push(() => sync.close());
  return { run: () => sync.run(), holds };
};

function seenReader(desk: KeyDesk): Reader & { store: SeenStore } {
  const settings = new Map<string, string>([['seen-marks', '{}']]);
  const store = new SeenStore({ settings: { getSetting: async (k) => settings.get(k) ?? null, putSetting: async (k, v) => void settings.set(k, v) }, sessions: async () => [] });
  const sync = new SeenSync({ ...common(desk), source: { store, sessions: async () => ({ local: [], archived: [], remote: ['s1'] }) } });
  return { ...reading(sync, async () => (await store.othersMarks())[MINI.id]), store };
}

const KINDS: Kind[] = [
  {
    name: 'a book', label: `test|${MINI.id}`, list: 'test',
    value: (n) => fieldRecordOf('test', MINI, { note: [n, `write ${n}`] }),
    reader: (desk) => {
      let book: Fields = {};
      const part: BookPart<null> = {
        name: 'test-book', what: 'the test book', list: 'test', label: (id) => `test|${id}`, kind: 'test',
        book: { book: async () => book, saveBook: async (next) => void (book = next), onOwnChange: () => () => undefined },
        context: async () => null, outgoing: () => ({}), incoming: (f) => f, kept: (f) => f, sessions: async () => new Set(),
      };
      return reading(new BookSync(part, common(desk)), async () => book.note?.[1]);
    },
    held: (n) => `write ${n}`,
  },
  {
    name: 'the arrangement', label: arrangementLabel(MINI.id), list: ARRANGEMENT_LIST,
    value: (n) => arrangementRecordOf(MINI, { 's|s1|title': [FAR + n, `Title ${n}`] }),
    reader: (desk) => {
      const ws = new Workspace(memoryPersistence());
      const added = ws.addSession({ id: 's1', title: 's1', agent: 'claude', startedIn: null });
      const sync = new ArrangementSync({ ...common(desk), source: arrangementSource(ws), later: () => () => undefined });
      return reading({ run: async () => { await added; await sync.run(); }, close: () => sync.close() }, async () => (await ws.arrangement.book())?.['s|s1|title']?.[1]);
    },
    held: (n) => `Title ${n}`,
  },
  {
    name: 'what was seen, per session', label: seenSessionLabel(MINI.id, 's1'), list: SEEN_LIST,
    value: (n) => seenSessionRecordOf(MINI, 's1', { s1: [n, n] }),
    reader: seenReader, held: (n) => ({ s1: [n, n] }),
  },
  {
    name: "what was seen, an older computer's whole record", label: seenLabel(MINI.id), list: SEEN_LIST,
    value: (n) => seenRecordOf(MINI, { s1: [n, n] }),
    reader: seenReader, held: (n) => ({ s1: [n, n] }),
  },
  {
    name: 'what a computer offers', label: offersLabel(MINI.id), list: OFFERS_LIST,
    value: (n) => offersRecordOf(MINI, n, { here: 'Mac mini', allowed: true, agents: [], presets: [], start: { agent: 'claude', model: 'm', effort: 'high', fast: false, permission: 'ask' }, providers: [], missing: [], projects: [] } as never),
    reader: (desk) => {
      const ws = new Workspace(memoryPersistence());
      // Its own record is not what is tested: writing it fails, which a pass that reads survives.
      const refused = async () => { throw new Error('not in this test'); };
      const source = { settings: refused, agents: async () => [] } as never;
      const sync = new OffersSync({ ...common(desk), source, store: ws.accountOffers, watch: () => () => undefined });
      return reading(sync, async () => (await ws.accountOffers.view())[MINI.id]?.made);
    },
    held: (n) => n,
  },
  {
    name: 'a project', label: projectLabel('p1'), list: PROJECTS_LIST,
    value: (n) => projectRecordOf({ id: 'p1', name: `Shop ${n}`, folders: [], defaultFolderId: null }, [], MINI, '/home/me'),
    reader: (desk) => {
      const ws = new Workspace(memoryPersistence());
      const sync = new ProjectSync({ ...common(desk), store: ws.accountProjects });
      return reading(sync, async () => (await ws.accountProjects.list()).map((h) => h.project.name).join());
    },
    held: (n) => `Shop ${n}`,
  },
  {
    name: "a session's head", label: headLabel('s1'), list: HEADS_LIST,
    value: (n) => ({ v: 1, kind: 'head', machine: MINI, session: { id: 's1', title: `Session ${n}`, agent: 'claude', state: 'done', chunks: 0, createdAt: 1, updatedAt: n, lastActivityAt: n } }),
    reader: (desk) => {
      const ws = new Workspace(memoryPersistence());
      const sync = new ReplicaSync({ ...common(desk), replica: ws.account });
      return reading(sync, async () => (await ws.account.heads()).map((h) => h.title).join());
    },
    held: (n) => `Session ${n}`,
  },
  {
    name: "a session's moments", label: momentsLabel('s1'), list: MOMENTS_LIST,
    value: (n) => ({ v: 1, kind: 'moments', machine: { id: MINI.id }, session: 's1', record: { mark: null, through: n, moments: [] } }),
    reader: (desk) => {
      let through: number | null = null;
      const source = {
        book: { book: async () => ({}), sentMoments: async () => null, keepSentMoments: async () => undefined },
        moments: { listMoments: async () => [], takeIn: async (_id: string, r: { through: number }) => ((through = r.through), true), onChange: () => () => undefined, keepOnly: async () => undefined },
        places: async () => new Map([['s1', { machine: MINI.id, project: null, stays: false }]]),
      } as unknown as BearingsAcrossSource;
      return reading(new MomentsSync(source, common(desk)), async () => through);
    },
    held: (n) => n,
  },
];

/** The laptop made the account and let the Mac mini in; the Mac mini wrote, and is offline from then on. */
async function account(kind?: Kind) {
  const service = new FakeHeldService();
  const [laptop, mini] = (await keyDesks(service, LAPTOP, MINI)) as [KeyDesk, KeyDesk];
  if (kind) await mini.put(kind.label, kind.list, kind.value(1));
  /** A phone is removed: the laptop changes the key and re-seals what is there. */
  const keyChanges = async () => {
    await laptop.phoneComesAndGoes();
    await laptop.keys.sync();
    await laptop.keys.reseal();
  };
  return { service, laptop, mini, keyChanges };
}

async function joins(service: FakeHeldService, by: KeyDesk, machine: Machine): Promise<KeyDesk> {
  const desk = new KeyDesk(service, machine);
  await by.letIn(desk);
  return desk;
}

describe.each(KINDS)('$name, after the account key changed', (kind) => {
  it('is taken by a computer that joins while its owner is offline', async () => {
    const { service, laptop, keyChanges } = await account(kind);
    await keyChanges();
    expect(service.records.get(laptop.tag(kind.label))).toMatchObject({ writer: LAPTOP.id, generation: 2 });
    const reader = kind.reader(await joins(service, laptop, THIRD));
    await reader.run();
    expect(await reader.holds()).toEqual(kind.held(1));
  });

  it('is taken by the computer that re-sealed it, when it had not read it yet', async () => {
    const { laptop, mini, keyChanges } = await account(kind);
    const reader = kind.reader(laptop);
    await reader.run();
    // Before any key change, as it always was.
    expect(await reader.holds()).toEqual(kind.held(1));
    await mini.put(kind.label, kind.list, kind.value(2));
    await keyChanges();
    await reader.run();
    expect(await reader.holds()).toEqual(kind.held(2));
  });

  it('is taken when the computer that re-sealed it has left the account too, so the service names no writer', async () => {
    const service = new FakeHeldService();
    const [laptop, mini, third] = (await keyDesks(service, LAPTOP, MINI, THIRD)) as [KeyDesk, KeyDesk, KeyDesk];
    await mini.put(kind.label, kind.list, kind.value(1));
    await laptop.phoneComesAndGoes();
    await third.keys.sync();
    await third.keys.reseal();
    service.removeDevice(THIRD.id);
    expect(service.records.get(laptop.tag(kind.label))!.writer).toBeNull();
    await laptop.keys.sync();
    const reader = kind.reader(laptop);
    await reader.run();
    expect(await reader.holds()).toEqual(kind.held(1));
  });

  it('is refused under an id that is not its own, and when it is about a computer outside the keyring', async () => {
    const { service, laptop, mini } = await account();
    const id = await mini.put(`${kind.label}|elsewhere`, kind.list, kind.value(1));
    expect(service.records.has(id)).toBe(true);
    const reader = kind.reader(laptop);
    await reader.run();
    expect(await reader.holds()).not.toEqual(kind.held(1));
    // Under its own id, but its computer has left.
    await mini.put(kind.label, kind.list, kind.value(1));
    service.removeDevice(MINI.id);
    await laptop.keys.sync();
    const again = kind.reader(laptop);
    await again.run();
    expect(await again.holds()).not.toEqual(kind.held(1));
  });

  it.each([['at once', false], ['once the service can be asked again', true]])('is taken %s when the old keys went while its body was on the way', async (_how, cut) => {
    const { service, laptop, mini } = await account(kind);
    await laptop.phoneComesAndGoes();
    await laptop.keys.sync();
    await mini.keys.sync();
    // A third computer that holds the new key and has not opened the old one yet.
    const third = await joins(service, laptop, THIRD);
    await third.restart();
    const reader = kind.reader(third);
    let reads = 0;
    third.through = (call) => async (method, path, body) => {
      if (path === '/held/records/read' && ++reads === 2 && cut) throw new Error('fetch failed');
      const answer = await call(method, path, body);
      if (path === '/held/records/read' && reads === 1) {
        await laptop.keys.reseal();
        await third.keys.sync();
        expect(() => third.keys.keyFor(1)).toThrow();
      }
      return answer;
    };
    await reader.run().catch(() => undefined);
    if (!cut) expect(await reader.holds()).toEqual(kind.held(1));
    await reader.run();
    expect(await reader.holds()).toEqual(kind.held(1));
  });

  it('is read once the new key is here, when its notice came before the key', async () => {
    const { laptop, mini, service } = await account(kind);
    const third = await joins(service, laptop, THIRD);
    await mini.keys.sync();
    const reader = kind.reader(third);
    await reader.run();
    await mini.phoneComesAndGoes();
    await mini.keys.sync();
    await mini.put(kind.label, kind.list, kind.value(2));
    await mini.keys.reseal();
    // The worker still holds the old key.
    await reader.run().catch(() => undefined);
    await third.keys.sync();
    await reader.run();
    expect(await reader.holds()).toEqual(kind.held(2));
  });
});

describe('a notice read with the re-seal', () => {
  it("a change of another computer still reaches the computer that re-sealed the record right after it", async () => {
    const kind = KINDS.find((k) => k.name === "a session's head")!;
    const { service, laptop, mini } = await account(kind);
    const notice = (after: number | null) => {
      const told = service.notices.filter((n) => n.to.includes(LAPTOP.id) && n.change?.held);
      const last = told.at(-1)!;
      return { service: 'changed', seq: last.message.seq, after, held: [last.change!.held], read: [] };
    };
    const ws = new Workspace(memoryPersistence());
    const sync = new ReplicaSync({ ...common(laptop), api: () => laptop.api('replica'), replica: ws.account });
    closing.push(() => sync.close());
    laptop.feed.noticed(notice(null));
    const chained = notice(null).seq as number;
    await sync.run();
    expect((await ws.account.heads()).map((h) => h.title)).toEqual(['Session 1']);

    await mini.put(kind.label, kind.list, kind.value(2));
    laptop.feed.noticed(notice(chained));
    await laptop.phoneComesAndGoes();
    await laptop.keys.sync();
    await laptop.keys.reseal();
    await sync.run();
    expect((await ws.account.heads()).map((h) => h.title)).toEqual(['Session 2']);
  });
});

describe("a computer's own records after another re-sealed them", () => {
  const project = (id: string): Project => ({ id, name: id, folders: [], defaultFolderId: null });
  const upload = (desk: KeyDesk, uploader: ProjectUploader, over: Partial<ProjectUpload>) =>
    uploader.pass({ api: desk.api(), key: desk.keys.ready()!, keyFor: (g: number) => desk.keys.keyFor(g), desk: desk.machine, projects: [], keptOff: [], repos: async () => [], ...over } as ProjectUpload);
  const file = { id: 'f1', name: 'notes.md', size: 5, mediaType: 'text/markdown', addedAt: 1, sha256: 'a'.repeat(64) };
  const withFiles = (desk: KeyDesk): Partial<ProjectUpload> => ({
    attachments: true, material: async () => ({ instructions: null, files: [file], withheld: new Set<string>() }), fileBytes: async () => Buffer.from('hello'),
    put: async (id, value, projectTag, list) => {
      const key = desk.keys.ready()!;
      await desk.api().putValue(id, { generation: key.generation, session: null, project: projectTag, list }, key, value);
      return true;
    },
  });

  it('the computer that re-sealed deletes nobody else’s projects or files when it starts again', async () => {
    const { service, laptop, mini, keyChanges } = await account();
    await upload(mini, new ProjectUploader('/home/me'), { projects: [project('p-mini')], ...withFiles(mini) });
    const ids = [mini.tag(projectLabel('p-mini')), mini.tag(projectFileLabel(MINI.id, 'p-mini', 'f1'))];
    expect(ids.every((id) => service.records.has(id))).toBe(true);
    await keyChanges();
    await upload(laptop, new ProjectUploader('/home/me'), { projects: [project('p-laptop')], ...withFiles(laptop) });
    expect(ids.map((id) => service.records.has(id))).toEqual([true, true]);
  });

  it('a project kept off while its computer was closed still goes, with its files, though another computer re-sealed them', async () => {
    const { service, mini, keyChanges } = await account();
    await upload(mini, new ProjectUploader('/home/me'), { projects: [project('p-mini')], ...withFiles(mini) });
    await keyChanges();
    await mini.restart();
    await upload(mini, new ProjectUploader('/home/me'), { projects: [project('p-mini')], keptOff: ['p-mini'], ...withFiles(mini) });
    const list = mini.tag(PROJECT_FILES_LIST);
    expect([...service.records.values()].filter((r) => r.list === list || r.list === mini.tag(PROJECTS_LIST))).toEqual([]);
  });

  it('a file removed while its computer was closed goes, though its project stays', async () => {
    const { service, mini, keyChanges } = await account();
    await upload(mini, new ProjectUploader('/home/me'), { projects: [project('p-mini')], ...withFiles(mini) });
    await keyChanges();
    await mini.restart();
    const none = { ...withFiles(mini), material: async () => ({ instructions: null, files: [], withheld: new Set<string>() }) };
    await upload(mini, new ProjectUploader('/home/me'), { projects: [project('p-mini')], ...none });
    expect(service.records.has(mini.tag(projectFileLabel(MINI.id, 'p-mini', 'f1')))).toBe(false);
    expect(service.records.has(mini.tag(projectLabel('p-mini')))).toBe(true);
  });
});

describe('what was seen, across a re-seal', () => {
  const marks = (reader: Reader) => reader.holds();

  it("an older computer's whole record stays an older computer's, and its session records older than it stay behind it", async () => {
    const { laptop, mini, keyChanges, service } = await account();
    // It wrote records per session, went back to an older version, and marked the session again.
    await mini.put(seenSessionLabel(MINI.id, 's1'), SEEN_LIST, seenSessionRecordOf(MINI, 's1', { s1: [1, 1] }));
    await mini.put(seenLabel(MINI.id), SEEN_LIST, seenRecordOf(MINI, { s1: [9, 9] }));
    await keyChanges();
    const third = seenReader(await joins(service, laptop, THIRD));
    await third.run();
    expect(await marks(third)).toEqual({ s1: [9, 9] });
    expect((await third.store.feedMark())?.old).toEqual([MINI.id]);
  });

  it('a flagged whole record is the snapshot of the switch for a reader that had it as older, though it was re-sealed since', async () => {
    const { laptop, mini, keyChanges } = await account();
    await mini.put(seenLabel(MINI.id), SEEN_LIST, seenRecordOf(MINI, { s1: [1, 1], s2: [1, 1] }));
    const reader = seenReader(laptop);
    await reader.run();
    expect(await marks(reader)).toEqual({ s1: [1, 1], s2: [1, 1] });
    // It switches (s2 is no longer shared), then marks s1 again.
    await mini.put(seenLabel(MINI.id), SEEN_LIST, seenRecordOf(MINI, { s1: [2, 2] }, true));
    await mini.put(seenSessionLabel(MINI.id, 's1'), SEEN_LIST, seenSessionRecordOf(MINI, 's1', { s1: [3, 3] }));
    await keyChanges();
    await reader.run();
    expect(await marks(reader)).toEqual({ s1: [3, 3] });
    // Re-sealed again, the flagged record is no snapshot any more: it takes nothing back.
    await mini.keys.sync();
    await mini.put(seenSessionLabel(MINI.id, 's1'), SEEN_LIST, seenSessionRecordOf(MINI, 's1', { s1: [4, 4] }));
    await reader.run();
    await keyChanges();
    await reader.run();
    expect(await marks(reader)).toEqual({ s1: [4, 4] });
  });

  it('a session taken back after the switch stays taken back, though the snapshot was sealed again after its deletion', async () => {
    const { service, laptop, mini, keyChanges } = await account();
    await mini.put(seenLabel(MINI.id), SEEN_LIST, seenRecordOf(MINI, { s1: [1, 1], s2: [1, 1] }));
    const reader = seenReader(laptop);
    await reader.run();
    // While the laptop does not look: the switch, then s2 is kept off and its record deleted.
    await mini.put(seenSessionLabel(MINI.id, 's1'), SEEN_LIST, seenSessionRecordOf(MINI, 's1', { s1: [1, 1] }));
    const s2 = await mini.put(seenSessionLabel(MINI.id, 's2'), SEEN_LIST, seenSessionRecordOf(MINI, 's2', { s2: [1, 1] }));
    await mini.put(seenLabel(MINI.id), SEEN_LIST, seenRecordOf(MINI, { s1: [1, 1], s2: [1, 1] }, true));
    await service.call(MINI.id, 'DELETE', `/held/records/${encodeURIComponent(s2)}`);
    await keyChanges();
    await reader.run();
    expect(await marks(reader)).toEqual({ s1: [1, 1] });
  });

  it.each([['the session record', 0], ['the whole record', 1]])('the order they were written in outlives a re-seal that %s was refused in, for a new reader and one that read between', async (_which, refused) => {
    const { laptop, mini, service } = await account();
    // s1: said by a record per session, then by the older version it went back to. s2: said after that again.
    const ids = [
      await mini.put(seenSessionLabel(MINI.id, 's1'), SEEN_LIST, seenSessionRecordOf(MINI, 's1', { s1: [1, 1] })),
      await mini.put(seenLabel(MINI.id), SEEN_LIST, seenRecordOf(MINI, { s1: [9, 9], s2: [1, 1] })),
      await mini.put(seenSessionLabel(MINI.id, 's2'), SEEN_LIST, seenSessionRecordOf(MINI, 's2', { s2: [5, 5] })),
    ];
    const right = { s1: [9, 9], s2: [5, 5] };
    const between = seenReader(laptop);
    await between.run();
    expect(await marks(between)).toEqual(right);

    service.onWrite = (id) => { if (id === ids[refused]) throw new ServiceRefusal(413, 'held-full', 'Full.'); };
    await laptop.phoneComesAndGoes();
    await laptop.keys.sync();
    expect((await laptop.keys.reseal()).left).toBe('some');
    await between.run();
    expect(await marks(between)).toEqual(right);
    service.onWrite = null;
    expect((await laptop.keys.reseal()).left).toBe('none');
    await between.run();
    expect(await marks(between)).toEqual(right);
    const later = seenReader(await joins(service, laptop, THIRD));
    await later.run();
    expect(await marks(later)).toEqual(right);

    // Said again by the computer itself: that counts as now, not as when the old one was.
    await mini.keys.sync();
    await mini.put(seenSessionLabel(MINI.id, 's1'), SEEN_LIST, seenSessionRecordOf(MINI, 's1', { s1: [10, 10] }));
    await later.run();
    expect(await marks(later)).toEqual({ ...right, s1: [10, 10] });
  });

  it.each([['at once', false], ['only after the reader looked again', true]])('a session deleted since stays deleted when an older computer’s whole record is sealed again %s', async (_how, late) => {
    const { service, laptop, mini } = await account();
    const whole = await mini.put(seenLabel(MINI.id), SEEN_LIST, seenRecordOf(MINI, { s1: [9, 9] }));
    const s1 = await mini.put(seenSessionLabel(MINI.id, 's1'), SEEN_LIST, seenSessionRecordOf(MINI, 's1', { s1: [11, 11] }));
    const reader = seenReader(laptop);
    await reader.run();
    expect(await marks(reader)).toEqual({ s1: [11, 11] });
    await service.call(MINI.id, 'DELETE', `/held/records/${encodeURIComponent(s1)}`);
    if (late) service.onWrite = (id) => { if (id === whole) throw new ServiceRefusal(500, 'internal', 'Later.'); };
    await laptop.phoneComesAndGoes();
    await laptop.keys.sync();
    await laptop.keys.reseal();
    await reader.run();
    expect((await marks(reader)) ?? {}).toEqual({});
    service.onWrite = null;
    await laptop.keys.reseal();
    await reader.run();
    expect((await marks(reader)) ?? {}).toEqual({});
  });
});

describe("a computer's own arrangement, when it has none here", () => {
  it('comes back from its record once the new key is here, and is not replaced by what this computer starts with', async () => {
    const { service, laptop, mini } = await account();
    const id = await mini.put(arrangementLabel(MINI.id), ARRANGEMENT_LIST, arrangementRecordOf(MINI, { 's|s1|title': [FAR, 'Kept'] }));
    await laptop.phoneComesAndGoes();
    await laptop.keys.sync();
    await laptop.keys.reseal();
    const ws = new Workspace(memoryPersistence());
    await ws.addSession({ id: 's1', title: 's1', agent: 'claude', startedIn: null });
    const sync = new ArrangementSync({ ...common(mini), source: arrangementSource(ws), later: () => () => undefined });
    closing.push(() => sync.close());
    await sync.run();
    await mini.keys.sync();
    await sync.run();
    expect((await ws.arrangement.book())?.['s|s1|title']).toEqual([FAR, 'Kept']);
    expect((laptop.open(id) as { fields: Fields }).fields['s|s1|title']).toEqual([FAR, 'Kept']);
    expect(service.records.get(id)!.generation).toBe(2);
  });
});
