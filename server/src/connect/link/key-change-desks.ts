// Computers of one account with real account keys on the fake service, for the tests of a key change
// (reseal.test.ts, after-key-change.test.ts): each opens the key from its own copy, one lets another in as joining
// does, and a phone's removal is what changes the key. Not imported by the app.
import type { Machine } from '@kestrel/agent-contract/computers';
import { openRecord, sealRecord, tagOf } from '../account-key.ts';
import { newIdentity, publicIdentity } from '../keys.ts';
import { AccountKeys, type KeysDeps, type KeysTrust } from './account-keys.ts';
import type { FakeHeldService } from './connect-fakes.ts';
import { HeldFeed } from './held-feed.ts';
import { HeldApi, type ServiceCall } from './held-api.ts';
import { RecordReads } from './record-reads.ts';
import { WrittenPlaintext } from './written-plaintext.ts';

const PHONE = { id: 'phone-1', name: 'Phone' };

/** One computer: its identity and what it kept outlive a restart, its connection and open key do not. */
export class KeyDesk {
  readonly identity = newIdentity();
  readonly feed = new HeldFeed();
  readonly written = new WrittenPlaintext();
  readonly reads = new RecordReads(0);
  /** Stands between this computer and the service: a test loses an answer, refuses a record, or writes in between. */
  through: (call: ServiceCall) => ServiceCall = (call) => call;
  /** How this computer rests between two batches of a re-seal: not at all, unless a test watches it. */
  rest: (ms: number) => Promise<void> = async () => undefined;
  /** `METHOD path` of every call, as it left this computer. */
  readonly calls: string[] = [];
  private trust: KeysTrust | null = null;
  private memo = { unsupportedUntil: 0 };
  keys: AccountKeys;

  constructor(readonly service: FakeHeldService, readonly machine: Machine, private readonly more: Partial<KeysDeps> = {}) {
    service.addDevice(machine.id, machine.name, 'desktop', publicIdentity(this.identity));
    this.keys = this.opened();
  }

  private opened(): AccountKeys {
    return new AccountKeys({
      api: () => this.api(),
      me: () => ({ id: this.machine.id, name: this.machine.name, identity: this.identity }),
      trust: () => this.trust,
      saveTrust: async (next) => void (this.trust = next),
      changed: () => undefined,
      rest: (ms) => this.rest(ms),
      versionsNeverReused: async () => this.service.versionsNeverReused,
      ...this.more,
    });
  }

  api(reader?: string): HeldApi {
    const call: ServiceCall = (method, path, body) => {
      this.calls.push(`${method} ${path.split('?')[0]}`);
      return this.service.call(this.machine.id, method, path, body);
    };
    return new HeldApi((method, path, body) => this.through(call)(method, path, body), reader ? this.feed.reader(reader) : undefined, this.feed, this.memo, undefined, this.reads, this.written);
  }

  /** Kestrel closed and opened again: the key is read from the service, nothing of the last run is remembered. */
  async restart(): Promise<void> {
    this.keys = this.opened();
    this.reads.forget();
    this.written.clear();
    this.feed.reset();
    await this.keys.sync();
  }

  tag(label: string): string {
    return tagOf(this.keys.ready()!.idKey, label);
  }

  /** The account's other computers in the keyring this one accepted. */
  others(): Machine[] {
    return this.keys.trustedDevices().filter((d) => d.id !== this.machine.id && d.id !== PHONE.id).map((d) => ({ id: d.id, name: d.name ?? d.id }));
  }

  /** Lets another computer in, as joining does, and the other opens its copy. */
  async letIn(other: KeyDesk): Promise<void> {
    const { generation, keyringVersion } = await this.keys.grant({ id: other.machine.id, name: other.machine.name, kind: 'desktop', keys: publicIdentity(other.identity) });
    await other.keys.acceptFrom({ id: this.machine.id, signing: publicIdentity(this.identity).signing, generation, keyringVersion });
  }

  /** Writes a record as this computer, sealed under the key it holds. */
  async put(label: string, list: string | null, value: unknown): Promise<string> {
    const key = this.keys.ready()!;
    const id = this.tag(label);
    await this.service.call(this.machine.id, 'PUT', `/held/records/${encodeURIComponent(id)}`, { generation: key.generation, session: null, project: null, list: list && this.tag(list), body: sealRecord(key.adk, 'record', id, key.generation, value) });
    return id;
  }

  /** What a record says, opened with this computer's key. */
  open(id: string): unknown {
    const record = this.service.records.get(id)!;
    return openRecord(this.keys.keyFor(record.generation), record.body, 'record', id, record.generation);
  }

  /** A phone of the account joins, and is removed again: the account key is due a change. */
  async phoneComesAndGoes(): Promise<void> {
    const phone = newIdentity();
    this.service.addDevice(PHONE.id, PHONE.name, 'phone', publicIdentity(phone));
    await this.keys.grant({ id: PHONE.id, name: PHONE.name, kind: 'phone', keys: publicIdentity(phone) });
    this.service.removeDevice(PHONE.id);
  }
}

/** The account's first computer, which made its key, and the others it let in. */
export async function keyDesks(service: FakeHeldService, first: Machine, ...others: Machine[]): Promise<KeyDesk[]> {
  const maker = new KeyDesk(service, first);
  await maker.keys.sync();
  const desks = [maker];
  for (const machine of others) {
    const desk = new KeyDesk(service, machine);
    await maker.letIn(desk);
    desks.push(desk);
  }
  return desks;
}
