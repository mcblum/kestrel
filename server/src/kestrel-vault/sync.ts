import { randomUUID } from 'node:crypto';
import { Runner } from '../background/runner.ts';
import type { Background } from '../background/registry.ts';
import type { RemoteAnswer } from '../connect/link/remote-sessions.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import { vaultEntry, vaultInventory, vaultItem, type vaultCreate, type vaultChange, type VaultItem, type VaultPoll } from '@kestrel/agent-contract/shared/vault';
import type { z } from 'zod';
import type { ShareStore, VaultRecord } from './store.ts';
import { vaultProjectId, type VaultProject } from './projects.ts';

const LIMIT = 128;
interface Scope { local: string; account: string; generation: number }
interface Computer { id: string; name: string; worker: boolean }
export interface VaultCredentials {
  account: string;
  byId(id: string): string | undefined;
  byName(name: string): string | undefined;
}
interface VaultDeps {
  store: ShareStore;
  scope(): Scope | null;
  computers(): Computer[];
  signingKey(id: string): string | null;
  connected(): boolean;
  poll(peer: string, args: VaultPoll): Promise<RemoteAnswer>;
  projects(local: string): Promise<readonly VaultProject[]>;
  background: Background | null;
  changed?(): void;
}

// Older peers can still read and sync secrets with zero or one project.
function legacyItem({ projects, agentAccess: _agentAccess, displayName: _displayName, description: _description, ...item }: VaultItem, catalog: readonly VaultProject[]) {
  if (!projects.length) return { ...item, project: null };
  const localId = projects.length === 1 ? catalog.find(({ id, localId }) => id === projects[0] && localId)?.localId : undefined;
  return localId === undefined ? null : { ...item, project: localId };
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

  async view() {
    const scope = this.deps.scope();
    if (!scope) return { local: null, storage: this.deps.store.storage, computers: [], items: [], projects: [] };
    const catalog = await this.projectCatalog(scope);
    const computers = this.deps.computers();
    const items = this.trustedRecords(scope)
      .map((record) => ({
        ...this.scopedItem(record, catalog), source: record.source,
        access: record.source === scope.local ? this.access(record) : record.item.access.filter((id) => computers.some((computer) => computer.id === id)),
      }));
    return { local: scope.local, storage: this.deps.store.storage, computers, items,
      projects: catalog.map(({ id, name, localId }) => ({ id, name, localId })) };
  }

  /**
   * Makes a secret held here. `access` (computers of the account by id) grants it to them in the same write; left out,
   * only this computer has it, as Settings → Vault makes one. Every id is checked before anything is written.
   */
  async create({ value, agentAccess = 'never', access: chosen, ...details }: Omit<z.infer<typeof vaultCreate>, 'agentAccess'> & { agentAccess?: VaultItem['agentAccess']; access?: readonly string[] }) {
    const scope = this.scope();
    const catalog = await this.projectCatalog(scope);
    const projects = this.checkProjects(scope, details.projects, catalog);
    const sourceKey = this.key(scope.local);
    if (!this.sameScope(scope) || !sourceKey) throw new Refused('The Vault account changed.');
    const records = this.deps.store.read();
    const existing = this.trustedRecords(scope, records);
    this.checkName(existing.map((record) => this.scopedItem(record, catalog)), { ...details, projects });
    if (existing.filter((record) => record.source === scope.local).length >= LIMIT) throw new Refused('This computer’s Vault is full.');
    const access = chosen ? [...new Set(chosen)] : [scope.local];
    const grants = access.map((id) => {
      const key = this.key(id);
      if (!key) throw new Refused('A selected computer is no longer trusted.');
      return { id, key };
    });
    const item = { ...details, projects, agentAccess, id: randomUUID(), revision: 1, access };
    this.write([...records, { account: scope.account, local: scope.local, source: scope.local, sourceKey, item, value, grants }]);
    return item;
  }

  private async projectCatalog(scope: Scope) {
    const catalog = await this.deps.projects(scope.local);
    if (!this.sameScope(scope)) throw new Refused('The Vault account changed.');
    return catalog;
  }

  private scopedItem(record: VaultRecord, catalog: readonly VaultProject[]): VaultItem {
    const projects = [...new Set(record.item.projects.map((id) => vaultProjectId(catalog, record.source, record.local, id)))].sort();
    return { ...record.item, projects };
  }

  private trustedRecords(scope: Scope, records = this.deps.store.read()) {
    return records.filter((record) => this.matches(scope, record) && this.key(record.source) === record.sourceKey);
  }

  private checkProjects(scope: Scope, ids: readonly string[], catalog: readonly VaultProject[], previous: readonly string[] = []) {
    const projects = [...new Set(ids.map((id) => vaultProjectId(catalog, scope.local, scope.local, id)))].sort();
    if (projects.some((id) => !previous.includes(id) && !catalog.some((project) => project.id === id))) {
      throw new Refused('Choose projects in this account.');
    }
    return projects;
  }

  private checkName(items: readonly VaultItem[], details: Pick<VaultItem, 'name' | 'projects'>) {
    const { name, projects } = details;
    if (items.some((item) => item.name === name &&
      (projects.length ? item.projects.some((project) => projects.includes(project)) : !item.projects.length))) {
      throw new Refused('Choose a different name in this scope.');
    }
  }

  private find(scope: Scope, id: string) {
    const record = this.deps.store.read().find((row) => this.matches(scope, row) && row.item.id === id && row.sourceKey === this.key(row.source));
    if (!record) throw new Refused('This Vault secret is unavailable.');
    return record;
  }

  reveal(id: string, revision: number) {
    const scope = this.scope();
    const record = this.find(scope, id);
    return { value: this.checkRead(scope, record, revision) };
  }

  private checkRead(scope: Scope, record: VaultRecord, revision: number) {
    const access = record.source === scope.local ? this.access(record) : record.item.access;
    if (!access.includes(scope.local)) throw new Refused('This computer does not have access to this secret.');
    if (record.item.revision !== revision) throw new Refused('This secret changed. Refresh Vault and try again.');
    if (record.value === null) throw new Refused('This secret has not synced to this computer yet.');
    return record.value;
  }

  /** A lookup for the actual project starting an MCP server, over this account's granted local copies. */
  async credentials(projectId: string | null): Promise<VaultCredentials | null> {
    const scope = this.deps.scope();
    if (!scope) return null;
    const catalog = await this.projectCatalog(scope);
    const project = catalog.find(({ localId }) => localId === projectId)?.id;
    const visible = this.trustedRecords(scope).filter((record) =>
      !record.item.projects.length || (project !== undefined && this.scopedItem(record, catalog).projects.includes(project)));
    const valueOf = (record: VaultRecord | undefined) => {
      if (!record) return undefined;
      const access = record.source === scope.local ? this.access(record) : record.item.access;
      return access.includes(scope.local) ? record.value ?? undefined : undefined;
    };
    return {
      account: scope.account,
      byId: (id) => valueOf(visible.find((record) => record.item.id === id)),
      byName: (name) => {
        const named = visible.filter((record) => record.item.name === name);
        const scoped = named.filter((record) => record.item.projects.length > 0);
        const matches = scoped.length ? scoped : named;
        return matches.length === 1 ? valueOf(matches[0]) : undefined;
      },
    };
  }

  /**
   * Why an MCP value bound to Vault item `id` would not resolve on this computer (named `here`) for a server kept to
   * `projectId` (null: every project), or null when it resolves as `credentials` would. Says what to do; never a value.
   */
  async bindingProblem(id: string, projectId: string | null, here: string): Promise<string | null> {
    const scope = this.deps.scope();
    if (!scope) return `${here} has not joined your Kestrel account, so it cannot use Vault secrets.`;
    const record = this.trustedRecords(scope).find((row) => row.item.id === id);
    const share = `In Settings → Workspace → Vault, give ${here} access to it, then save again.`;
    if (!record) return `That Vault secret is not shared with ${here}. ${share}`;
    const access = record.source === scope.local ? this.access(record) : record.item.access;
    if (!access.includes(scope.local)) return `${record.item.name} is not shared with ${here}. ${share}`;
    const catalog = await this.projectCatalog(scope);
    const project = catalog.find(({ localId }) => localId === projectId)?.id;
    const projects = this.scopedItem(record, catalog).projects;
    if (projects.length && (project === undefined || !projects.includes(project))) {
      return projectId === null
        ? `${record.item.name} is kept to projects, and a server for every project can use only app-wide Vault secrets. Keep the server to that project, or choose an app-wide secret.`
        : `${record.item.name} is not available to this server's project. Choose a secret for that project or an app-wide one.`;
    }
    // Shared but its value not synced yet: it resolves once Vault syncs, so the binding is kept.
    return null;
  }

  /** Prepare a direct read without releasing the value. An approval is valid for only this revision. */
  async agentRead(name: string, projectId: string | null) {
    const scope = this.scope();
    const catalog = await this.projectCatalog(scope);
    const project = catalog.find(({ localId }) => localId === projectId)?.id;
    const eligible = this.trustedRecords(scope).filter((record) => record.item.name === name);
    const assigned = eligible.filter((record) => project !== undefined && this.scopedItem(record, catalog).projects.includes(project));
    const appWide = eligible.filter(({ item }) => !item.projects.length);
    const candidates = assigned.length ? assigned : appWide;
    if (candidates.length !== 1) throw new Refused('The Vault secret is unavailable or its name is ambiguous.');
    const { item } = candidates[0]!;
    if (item.agentAccess === 'never' || (item.agentAccess === 'projects' && !assigned.length)) {
      throw new Refused('This session is outside the secret’s agent access policy.');
    }
    this.checkRead(scope, candidates[0]!, item.revision);
    return {
      approvalRequired: item.agentAccess === 'approval',
      read: () => {
        if (!this.sameScope(scope)) throw new Refused('The Vault account changed. Ask again.');
        return this.reveal(item.id, item.revision);
      },
    };
  }

  async change(id: string, change: z.infer<typeof vaultChange>) {
    const scope = this.scope();
    const catalog = await this.projectCatalog(scope);
    const record = this.find(scope, id);
    if ('access' in change && change.projects !== undefined) {
      change = { ...change, projects: this.checkProjects(scope, change.projects, catalog, this.scopedItem(record, catalog).projects) };
    }
    if (!this.sameScope(scope) || record.sourceKey !== this.key(record.source)) throw new Refused('The Vault account changed.');
    if (record.source === scope.local) return this.saveChange(scope, id, change, catalog);
    const answer = await this.deps.poll(record.source, { id, ...change });
    if (!this.sameScope(scope) || record.sourceKey !== this.key(record.source)) throw new Refused('The Vault account changed.');
    if (!answer.ok) throw new Refused(answer.reached ? answer.reason : 'Could not save. Check that the computer holding this secret is connected and refresh Vault.');
    const parsed = vaultItem.safeParse(answer.result);
    if (!parsed.success || parsed.data.id !== id || parsed.data.revision !== change.revision + 1) {
      throw new Refused('The computer holding this secret returned an invalid update. Refresh Vault and try again.');
    }
    const item = typeof answer.result === 'object' && answer.result !== null && 'project' in answer.result
      ? { ...parsed.data, projects: ('access' in change ? change.projects : undefined) ?? this.scopedItem(record, catalog).projects,
          agentAccess: record.item.agentAccess, displayName: record.item.displayName, description: record.item.description }
      : parsed.data;
    const replaced = 'rotate' in change || ('edit' in change && change.edit.replacement !== undefined);
    const records = this.deps.store.read();
    this.write(records.map((row) => {
      if (!this.matches(scope, row) || row.source !== record.source || row.item.id !== id || row.item.revision >= item.revision) return row;
      const keepValue = !replaced && row.item.revision === change.revision && item.access.includes(scope.local);
      return { ...row, item, value: keepValue ? row.value : null };
    }));
    this.kick();
    return item;
  }

  async remove(id: string, revision: number) {
    const scope = this.scope();
    const record = this.find(scope, id);
    if (record.source === scope.local) return this.removeOwn(scope, id, revision);
    const answer = await this.deps.poll(record.source, { id, revision, remove: true });
    if (!this.sameScope(scope) || record.sourceKey !== this.key(record.source)) throw new Refused('The Vault account changed.');
    if (!answer.ok) throw new Refused(answer.reached ? answer.reason : 'Could not delete the secret. Check that its source computer is connected.');
    this.write(this.deps.store.read().filter((row) => !(this.matches(scope, row) && row.source === record.source && row.item.id === id)));
  }

  private removeOwn(scope: Scope, id: string, revision: number) {
    const records = this.deps.store.read();
    const record = records.find((row) => this.matches(scope, row) && row.source === scope.local && row.sourceKey === this.key(scope.local) && row.item.id === id);
    if (!record || record.item.revision !== revision) throw new Refused('This secret changed. Refresh Vault and try again.');
    this.write(records.filter((row) => row !== record));
    return { removed: true };
  }

  private saveChange(scope: Scope, id: string, change: z.infer<typeof vaultChange>, catalog: readonly VaultProject[]) {
    const records = this.deps.store.read();
    const record = records.find((row) => this.matches(scope, row) && row.source === scope.local && row.sourceKey === this.key(scope.local) && row.item.id === id);
    if (!record || record.item.revision !== change.revision) throw new Refused('This secret changed. Refresh Vault and try again.');
    if ('rotate' in change) return this.saveRotation(records, record, change, catalog);
    const updateAccess = 'access' in change;
    const access = updateAccess ? [...new Set(change.access)] : this.access(record);
    const grants = updateAccess ? access.map((id) => {
      const key = this.key(id);
      if (!key) throw new Refused('A selected computer is no longer trusted.');
      return { id, key };
    }) : record.grants;
    const item = {
      ...this.scopedItem(record, catalog), access, revision: record.item.revision + 1,
      ...(updateAccess ? { ...(change.projects !== undefined ? { projects: change.projects } : {}), agentAccess: change.agentAccess ?? record.item.agentAccess } : {
        name: change.edit.name ?? record.item.name,
        displayName: change.edit.displayName === undefined ? record.item.displayName : change.edit.displayName ?? undefined,
        description: change.edit.description === undefined ? record.item.description : change.edit.description ?? undefined,
        format: change.edit.replacement?.format ?? record.item.format,
        agentAccess: change.edit.agentAccess ?? record.item.agentAccess,
      }),
    };
    if (item.name !== record.item.name || (updateAccess && change.projects !== undefined)) {
      this.checkName(this.trustedRecords(scope, records).filter((other) => other.item.id !== id).map((other) => this.scopedItem(other, catalog)), item);
    }
    const value = updateAccess ? record.value : change.edit.replacement?.value ?? record.value;
    this.write(records.map((row) => row === record ? { ...record, item, grants, value } : row));
    return item;
  }

  /** A new value and its access set in one write: every computer is checked first, so a refusal changes nothing. */
  private saveRotation(records: VaultRecord[], record: VaultRecord, change: Extract<z.infer<typeof vaultChange>, { rotate: unknown }>, catalog: readonly VaultProject[]) {
    const access = [...new Set(change.rotate.access)];
    const grants = access.map((id) => {
      const key = this.key(id);
      if (!key) throw new Refused('A selected computer is no longer trusted.');
      return { id, key };
    });
    const item = { ...this.scopedItem(record, catalog), access, format: change.rotate.replacement.format, revision: record.item.revision + 1 };
    this.write(records.map((row) => row === record ? { ...record, item, grants, value: change.rotate.replacement.value } : row));
    return item;
  }

  async answer(peer: string, args: VaultPoll) {
    const scope = this.scope();
    if (peer === scope.local || !this.key(peer)) throw new Refused('That computer is no longer in your Kestrel account.');
    if ('remove' in args) return this.removeOwn(scope, args.id, args.revision);
    const catalog = await this.projectCatalog(scope);
    if (!this.key(peer)) throw new Refused('That computer is no longer in your Kestrel account.');
    if ('access' in args || 'edit' in args || 'rotate' in args) {
      const change = 'access' in args && args.projects !== undefined
        ? { ...args, projects: [...new Set(args.projects.map((id) => vaultProjectId(catalog, peer, scope.local, id)))].sort() }
        : args;
      const item = this.saveChange(scope, args.id, change, catalog);
      return 'edit' in args || 'rotate' in args || args.agentAccess !== undefined ? item : legacyItem(item, catalog) ?? item;
    }
    const own = this.deps.store.read().filter((row) => this.matches(scope, row) && row.source === scope.local && row.sourceKey === this.key(scope.local));
    if ('inventory' in args) {
      const items = own.map((record) => ({ ...this.scopedItem(record, catalog), access: this.access(record) }));
      return args.inventory === true ? items.flatMap((item) => legacyItem(item, catalog) ?? []) : items;
    }
    const record = own.find((row) => row.item.id === args.id && row.item.revision === args.revision);
    if (!record) return null;
    const access = this.access(record);
    const item = { ...this.scopedItem(record, catalog), access };
    return { item: legacyItem(item, catalog) ?? item, value: access.includes(peer) ? record.value : null };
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
    let answer = await this.deps.poll(source, { inventory: 'projects' });
    if (!answer.ok && answer.reached && answer.reason === 'The Vault request is invalid.' && this.sameScope(scope) && sourceKey === this.key(source)) {
      answer = await this.deps.poll(source, { inventory: true });
    }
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
    const currentIds = new Set(current.filter(belongs).map((record) => record.item.id));
    for (const id of updates.keys()) {
      if (prior.has(id) && !currentIds.has(id)) updates.delete(id);
    }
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
