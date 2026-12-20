// This desk's side of a terminal of a session held on another computer (protocol.ts). The window's terminal socket here
// hands every message for such a session to the relay instead of this computer's shells; the relay gathers them into
// numbered requests to the holding computer (at most MAX_IN_FLIGHT at a time, the first alone), sends again under the
// same number what went unanswered (a timeout is unknown, never a refusal: the host ignores a repeat), plays the frames
// that come back into the window in their order, acknowledges output once the window has taken it (and only while the
// window's socket is not backed up, so a slow window slows the shell's sender, not this computer's memory), says it is
// still there every KEEPALIVE_MS, and releases the channel when the window's socket closes. A refusal, or a link that
// stays silent through every resend, ends the channel and the window is told why in plain words.
import { normalizeScopeKey, parseScope } from '@kestrel/agent-contract/shared/scope';
import { randomUUID } from 'node:crypto';
import { Refused } from '@kestrel/agent-contract/refused';
import { NotAnswered } from '@kestrel/held';
import type { TerminalMessage } from '../terminal-socket.ts';
import { ACK_CHARS, ACK_IDLE_MS, KEEPALIVE_MS, MAX_IN_FLIGHT, MAX_MESSAGES, RESENDS, SEND_GATHER_MS, asTerminalFrame, type TerminalAcrossFrame, type TerminalAcrossRequest, type TerminalWindowMessage } from './protocol.ts';

/** The computer holding a session, as the account names it. */
export interface Holder {
  id: string;
  name: string;
}

export interface TerminalRelayDeps {
  /** The computer holding the session, or null when it is this computer's own (or not known: then it is treated as here). */
  holderOf(sessionId: string): Promise<Holder | null>;
  /**
   * One request carried to the holding computer by the held-operation funnel (`runtime.held.perform('session.terminal',
   * …)`). Throws `NotAnswered` when no answer came (unknown: sent again), `Refused` with the holder's reason otherwise.
   */
  perform(request: TerminalAcrossRequest): Promise<unknown>;
  /** This computer's name, for what a person reads. */
  here(): string;
  /** Past this many bytes waiting in a window's socket, acknowledgements wait (and so does the shell's output). */
  bufferLimit?: number;
  timing?: { gatherMs?: number; ackIdleMs?: number; keepaliveMs?: number };
}

/** The window's socket as the relay sees it: where messages go, and how much is still waiting in it. */
export interface WindowSocket {
  say(payload: Record<string, unknown>): void;
  buffered(): number;
}

/** What a window's socket here does with a terminal message for this computer's own shells. */
export interface LocalTerminals {
  message(m: TerminalMessage): void | Promise<void>;
  close(): void;
}

const BUFFER_LIMIT = 1_000_000;
const BACKED_UP_RETRY_MS = 50;

interface Remote {
  holder: Holder;
  channel: string;
  seq: number;
  /** Messages gathered and not yet sent. */
  pending: TerminalMessage[];
  inFlight: number;
  /** The first request was answered: more may go at once. */
  started: boolean;
  dead: boolean;
  gather: NodeJS.Timeout | null;
  ackTimer: NodeJS.Timeout | null;
  keepalive: NodeJS.Timeout | null;
  /** Output characters passed to the window, and the count last sent. */
  applied: number;
  acked: number;
  /** The next frame to apply, and frames that came before it. */
  nextFrame: number;
  early: Map<number, TerminalAcrossFrame>;
  /** Terminals the window attached through this channel, told if it ends. */
  attached: Map<string, unknown>;
  /** Asked for and not yet answered: a new shell, a run, an action. */
  waiting: Set<'term-new' | 'term-run' | 'term-action'>;
}

export class TerminalRelay {
  /** Channel id -> the window socket's remote, for frames that come back. */
  private readonly channels = new Map<string, { remote: Remote; sessionId: string; window: WindowSocket }>();
  private readonly gatherMs: number;
  private readonly ackIdleMs: number;
  private readonly keepaliveMs: number;
  private readonly bufferLimit: number;

  constructor(private readonly deps: TerminalRelayDeps) {
    this.gatherMs = deps.timing?.gatherMs ?? SEND_GATHER_MS;
    this.ackIdleMs = deps.timing?.ackIdleMs ?? ACK_IDLE_MS;
    this.keepaliveMs = deps.timing?.keepaliveMs ?? KEEPALIVE_MS;
    this.bufferLimit = deps.bufferLimit ?? BUFFER_LIMIT;
  }

  /** Channels open now; for tests. */
  open(): number {
    return this.channels.size;
  }

  /** A frame pushed by a holding computer. One not from the computer the channel was opened to is dropped. */
  receive(from: string, raw: unknown): void {
    const frame = asTerminalFrame(raw);
    const entry = frame && this.channels.get(frame.channel);
    if (!frame || !entry || entry.remote.dead || entry.remote.holder.id !== from || entry.sessionId !== frame.sessionId) return;
    const { remote } = entry;
    if (frame.seq < remote.nextFrame) return;
    remote.early.set(frame.seq, frame);
    for (let next = remote.early.get(remote.nextFrame); next; next = remote.early.get(remote.nextFrame)) {
      remote.early.delete(next.seq);
      remote.nextFrame++;
      this.apply(entry, next);
    }
  }

  /**
   * One window socket's terminal traffic: messages about a session held elsewhere go there, the rest to `local`.
   * Messages about one session keep their order while the holder is looked up.
   */
  socket(window: WindowSocket, local: LocalTerminals): LocalTerminals {
    const holders = new Map<string, Holder | null>();
    const lookups = new Map<string, Promise<void>>();
    const remotes = new Map<string, Remote>();
    let closed = false;

    const route = (sessionId: string, m: TerminalMessage): void | Promise<void> => {
      const holder = holders.get(sessionId);
      if (holder === null) return local.message(m);
      return this.toHolder(holder!, sessionId, m, window, remotes);
    };

    return {
      message: (m) => {
        const sessionId = normalizeScopeKey(m.sessionId);
        // A project's or group's page has its own shells on each computer.
        if (!sessionId || parseScope(sessionId)?.kind !== 'session') return local.message(m);
        if (holders.has(sessionId) && !lookups.has(sessionId)) return route(sessionId, m);
        const before = lookups.get(sessionId) ?? this.deps.holderOf(sessionId).catch(() => null).then((holder) => void holders.set(sessionId, holder));
        const after = before.then(() => (closed ? undefined : route(sessionId, m)));
        const settled = after.catch(() => undefined).then(() => {
          if (lookups.get(sessionId) === settled) lookups.delete(sessionId);
        });
        lookups.set(sessionId, settled);
        return after.catch((error: unknown) => console.error('[kestrel] terminal message failed', error instanceof Error ? error.message : 'unknown'));
      },
      close: () => {
        closed = true;
        local.close();
        for (const remote of remotes.values()) this.release(remote);
        remotes.clear();
      },
    };
  }

  private toHolder(holder: Holder, sessionId: string, m: TerminalMessage, window: WindowSocket, remotes: Map<string, Remote>): void {
    let remote = remotes.get(sessionId);
    if (!remote || remote.dead) remote = this.start(holder, sessionId, window, remotes);
    if (m.type === 'term-open' && typeof m.terminalId === 'string') remote.attached.set(m.terminalId, m.attach);
    if ((m.type === 'term-close' || m.type === 'term-kill') && typeof m.terminalId === 'string') remote.attached.delete(m.terminalId);
    if (m.type === 'term-new' || m.type === 'term-run' || m.type === 'term-action') remote.waiting.add(m.type);
    const last = remote.pending[remote.pending.length - 1];
    // Typing gathered while requests are in flight goes as one input.
    if (m.type === 'term-input' && last?.type === 'term-input' && last.terminalId === m.terminalId && typeof last.data === 'string' && typeof m.data === 'string' && last.data.length + m.data.length <= 100_000) {
      remote.pending[remote.pending.length - 1] = { ...last, data: last.data + m.data };
    } else remote.pending.push({ ...m, sessionId });
    remote.gather ??= setTimeout(() => {
      remote!.gather = null;
      this.pump(remote!);
    }, this.gatherMs);
  }

  private start(holder: Holder, sessionId: string, window: WindowSocket, remotes: Map<string, Remote>): Remote {
    const remote: Remote = { holder, channel: randomUUID(), seq: 0, pending: [], inFlight: 0, started: false, dead: false, gather: null, ackTimer: null, keepalive: null, applied: 0, acked: 0, nextFrame: 1, early: new Map(), attached: new Map(), waiting: new Set() };
    remotes.set(sessionId, remote);
    this.channels.set(remote.channel, { remote, sessionId, window });
    remote.keepalive = setInterval(() => {
      if (remote.started) this.send(remote, { ack: remote.applied });
    }, this.keepaliveMs);
    remote.keepalive.unref?.();
    return remote;
  }

  /** Sends what is gathered, as far as the requests in flight allow; the first request goes alone. */
  private pump(remote: Remote): void {
    while (!remote.dead && remote.pending.length && remote.inFlight < (remote.started ? MAX_IN_FLIGHT : remote.seq === 0 ? 1 : 0)) {
      const messages = remote.pending.splice(0, MAX_MESSAGES) as unknown as TerminalWindowMessage[];
      this.send(remote, { messages, ...(remote.applied > remote.acked ? { ack: remote.applied } : {}) });
    }
  }

  private send(remote: Remote, body: Pick<TerminalAcrossRequest, 'messages' | 'ack' | 'release'>): void {
    const entry = this.channels.get(remote.channel);
    if (!entry) return;
    if (body.ack !== undefined) remote.acked = Math.max(remote.acked, body.ack);
    const request: TerminalAcrossRequest = { sessionId: entry.sessionId, channel: remote.channel, seq: ++remote.seq, ...body };
    remote.inFlight++;
    void this.deliver(remote, request, 0);
  }

  private async deliver(remote: Remote, request: TerminalAcrossRequest, resent: number): Promise<void> {
    let failure: unknown = null;
    await this.deps.perform(request).catch((error: unknown) => void (failure = error ?? new Error('failed')));
    if (remote.dead && !request.release) return;
    if (!failure) {
      remote.inFlight--;
      remote.started = true;
      return this.pump(remote);
    }
    // Not answered: unknown, so sent again under the same number, which the host plays at most once.
    const unanswered = failure instanceof NotAnswered || !(failure instanceof Refused);
    if (unanswered && resent < RESENDS) return this.deliver(remote, request, resent + 1);
    if (request.release) return;
    this.end(remote, unanswered ? `${remote.holder.name} stopped answering, so its terminal was closed. Open it again when ${remote.holder.name} can be reached.` : (failure as Error).message);
  }

  private apply(entry: { remote: Remote; sessionId: string; window: WindowSocket }, frame: TerminalAcrossFrame): void {
    const { remote, window } = entry;
    for (const message of frame.messages) {
      const type = String(message.type);
      if (type === 'term-created' || type === 'term-error') remote.waiting.delete('term-new');
      if (type === 'term-run-started' || type === 'term-run-error') remote.waiting.delete('term-run');
      if (type === 'term-action-started' || type === 'term-action-error') remote.waiting.delete('term-action');
      if (type === 'term-exit' && typeof message.terminalId === 'string') remote.attached.delete(message.terminalId);
      window.say({ ...message, sessionId: entry.sessionId });
    }
    remote.applied += frame.chars;
    this.scheduleAck(entry);
  }

  /** Acknowledged at once past ACK_CHARS, else after a short pause; held while the window's socket is backed up. */
  private scheduleAck(entry: { remote: Remote; window: WindowSocket }): void {
    const { remote, window } = entry;
    if (remote.dead || remote.applied === remote.acked) return;
    const backedUp = window.buffered() > this.bufferLimit;
    if (!backedUp && remote.applied - remote.acked >= ACK_CHARS) {
      if (remote.ackTimer) clearTimeout(remote.ackTimer);
      remote.ackTimer = null;
      return this.send(remote, { ack: remote.applied });
    }
    if (remote.ackTimer) return;
    remote.ackTimer = setTimeout(() => {
      remote.ackTimer = null;
      if (remote.dead) return;
      if (window.buffered() > this.bufferLimit) return this.scheduleAck(entry);
      if (remote.applied > remote.acked) this.send(remote, { ack: remote.applied });
    }, backedUp ? BACKED_UP_RETRY_MS : this.ackIdleMs);
    remote.ackTimer.unref?.();
  }

  /** The channel ends with a reason: every terminal the window had open through it, and anything it waits for, is told. */
  private end(remote: Remote, reason: string): void {
    const entry = this.channels.get(remote.channel);
    this.stop(remote);
    if (!entry) return;
    const { window, sessionId } = entry;
    for (const [terminalId, attach] of remote.attached) window.say({ type: 'term-error', sessionId, terminalId, attach, message: reason });
    if (remote.waiting.has('term-run')) window.say({ type: 'term-run-error', sessionId, message: reason });
    if (remote.waiting.has('term-action')) window.say({ type: 'term-action-error', sessionId, message: reason });
    if (remote.waiting.has('term-new') || remote.attached.size === 0) window.say({ type: 'term-error', sessionId, message: reason });
  }

  /** The window left: the holding computer closes what this channel opened there. */
  private release(remote: Remote): void {
    if (remote.dead) return;
    const sessionId = this.channels.get(remote.channel)?.sessionId;
    this.stop(remote);
    if (sessionId && remote.seq > 0) void this.deliver(remote, { sessionId, channel: remote.channel, seq: remote.seq + 1, release: true }, RESENDS - 1);
  }

  private stop(remote: Remote): void {
    remote.dead = true;
    for (const timer of [remote.gather, remote.ackTimer]) if (timer) clearTimeout(timer);
    if (remote.keepalive) clearInterval(remote.keepalive);
    remote.gather = remote.ackTimer = remote.keepalive = null;
    remote.pending = [];
    remote.early.clear();
    this.channels.delete(remote.channel);
  }
}
