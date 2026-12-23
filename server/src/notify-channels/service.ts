// The account's notification channels as Settings → Notifications lists, saves, removes and tests them
// (shared/notify-channels.ts; drawn in design/notify-channels/). The channels themselves are fields of the agents' book,
// which every computer of the account carries whether or not Factories is on; a channel's address or password is a
// Kestrel Vault secret, written here when the user saves a typed one (before the channel that names it, so a failure
// leaves the channel as it was) and read only to send. Which workflows use each channel is worked out once per change
// of the agents' or the workflows' book; whether this computer can read each secret is asked once per view.
import { Refused } from '@kestrel/agent-contract/core';
import {
  channelFieldsProblem, channelNamed, channelOf, channelSecretName, channelSecretOf, channelStatus, channelUsers, INTEGRATION_KEY_PROBLEM, isIntegrationKey, KESTREL_CHANNEL, secretWord,
  type ChannelDraft, type ChannelSecretRef, type ChannelRow, type ChannelsView, type ChannelTestNotice, type ChannelTestResult, type NotifyChannel,
} from '@kestrel/agent-contract/factories';
import { legacyMailServer } from './mail.ts';
import { testChannel, type NotifyDeps } from '../workflows/notify-send.ts';

/** What the service needs of Vault (kestrel-vault/sync.ts `VaultSync`). */
export interface ChannelVault {
  credentials(projectId: string | null): Promise<{ byId(id: string): string | undefined; byName(name: string): string | undefined } | null>;
  view(): Promise<{
    local: string | null;
    computers: readonly { id: string }[];
    items: readonly { id: string; name: string; revision: number; projects: readonly string[] }[];
  }>;
  create(details: { name: string; format: 'Text'; value: string; projects: string[]; displayName?: string; description?: string; access?: readonly string[] }): Promise<{ id: string; revision: number }>;
  change(id: string, change: { revision: number; rotate: { replacement: { format: 'Text'; value: string }; access: string[] } }): Promise<unknown>;
}

export interface ChannelsDeps {
  channels(): Promise<readonly NotifyChannel[]>;
  /** Refuses a channel the book would not take, before its secret goes into Vault. */
  checkChannel(name: string, channel: NotifyChannel): Promise<void>;
  setChannel(name: string, channel: NotifyChannel | null): Promise<unknown>;
  workflows(): Promise<readonly { def: { name: string; stages: Record<string, { does: unknown }> } }[]>;
  /** Called with a listener for every change of the agents' or the workflows' book. */
  onChange(listener: () => void): void;
  vault(): ChannelVault | null;
  transport: NotifyDeps['transport'];
  mail?: NotifyDeps['mail'];
  now?(): number;
}

/** The Kestrel test notices kept in memory for the notifier and the push sender. */
const TESTS_KEPT = 10;
const HTTPS = /^https:\/\/[^\s/]+(\/\S*)?$/;
/** How many removed channels are kept for their Undo. */
const REMOVED_KEPT = 20;
/** How many names `freeSecretName` tries after the plain one. */
const SECRET_NAME_TRIES = 100;
/** The first of `base`, `base-2`, `base-3`… that no app-wide Vault secret has, so a channel's secret is its alone. */
function freeSecretName(base: string, items: readonly { name: string; projects: readonly string[] }[]): string {
  const taken = new Set(items.filter((i) => i.projects.length === 0).map((i) => i.name.toLowerCase()));
  for (let n = 1; n <= SECRET_NAME_TRIES; n++) {
    const name = n === 1 ? base : `${base.slice(0, 96)}-${n}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
  throw new Refused('Vault has too many secrets named for this channel. Remove some in Settings → Vault.');
}

/** What a channel with no secret, or one that cannot be its kind's, is told to enter. */
const enterSecret = (kind: NotifyChannel['kind']): string => (kind === 'email' ? 'Enter the mail password.' : kind === 'pagerduty' ? INTEGRATION_KEY_PROBLEM : 'Enter an HTTPS webhook address.');

export class ChannelsService {
  private users: Promise<Map<string, string[]>> | null = null;
  private tested: ChannelTestNotice[] = [];
  /** The channels this server removed, newest last, so an Undo gets back the Vault secret each owned (`draftOf`). */
  private readonly removed = new Map<string, NotifyChannel>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly deps: ChannelsDeps) {
    deps.onChange(() => {
      this.users = null;
      this.emit();
    });
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  /** The Kestrel test notices this computer holds, newest last (shared/notifications.ts tells each once). */
  tests(): ChannelTestNotice[] {
    return [...this.tested];
  }

  private usersOf(): Promise<Map<string, string[]>> {
    this.users ??= this.deps.workflows().then((workflows) => channelUsers(workflows));
    return this.users;
  }

  async view(): Promise<ChannelsView> {
    const [channels, users, credentials] = await Promise.all([this.deps.channels(), this.usersOf(), this.credentials()]);
    const rows: ChannelRow[] = [
      { name: KESTREL_CHANNEL, builtIn: true, kind: 'kestrel', channel: null, status: { ready: true }, workflows: users.get(KESTREL_CHANNEL.toLowerCase()) ?? [] },
      ...channels.map((channel): ChannelRow => {
        const value = credentials ? channelSecretOf(credentials, channel) : undefined;
        const legacy = channel.kind === 'email' && !channel.host && value !== undefined && legacyMailServer(value, channel.from!) !== null;
        return { name: channel.name, builtIn: false, kind: channel.kind, channel, status: channelStatus(channel, value !== undefined, legacy), workflows: users.get(channel.name.toLowerCase()) ?? [] };
      }),
    ];
    return { rows, tests: this.tests() };
  }

  private async credentials() {
    try {
      return (await this.deps.vault()?.credentials(null)) ?? null;
    } catch {
      return null;
    }
  }

  private async secret(channel: ChannelSecretRef): Promise<string | undefined> {
    const credentials = await this.credentials();
    return credentials ? channelSecretOf(credentials, channel) : undefined;
  }

  private notifyDeps(channels: readonly NotifyChannel[]): NotifyDeps {
    return { channels: () => channels, secret: (channel) => this.secret(channel), transport: this.deps.transport, ...(this.deps.mail ? { mail: this.deps.mail } : {}) };
  }

  /** A typed secret, checked as its kind needs: an https address, an integration key, or a password of some length. */
  private checkTyped(kind: NotifyChannel['kind'], value: unknown): string | undefined {
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value !== 'string' || value.length > 4096) throw new Refused(enterSecret(kind));
    if (kind !== 'email' && !(kind === 'pagerduty' ? isIntegrationKey(value.trim()) : HTTPS.test(value.trim()))) throw new Refused(enterSecret(kind));
    return kind === 'email' ? value : value.trim();
  }

  /** The draft as a channel, with the secret it names: its own, the saved channel's, or the one Kestrel makes for it. */
  private draftOf(raw: unknown, existing: NotifyChannel | null): NotifyChannel {
    const problem = channelFieldsProblem(raw);
    if (problem) throw new Refused(problem);
    const draft = raw as ChannelDraft;
    const named = typeof draft.secret === 'string' && draft.secret.trim() ? draft.secret.trim() : undefined;
    const secret = named ?? existing?.secret ?? channelSecretName(draft.name);
    // Which Vault secret is the channel's own is Kestrel's to say, never a draft's: a saved channel keeps its own while it
    // still names it, and an Undo of a removal gets back the one this server recorded when it removed the channel.
    const { secretId: _drafted, ...fields } = draft as ChannelDraft & { secretId?: unknown };
    const removed = existing ? undefined : this.removed.get(draft.name.trim().toLowerCase());
    const owner = existing ?? (removed && named !== undefined ? removed : undefined);
    const secretId = owner && owner.secret === secret ? owner.secretId : undefined;
    return channelOf({ ...fields, secret, ...(secretId !== undefined ? { secretId } : {}) } as unknown as Record<string, unknown>);
  }

  /**
   * Saves a channel from its page: `value` (a typed address or password) goes into Vault first, then the channel that
   * names it. A new channel needs one; an Undo of a removal brings back the channel as it was, naming its kept secret.
   */
  async save(name: unknown, body: { channel?: unknown; value?: unknown }): Promise<ChannelsView> {
    if (typeof name !== 'string' || !name.trim()) throw new Refused('Name the channel.');
    const channels = await this.deps.channels();
    const found = channelNamed(channels, name);
    if (found === KESTREL_CHANNEL) throw new Refused('Kestrel is built in and cannot be changed.');
    const channel = this.draftOf(body.channel, found);
    if (channel.name.toLowerCase() !== name.trim().toLowerCase()) throw new Refused('A channel keeps its name: remove it and add one with the new name.');
    const value = this.checkTyped(channel.kind, body.value);
    const restoring = typeof (body.channel as ChannelDraft).secret === 'string';
    if (value === undefined && !found && !restoring) throw new Refused(enterSecret(channel.kind));
    if (found && found.kind !== channel.kind) throw new Refused('A channel keeps how it sends: remove it and add another.');
    // Before Vault gives a typed secret to every computer; `setChannel` checks again as it writes.
    await this.deps.checkChannel(channel.name, channel);
    const saved = value !== undefined ? await this.putSecret(channel, value) : channel;
    try {
      await this.deps.setChannel(saved.name, saved);
    } catch (error) {
      // Rare: another save took the last place meanwhile. A secret just made for this channel is then in Vault with no channel naming it.
      if (!(error instanceof Refused) || saved.secretId === channel.secretId) throw error;
      throw new Refused(`${error.message} What you entered is already in Vault as "${saved.secret}". Delete it in Settings → Vault if you do not need it.`);
    }
    this.removed.delete(saved.name.toLowerCase());
    return this.view();
  }

  /**
   * Keeps a typed secret in the channel's own Vault secret and answers the channel as it is then saved. A channel is the
   * account's, so its secret is given to every computer of the account, and a notify step sends from whichever computer
   * runs it. Its own secret is the one whose id it holds (`secretId`): the new value and that access set go in one write
   * at the source, so a refusal changes neither and no computer is given the value before it. A channel with none of its
   * own (from before, or naming a secret made in Vault) gets a new secret of its own, made with that access set and a name
   * no other secret has; the secret it named is left as it was. A computer that joins later gets it when the secret is
   * entered again.
   */
  private async putSecret(channel: NotifyChannel, value: string): Promise<NotifyChannel> {
    const vault = this.deps.vault();
    const view = vault ? await vault.view() : null;
    if (!vault || !view?.local) throw new Refused(`Join your Kestrel account to keep the channel’s ${secretWord(channel.kind)} in Vault (Settings → Connections).`);
    const access = view.computers.map((computer) => computer.id);
    const own = channel.secretId === undefined ? undefined : view.items.find((i) => i.id === channel.secretId && i.projects.length === 0);
    if (own) {
      await vault.change(own.id, { revision: own.revision, rotate: { replacement: { format: 'Text', value }, access } });
      return { ...channel, secret: own.name, secretId: own.id };
    }
    const name = freeSecretName(channelSecretName(channel.name), view.items);
    const made = await vault.create({ name, format: 'Text', value, projects: [], displayName: `Notify channel: ${channel.name}`, description: 'Kept by Settings → Notifications → Account channels.', access });
    return { ...channel, secret: name, secretId: made.id };
  }

  /**
   * Removes a channel. Its Vault secret stays (Settings → Vault lists it), so the removal can be taken back: the answer
   * carries the channel as it was, which Undo saves again.
   */
  async remove(name: unknown): Promise<{ view: ChannelsView; removed: NotifyChannel }> {
    if (typeof name !== 'string' || !name.trim()) throw new Refused('Name the channel.');
    const found = channelNamed(await this.deps.channels(), name);
    if (found === KESTREL_CHANNEL) throw new Refused('Kestrel is built in and cannot be removed.');
    if (!found) throw new Refused(`There is no channel "${name}".`);
    await this.deps.setChannel(found.name, null);
    this.removed.delete(found.name.toLowerCase());
    this.removed.set(found.name.toLowerCase(), found);
    while (this.removed.size > REMOVED_KEPT) this.removed.delete(this.removed.keys().next().value!);
    return { view: await this.view(), removed: found };
  }

  /**
   * Send test, by the same path a notify step sends: a saved channel by `name`, or a draft from its page (`channel`,
   * with `value` just typed, used for this test and kept nowhere; `original` the saved channel it edits, whose secret is
   * used when nothing was typed).
   */
  async test(body: { name?: unknown; channel?: unknown; value?: unknown; original?: unknown }): Promise<{ result: ChannelTestResult; view: ChannelsView }> {
    const channels = await this.deps.channels();
    let result: ChannelTestResult;
    if (typeof body.name === 'string') {
      const found = channelNamed(channels, body.name);
      if (!found) throw new Refused(`There is no channel "${body.name}".`);
      result = await testChannel(this.notifyDeps(channels), found);
      if (found === KESTREL_CHANNEL) this.noteKestrelTest();
    } else {
      const original = typeof body.original === 'string' ? channelNamed(channels, body.original) : null;
      const existing = original && original !== KESTREL_CHANNEL ? original : null;
      const channel = this.draftOf(body.channel, existing);
      const typed = this.checkTyped(channel.kind, body.value);
      if (typed === undefined && !existing) throw new Refused(enterSecret(channel.kind));
      result = await testChannel(this.notifyDeps(channels), channel, typed);
    }
    return { result, view: await this.view() };
  }

  private noteKestrelTest(): void {
    const at = this.deps.now?.() ?? Date.now();
    this.tested = [...this.tested, { key: `channel-test|${at}|${this.tested.length}`, at }].slice(-TESTS_KEPT);
    this.emit();
  }
}
