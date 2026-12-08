import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionRuntime } from '../runtime.ts';
import { Workspace } from '../workspace.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { FakeAgents } from '../test-agent.ts';
import { afterEach, expect, test, vi } from 'vitest';
import { newRecord } from './record.ts';
import { agentListener, clearTurnWatch, stopWithGrace, watchTurn } from './turn-watch.ts';

const TURN_SILENCE_MS = 30 * 60_000;

afterEach(() => vi.useRealTimers());

function setup() {
  vi.useFakeTimers();
  const rec = newRecord(null, null);
  const host = { endRunning: vi.fn(), notice: vi.fn(), onEvent: vi.fn() };
  const terminate = vi.fn();
  rec.handle = { agentSessionId: () => 'thread', busy: () => true, send: vi.fn(), answer: vi.fn(), stop: () => new Promise<void>(() => {}), terminate };
  return { rec, host, terminate };
}

test('silence is measured since the last event, and a retired agent cannot revive its turn', () => {
  const { rec, host, terminate } = setup();
  const emit = agentListener(host, 's', rec);
  watchTurn(host, 's', rec);
  vi.advanceTimersByTime(TURN_SILENCE_MS - 1);
  rec.turnWatch!.refresh();
  vi.advanceTimersByTime(TURN_SILENCE_MS - 1);
  expect(terminate).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(terminate).toHaveBeenCalledOnce();
  emit({ type: 'done', reason: 'complete' });
  expect(host.onEvent).toHaveBeenCalledOnce();
  expect(host.onEvent.mock.calls[0]?.[2]).toMatchObject({ type: 'done', reason: 'stopped' });
  expect(rec.handle).toBeNull();
});

test('clearing the deadline leaves an approval or finished turn alone', () => {
  const { rec, host, terminate } = setup();
  watchTurn(host, 's', rec);
  clearTurnWatch(rec);
  vi.advanceTimersByTime(TURN_SILENCE_MS * 2);
  expect(terminate).not.toHaveBeenCalled();
});

test('a stop that gets no acknowledgment ends the process and releases its caller', async () => {
  const { rec, host, terminate } = setup();
  const stopped = stopWithGrace(host, 's', rec);
  await vi.advanceTimersByTimeAsync(10_000);
  await stopped;
  expect(terminate).toHaveBeenCalledOnce();
});

test.each([
  { localMinutes: 2, dispatchedMinutes: undefined, expectedMinutes: 2 },
  { localMinutes: 90, dispatchedMinutes: 3, expectedMinutes: 3 },
])('times out after $expectedMinutes minutes and resumes its conversation', async ({ localMinutes, dispatchedMinutes, expectedMinutes }) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const data = mkdtempSync(join(tmpdir(), 'kestrel-silent-'));
  const ws = new Workspace(memoryPersistence());
  await ws.setSessionTimeoutMinutes(localMinutes);
  const agent = new FakeAgents();
  agent.hold = true;
  const runtime = new SessionRuntime(ws, { claude: agent.adapter() }, data);
  try {
    const s = await runtime.start({ agent: 'claude', projectId: null, prompt: 'Begin', dispatchedTimeoutMinutes: dispatchedMinutes });
    await runtime.idle(s.id);
    await vi.advanceTimersByTimeAsync(expectedMinutes * 60_000 - 1);
    agent.turns[0]!.emit({ type: 'phase', phase: 'working' });
    await vi.advanceTimersByTimeAsync(1);
    expect(await runtime.checkWorkerTurn(s)).toEqual({ active: true });
    expect(runtime.isRunning(s.id)).toBe(true);
    await vi.advanceTimersByTimeAsync(expectedMinutes * 60_000 - 1);
    await runtime.idle(s.id);
    expect((await ws.state()).sessions.find(row => row.id === s.id)).toMatchObject({ state: 'done', stopped: true, note: expect.stringContaining(`${expectedMinutes} minutes`) });
    expect(runtime.isRunning(s.id)).toBe(false);
    agent.hold = false;
    await runtime.reply(s.id, 'Continue');
    await agent.settled();
    await runtime.idle(s.id);
    expect(agent.resumes).toHaveLength(1);
    expect((await ws.state()).sessions.find(row => row.id === s.id)?.stopped).toBeFalsy();
  } finally {
    await runtime.shutdown();
    rmSync(data, { recursive: true, force: true });
  }
});
