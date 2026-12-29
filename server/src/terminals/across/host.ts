// The computer that holds a session, answering a terminal opened on it from another desktop of the account (protocol.ts).
// Each channel (one window of one desk, for one session) is the same terminal socket the window here has
// (terminal-socket.ts) over the same shells (terminals.ts), started in the session's worktree; its answers go back through
// an outbox (outbox.ts). Requests are played in their numbered order and a repeat is ignored, so the desk may send again
// what timed out. Shells opened from another desk last as long as its channel: they close when the window releases it,
// when that device leaves the account or its link goes, and when nothing has been heard from it for IDLE_MS. Shells
// opened here stay as they are; a desk attached to one only lets go of it.
import { terminalSocket, type ActionRunner, type TerminalMessage } from '../terminal-socket.ts';
import type { Terminals } from '../terminals.ts';
import { Refused } from '@kestrel/agent-contract/core';
import { Outbox, type OutboxOptions } from './outbox.ts';
import { IDLE_MS, MAX_OUT_OF_ORDER, type TerminalAcrossFrame, type TerminalAcrossRequest } from './protocol.ts';

export interface TerminalHostDeps {
  terminals: Terminals;
  /** Where a session's shells start here (its worktree), as for this computer's own window. */
  folderOf(key: string): Promise<string | null | undefined>;
  noteOf?(key: string): Promise<string | null | undefined>;
  actions?: ActionRunner;
  /** Whether the session is held on this computer (not a copy of another computer's). */
  heldHere(sessionId: string): Promise<boolean>;
  /** One frame to the device, on Connect's push path. */
  push(device: string, frame: TerminalAcrossFrame): void;
  /** This computer's name, for what a person reads. */
  here(): string;
  idleMs?: number;
  outbox?: OutboxOptions;
}

interface Channel {
  device: string;
  sessionId: string;
  channel: string;
  socket: ReturnType<typeof terminalSocket>;
  out: Outbox;
  /** The next request number to play. */
  next: number;
  /** Requests that arrived before an earlier one. */
  early: Map<number, TerminalAcrossRequest>;
  /** Shells this channel opened, closed with it. */
  opened: Set<string>;
  idle: NodeJS.Timeout | null;
}

/** Answers that open a shell for the channel: it is the channel's own and closes with it. */
const OPENED = new Set(['term-created', 'term-run-started', 'term-action-started']);

export class TerminalHost {
  private readonly channels = new Map<string, Channel>();
  private readonly idleMs: number;

  constructor(private readonly deps: TerminalHostDeps) {
    this.idleMs = deps.idleMs ?? IDLE_MS;
  }

  /** Channels open now; for tests. */
  open(): number {
    return this.channels.size;
  }

  /**
   * One request from a desktop of the account (the held-operation funnel has already checked who asks: a computer of
   * the keyring, never a phone). Refused for a session that is not held here.
   */
  async take(device: string, request: TerminalAcrossRequest): Promise<{ taken: number }> {
    const key = `${device}|${request.channel}|${request.sessionId}`;
    let channel = this.channels.get(key);
    if (!channel) {
      if (request.release) return { taken: request.seq };
      // A channel starts with its first request (the desk sends nothing more until that is answered); a later one with
      // no channel is a straggler of one already closed, and is never played into a new one.
      if (request.seq !== 1) throw new Refused(`The terminal on ${this.deps.here()} was closed (it was left, or not heard from). Open it again.`);
      if (!(await this.deps.heldHere(request.sessionId))) throw new Refused(`That session is not on ${this.deps.here()}, so its terminal is not here.`);
      channel = this.channels.get(key) ?? this.start(key, device, request);
    }
    this.heard(key, channel);
    if (request.seq < channel.next) return { taken: request.seq }; // a repeat of one already played
    if (request.seq > channel.next) {
      if (channel.early.size >= MAX_OUT_OF_ORDER) {
        this.release(key);
        throw new Refused(`Too many terminal messages arrived out of order on ${this.deps.here()}; the terminal there was closed. Open it again.`);
      }
      channel.early.set(request.seq, request);
      return { taken: request.seq };
    }
    this.play(key, channel, request);
    for (let early = channel.early.get(channel.next); early && this.channels.get(key) === channel; early = channel.early.get(channel.next)) {
      channel.early.delete(early.seq);
      this.play(key, channel, early);
    }
    return { taken: request.seq };
  }

  /** The device left the account, or its link went: every channel of it closes. */
  dropDevice(device: string): void {
    for (const [key, channel] of [...this.channels]) if (channel.device === device) this.release(key);
  }

  close(): void {
    for (const key of [...this.channels.keys()]) this.release(key);
  }

  private start(key: string, device: string, request: TerminalAcrossRequest): Channel {
    const out = new Outbox(
      (frame) => this.deps.push(device, { type: 'terminal', sessionId: request.sessionId, channel: request.channel, ...frame }),
      `Some output was skipped: it came faster than the link from ${this.deps.here()} carries it.`,
      this.deps.outbox,
    );
    const opened = new Set<string>();
    const sink = (payload: Record<string, unknown>) => {
      if (OPENED.has(String(payload.type)) && typeof payload.terminalId === 'string') opened.add(payload.terminalId);
      out.add(payload);
    };
    const socket = terminalSocket(sink, this.deps.terminals, this.deps.folderOf, this.deps.actions, this.deps.noteOf);
    const channel: Channel = { device, sessionId: request.sessionId, channel: request.channel, socket, out, next: 1, early: new Map(), opened, idle: null };
    this.channels.set(key, channel);
    return channel;
  }

  private play(key: string, channel: Channel, request: TerminalAcrossRequest): void {
    channel.next = request.seq + 1;
    if (request.ack !== undefined) channel.out.ack(request.ack);
    for (const message of request.messages ?? []) {
      // Checked by the funnel to be about this session; the socket checks each message as it does the window's.
      const played = channel.socket.message({ ...message, sessionId: channel.sessionId } as TerminalMessage);
      if (played instanceof Promise) played.catch((error) => console.error('[kestrel] terminal from another computer failed', error instanceof Error ? error.message : 'unknown'));
    }
    if (request.release) this.release(key);
  }

  private heard(key: string, channel: Channel): void {
    if (channel.idle) clearTimeout(channel.idle);
    channel.idle = setTimeout(() => this.release(key), this.idleMs);
    channel.idle.unref?.();
  }

  /** The channel goes: its attachments let go, the shells it opened close, its output waiting is dropped. */
  private release(key: string): void {
    const channel = this.channels.get(key);
    if (!channel) return;
    this.channels.delete(key);
    if (channel.idle) clearTimeout(channel.idle);
    channel.socket.close();
    channel.out.close();
    for (const terminalId of channel.opened) this.deps.terminals.close(channel.sessionId, terminalId);
    channel.early.clear();
  }
}
