// What a head says of its session's tree and workstream, and how the copies other computers send are read and
// merged (issue 83; shared/account-workstreams.ts).
import { describe, expect, it } from 'vitest';
import { depthOf, workflowLinkId } from '../core/tree.ts';
import type { Workstream } from '../core/model.ts';
import { asHeadLink, asHeadWorkstream, headLinkOf, headWorkstreamOf, lastRemoval, oneWorkstreamEach, remoteLinks, remoteWorkstreams, waitsTakenOut, withPartsBelow, type HeadWorkstream } from './account-workstreams.ts';
import { asHeadRecord } from '../computers/machines.ts';

const MINI = { id: 'mini', name: 'Mac mini' };
const copy = (over: Partial<HeadWorkstream> = {}): HeadWorkstream => ({ id: 'w1', name: 'Invoice export', objective: 'Ship it', createdAt: 5, sessionIds: ['lead', 'child'], status: 'active', archivedAt: null, ...over });
const head = (id: string, workstream: HeadWorkstream | undefined, updatedAt = 1, runsOn = 'mini') => ({ id, runsOn, updatedAt, ...(workstream ? { workstream } : {}) });

describe('what a head says', () => {
  const published = new Set(['lead', 'child']);

  it('names its parent only when the parent’s head is published', () => {
    const links = [{ parentId: 'lead', childId: 'child', kind: 'delegate' as const }, { parentId: 'hidden', childId: 'lead', kind: 'fork' as const }];
    expect(headLinkOf('child', links, published)).toEqual({ parentId: 'lead', kind: 'delegate' });
    expect(headLinkOf('lead', links, published)).toBeNull();
  });

  it('keeps a workflow session at its lead’s depth across computers and counts its ordinary child', () => {
    const stage = { id: workflowLinkId('stage'), parentId: 'lead', childId: 'child', kind: 'delegate' as const };
    const link = asHeadLink(headLinkOf('child', [stage], published))!;
    const links = remoteLinks([{ id: 'child', link }, { id: 'part', link: { parentId: 'child', kind: 'delegate' } }], new Set());
    expect(depthOf('child', links)).toBe(0);
    expect(depthOf('part', links)).toBe(1);
    expect(asHeadLink({ ...link, foldId: 'fold' })).not.toHaveProperty('workflow');
  });

  it('carries its workstream with only the sessions whose heads are published', () => {
    const w: Workstream = { id: 'w1', name: 'Invoice export', objective: 'Ship it', createdAt: 5, sessionIds: ['lead', 'hidden', 'child'] };
    expect(headWorkstreamOf('child', [w], published)).toEqual(copy());
    expect(headWorkstreamOf('nobody', [w], published)).toBeNull();
  });

  it('carries the parts running on other computers, which those computers publish, and still no unpublished session of its own', () => {
    const w: Workstream = { id: 'w1', name: 'Invoice export', objective: 'Ship it', createdAt: 5, sessionIds: ['lead', 'hidden', 'child', 'away'] };
    expect(headWorkstreamOf('lead', [w], published, new Set(['away']))).toEqual(copy({ sessionIds: ['lead', 'child', 'away'] }));
  });
});

describe('reading what another computer sent', () => {
  it('takes a link and a workstream only in their shapes', () => {
    expect(asHeadLink({ parentId: 'p', kind: 'delegate' })).toEqual({ parentId: 'p', kind: 'delegate' });
    expect(asHeadLink({ parentId: 'p', kind: 'adopt' })).toBeNull();
    expect(asHeadWorkstream({ ...copy(), status: 'odd', archivedAt: 'x', sessionIds: ['a', 'a', 3, 'b'] })).toEqual({ ...copy(), sessionIds: ['a', 'b'], status: 'active', archivedAt: null });
    expect(asHeadWorkstream({ id: 'w', sessionIds: [] })).toBeNull();
  });

  it('a head keeps them, and an older head without them is read as before', () => {
    const session = { id: 's', title: 't', agent: 'claude', state: 'done', createdAt: 1, updatedAt: 2 };
    const read = asHeadRecord({ kind: 'head', machine: MINI, session: { ...session, link: { parentId: 'p', kind: 'handoff' }, workstream: copy() } })!;
    expect(read.head).toMatchObject({ link: { parentId: 'p', kind: 'handoff' }, workstream: copy() });
    const old = asHeadRecord({ kind: 'head', machine: MINI, session })!;
    expect(old.head).not.toHaveProperty('link');
    expect(old.head).not.toHaveProperty('workstream');
  });
});

describe('merging the copies', () => {
  const shown = new Set(['lead', 'child']);

  it('is one workstream by its id, the copy its lead’s head carries winning, marked with the computer that holds it', () => {
    const merged = remoteWorkstreams([head('child', copy({ name: 'Stale' }), 9), head('lead', copy(), 1)], [MINI], new Set(), shown);
    expect(merged.active).toEqual([{ ...copy(), heldOn: MINI }]);
  });

  it('without the lead’s copy, takes the copy of the head updated last', () => {
    const merged = remoteWorkstreams([head('child', copy({ name: 'Older' }), 1), head('other', copy({ name: 'Newer' }), 9)], [MINI], new Set(), shown);
    expect(merged.active.map((w) => w.name)).toEqual(['Newer']);
  });

  it('leaves out a workstream this computer holds itself, lists an active one with the sessions in sight only, and an archived one whole', () => {
    expect(remoteWorkstreams([head('lead', copy())], [MINI], new Set(['w1']), shown)).toEqual({ active: [], archived: [] });
    expect(remoteWorkstreams([head('lead', copy())], [MINI], new Set(), new Set(['lead'])).active[0]!.sessionIds).toEqual(['lead']);
    const archived = remoteWorkstreams([head('lead', copy({ archivedAt: 7 }))], [MINI], new Set(), new Set());
    expect(archived).toEqual({ active: [], archived: [{ ...copy({ archivedAt: 7 }), heldOn: MINI }] });
  });

  it('the links come from the heads of sessions this computer does not have', () => {
    expect(remoteLinks([{ id: 'child', link: { parentId: 'lead', kind: 'delegate' } }, { id: 'mine', link: { parentId: 'x', kind: 'fork' } }, { id: 'lead' }], new Set(['mine']))).toEqual([{ id: 'account|child', parentId: 'lead', childId: 'child', kind: 'delegate' }]);
  });

  // Matt, 2026-12-20: its name, objective and archive set from any computer are laid over the head's copy.
  it('lays the account’s arrangement of it over the head’s copy', () => {
    const said = (id: string) => (id === 'w1' ? { name: 'Exports', objective: '', archived: true, archivedAt: 9 } : {});
    const merged = remoteWorkstreams([head('lead', copy())], [MINI], new Set(), shown, said);
    expect(merged).toEqual({ active: [], archived: [{ ...copy({ name: 'Exports', objective: '', archivedAt: 9 }), heldOn: MINI }] });
    const restored = remoteWorkstreams([head('lead', copy({ archivedAt: 7 }))], [MINI], new Set(), shown, () => ({ archived: false }));
    expect(restored.active.map((w) => w.archivedAt)).toEqual([null]);
  });
});

describe('what a part on another computer started', () => {
  const child = (parentId: string, childId: string) => ({ id: `account|${childId}`, parentId, childId, kind: 'delegate' as const });
  const on: Record<string, string | null> = { lead: null, local: null, part: 'mini', review: 'mini', deeper: 'node' };
  const runsOn = (id: string) => on[id];
  const held = (sessionIds: string[], over: Partial<Workstream> = {}): Workstream => ({ id: 'w1', name: 'Export', objective: '', createdAt: 1, sessionIds, ...over });

  it('joins the workstream, and what that started in turn', () => {
    const links = [child('lead', 'part'), child('part', 'review'), child('review', 'deeper')];
    expect(withPartsBelow([held(['lead', 'part'])], links, runsOn)[0]!.sessionIds).toEqual(['lead', 'part', 'review', 'deeper']);
  });

  it('is judged from the computer that holds the workstream, wherever it is drawn', () => {
    // Held on the Mac mini and drawn here: its own `part` answers for what it started; `local` runs elsewhere to it.
    const w = held(['part', 'local'], { heldOn: MINI });
    expect(withPartsBelow([w], [child('part', 'review'), child('local', 'deeper')], runsOn)[0]!.sessionIds).toEqual(['part', 'local', 'deeper']);
  });

  it('leaves out one taken out by hand, which the heads carry', () => {
    const w = held(['lead', 'part'], { left: ['review'] });
    expect(withPartsBelow([w], [child('part', 'review')], runsOn)[0]).toBe(w);
    const said = headWorkstreamOf('lead', [{ ...w, left: ['review', 'hidden'], removals: [{ sessionId: 'hidden', n: 1 }, { sessionId: 'review', n: 2 }] }], new Set(['lead']), new Set(['part', 'review']))!;
    expect(asHeadWorkstream(said)).toEqual(said);
    expect(said).toMatchObject({ left: ['review'], removals: [{ sessionId: 'review', n: 2 }] });
  });

  it('leaves out what the holder itself started, a session out of sight, a handoff, and one in another workstream', () => {
    const w = held(['lead', 'part']);
    const other = held(['review'], { id: 'w2' });
    const links = [child('lead', 'local'), child('part', 'archived'), child('part', 'review'), { ...child('part', 'deeper'), kind: 'handoff' as const }];
    const out = withPartsBelow([w, other], links, runsOn);
    expect(out[0]).toBe(w);
    expect(out[1]).toBe(other);
  });
});

describe('one workstream for each session', () => {
  const NODE = { id: 'node', name: 'Node' };
  const ws = (id: string, sessionIds: string[], createdAt: number, over: Partial<Workstream> = {}): Workstream => ({ id, name: id, objective: '', createdAt, sessionIds, ...over });
  const shape = (all: Workstream[]) => oneWorkstreamEach(all).workstreams.map((w) => [w.id, w.sessionIds]);

  it('draws a part’s own workstream as a piece of the one the part is in, however old, through several computers', () => {
    const outer = ws('outer', ['lead', 'part'], 5);
    const inner = ws('inner', ['part', 'x', 'deep'], 1, { heldOn: MINI });
    const deepest = ws('deepest', ['deep', 'y'], 9, { heldOn: NODE });
    expect(shape([outer, inner, deepest])).toEqual([['outer', ['lead', 'part', 'x', 'deep', 'y']]]);
    expect([...oneWorkstreamEach([outer, inner, deepest]).into]).toEqual([['inner', 'outer'], ['deepest', 'outer']]);
  });

  it('is the same whichever computer draws it', () => {
    const here = shape([ws('outer', ['lead', 'part'], 5), ws('inner', ['part', 'x'], 1, { heldOn: MINI })]);
    const there = shape([ws('inner', ['part', 'x'], 1), ws('outer', ['lead', 'part'], 5, { heldOn: NODE })]);
    expect(there).toEqual(here);
  });

  it('gives a session two name under their leads to the older, and keeps one out that was taken out by hand', () => {
    expect(shape([ws('b', ['b1', 'both'], 2), ws('a', ['a1', 'both'], 1, { heldOn: MINI })])).toEqual([['b', ['b1']], ['a', ['a1', 'both']]]);
    expect(shape([ws('outer', ['lead', 'part'], 1, { left: ['x'] }), ws('inner', ['part', 'x', 'z'], 2, { heldOn: MINI })])).toEqual([['outer', ['lead', 'part', 'z']]]);
  });

  it('never loses both of two that name each other’s lead', () => {
    expect(shape([ws('a', ['p', 'q'], 1), ws('b', ['q', 'p'], 2, { heldOn: MINI })])).toEqual([['a', ['p', 'q']]]);
  });

  it('leaves the workstreams of one computer, and any with nothing to settle, as they are', () => {
    const own = [ws('a', ['p', 'q'], 1), ws('b', ['q', 'r'], 2)];
    expect(oneWorkstreamEach(own).workstreams).toEqual(own);
    const apart = [ws('a', ['p'], 1), ws('b', ['r'], 2, { heldOn: MINI })];
    expect(oneWorkstreamEach(apart).workstreams[0]).toBe(apart[0]);
    expect(oneWorkstreamEach(apart).workstreams[1]).toBe(apart[1]);
  });
});

describe('the waits a removal ends', () => {
  const wait = (whoId: string, targetId: string, workstreamId = 'w') => ({ whoId, targetId, targetTitle: targetId, machine: MINI, as: 'waiter' as const, workstreamId, at: 1 });
  const w = (sessionIds: string[], left?: string[]): Workstream => ({ id: 'w', name: 'W', objective: '', createdAt: 1, sessionIds, ...(left ? { left } : {}) });
  const links = [{ id: 'l', parentId: 'part', childId: 'review', kind: 'delegate' as const }];

  it('are those with a session taken out, or one that left with it, on either side', () => {
    const waits = [wait('lead', 'part'), wait('part', 'lead'), wait('lead', 'review'), wait('lead', 'other')];
    expect(waitsTakenOut(waits, [w(['lead', 'other'], ['part'])], links)).toEqual(waits.slice(0, 3));
  });

  it('are those declared before a later removal of either session, also when both are in it again', () => {
    const back = { ...w(['lead', 'part']), removals: [{ sessionId: 'part', n: 2 }] };
    const old = wait('lead', 'part');
    expect(waitsTakenOut([old, { ...old, removalsSeen: 1 }, { ...old, removalsSeen: 2 }, wait('lead', 'other')], [back], links)).toEqual([old, { ...old, removalsSeen: 1 }]);
    expect([lastRemoval(back), lastRemoval(w([])), lastRemoval(undefined)]).toEqual([2, 0, 0]);
  });

  it('are not one merely out of sight, in a workstream not read yet, still shared elsewhere, or of an asker', () => {
    expect(waitsTakenOut([wait('lead', 'part')], [w(['lead'])], links)).toEqual([]);
    expect(waitsTakenOut([wait('lead', 'part')], [], links)).toEqual([]);
    expect(waitsTakenOut([wait('part', 'review')], [w(['lead'], ['part']), { ...w(['part', 'review']), id: 'own' }], links)).toEqual([]);
    expect(waitsTakenOut([{ ...wait('lead', 'part'), as: 'asker' }], [w(['lead'], ['part'])], links)).toEqual([]);
    // Taken out with its starter, but a member in its own right.
    expect(waitsTakenOut([wait('lead', 'review')], [w(['lead', 'review'], ['part'])], links)).toEqual([]);
  });
});
