import { randomUUID } from 'node:crypto';
import { Runner } from '../background/runner.ts';
import type { Background } from '../background/registry.ts';
import type { RemoteAnswer } from '../connect/link/remote-sessions.ts';
import { Refused } from '../refused.ts';
import { vaultEntry, vaultInventory, vaultItem, type vaultCreate, type vaultChange, type VaultPoll } from '../shared/vault.ts';
import type { z } from 'zod';
import type { ShareStore, VaultRecord } from './store.ts';

const LIMIT = 128;
interface Scope { local: string; account: string; generation: number }
interface Computer { id: string; name: string; worker: boolean }
interface VaultDeps {
  store: ShareStore;
  scope(): Scope | null;
  computers(): Computer[];
  signingKey(id: string): string | null;
  connected(): boolean;
  poll(peer: string, args: VaultPoll): Promise<RemoteAnswer>;
  projects(): Promise<readonly string[]>;
  background: Background | null;
  changed?(): void;
}

export class VaultSync {
  private readonly runner: Runner;

  constructor(private readonly deps: VaultDeps) {
    this.runner = new Runner({
      name: 'kestrel-vault', failure: 'Vault sync failed', registry: deps.background,
      onError: () => console.error('[kestrel] Vault sync could not complete.'),
      pass: () => this.sync(),
    });
  }

  kick() { this.runner.later(0, undefined); }
  close() { return this.runner.close(); }

  private scope() {
    const scope = this.deps.scope();
    if (!scope) throw new Refused('Join your Kestrel account to use Vault.');
    return scope;
  }

  private sameScope(scope: Scope) {
    const current = this.deps.scope();
    return current?.generation === scope.generation && current.account === scope.account && current.local === scope.local;
  }

  private matches(scope: Scope, record: VaultRecord) {
    return record.account === scope.account && record.local === scope.local;
  }

  private key(id: string) {
    return this.deps.computers().some((computer) => computer.id === id) ? this.deps.signingKey(id) : null;
  }

  private access(record: VaultRecord) {
    return record.grants.filter(({ id, key }) => this.key(id) === key).map(({ id }) => id);
  }

  local() { return this.deps.scope()?.local ?? null; }

  view() {
    const scope = this.deps.scope();
    const computers = scope ? this.deps.computers() : [];
    const items = scope ? this.deps.store.read()
      .filter((record) => this.matches(scope, record) && this.key(record.source) === record.sourceKey)
      .map((record) => ({
        ...record.item, source: record.source,
        access: record.source === scope.local ? this.access(record) : record.item.access.filter((id) => computers.some((computer) => computer.id === id)),
      })) : [];
    return { local: scope?.local ?? null, storage: this.deps.store.storage, computers, items };
  }

  async create({ value, ...details }: z.infer<typeof vaultCreate>) {
    const scope = this.scope();
    if (details.project !== null && !(await this.deps.projects()).includes(details.project)) {
      throw new Refused('Choose a project in this account.');
    }
    const sourceKey = this.key(scope.local);
    if (!this.sameScope(scope) || !sourceKey) throw new Refused('The Vault account changed.');
    const records = this.deps.store.read();
    const existing = this.view().items;
    if (existing.some((item) => item.name === details.name && item.project === details.project)) {
      throw new Refused('Choose a different name in this scope.');
    }
    if (existing.filter((item) => item.source === scope.local).length >= LIMIT) throw new Refused('This computer’s Vault is full.');
    const item = { ...details, id: randomUUID(), revision: 1, access: [scope.local] };
    this.write([...records, { account: scope.account, local: scope.local, source: scope.local, sourceKey, item, value, grants: [{ id: scope.local, key: sourceKey }] }]);
    return item;
  }

  async change(id: string, change: z.infer<typeof vaultChange>) {
    const scope = this.scope();
    const record = this.deps.store.read().find((row) => this.matches(scope, row) && row.item.id === id && row.sourceKey === this.key(row.source));
    if (!record) throw new Refused('This Vault secret is unavailable.');
    if (record.source === scope.local) return this.saveAccess(scope, id, change);
    const answer = await this.deps.poll(record.source, { id, ...change });
    if (!this.sameScope(scope) || record.sourceKey !== this.key(record.source)) throw new Refused('The Vault account changed.');
    if (!answer.ok) throw new Refused('Could not save access. Check that the computer holding this secret is connected and refresh Vault.');
    const parsed = vaultItem.safeParse(answer.result);
    if (parsed.success && parsed.data.id === id) {
      const item = parsed.data;
      const records = this.deps.store.read();
      this.write(records.map((row) =>
        this.matches(scope, row) && row.source === record.source && row.item.id === id && row.item.revision < item.revision
          ? { ...row, item, value: item.access.includes(scope.local) ? row.value : null }
          : row));
    }
    this.kick();
  }

  private saveAccess(scope: Scope, id: string, change: z.infer<typeof vaultChange>) {
    const records = this.deps.store.read();
    const record = records.find((row) => this.matches(scope, row) && row.source === scope.local && row.sourceKey === this.key(scope.local) && row.item.id === id);
    if (!record || record.item.revision !== change.revision) throw new Refused('This secret’s access changed. Refresh Vault and try again.');
    const access = [...new Set(change.access)];
    const grants = access.map((id) => {
      const key = this.key(id);
      if (!key) throw new Refused('A selected computer is no longer trusted.');
      return { id, key };
    });
    const item = { ...record.item, access, revision: record.item.revision + 1 };
    this.write(records.map((row) => row === record ? { ...record, item, grants } : row));
    return item;
  }

  answer(peer: string, args: VaultPoll) {
    const scope = this.scope();
    if (peer === scope.local || !this.key(peer)) throw new Refused('That computer is no longer in your Kestrel account.');
    if ('access' in args) return this.saveAccess(scope, args.id, args);
    const own = this.deps.store.read().filter((row) => this.matches(scope, row) && row.source === scope.local && row.sourceKey === this.key(scope.local));
    if ('inventory' in args) return own.map((record) => ({ ...record.item, access: this.access(record) }));
    const record = own.find((row) => row.item.id === args.id && row.item.revision === args.revision);
    if (!record) return null;
    const access = this.access(record);
    return { item: { ...record.item, access }, value: access.includes(peer) ? record.value : null };
  }

  /** Clear replicas even after Connect has stopped accepting frames for the outgoing identity. */
  purgeReplicas(): void {
    const all = this.deps.store.read();
    const kept = all.filter((record) => record.local === record.source);
    if (kept.length !== all.length) this.write(kept);
  }

  private write(records: VaultRecord[]): void {
    this.deps.store.write(records);
    this.deps.changed?.();
  }

  private async sync() {
    const scope = this.deps.scope();
    if (!scope) return;
    try {
      const records = this.deps.store.read();
      const trusted = records.filter((record) => record.source === record.local || (this.matches(scope, record) && record.sourceKey === this.deps.signingKey(record.source)));
      if (trusted.length !== records.length) this.write(trusted);
      if (!this.deps.connected()) return;
      const results = await Promise.allSettled(this.deps.computers().filter(({ id }) => id !== scope.local).map(({ id }) => this.syncFrom(scope, id)));
      if (results.some((result) => result.status === 'rejected')) throw new Error('Vault sync failed.');
    } finally {
      this.runner.later(30_000, undefined, { retry: true });
    }
  }

  private async syncFrom(scope: Scope, source: string) {
    const sourceKey = this.key(source);
    if (!sourceKey) return;
    const belongs = (record: VaultRecord) => this.matches(scope, record) && record.source === source;
    const prior = new Map(this.deps.store.read().filter(belongs).map((record) => [record.item.id, record]));
    const answer = await this.deps.poll(source, { inventory: true });
    if (!this.sameScope(scope) || sourceKey !== this.key(source) || !answer.ok) return;
    const inventory = vaultInventory.safeParse(answer.result);
    if (!inventory.success) return;
    const ids = new Set(inventory.data.map((item) => item.id));
    if (ids.size !== inventory.data.length) return;
    const updates = new Map<string, VaultRecord>();
    let reachable = true;
    for (const item of inventory.data) {
      const previous = prior.get(item.id);
      if (previous && previous.item.revision > item.revision) continue;
      const allowed = item.access.includes(scope.local);
      let value = allowed && previous?.item.revision === item.revision ? previous.value : null;
      if (allowed && value === null) {
        if (!reachable) continue;
        const response = await this.deps.poll(source, { id: item.id, revision: item.revision });
        if (!this.sameScope(scope) || sourceKey !== this.key(source)) return;
        if (!response.ok) {
          reachable = response.reached;
          continue;
        }
        const checked = vaultEntry.safeParse(response.result);
        if (!checked.success || checked.data.item.id !== item.id || checked.data.item.revision !== item.revision) continue;
        // A grant can disappear with a keyring change even at the same revision.
        value = checked.data.item.access.includes(scope.local) ? checked.data.value : null;
      }
      if (previous?.value === value && JSON.stringify(previous.item) === JSON.stringify(item)) continue;
      updates.set(item.id, { account: scope.account, local: scope.local, source, sourceKey, item, value, grants: [] });
    }
    if (!this.sameScope(scope) || sourceKey !== this.key(source)) return;
    const current = this.deps.store.read();
    const kept = current.filter((record) => {
      if (!belongs(record)) return true;
      const next = updates.get(record.item.id);
      if (next && record.item.revision <= next.item.revision) return false;
      if (next) updates.delete(record.item.id);
      return ids.has(record.item.id) || prior.get(record.item.id)?.item.revision !== record.item.revision;
    });
    if (kept.length !== current.length || updates.size) this.write([...kept, ...updates.values()]);
  }
}
