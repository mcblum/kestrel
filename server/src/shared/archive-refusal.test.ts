// An archive set back by the session's computer (issue 123): carried on the sessions' views, new to a window once, and
// a window's own optimistic archive comes back when it arrives.
import { describe, expect, it } from 'vitest';
import type { WorkspaceState } from '@kestrel/agent-contract/core';
import { archivedField } from '@kestrel/agent-contract/sidebar';
import { setBack } from '@kestrel/agent-contract/sidebar';
import { stampSet, type Fields } from '@kestrel/agent-contract/sidebar';
import { archiveRefusedToast, archiveRefusalsSince, archiveRefusedOf, refusalsOf, withArchiveRefusals } from '@kestrel/agent-contract/sidebar';
import { stillArchiving, withArchiving } from '@kestrel/navigation';

const view = (id: string, extra: object = {}) => ({ id, title: `Session ${id}`, groupId: null, ...extra }) as never;
const state = (sessions: string[], archived: string[] = []): WorkspaceState =>
  ({ sessions: sessions.map((id) => view(id)), archived: { sessions: archived.map((id) => view(id)), projects: [], groups: [] }, links: [], trees: { ungrouped: sessions.map((id) => ({ sessionId: id, children: [] })) }, pins: [] }) as unknown as WorkspaceState;
const REASON = 'A session under it is still working.';
const backed = (ids: string[], at = 100): Fields => ids.reduce<Fields>((fields, id) => setBack(fields, archivedField(id), REASON, 'Mac mini', at), {});

it('names the session and computer and preserves the reason', () => {
  expect(archiveRefusedToast('Build', REASON, 'Laptop')).toBe('Build\nLaptop could not archive this session. A session under it is still working.');
});

describe('a set-back on the sessions’ views', () => {
  it('carries the reason, the computer and the stamp, in sight and archived; nothing for a field that is not a set-back', () => {
    const fields = { ...backed(['a', 'z']), ...stampSet({}, { [archivedField('b')]: true, [archivedField('c')]: null }, 50) };
    expect(archiveRefusedOf(fields, 'a')).toEqual({ reason: REASON, by: 'Mac mini', at: expect.any(Number) });
    expect(archiveRefusedOf(fields, 'b')).toBeNull();
    expect(archiveRefusedOf(fields, 'c')).toBeNull();
    expect(archiveRefusedOf(null, 'a')).toBeNull();
    const next = withArchiveRefusals(state(['a', 'b', 'c'], ['z']), fields);
    expect(next.sessions.map((s) => s.archiveRefused?.by ?? null)).toEqual(['Mac mini', null, null]);
    expect(next.archived.sessions[0]!.archiveRefused?.reason).toBe(REASON);
    expect(refusalsOf(next).map((r) => r.sessionId)).toEqual(['a', 'z']);
  });

  it('is the same state, and the same lists, where there is none', () => {
    const s = state(['a'], ['z']);
    expect(withArchiveRefusals(s, null)).toBe(s);
    expect(withArchiveRefusals(s, stampSet({}, { [archivedField('a')]: true }, 1))).toBe(s);
    const one = withArchiveRefusals(s, backed(['a']));
    expect(one.archived).toBe(s.archived);
    expect(one.sessions[0]).not.toBe(s.sessions[0]);
  });
});

describe('what is new to a window (its toast stack)', () => {
  it('each set-back once, when it arrives; nothing on the first push; a later one again', () => {
    const before = withArchiveRefusals(state(['a']), null);
    const arrived = withArchiveRefusals(state(['a']), backed(['a'], 100));
    expect(archiveRefusalsSince(null, arrived)).toEqual([]);
    expect(archiveRefusalsSince(before, arrived)).toEqual([{ sessionId: 'a', title: 'Session a', reason: REASON, by: 'Mac mini', at: expect.any(Number) }]);
    expect(archiveRefusalsSince(arrived, arrived)).toEqual([]);
    const later = withArchiveRefusals(state(['a']), setBack(backed(['a'], 100), archivedField('a'), 'Its archive script failed.', 'Mac mini', 500));
    expect(archiveRefusalsSince(arrived, later).map((r) => r.reason)).toEqual(['Its archive script failed.']);
  });

  it('nothing once the user overrode it: archived again, the field is no set-back and the session carries none', () => {
    const arrived = withArchiveRefusals(state(['a']), backed(['a']));
    const again = withArchiveRefusals(state([], ['a']), stampSet(backed(['a']), { [archivedField('a')]: true }, 1_000));
    expect(refusalsOf(again)).toEqual([]);
    expect(archiveRefusalsSince(arrived, again)).toEqual([]);
  });
});

describe('a window’s own archive, set back afterwards', () => {
  it('leaves the archiving slice once drawn archived, so the session shows again when the set-back brings it back', () => {
    const clicked = new Set(['a']);
    // The click: out of the sidebar at once.
    expect(withArchiving(state(['a', 'b']), clicked).sessions.map((s) => s.id)).toEqual(['b']);
    // The server draws it archived (the account's field): the slice lets it go.
    const archivedNow = state(['b'], ['a']);
    const still = stillArchiving(clicked, archivedNow);
    expect(still.size).toBe(0);
    // The owner set it back: in sight again, carrying why, and nothing here hides it.
    const back = withArchiveRefusals(state(['a', 'b']), backed(['a']));
    expect(withArchiving(back, still)).toBe(back);
    expect(back.sessions.find((s) => s.id === 'a')?.archiveRefused?.reason).toBe(REASON);
  });
});
