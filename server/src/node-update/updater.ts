// A worker node follows the account's desktops (worker-nodes.md 4.2). `nodeUpdateStep` (shared/node-update.ts)
// decides from plain facts; this reads them and carries the step out. Only a node has one (start-server.ts).
//
// It looks again only when something it depends on changed, never on a timer: a desktop's offers record changed in
// the change feed, a desktop contacted the node (Kestrel Connect's view changed: a channel opened, the devices were
// read), and, while it waits, the node may have become idle (a session's state changed, what Kestrel goes on with between
// turns came to rest, a clone or a push ended). Idle is no clone and no push under way and nothing the quit check names
// (packages/settings, quit-check.ts, which says what counts), by the same rule.
//
// The version is first got ready beside the one that runs, however busy the node is, so that the update itself is only
// a restart. Then, once the node is idle, the gate closes (runtime/held-turns.ts): no turn starts from there on, what
// would have started one is kept. What was admitted before is let show, and the node is looked at once more. Busy after
// all, the gate opens and the update waits with what it prepared; idle, the switch runs, apart from the node's unit
// (runner.ts), and the gate stays closed until the new version is up and begins what was kept, or the switch has failed
// with this one still running. What an update left (runner.ts's outcome) is read at start and when the runner ends: a
// failure is remembered through the Persistence facade (store.ts) and that version is not tried again until Update now.
import type { KestrelKind } from '@kestrel/agent-contract/core';
import { isBusy, isVersion, newestVersion, nodeUpdateLine, nodeUpdateStep, noteOfStep, NOT_BUSY, type FailedUpdate, type NodeBusy, type NodeUpdateFacts, type NodeUpdateNote, type NodeUpdateStep, type UpdateNowAnswer } from '@kestrel/agent-contract/computers';
import type { UpdateOutcome } from './runner.ts';
import type { NodeUpdateStore } from './store.ts';
import type { Background } from '../background/registry.ts';
import { Runner } from '../background/runner.ts';

export interface NodeUpdaterDeps {
  /** The server's background registry (workspace.background); absent in a test of this alone. */
  registry?: Background | null;
  kind: KestrelKind;
  /** This node's version. */
  version: string;
  /** This node, as other devices call it. */
  name(): string;
  store: Pick<NodeUpdateStore, 'current' | 'set'>;
  /** The version each desktop of the account runs, from its offers record; null where it says none. Never a phone or a node. */
  desktops(): Promise<readonly (string | null)[]>;
  /** What holds an update back now. */
  busy(): Promise<NodeBusy>;
  /** Whether it runs under its systemd unit, the only way an update restarts it. */
  service(): Promise<boolean>;
  /** Closes the gate: no turn starts here until the release it returns is called (`SessionRuntime.holdForRestart`). */
  hold(): () => void;
  /** Resolves true once every start admitted before now shows as work, false when one still does not. */
  startsSettled(): Promise<boolean>;
  /** Gets `target` ready beside the version that runs; null once it is, else why it could not be. */
  prepare(target: string): Promise<FailedUpdate | null>;
  /** Restarts into the prepared `target`; resolves when the runner has ended (when it restarted the node, the node ends first). */
  run(target: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** What an update left: read and removed; null when there is nothing. */
  takeOutcome(): UpdateOutcome | null;
  log?(text: string): void;
}

/** What the dispatcher, the offers record and `status` read of the updater. */
export type NodeUpdateOps = Pick<NodeUpdater, 'note' | 'updateNow' | 'line' | 'onChange'>;

export class NodeUpdater {
  private step: NodeUpdateStep = { do: 'stay', why: 'current' };
  private updating: string | null = null;
  /** The version ready beside the one that runs, and the one being got ready. */
  private prepared: string | null = null;
  private preparing: string | null = null;
  /** The node's work is being looked at: something that ends meanwhile may be missing from the answer. */
  private looking = false;
  /** Update now was asked and has not run yet. */
  private asked = false;
  /** One look at a time; one asked for during one runs after it. */
  private readonly runner: Runner;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly deps: NodeUpdaterDeps) {
    this.runner = new Runner({
      name: 'node-updater',
      failure: 'could not check for an update',
      pass: () => this.pass(),
      onError: (error) => this.log(`could not check for an update: ${error instanceof Error ? error.message : String(error)}`),
      registry: deps.registry ?? null,
    });
  }

  /** What the node's offers record says of an update, or null. */
  note(): NodeUpdateNote | null {
    return this.deps.kind === 'node' ? noteOfStep(this.updating ? { do: 'stay', why: 'updating', to: this.updating } : this.step) : null;
  }

  /** `kestrel node status`'s update line, from the same note. */
  line(): string | null {
    return nodeUpdateLine(this.deps.name(), isVersion(this.deps.version) ? this.deps.version : null, this.note());
  }

  /** Told when the note changes. Returns the undo. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** Something a step depends on changed: look again. One look at a time; one asked for during one runs after it. */
  check(): Promise<void> {
    if (this.deps.kind !== 'node') return Promise.resolve();
    return this.runner.run();
  }

  /** Resolves when no look is running or queued. */
  settled(): Promise<void> {
    return this.runner.settled();
  }

  /** Something that may have made the node idle: looked at only while it waits for its work, or is just reading it. */
  maybeIdle(): void {
    if (this.step.do === 'wait' || this.looking) void this.check();
  }

  /** Update now (`node.update`): the same step, waiting only for running turns, and trying a failed version again. */
  async updateNow(): Promise<UpdateNowAnswer> {
    if (this.deps.kind !== 'node') return { to: null, started: false, waitingFor: [], text: `${this.deps.name()} is not a worker node.` };
    if (this.updating) return { to: this.updating, started: true, waitingFor: [], text: this.line() ?? '' };
    this.asked = true;
    // A look already under way runs once more after itself, so this one sees the ask.
    await this.check();
    const step = this.step;
    if (this.updating) return { to: this.updating, started: true, waitingFor: [], text: this.line() ?? '' };
    if (step.do === 'wait' || step.do === 'prepare') return { to: step.to, started: !isBusy(step.busy), waitingFor: [...step.busy.sessions], text: this.line() ?? '' };
    return { to: null, started: false, waitingFor: [], text: this.line() ?? `${this.deps.name()} is on the newest version your desktops run.` };
  }

  close(): void {
    void this.runner.close();
    this.listeners.clear();
  }

  private async pass(): Promise<void> {
    await this.takeOutcome();
    const prefs = await this.deps.store.current();
    const base = { kind: this.deps.kind, version: this.deps.version, desktops: await this.deps.desktops(), on: prefs.follow, asked: this.asked, failed: prefs.failed, prepared: this.prepared, updating: this.updating };
    // The work and the service are asked only when the rest would move it.
    let step = nodeUpdateStep({ ...base, busy: NOT_BUSY, service: true });
    if (step.do === 'stay') {
      if (step.why !== 'updating' && step.why !== 'off' && step.why !== 'no-service') this.asked = false;
      return this.setStep(step);
    }
    this.looking = true;
    try {
      const service = await this.deps.service();
      step = nodeUpdateStep({ ...base, busy: await this.deps.busy(), service });
      if (step.do === 'update') step = await this.lastLook({ ...base, service });
      this.setStep(step);
    } finally {
      this.looking = false;
    }
    if (step.do === 'prepare') this.prepare(step.to);
  }

  /** The gate closed, then the node looked at once more: the switch starts in the same step, or the gate opens and it waits. */
  private async lastLook(facts: Omit<NodeUpdateFacts, 'busy'>): Promise<NodeUpdateStep> {
    const open = this.deps.hold();
    let started = false;
    try {
      const settled = await this.deps.startsSettled();
      const busy = await this.deps.busy();
      const step = nodeUpdateStep({ ...facts, busy: settled || busy.sessions.length > 0 ? busy : { ...busy, sessions: ['A session that is starting'] } });
      if (step.do === 'update') {
        started = true;
        this.start(step.to, open);
      }
      return step;
    } finally {
      if (!started) open();
    }
  }

  /** In the background, one at a time: a newer target is got ready once this one is, by the look that follows. */
  private prepare(to: string): void {
    if (this.preparing) return;
    this.preparing = to;
    this.log(`getting ${to} ready, the version your desktops run`);
    void this.deps
      .prepare(to)
      .catch((error: unknown): FailedUpdate => ({ version: to, reason: error instanceof Error ? error.message : String(error) }))
      .then(async (failed) => {
        if (!failed) this.prepared = to;
        else {
          this.log(`could not get ${to} ready: ${failed.reason}`);
          this.asked = false;
          await this.deps.store.set({ failed });
        }
      })
      .catch((error: unknown) => this.log(`could not note that ${to} is not ready: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => {
        this.preparing = null;
        void this.check();
      });
  }

  /** Reads what an update left, and remembers a failure; a version that arrived clears one. */
  private async takeOutcome(): Promise<void> {
    const outcome = this.deps.takeOutcome();
    if (!outcome) return;
    if (!outcome.ok) {
      this.log(`the update to ${outcome.target} did not arrive: ${outcome.failed.reason}`);
      await this.deps.store.set({ failed: outcome.failed });
      return;
    }
    const { failed } = await this.deps.store.current();
    if (failed && newestVersion([failed.version, this.deps.version]) === this.deps.version) await this.deps.store.set({ failed: null });
  }

  /** `open` opens the gate again: only when this version goes on running. */
  private start(to: string, open: () => void): void {
    this.updating = to;
    this.asked = false;
    this.changed();
    this.log(`updating to ${to}, the version your desktops run`);
    void this.deps
      .run(to)
      .then(async (result) => {
        // Still running: the runner ended without the node being restarted (it failed before anything moved, or could not start).
        if (!result.ok) await this.deps.store.set({ failed: { version: to, reason: result.reason } });
      })
      .catch(async (error: unknown) => this.deps.store.set({ failed: { version: to, reason: error instanceof Error ? error.message : String(error) } }))
      .finally(() => {
        this.updating = null;
        // Got ready again before the next try, so a damaged copy is mended.
        this.prepared = null;
        open();
        this.changed();
        void this.check();
      });
  }

  private setStep(step: NodeUpdateStep): void {
    const before = JSON.stringify(this.note());
    this.step = step;
    if (JSON.stringify(this.note()) !== before) this.changed();
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  private log(text: string): void {
    (this.deps.log ?? ((t: string) => console.error(`[kestrel] node update: ${t}`)))(text);
  }
}
