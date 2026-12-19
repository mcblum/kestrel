// The rules and words of the session controls (shared/session-controls.ts): what an orchestrating agent may do to its
// own sessions beside stopping them (Matt, 2026-11-29).
import { describe, expect, it } from 'vitest';
import type { SessionCommand } from '@kestrel/agent-contract/shared/commands';
import {
  backgroundStoppedLine,
  commandName,
  commandRefusal,
  commandRows,
  COMMANDS_LISTED_MAX,
  CONTROL_REASON_MAX,
  notItself,
  notYours,
  queuedFrom,
  reasonRefusal,
  renamedLine,
  restoredLine,
  takenBackLine,
  takenBackTold,
} from '@kestrel/agent-contract/shared/session-controls';

const command = (id: string, since: number, extra: Partial<SessionCommand> = {}): SessionCommand => ({ id, kind: 'command', description: `run ${id}`, status: 'completed', since, ...extra }) as SessionCommand;

describe('session controls', () => {
  it('lists commands newest first, bounded, with whether each runs in the background', () => {
    const rows = commandRows([command('a', 1), command('b', 3, { taskId: 't', status: 'running' } as Partial<SessionCommand>), command('c', 2, { label: '  Run   the tests ' })]);
    expect(rows).toEqual([
      { id: 'b', what: 'run b', status: 'running', background: true },
      { id: 'c', what: 'Run the tests', status: 'completed', background: false },
      { id: 'a', what: 'run a', status: 'completed', background: false },
    ]);
    expect(commandRows(Array.from({ length: COMMANDS_LISTED_MAX + 5 }, (_, i) => command(`k${i}`, i)))).toHaveLength(COMMANDS_LISTED_MAX);
    expect(commandName({ description: 'x'.repeat(100) })).toHaveLength(80);
    expect(commandName({ description: '   ' })).toBe('a command');
  });

  it('refuses an unknown action, and stop or retry without a command', () => {
    expect(commandRefusal('list', undefined)).toBeNull();
    expect(commandRefusal('stop_background', undefined)).toBeNull();
    expect(commandRefusal('stop', 'k1')).toBeNull();
    expect(commandRefusal('stop', undefined)).toMatch(/^Name the command to stop/);
    expect(commandRefusal('nuke', undefined)).toBe('Unknown action "nuke". Use one of: list, stop, retry, stop_background.');
  });

  it('holds a reason to one line', () => {
    expect(reasonRefusal('x'.repeat(CONTROL_REASON_MAX))).toBeNull();
    expect(reasonRefusal('x'.repeat(CONTROL_REASON_MAX + 1))).toMatch(/keep it to 200/);
  });

  it('takes back only what that session queued', () => {
    const items = [{ id: 'q1', text: 'a', from: { sessionId: 'p1', title: 'P', body: 'a', kind: 'work' as const } }, { id: 'q2', text: 'b' }, { id: 'q3', text: 'c', from: { sessionId: 'p2', title: 'Q', body: 'c', kind: 'note' as const } }];
    expect(queuedFrom(items, 'p1').map((m) => m.id)).toEqual(['q1']);
    expect(queuedFrom(items, 'nobody')).toEqual([]);
  });

  it('words who did it, in the session it was done to and to the agent', () => {
    expect(renamedLine('Release', 'Change B')).toBe('Renamed by the session "Release" (it was "Change B").');
    expect(restoredLine('Release')).toBe('Restored by the session "Release".');
    expect(restoredLine('Release', 'one more fix')).toBe('Restored by the session "Release": one more fix');
    expect(backgroundStoppedLine('Release', 3)).toBe('The session "Release" stopped all 3 pieces of work left running in the background.');
    expect(takenBackLine('Release', 2)).toBe('The session "Release" took back the 2 messages it had queued.');
    expect(takenBackTold('B', 'b1', 1, 'Mac mini', false)).toBe('Took back the message you had queued for "B" (b1) on Mac mini; it will not get it.');
    expect(notYours('B', 'compact')).toMatch(/so you cannot compact it\. Tell the user; they can do it themselves\.$/);
    expect(notItself('rename')).toBe('That is this session. You rename the sessions you started or lead, not yourself.');
  });
});
