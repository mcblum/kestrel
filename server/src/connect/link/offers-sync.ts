// What each computer offers for a new session, the desk's side (docs/designs/kestrel-connect.md, "What a computer
// offers, as built"; shared/machine-offers.ts has the record). This computer holds one sealed record in the list
// `offers`, built by the same function as the live `session.startChoices` answer, and reads every other
// computer's into `AccountOffers`, which the windows are pushed.
//
// - Written when the link comes up (always, so `made` says when this computer last connected) and whenever what
//   it says changes: the change sources (an agent's answer, the presets, the New session box's choices, the
//   switch, the projects, the projects kept off; remote-starts/offers.ts calls back only when the part the record
//   is made from changed) only schedule a write, which runs after `settleMs`, so a burst is one, and writes only
//   when the record differs from what was last sent. Nothing is polled.
// - The feed is read only when the link comes up, when the service says `changed`, and when the account's devices
//   change; a change here writes without reading. A read that fails does not stop the write after it.
// - The agents are asked only when the link comes up and when one of them answered differently: every other
//   pass reuses their last answer, so a burst of workspace changes never runs an agent's probe.
// - Reading runs when the link comes up, when the service says `changed`, and when the account's devices change.
//   Only a computer in the keyring this one accepted counts, and only under the record id its own id makes
//   (account-records.ts). Opening it at all proves the key.
import type { AccountOffers } from '../../account-offers.ts';
import { offersOf, type OffersSource } from '../../remote-starts/offers.ts';
import type { AgentModels } from '@kestrel/agent-contract/delegation';
import { asOffersRecord, MAX_OFFERS_BODY, OFFERS_LIST, offersLabel, offersRecordOf, type HeldOffers, type RemoteStartChoices } from '@kestrel/agent-contract/computers';
import type { Machine } from '@kestrel/agent-contract/computers';
import { sealRecord, tagOf } from '../account-key.ts';
import type { ReadyKey } from './account-keys.ts';
import { feedScope, readAccountRecords } from './account-records.ts';
import type { HeldApi } from './held-api.ts';
import { SETTLE_MS } from './held.ts';
import { WHOLE_AFTER_MS } from './replica-sync.ts';
import { ServiceRefusal } from './service.ts';
import type { Background } from '../../background/registry.ts';
import { Runner, type Timers } from '../../background/runner.ts';

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export interface OffersSyncDeps {
  source: OffersSource;
  store: AccountOffers;
  /** Calls back on each change of what the record is built from; `agents`: an agent's answer changed. Returns the undo. */
  watch(changed: (agents: boolean) => void): () => void;
  /** The service, when the link is up; null otherwise. */
  api(): HeldApi | null;
  key(): ReadyKey | null;
  keyFor(generation: number): Buffer;
  desk(): Machine | null;
  /** The account's other computers that are in the keyring this computer accepted. */
  machines(): Machine[];
  /** Project ids kept off Kestrel Connect. */
  keptOff(): readonly string[] | Promise<readonly string[]>;
  /** What this computer has published changed (`published()`). */
  published?(): void;
  now?(): number;
  settleMs?: number;
  /** The server's background registry (workspace.background); absent in a test of this alone. */
  registry?: Background | null;
  timers?: Timers;
}

export class OffersSync {
  /** One pass at a time; one asked for during one runs after it, reading the feed too when any asker wanted that. */
  private readonly runner: Runner<boolean>;
  /** What was last sent, by scope and link-up: sent again only when it differs, or after the link came up again. */
  private sent: { scope: string; epoch: number; json: string } | null = null;
  /** What this computer's record last said, as the service took it; null before the first write of this run. */
  private last: RemoteStartChoices | null = null;
  /** Rises each time the link comes up: a write made before it does not count as the one owed after it. */
  private epoch = 0;
  /** The agents' last answer; null: ask them on the next pass. */
  private agents: AgentModels[] | null = null;
  /** A service from before the change feed refuses a listed record: not tried again this run. */
  private refused = false;
  /** How many records this computer has written in this run (tests count them). */
  writes = 0;
  private readonly unwatch: () => void;

  constructor(private readonly deps: OffersSyncDeps) {
    this.runner = new Runner<boolean>({
      name: 'offers-sync', answer: 'under-way',
      failure: 'could not share what this computer offers with the account',
      pass: (read) => this.pass(read),
      merge: (a, b) => a || b,
      registry: deps.registry ?? null,
      ...(deps.timers ? { timers: deps.timers } : {}),
    });
    // Cheap on purpose: a change only schedules the pass, a write after it settles, with no read of the feed.
    this.unwatch = deps.watch((agents) => {
      if (agents) this.agents = null;
      this.runner.later(this.deps.settleMs ?? this.runner.promptly(SETTLE_MS), false);
    });
  }

  /** The link came up: the agents are asked again and the record is written, changed or not. */
  connected(): void {
    this.epoch++;
    this.agents = null;
    this.kick();
  }

  /** Reads the feed and writes now: the service said something changed, the account's devices changed. */
  kick(): void {
    void this.runner.run(true);
  }

  /** One pass, one at a time; a pass asked for during one runs after it. `read`: read the feed first. */
  run(read = true): Promise<void> {
    return this.runner.run(read);
  }

  /** Resolves when nothing is running, queued or waiting to settle. */
  settled(): Promise<void> {
    return this.runner.settled();
  }

  private async pass(read: boolean): Promise<void> {
    if (this.refused) return;
    const api = this.deps.api();
    const key = this.deps.key();
    const desk = this.deps.desk();
    if (!api || !key || !desk) return;
    const tag = (label: string) => tagOf(key.idKey, label);
    const scope = `${desk.id}|${tag('scope')}`;
    const list = tag(OFFERS_LIST);
    if (read) {
      try {
        await this.read(api, key, desk, scope, list, tag);
      } catch (error) {
        if (this.oldService(error)) return;
        // The other computers' records wait for the next reading; this computer's own is still written.
        console.error(`[kestrel] could not read what the account's other computers offer: ${message(error)}`);
      }
    }
    try {
      await this.write(api, key, desk, scope, list, tag);
    } catch (error) {
      if (!this.oldService(error)) throw error;
    }
  }

  /** A service from before the change feed: not asked again this run. */
  private oldService(error: unknown): boolean {
    if (!(error instanceof ServiceRefusal && (error.status === 400 || error.status === 404))) return false;
    this.refused = true;
    console.error(`[kestrel] Kestrel Connect does not take a record of what a computer offers yet, so devices ask each computer: ${message(error)}`);
    return true;
  }

  private async read(api: HeldApi, key: ReadyKey, desk: Machine, scope: string, list: string, tag: (label: string) => string): Promise<void> {
    const now = this.deps.now?.() ?? Date.now();
    const machines = new Map(this.deps.machines().filter((m) => m.id !== desk.id).map((m) => [m.id, m]));
    const members = [...machines.keys()];
    const place = feedScope(scope);
    const mark = await this.deps.store.feedMark();
    const known = new Set(Array.isArray(mark?.members) ? mark.members : []);
    const joined = members.some((id) => !known.has(id));
    const since = mark && mark.scope === place && now - mark.at < WHOLE_AFTER_MS && !joined ? mark.seq : 0;
    const feed = await api.changes(list, since);
    const last = new Map(feed.changes.map((c) => [c.id, c]));
    const byRecord = new Map(members.map((id) => [tag(offersLabel(id)), id]));
    const written = [...last.values()].filter((c) => !c.deleted && byRecord.has(c.id));
    const { accepted, waiting } = await readAccountRecords(api, written, {
      key, keyFor: (generation) => this.deps.keyFor(generation), members: machines,
      // Nothing this large is a record of offers.
      maxBody: MAX_OFFERS_BODY,
      read: (opened) => {
        const held = asOffersRecord(opened);
        return held && { machine: held.machine.id, label: offersLabel(held.machine.id), value: held };
      },
    });
    // Sealed under a newer key than this computer has: read again, from here, once the key is.
    if (waiting) return;
    // Named as this computer's keyring names it when it gave no name.
    const offers: HeldOffers[] = accepted.map(({ machine, value }) => ({ ...value, machine: { id: machine, name: value.machine.name || machines.get(machine)!.name } }));
    const gone = [...last.values()].filter((c) => c.deleted && byRecord.has(c.id)).map((c) => byRecord.get(c.id)!);
    await this.deps.store.apply({ offers, gone, members, whole: since === 0, mark: { seq: feed.next, at: now, scope: place, members } });
  }

  private async write(api: HeldApi, key: ReadyKey, desk: Machine, scope: string, list: string, tag: (label: string) => string): Promise<void> {
    const { source } = this.deps;
    const epoch = this.epoch;
    const [settings, agents] = await Promise.all([source.settings(), this.agents ?? source.agents()]);
    this.agents = agents;
    const offers = offersOf(source, settings, agents, await this.deps.keptOff());
    const json = JSON.stringify(offers);
    if (this.sent?.scope === scope && this.sent.epoch === epoch && this.sent.json === json) return;
    const id = tag(offersLabel(desk.id));
    const made = this.deps.now?.() ?? Date.now();
    const body = sealRecord(key.adk, 'record', id, key.generation, offersRecordOf(desk, made, offers));
    if (body.length > MAX_OFFERS_BODY) {
      console.error(`[kestrel] what this computer offers is too large to hold on Kestrel Connect (${body.length} characters); devices will ask it`);
      return;
    }
    await api.putRecord(id, { generation: key.generation, session: null, project: null, list, body });
    this.sent = { scope, epoch, json };
    this.writes++;
    this.last = offers;
    this.deps.published?.();
  }

  /** What this computer last published it offers (Overview → Cluster's "Takes work" for it), or null before it has. */
  published(): RemoteStartChoices | null {
    return this.last;
  }

  /** Signed out, or another account: the other computers' records go. */
  async forget(): Promise<void> {
    await this.runner.passEnded();
    this.sent = null;
    if (this.last) {
      this.last = null;
      this.deps.published?.();
    }
    await this.deps.store.clear();
  }

  async close(): Promise<void> {
    this.unwatch();
    await this.runner.close();
  }
}
