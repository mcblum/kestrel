// A session's terminal opened from another desk, end to end: the desk's window socket and relay, a real funnel on each
// computer, a link that delivers asynchronously (and can lose an answer), and the holder's host over its own terminal
// socket and shells (a stand-in pty). Each object lives as long as it does in production: one relay and one host per
// server, one relay socket per window, a channel per window and session.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HeldFunnel, type HeldAnswer } from '@kestrel/held';
import { registerSessionHolders } from '../../sessions/held-ops.ts';
import { registerTerminalOps } from '../held-ops.ts';
import { fakePty } from '../terminal-test-support.ts';
import { Terminals } from '../terminals.ts';
import { TerminalHost } from './host.ts';
import { TerminalRelay } from './relay.ts';
import type { Workspace } from '../../workspace.ts';

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
type Said = Record<string, unknown>;

function account(options: { idleMs?: number; keepaliveMs?: number; heldThere?: boolean } = {}) {
  const pty = fakePty();
  const terminals = new Terminals(pty.spawn, { SHELL: '/bin/zsh' }, { titleCheckMs: 0, titlePollMs: 0, platform: 'mac' });
  const worktree = mkdtempSync(join(tmpdir(), 'worktree-'));
  // What this computer runs (its state), and what the account shows (its view: another computer's sessions say runsOn).
  const states = (sessions: { id: string; runsOn?: string }[]) => {
    const here = sessions.filter((s) => !s.runsOn);
    return {
      state: async () => ({ sessions: here, archived: { sessions: [] } }),
      view: async () => ({ sessions, archived: { sessions: [] } }),
      elsewhere: async () => ({ children: [], parents: [] }),
    } as unknown as Pick<Workspace, 'state' | 'view' | 'elsewhere'>;
  };
  const net = { connected: true, loseAnswers: 0, asked: [] as Record<string, unknown>[] };

  // The holding computer ("Mac mini"): its funnel, its host over its shells.
  const holderHeld = new HeldFunnel({ port: () => null });
  registerSessionHolders(holderHeld, states(options.heldThere === false ? [] : [{ id: 's1' }]));
  let relay: TerminalRelay;
  const host = new TerminalHost({
    terminals,
    folderOf: async () => worktree,
    heldHere: async (id) => id === 's1' && options.heldThere !== false,
    push: (device, frame) => void tick().then(() => device === 'laptop' && relay.receive('mini', structuredClone(frame))),
    here: () => 'Mac mini',
    idleMs: options.idleMs ?? 60_000,
    outbox: { frameChars: 1_000, windowChars: 4_000, queueChars: 8_000, flushMs: 1 },
  });
  registerTerminalOps(holderHeld, () => ({ host, relay: null as never }));

  // The desk ("Laptop"): its funnel asks the holder over the link.
  const port = {
    async ask(machine: string, op: string, args: Record<string, unknown>): Promise<HeldAnswer> {
      await tick();
      net.asked.push(args);
      const answer = await holderHeld.receive(op as 'session.terminal', structuredClone(args) as never, 'laptop').then(
        (result): HeldAnswer => ({ ok: true, result }),
        (error: Error): HeldAnswer => ({ ok: false, reached: true, reason: error.message }),
      );
      await tick();
      if (answer.ok && net.loseAnswers > 0) {
        net.loseAnswers--;
        return { ok: false, reached: true, late: true, reason: 'timed out' };
      }
      return answer;
    },
  };
  const deskHeld = new HeldFunnel({ port: () => (net.connected ? port : null) });
  registerSessionHolders(deskHeld, states([{ id: 's1', runsOn: 'mini' }, { id: 'l1' }]));
  // Every computer registers the same operations (SessionRuntime's constructor); the desk's own host is not reached here.
  registerTerminalOps(deskHeld, () => null);
  relay = new TerminalRelay({
    holderOf: async (id) => (id === 's1' ? { id: 'mini', name: 'Mac mini' } : null),
    perform: (request) => deskHeld.perform('session.terminal', request),
    here: () => 'Laptop',
    timing: { gatherMs: 1, ackIdleMs: 5, keepaliveMs: options.keepaliveMs ?? 60_000 },
  });

  const window = { said: [] as Said[], backlog: 0 };
  const local = { message: vi.fn(), close: vi.fn() };
  const socket = relay.socket({ say: (p) => void window.said.push(p), buffered: () => window.backlog }, local);
  const of = (type: string) => window.said.filter((m) => m.type === type);
  const output = () => of('term-data').map((m) => m.data).join('');
  /** Opens a shell there and attaches to it, as the Terminal pane does. */
  const openShell = async () => {
    socket.message({ type: 'term-new', sessionId: 's1', cols: 80, rows: 24 });
    await vi.waitFor(() => expect(of('term-created')).toHaveLength(1));
    const terminalId = String(of('term-created')[0]!.terminalId);
    socket.message({ type: 'term-open', sessionId: 's1', terminalId, cols: 80, rows: 24, attach: 1 });
    await vi.waitFor(() => expect(pty.spawned[pty.spawned.length - 1]!.sizes.length).toBeGreaterThan(0));
    return terminalId;
  };
  return { pty, terminals, worktree, net, host, relay, window, local, socket, of, output, openShell };
}

describe('a session’s terminal on the computer that holds it, from another desk', () => {
  let close: (() => void) | null = null;
  afterEach(() => {
    close?.();
    close = null;
  });
  const make = (options?: Parameters<typeof account>[0]) => {
    const a = account(options);
    close = () => {
      a.socket.close();
      a.host.close();
      a.terminals.closeAll();
    };
    return a;
  };

  it('opens the shell there, in the session’s worktree, and carries typing there and output back', async () => {
    const a = make();
    const terminalId = await a.openShell();
    expect(a.pty.spawned[0]!.options.cwd).toBe(a.worktree);
    a.socket.message({ type: 'term-input', sessionId: 's1', terminalId, data: 'ls\r' });
    await vi.waitFor(() => expect(a.pty.spawned[0]!.written).toEqual(['ls\r']));
    a.pty.spawned[0]!.emit('file.txt\r\n');
    await vi.waitFor(() => expect(a.output()).toBe('file.txt\r\n'));
    expect(a.of('term-data')[0]).toMatchObject({ sessionId: 's1', terminalId, attach: 1 });
  });

  it('keeps fast typing in order and gathers it into few requests', async () => {
    const a = make();
    const terminalId = await a.openShell();
    const before = a.net.asked.length;
    const typed = 'echo the quick brown fox jumps over the lazy dog\r';
    for (const key of typed) a.socket.message({ type: 'term-input', sessionId: 's1', terminalId, data: key });
    await vi.waitFor(() => expect(a.pty.spawned[0]!.written.join('')).toBe(typed));
    expect(a.net.asked.length - before).toBeLessThan(typed.length / 2);
  });

  it('holds a burst to the window while the desk is behind, skips what overflows, and says so when it catches up', async () => {
    const a = make();
    await a.openShell();
    a.window.backlog = 10_000_000; // the window's socket is backed up: no acknowledgements
    for (let i = 0; i < 400; i++) a.pty.spawned[0]!.emit('y\n'.repeat(50));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(a.output().length).toBeLessThanOrEqual(4_000);
    a.window.backlog = 0;
    await vi.waitFor(() => expect(a.output()).toContain('[Kestrel] Some output was skipped: it came faster than the link from Mac mini carries it.'));
    await vi.waitFor(() => expect(a.output().length).toBeGreaterThan(8_000));
    expect(a.output().length).toBeLessThan(40_000 + 400);
  });

  it('sends again under the same number what went unanswered, and the holder plays it once', async () => {
    const a = make();
    const terminalId = await a.openShell();
    a.net.loseAnswers = 1;
    a.socket.message({ type: 'term-input', sessionId: 's1', terminalId, data: 'make\r' });
    await vi.waitFor(() => expect(a.net.loseAnswers).toBe(0));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(a.pty.spawned[0]!.written).toEqual(['make\r']);
    const sent = a.net.asked.filter((r) => Array.isArray(r.messages) && (r.messages as Said[]).some((m) => m.data === 'make\r'));
    expect(sent.length).toBe(2);
    expect(sent[0]!.seq).toBe(sent[1]!.seq);
  });

  it('closes the shells the window opened there when it closes, and leaves the holder’s own shells running', async () => {
    const a = make();
    const own = a.terminals.open('s1', a.worktree, {});
    await a.openShell();
    a.socket.message({ type: 'term-open', sessionId: 's1', terminalId: own.id, attach: 2 });
    await vi.waitFor(() => expect(a.pty.spawned[0]!.sizes.length).toBeGreaterThan(0));
    a.socket.close();
    await vi.waitFor(() => expect(a.pty.spawned[1]!.killed).toBe(true));
    expect(a.pty.spawned[0]!.killed).toBe(false);
    expect(a.host.open()).toBe(0);
    expect(a.relay.open()).toBe(0);
  });

  it('closes them when nothing is heard from the desk for a while (its link went)', async () => {
    const a = make({ idleMs: 150 });
    await a.openShell();
    await vi.waitFor(() => expect(a.pty.spawned[0]!.killed).toBe(true), { timeout: 2_000 });
    expect(a.host.open()).toBe(0);
  });

  it('keeps them open while the desk says it is still there', async () => {
    const a = make({ idleMs: 150, keepaliveMs: 30 });
    await a.openShell();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(a.pty.spawned[0]!.killed).toBe(false);
  });

  it('closes them when the desk’s device leaves or its link drops', async () => {
    const a = make();
    await a.openShell();
    a.host.dropDevice('laptop');
    expect(a.pty.spawned[0]!.killed).toBe(true);
    expect(a.host.open()).toBe(0);
  });

  it('tells the window why when the holder refuses, and opens nothing', async () => {
    const a = make({ heldThere: false });
    a.socket.message({ type: 'term-new', sessionId: 's1', cols: 80, rows: 24 });
    await vi.waitFor(() => expect(a.of('term-error')).toHaveLength(1));
    expect(String(a.of('term-error')[0]!.message)).toMatch(/no such session/);
    expect(a.pty.spawned).toEqual([]);
  });

  it('tells the window when this computer is not connected to the account', async () => {
    const a = make();
    a.net.connected = false;
    a.socket.message({ type: 'term-run', sessionId: 's1', lang: 'sh', text: 'ls', cols: 80, rows: 24 });
    await vi.waitFor(() => expect(a.of('term-run-error')).toHaveLength(1));
    expect(String(a.of('term-run-error')[0]!.message)).toMatch(/not connected to the account/);
  });

  it('gives this computer’s own sessions, and project and group pages, to its own shells', async () => {
    const a = make();
    await a.socket.message({ type: 'term-list', sessionId: 'l1' });
    a.socket.message({ type: 'term-list', sessionId: 'project:p1' });
    expect(a.local.message.mock.calls.map(([m]) => m.sessionId)).toEqual(['l1', 'project:p1']);
    expect(a.net.asked).toEqual([]);
  });

  it('applies no frame from a computer other than the one the channel was opened to', async () => {
    const a = make();
    await a.openShell();
    const said = a.window.said.length;
    const channel = String(a.net.asked[0]!.channel);
    a.relay.receive('someone-else', { type: 'terminal', sessionId: 's1', channel, seq: 99, messages: [{ type: 'term-data', data: 'x' }], chars: 1 });
    expect(a.window.said.length).toBe(said);
  });

  it('runs a code block in the Run terminal there', async () => {
    const a = make();
    a.socket.message({ type: 'term-run', sessionId: 's1', lang: 'sh', text: 'echo hi', cols: 80, rows: 24 });
    await vi.waitFor(() => expect(a.window.said.filter((m) => String(m.type).startsWith('term-run'))).toEqual([expect.objectContaining({ type: 'term-run-started' })]));
    expect(a.pty.spawned[0]!.options.cwd).toBe(a.worktree);
    expect(a.pty.spawned[0]!.written.join('')).toMatch(/sh '/);
  });
});
