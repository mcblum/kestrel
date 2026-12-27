// The gate a restart closes behind its last look (docs/designs/worker-nodes.md 4.2, "While it restarts"). From then until
// the new version answers no turn starts here. What would have started one is not refused: it is stored, in order, with
// what it needs to begin, and its caller is told it was taken. It begins when the gate opens again (the restart did not
// happen) or when the next server has started (start-server.ts), in the order it came, once: an entry is taken off the
// stored list before it begins, so a stop part way finds a message still in its session's queue, never one sent twice.
//
// What is held is small on purpose. A message waits in its own session's queue, which is stored already; a card's answer
// and a session's first start are kept here whole, since nothing else has them.
import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';
import type { InputAnswer } from '@kestrel/agent-contract';
import { Refused } from '@kestrel/agent-contract/core';
import type { Background } from '../background/registry.ts';
import { realTimers, Runner, type Timers } from '../background/runner.ts';
import type { SessionWrite } from '../workspace.ts';
import type { Launch } from './workdir.ts';

/** One thing that would have started a turn. */
export type HeldTurn =
  /** The session's queue goes as its next turn. `relay`: Kestrel carried the user's words there (`ReplyOptions.relay`). */
  | { kind: 'queue'; sessionId: string; relay?: true }
  /** Reports waiting in its inbox, for a session that may be woken. `resume`: the user's own approval, which starts a stopped one too. */
  | { kind: 'wake'; sessionId: string; resume?: true }
  | { kind: 'compact'; sessionId: string }
  /** The user's answer to a card of a session whose turn is over. */
  | { kind: 'answer'; sessionId: string; requestId: string; answer: InputAnswer }
  /** A new session's agent, or one that never got as far as starting. */
  | { kind: 'start'; sessionId: string; launch: Launch };

export interface HeldTurnsDeps {
  read(): Promise<string | null>;
  /** Stores the list and, with it, the session's own record: both or neither. */
  write(text: string | null, session?: SessionWrite): Promise<void>;
  /** Counts what is about to begin as starting until it is called, so the next last look waits for it (`admitTurn`). */
  admit(): () => void;
  /** Begins one. It says a failure where the user reads it and never loses what was held. */
  deliver(turn: HeldTurn): Promise<void>;
  /** One that cannot be taken off the stored list stays held and is tried again: told once, where the user reads it. */
  stuck(turn: HeldTurn, reason: string): void;
  registry: Background | null;
  now(): number;
  timers?: Timers;
}

/** When one that could not be taken off the stored list is tried again. */
export const HELD_RETRY_MS = 5_000;

export const HELD_TURNS_KEY = 'held-turns';

/** A launch as it is stored: the edits a worktree starts with are bytes, and a clone is made again from what it names. */
export function launchToStore(launch: Launch): unknown {
  const { start, clone, ...rest } = launch;
  return { ...rest, ...(start ? { start: { ...start, ...(start.copyEdits ? { copyEdits: start.copyEdits.toString('base64') } : {}) } } : {}), ...(clone ? { clone: { note: clone.note, again: clone.again } } : {}) };
}

type StoredLaunch = Omit<Launch, 'start' | 'clone'> & { start?: Omit<NonNullable<Launch['start']>, 'copyEdits'> & { copyEdits?: string }; clone?: Omit<NonNullable<Launch['clone']>, 'project'> };

function launchFromStore(value: unknown): Launch | null {
  if (typeof value !== 'object' || value === null) return null;
  const { start, clone, ...rest } = value as StoredLaunch;
  if (typeof rest.agent !== 'string' || typeof rest.prompt !== 'string' || typeof rest.folder !== 'string' || typeof rest.settings !== 'object') return null;
  const edits = start?.copyEdits;
  const { copyEdits: _edits, ...from } = start ?? {};
  return {
    ...rest,
    ...(start ? { start: { ...(from as NonNullable<Launch['start']>), ...(edits ? { copyEdits: Buffer.from(edits, 'base64') } : {}) } } : {}),
    // Which project it is, looked up again as it begins (`SessionRuntime.cloneAgain`).
    ...(clone ? { clone: { ...clone, project: () => Promise.reject(new Error('The project could not be cloned after the restart.')) } } : {}),
  } as Launch;
}

/** The stored list, read leniently: an entry this version cannot read is left out, and never stops the others. */
export function heldTurnsFrom(raw: string | null): HeldTurn[] {
  if (!raw) return [];
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list.flatMap((value): HeldTurn[] => {
    const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
    if (typeof v.sessionId !== 'string') return [];
    const sessionId = v.sessionId;
    if (v.kind === 'queue') return [{ kind: 'queue', sessionId, ...(v.relay === true ? { relay: true as const } : {}) }];
    if (v.kind === 'wake') return [{ kind: 'wake', sessionId, ...(v.resume === true ? { resume: true as const } : {}) }];
    if (v.kind === 'compact') return [{ kind: 'compact', sessionId }];
    if (v.kind === 'answer') return typeof v.requestId === 'string' && typeof v.answer === 'object' && v.answer !== null ? [{ kind: 'answer', sessionId, requestId: v.requestId, answer: v.answer as InputAnswer }] : [];
    const launch = v.kind === 'start' ? launchFromStore(v.launch) : null;
    return launch ? [{ kind: 'start', sessionId, launch }] : [];
  });
}

/** What was asked for before the user stopped the session, and was still waiting to begin: it does not begin after that. */
export const STOPPED_MEANWHILE = 'The session was stopped before this could go to its agent.';

/** A card's second answer while the first is held or being carried out: one that says the same is the same answer. */
export const ALREADY_ANSWERED = 'This card is answered already, and the answer is carried out as soon as Kestrel is back. To cancel it, stop the session.';

const sameAnswer = (a: InputAnswer, b: InputAnswer): boolean => isDeepStrictEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)));

/** Whether two are one entry: a session's queue goes whole and its inbox goes whole, and a card is answered once. */
const sameEntry = (a: HeldTurn, b: HeldTurn): boolean =>
  a.sessionId === b.sessionId && a.kind === b.kind && (a.kind !== 'answer' || (b.kind === 'answer' && a.requestId === b.requestId));

/** One entry for both, the user's own when either is. A card's other answer is refused, never quietly dropped. */
function merged(held: HeldTurn, turn: HeldTurn): HeldTurn {
  if (held.kind === 'answer' && turn.kind === 'answer' && !sameAnswer(held.answer, turn.answer)) throw new Refused(ALREADY_ANSWERED);
  if (held.kind === 'queue' && turn.kind === 'queue' && held.relay && !turn.relay) return { kind: 'queue', sessionId: held.sessionId };
  if (held.kind === 'wake' && turn.kind === 'wake' && turn.resume) return { ...held, resume: true };
  return held;
}

/**
 * Every change to the list is one step of one chain (`step`): it decides on the list as it is then, stores the result,
 * and only then is that the list. So a claim, a Stop and an addition never work from each other's half-done state.
 */
export class HeldTurns {
  private held: readonly HeldTurn[] = [];
  /** Being stored now: they count as held for whoever looks, though not on the list yet. */
  private readonly arriving = new Set<HeldTurn>();
  /** Who closed it, and until when: a restart that never comes gives up its hold by itself. */
  private readonly closers = new Map<object, number>();
  private ending = false;
  /** The one being begun, off the list, and when that is over. */
  private current: { turn: HeldTurn; over: Promise<void>; end: () => void } | null = null;
  /** The delivery a piece of work belongs to: it alone goes past the hold on its own session. */
  private readonly delivery = new AsyncLocalStorage<object>();
  /** The first in line was said to be stuck already. */
  private saidStuck: string | null = null;
  /** How often each session was stopped (`drop`), whether the gate was closed or not: what was asked for before the last one does not begin. */
  private readonly stops = new Map<string, number>();
  private saving: Promise<unknown> = Promise.resolve();
  private readonly waiters = new Set<(open: boolean) => void>();
  private readonly runner: Runner;

  constructor(private readonly deps: HeldTurnsDeps) {
    this.runner = new Runner({ name: 'held-turns', failure: 'could not begin what a restart held', pass: () => this.pass(), registry: deps.registry, timers: { ...realTimers, ...deps.timers, now: () => deps.now() } });
  }

  /** Whether no turn may start now. */
  get closed(): boolean {
    if (this.ending) return true;
    for (const until of this.closers.values()) if (until > this.deps.now()) return true;
    return false;
  }

  /** Whether something of this session is held: it reads as at work, and what comes for it meanwhile goes behind that. */
  has(sessionId: string): boolean {
    return this.all().some((h) => h.sessionId === sessionId);
  }

  /** Whether this session's held turn is being begun now. */
  begins(sessionId: string): boolean {
    return this.current?.turn.sessionId === sessionId;
  }

  /** Whether a turn asked for in this session now is to be held: the gate is closed, or something held there comes first. Not for that turn itself. */
  holds(sessionId: string): boolean {
    if (this.closed) return true;
    return !this.delivers(sessionId) && (this.has(sessionId) || this.begins(sessionId));
  }

  /** Resolves when no held turn of this session is being begun, at once for the work that begins it: what comes meanwhile waits until its agent has it. */
  async begun(sessionId: string): Promise<void> {
    while (this.begins(sessionId) && !this.delivers(sessionId)) await this.current!.over;
  }

  /** Where a session's stops stand now. Taken when something is asked for, and given back as it begins (`refuseStopped`). */
  stopsOf(sessionId: string): number {
    return this.stops.get(sessionId) ?? 0;
  }

  /** Refuses what was asked for at `since` when the session was stopped after that, however long it waited in between. */
  refuseStopped(sessionId: string, since: number): void {
    if (this.stopsOf(sessionId) !== since) throw new Refused(STOPPED_MEANWHILE);
  }

  /** Every session with something held or being begun, opened this server run or not. */
  sessions(): string[] {
    return [...this.all().map((h) => h.sessionId), ...(this.current ? [this.current.turn.sessionId] : [])];
  }

  /** Whether a session's held turn has the folder it works in, for `forId` that would work there too: the first held goes first. */
  reserves(sessionId: string, forId?: string): boolean {
    return this.current && this.current.turn.sessionId === forId ? false : this.sessions().includes(sessionId);
  }

  /** Whether a turn is held here that is not a compaction: it comes first, as one that runs would. */
  hasTurn(sessionId: string): boolean {
    return this.all().some((h) => h.sessionId === sessionId && h.kind !== 'compact');
  }

  /** The sessions whose own start is held. */
  starting(): Set<string> {
    return new Set(this.all().flatMap((h) => (h.kind === 'start' ? [h.sessionId] : [])));
  }

  /** Closes the gate. Returns the release, after which what was held begins. `ms`: how long at most. */
  close(ms = Infinity): () => void {
    const token = {};
    this.closers.set(token, this.deps.now() + ms);
    return () => {
      if (this.closers.delete(token)) this.opened();
    };
  }

  /** This server is stopping: whatever comes from here on is the next one's to begin. */
  end(): void {
    this.ending = true;
    this.tell(false);
  }

  /** Resolves true once the gate is open, or false when this server is stopping. For a step that is its own store (a workflow's command). */
  whenOpen(): Promise<boolean> {
    if (this.ending) return Promise.resolve(false);
    if (!this.closed) return Promise.resolve(true);
    return new Promise((resolve) => {
      this.waiters.add(resolve);
      this.arm();
    });
  }

  /**
   * Keeps one, behind what is already held. Resolves once it is stored; one that cannot be is not held, and is refused
   * with why. `session`: its own record, stored in the same write. `accepted`: called once that is stored, before
   * anything held can begin. What the record adds (a message in the queue) is shown to the session only there: until
   * then a turn that begins would take it along, though it may still be refused. `since`: when it was asked for (`stopsOf`).
   */
  async hold(turn: HeldTurn, session?: SessionWrite, accepted?: () => void, since = this.stopsOf(turn.sessionId)): Promise<void> {
    this.arriving.add(turn);
    try {
      while (!(await this.step(() => this.add(turn, since, session, accepted)))) await this.begun(turn.sessionId);
    } finally {
      this.arriving.delete(turn);
    }
    this.arm();
    // Opened between its caller's look and here: it begins at once.
    if (!this.closed) void this.runner.run();
  }

  /** Inside a step. False when it has to wait: that session's queue is being sent, and listed now it could be sent again after a stop. */
  private async add(turn: HeldTurn, since: number, session?: SessionWrite, accepted?: () => void): Promise<boolean> {
    // One listed before a Stop is taken off by it; one that comes to be listed only after it is not.
    this.refuseStopped(turn.sessionId, since);
    if (turn.kind === 'queue' && this.begins(turn.sessionId) && !this.delivers(turn.sessionId)) return false;
    const now = this.current?.turn;
    if (now?.kind === 'answer' && sameEntry(now, turn)) {
      merged(now, turn);
      return true;
    }
    const same = this.held.find((h) => sameEntry(h, turn));
    const next = same ? merged(same, turn) : turn;
    if (next !== same || session) await this.store(same ? this.held.map((h) => (h === same ? next : h)) : [...this.held, turn], session);
    accepted?.();
    return true;
  }

  /**
   * Forgets what is held of a session (the user stopped it). One that is being begun already is waited for, so the
   * caller can stop the turn it became. What was asked for before this and still waits does not begin after it either.
   * True when something was held or being begun.
   */
  async drop(sessionId: string): Promise<boolean> {
    const began = this.begins(sessionId) && !this.delivers(sessionId);
    this.stops.set(sessionId, this.stopsOf(sessionId) + 1);
    const removed = await this.step(async () => {
      const rest = this.held.filter((h) => h.sessionId !== sessionId);
      if (rest.length === this.held.length) return false;
      await this.store(rest);
      return true;
    });
    const begins = this.begins(sessionId) && !this.delivers(sessionId);
    await this.begun(sessionId);
    return removed || began || begins;
  }

  /**
   * Reads what the last server held. While there is any the gate stays closed, so nothing new goes ahead of it, until the
   * release it returns is called: when agents can reach this server.
   */
  async load(): Promise<() => void> {
    await this.step(async () => {
      this.held = [...heldTurnsFrom(await this.deps.read()), ...this.held];
    });
    return this.held.length > 0 ? this.close() : () => undefined;
  }

  /** Resolves when what is held is stored. */
  async stored(): Promise<void> {
    await this.saving.catch(() => undefined);
  }

  /** Resolves when nothing is being begun. */
  settled(): Promise<void> {
    return this.runner.settled();
  }

  private all(): HeldTurn[] {
    return [...this.held, ...this.arriving];
  }

  /** Whether the work asking is the delivery under way of this session's held turn. */
  private delivers(sessionId: string): boolean {
    return this.begins(sessionId) && this.delivery.getStore() === this.current;
  }

  private opened(): void {
    if (this.closed) return;
    this.tell(true);
    if (this.held.length > 0) void this.runner.run();
  }

  private tell(open: boolean): void {
    for (const waiter of [...this.waiters]) waiter(open);
    this.waiters.clear();
  }

  private step<T>(work: () => Promise<T>): Promise<T> {
    const run = this.saving.then(work, work);
    this.saving = run;
    return run;
  }

  /** Stored first, and the list only then: a write that fails changes nothing. Only inside a step. */
  private async store(turns: readonly HeldTurn[], session?: SessionWrite): Promise<void> {
    await this.deps.write(turns.length ? JSON.stringify(turns.map((h) => (h.kind === 'start' ? { ...h, launch: launchToStore(h.launch) } : h))) : null, session);
    this.held = turns;
  }

  /** One timer, for the hold that gives up first; none while nothing waits on it. A retry's: a test never waits it out. */
  private arm(): void {
    if (this.ending || (this.held.length === 0 && this.waiters.size === 0)) return;
    const until = Math.max(0, ...this.closers.values());
    if (Number.isFinite(until) && until > this.deps.now()) this.runner.later(until - this.deps.now(), undefined, { retry: true });
  }

  /** Takes the first off the stored list, to be begun: never while it is still on it, or the next server would begin it again. */
  private claim(): Promise<HeldTurn | null> {
    return this.step(async () => {
      const [next, ...rest] = this.held;
      if (!next || this.closed) return null;
      await this.store(rest);
      let end = () => undefined as void;
      const over = new Promise<void>((resolve) => (end = resolve));
      this.current = { turn: next, over, end };
      return next;
    });
  }

  private async pass(): Promise<void> {
    if (!this.closed) this.tell(true);
    while (!this.closed && this.held.length > 0) {
      const admitted = this.deps.admit();
      try {
        const turn = await this.claim().catch((error: unknown) => {
          const reason = error instanceof Error ? error.message : String(error);
          this.stuck(this.held[0], reason);
          return null;
        });
        if (!turn) break;
        this.saidStuck = null;
        await this.delivery.run(this.current!, () => this.deps.deliver(turn)).catch((error: unknown) => console.error('[kestrel] could not begin what a restart held in', turn.sessionId, error instanceof Error ? error.message : error));
      } finally {
        const over = this.current;
        this.current = null;
        over?.end();
        admitted();
      }
    }
    this.arm();
  }

  private stuck(first: HeldTurn | undefined, reason: string): void {
    if (!first) return;
    console.error('[kestrel] could not take what a restart held off its list; trying again', first.sessionId, reason);
    const key = `${first.kind} ${first.sessionId}`;
    if (this.saidStuck !== key) this.deps.stuck(first, reason);
    this.saidStuck = key;
    this.runner.later(HELD_RETRY_MS, undefined, { retry: true });
  }
}
