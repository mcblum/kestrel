import { afterEach, expect, test, vi } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import type { AccountHead } from '@kestrel/agent-contract/shared/machines';
import { Workspace } from '../workspace.ts';
import type { ElsewherePort } from './port.ts';
import { watchDelegates } from './turn-watch.ts';
import { fakeFunnel } from '../held/test-funnel.ts';

afterEach(() => vi.useRealTimers());

async function fixture(timeoutMinutes = 2) {
  vi.useFakeTimers();
  const ws = new Workspace(memoryPersistence());
  const machine = { id: 'worker', name: 'Worker 1' };
  const head: AccountHead = { id: 'child', runsOn: machine.id, title: 'Check build', agent: 'codex', state: 'running', note: '', project: null, repos: [], filing: 'unscoped', branch: null, request: null, createdAt: 1, updatedAt: 2, lastActivityAt: 1, messages: 1, chunks: 1 };
  const publish = (revision: number) => ws.account.apply({ heads: [{ machine, head: { ...head, updatedAt: revision, lastActivityAt: revision } }], gone: [], members: [machine.id], whole: true, mark: null });
  await publish(2);
  await ws.updateElsewhere(record => ({ ...record, children: [{ childId: head.id, parentId: 'parent', timeoutMinutes, machine, title: head.title, startedAt: 1, project: '' }] }));
  const ask = vi.fn<ElsewherePort['ask']>().mockResolvedValue({ ok: false, reached: false, reason: 'offline' });
  const notify = vi.fn(async () => {});
  let online = true;
  const watch = watchDelegates(ws, fakeFunnel(ask, machine.id), notify, () => online);
  return { ws, machine, head, ask, notify, watch, link(value: boolean) { online = value; watch.reset(); } };
}

test('a lost worker leaves the running list until it confirms the turn is active', async () => {
  const { ws, machine, head, ask, notify, watch } = await fixture();
  try {
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect((await ws.view()).sessions.find(s => s.id === head.id)?.state).toBe('interrupted');
    expect(notify).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledWith('parent', expect.stringContaining('timed out'), 'warning');
    ask.mockResolvedValue({ ok: true, result: { active: false } });
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(notify).toHaveBeenCalledOnce();
    ask.mockResolvedValue({ ok: true, result: { active: true } });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(ask).toHaveBeenLastCalledWith(machine.id, 'session.checkTurn', { sessionId: head.id });
    expect((await ws.view()).sessions.find(s => s.id === head.id)?.state).toBe('running');
    expect(notify).toHaveBeenNthCalledWith(2, 'parent', '“Check build” is still running on Worker 1. The earlier timeout was caused by a lost connection.', 'info');
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(ask).toHaveBeenLastCalledWith(machine.id, 'session.checkTurn', { sessionId: head.id });
    expect(notify).toHaveBeenCalledTimes(2);
  } finally {
    watch.close();
  }
});

test.each(['disconnected', 'asleep'])('time spent %s does not count against the worker', async (gap) => {
  const { ws, head, ask, notify, watch, link } = await fixture(10);
  try {
    await vi.advanceTimersByTimeAsync(60_000);
    if (gap === 'disconnected') link(false);
    vi.setSystemTime(Date.now() + 60 * 60_000);
    if (gap === 'disconnected') link(true);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(ask).toHaveBeenCalledOnce();
    expect(notify).not.toHaveBeenCalled();
    expect((await ws.view()).sessions.find(s => s.id === head.id)?.state).toBe('running');
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(notify).toHaveBeenCalledOnce();
  } finally {
    watch.close();
  }
});
