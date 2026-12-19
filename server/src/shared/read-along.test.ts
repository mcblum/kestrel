import { describe, expect, it } from 'vitest';
import type { Link, SessionState } from '@kestrel/agent-contract/model';
import { readAlong, readAlongMany, unreadAlong, unreadOf } from './read-along.ts';

const link = (parentId: string, childId: string, kind: Link['kind'] = 'delegate'): Link => ({ id: `${parentId}-${childId}`, parentId, childId, kind });
const session = (id: string, activity: number, state: SessionState = 'done') => ({ id, state, updatedAt: activity, lastActivityAt: activity });

describe('what a session row’s Mark as read takes along', () => {
  const links = [link('top', 'a'), link('a', 'a1'), link('top', 'moved', 'handoff'), link('top', 'forked', 'fork')];

  it('is the session and its delegate subtree, never a handoff or a fork', () => {
    expect(readAlong('top', { links, workstreams: [] })).toEqual(['top', 'a', 'a1']);
    expect(readAlong('a', { links, workstreams: [] })).toEqual(['a', 'a1']);
    expect(readAlong('a1', { links, workstreams: [] })).toEqual(['a1']);
  });

  it('for a workstream’s lead, every session of the workstream and what is under each', () => {
    const workstreams = [{ sessionIds: ['top', 'other', 'third'] }];
    const withOther = [...links, link('other', 'o1')];
    expect(readAlong('top', { links: withOther, workstreams })).toEqual(['top', 'a', 'a1', 'other', 'o1', 'third']);
    // A member that does not lead takes only its own subtree.
    expect(readAlong('other', { links: withOther, workstreams })).toEqual(['other', 'o1']);
  });

  it('visits overlapping project roots and nested workstreams once, even through cycles', () => {
    expect(readAlongMany(['top', 'a', 'second'], {
      links: [...links, link('remote', 'deep'), link('deep', 'top')],
      workstreams: [{ sessionIds: ['a1', 'remote'] }],
    })).toEqual(['top', 'a', 'a1', 'remote', 'deep', 'second']);
  });

  it('marks only those unread now, in sight, and nothing before the first run', () => {
    const sessions = [session('top', 10), session('a', 20), session('a1', 30), session('busy', 40, 'running'), session('asks', 50, 'attention')];
    const seen = { top: 10, a: 5 };
    expect(unreadAlong('top', { sessions, links, workstreams: [] }, seen)).toEqual(['a', 'a1']);
    expect(unreadOf(['top', 'a', 'gone', 'busy', 'asks'], sessions, seen)).toEqual(['a']);
    expect(unreadAlong('top', { sessions, links, workstreams: [] }, null)).toEqual([]);
  });
});
