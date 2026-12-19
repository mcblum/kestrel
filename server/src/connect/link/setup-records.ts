// Set-up records on Kestrel Connect (docs/designs/onboarding.md, section 3): each computer of the
// account keeps one sealed record of its configuration, with no secret in it, at
// `tag("setup|<machine id>")`, through the same held-record routes and sealing as held conversations
// (`sealRecord`, `openRecord`; no change to either). It is rewritten when Kestrel connects and when
// Settings → Connections is opened, never on a timer, and only when what it holds changed. Other
// computers' records are read by their ids, from the account's device list.
//
// With no account there is no key and no service: nothing here reads the machine or opens a socket.
import { createHash } from 'node:crypto';
import { Refused } from '@kestrel/agent-contract/refused';
import { asSetupRecord, setupLabel, type SetupRecord } from '@kestrel/agent-contract/shared/setup-record';
import { asSetupFileRecord, fileLineOf, FILE_RECORD_MAX_BYTES, setupFilesLabel, type SetupFileRecord } from '../../shared/setup-files.ts';
import { openRecord, sealRecord, tagOf } from '../account-key.ts';
import type { ReadyKey } from './account-keys.ts';
import type { AccountDevice, HeldApi } from './held-api.ts';
import { ServiceRefusal } from './service.ts';
import { isComputerKind } from '@kestrel/agent-contract/shared/connect';

export interface SetupRecordsDeps {
  /** The service, when the link is up; null otherwise. */
  api(): HeldApi | null;
  key(): ReadyKey | null;
  keyFor(generation: number): Buffer;
  /** This computer's device, once registered on the signed-in account. */
  desk(): { id: string; name: string } | null;
  /** Reads this machine and splits it into its record (setup-inventory/). Called only with an account. */
  inventory(desk: { id: string; name: string }): Promise<SetupRecord>;
  /** The file records of the read `inventory` just made (18.3); none when this copy does not carry files. */
  fileRecords?(): readonly SetupFileRecord[];
  /** Use the change feed to tell other opted-in computers of updated model presets and roles. */
  notify?(): boolean;
  /**
   * The lines whose file records this computer has published, kept across restarts so every one can be withdrawn
   * later, whatever this computer and the service still say of them. Line names only; nothing of a file's content.
   */
  published?: { read(): Promise<readonly string[]>; write(lines: readonly string[]): Promise<void> };
}

const NOT_READY = 'Set up this computer needs Kestrel Connect on, signed in, connected, and this computer let into your account.';
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** The record without when it was read: two reads of an unchanged machine hash the same. */
const hashOf = (record: SetupRecord) => createHash('sha256').update(JSON.stringify({ ...record, readAt: 0 })).digest('base64url');

export class SetupRecords {
  private lastHash: string | null = null;
  /** Each file record's hash as last written, by line: one is written only when it changed. */
  private fileHashes = new Map<string, string>();
  /** The other computers as last read, by name: Bring over names them by name. */
  private othersByName = new Map<string, string>();
  private writing: Promise<SetupRecord> | null = null;

  constructor(private readonly deps: SetupRecordsDeps) {}

  private ready(): { api: HeldApi; key: ReadyKey; desk: { id: string; name: string } } {
    const api = this.deps.api();
    const key = this.deps.key();
    const desk = this.deps.desk();
    if (!api || !key || !desk) throw new Refused(NOT_READY);
    return { api, key, desk };
  }

  /** Reads this machine and writes its record when it changed; answers the record. One at a time. */
  write(): Promise<SetupRecord> {
    this.writing ??= this.writeNow().finally(() => (this.writing = null));
    return this.writing;
  }

  private async writeNow(): Promise<SetupRecord> {
    const { api, key, desk } = this.ready();
    const record = await this.deps.inventory(desk);
    const hash = `${key.generation}|${hashOf(record)}`;
    if (hash === this.lastHash) return record;
    const id = tagOf(key.idKey, setupLabel(desk.id));
    this.ready();
    const put = { generation: key.generation, session: null, project: null, body: sealRecord(key.adk, 'record', id, key.generation, record) };
    if (this.deps.notify?.()) {
      try {
        await api.putRecord(id, { ...put, list: tagOf(key.idKey, 'setup') });
      } catch (error) {
        if (!(error instanceof ServiceRefusal && (error.status === 400 || error.status === 404))) throw error;
        this.ready();
        await api.putRecord(id, put);
      }
    } else {
      await api.putRecord(id, put);
    }
    this.lastHash = hash;
    await this.writeFiles(api, key, desk.id);
    return record;
  }

  /** The file records, each written only when it changed; one too large to hold is left out and logged. */
  private async writeFiles(api: HeldApi, key: ReadyKey, deskId: string): Promise<void> {
    for (const files of this.deps.fileRecords?.() ?? []) {
      const text = JSON.stringify(files);
      const hash = `${key.generation}|${createHash('sha256').update(text).digest('base64url')}`;
      if (this.fileHashes.get(files.line) === hash) continue;
      if (Buffer.byteLength(text) > FILE_RECORD_MAX_BYTES) {
        console.error(`[kestrel] ${files.line} is too large to keep for Set up this computer; it is left out.`);
        continue;
      }
      const id = tagOf(key.idKey, setupFilesLabel(deskId, files.line));
      this.ready();
      // Noted before it is sent: a line noted and never sent only costs a delete of nothing later.
      await this.notePublished(files.line);
      await api.putRecord(id, { generation: key.generation, session: null, project: null, body: sealRecord(key.adk, 'record', id, key.generation, files) });
      this.fileHashes.set(files.line, hash);
    }
  }

  private async notePublished(line: string): Promise<void> {
    const store = this.deps.published;
    if (!store) return;
    const known = await store.read();
    if (!known.includes(line)) await store.write([...known, line]);
  }

  /** A line's files as the computers named hold them, the most recently read first; null when none does. */
  async files(line: string, from: readonly string[]): Promise<SetupFileRecord | null> {
    const { api, key } = this.ready();
    const ids = new Map(from.flatMap((name) => {
      const machine = this.othersByName.get(name);
      return machine ? [[tagOf(key.idKey, setupFilesLabel(machine, line)), machine] as const] : [];
    }));
    if (ids.size === 0) return null;
    const records = (await api.readRecords([...ids.keys()])).flatMap((r) => {
      try {
        const files = asSetupFileRecord(openRecord(this.deps.keyFor(r.generation), r.body ?? '', 'record', r.id, r.generation));
        // A record says which machine and line it is; it must be the one whose tag it is under.
        return files && files.machine === ids.get(r.id) && files.line === line ? [files] : [];
      } catch {
        return [];
      }
    });
    const order = [...this.othersByName.keys()]; // the most recently read computer first
    return records.sort((a, b) => order.indexOf(this.nameOf(a.machine)) - order.indexOf(this.nameOf(b.machine)))[0] ?? null;
  }

  private nameOf(machine: string): string {
    for (const [name, id] of this.othersByName) if (id === machine) return name;
    return '';
  }

  /**
   * Writes in the background, saying only in the log when it could not: Kestrel connected, or Connections was opened.
   * Never rejects; the caller tracks what it returns (Connect's `Inflight`), so a test's quiesce() waits for the write.
   */
  refresh(): Promise<void> | null {
    if (!this.deps.api() || !this.deps.key() || !this.deps.desk()) return null;
    return this.write().then(
      () => undefined,
      (error: unknown) => console.error(`[kestrel] could not write this computer's set-up record: ${message(error)}`),
    );
  }

  /** This machine's record, read now, and every other computer's record the account holds (a worker node is a computer). */
  async read(devices: readonly AccountDevice[]): Promise<{ here: SetupRecord; others: SetupRecord[] }> {
    this.ready();
    const here = await this.write();
    return { here, others: await this.others(devices) };
  }

  /** Every other computer's record the account holds, without reading or writing this machine's. */
  async others(devices: readonly AccountDevice[]): Promise<SetupRecord[]> {
    const { api, key, desk } = this.ready();
    const ids = new Map(devices.filter((d) => isComputerKind(d.kind) && d.id !== desk.id).map((d) => [tagOf(key.idKey, setupLabel(d.id)), d.id]));
    if (ids.size === 0) return [];
    const read = await api.readRecords([...ids.keys()]);
    const others = read.flatMap((r) => {
      try {
        const record = asSetupRecord(openRecord(this.deps.keyFor(r.generation), r.body ?? '', 'record', r.id, r.generation));
        // A record says which machine it is; it must be the one whose tag it is under.
        return record && record.machine.id === ids.get(r.id) ? [record] : [];
      } catch {
        return [];
      }
    });
    this.othersByName = new Map([...others].sort((a, b) => b.readAt - a.readAt).map((r) => [r.machine.name, r.machine.id]));
    return others;
  }

  /** Kestrel connected: written once a run (a reconnect does not read the machine again), and again after `reset`. */
  refreshOnce(): Promise<void> | null {
    return this.lastHash === null ? this.refresh() : null;
  }

  /** Removes the published inventory after any write already in progress settles. */
  async withdraw(key: ReadyKey): Promise<void> {
    await this.writing?.catch(() => undefined);
    const api = this.deps.api();
    const desk = this.deps.desk();
    if (!api || !desk) throw new Refused(NOT_READY);
    // Every record this computer may have published: its own record, and a file record for each line it noted as
    // published (kept across restarts), each line its own record lists, each line this run wrote and each line this
    // computer has now. The memory of this run alone is empty after a restart, and the note does not know what a
    // version from before it wrote, which the other three cover.
    const mainId = tagOf(key.idKey, setupLabel(desk.id));
    const lines = new Set([...this.fileHashes.keys(), ...((await this.deps.published?.read()) ?? [])]);
    // Nothing is deleted until every source has been read: a read that fails (the note, the service, this computer)
    // ends the withdrawal as it stands, with its own record still there to say what exists, and it is tried again.
    // A source that could not be read is never taken for one that names nothing.
    for (const held of await api.readRecords([mainId])) {
      let record: SetupRecord | null;
      try {
        record = asSetupRecord(openRecord(this.deps.keyFor(held.generation), held.body ?? '', 'record', held.id, held.generation));
      } catch {
        // Sealed under a key this computer cannot open, so it can never be read: the other sources still count.
        continue;
      }
      for (const file of record?.files ?? []) lines.add(fileLineOf(file));
    }
    await this.deps.inventory(desk);
    for (const files of this.deps.fileRecords?.() ?? []) lines.add(files.line);
    // Its own record goes last: while it is there it says which file records exist, so a withdrawal cut short starts again whole.
    for (const id of [...[...lines].map((line) => tagOf(key.idKey, setupFilesLabel(desk.id, line))), mainId]) {
      await api.deleteRecord(id).catch((error: unknown) => {
        // Already gone is what was wanted.
        if (!(error instanceof ServiceRefusal && error.status === 404)) throw error;
      });
    }
    // Only once every one is gone: a withdrawal that failed part-way still knows them all next time.
    await this.deps.published?.write([]);
    this.reset();
  }

  /** Signed out, switched off, or a new account: the next write is made in full. */
  reset(): void {
    this.lastHash = null;
    this.fileHashes = new Map();
    this.othersByName.clear();
  }
}
