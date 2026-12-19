import { describe, expect, it } from 'vitest';
import type { TreeNode, Workstream } from '@kestrel/agent-contract/model';
import { activeHome } from './active-home.ts';
import { liftOut, projectRowIds, sidebarHomes, type HomeSession } from './pinned-homes.ts';
import type { PinRef } from '@kestrel/agent-contract/shared/pins';
import { listedWorkstreams, workstreamHomes } from './workstream-homes.ts';

const node = (sessionId: string, children: TreeNode[] = []): TreeNode => ({ sessionId, via: null, movedFrom: null, children });
const child = (sessionId: string, children: TreeNode[] = []): TreeNode => ({ sessionId, via: 'delegate', movedFrom: null, children });
const session = (id: string, projectId: string | null = 'p1'): HomeSession => ({ id, startedIn: projectId, filing: { projectId, status: 'landed' } });
const ids = (nodes: readonly TreeNode[]): string[] => nodes.flatMap((n) => [n.sessionId, ...ids(n.children)]);
const pin = (id: string): PinRef => ({ kind: 'session', id });
const stream = (id: string, sessionIds: string[], status: Workstream['status'] = 'active') => ({ id, sessionIds, status });

describe('workstreamHomes', () => {
  it('an open workstream lifts its lead out of its project; a complete one does not', () => {
    const h = workstreamHomes([], [stream('w1', ['a', 'b']), stream('w2', ['c', 'd'], 'complete')]);
    expect([...h.lifted]).toEqual(['a']);
    expect(h.drawnBy.get('a')).toBe('w1');
    expect(h.pinnedWorkstreams.size).toBe(0);
  });

  it('a pinned lead is drawn as its workstream under PINNED, complete or not', () => {
    const h = workstreamHomes([pin('c'), pin('a')], [stream('w1', ['a', 'b']), stream('w2', ['c', 'd'], 'complete')]);
    expect([...h.pinnedLeads]).toEqual([['a', 'w1'], ['c', 'w2']]);
    expect([...h.pinnedWorkstreams]).toEqual(['w1', 'w2']);
    expect(h.lifted.has('c')).toBe(true);
  });

  it('a pinned member of a pinned workstream is absorbed; of an unpinned one, it is not', () => {
    const h = workstreamHomes([pin('a'), pin('b'), pin('d')], [stream('w1', ['a', 'b']), stream('w2', ['c', 'd'])]);
    expect([...h.absorbed]).toEqual(['b']);
    expect(h.drawnBy.get('b')).toBe('w1');
  });

  it('a lead not in sight lifts nothing', () => {
    expect(workstreamHomes([pin('a')], [stream('w1', ['a', 'b'])], (id) => id !== 'a').lifted.size).toBe(0);
  });

  it('WORKSTREAMS leaves out the pinned ones, and keeps the array when none is', () => {
    const all = [stream('w1', ['a']), stream('w2', ['c'])];
    expect(listedWorkstreams(all, workstreamHomes([], all))).toBe(all);
    expect(listedWorkstreams(all, workstreamHomes([pin('c')], all)).map((w) => w.id)).toEqual(['w1']);
  });
});

describe('liftOut', () => {
  it('replaces the lifted session by its children, a level up, marked as from it', () => {
    const tree = [node('a', [child('a1', [child('a2')]), child('a3')]), node('b')];
    const out = liftOut(tree, new Set(['a']));
    expect(ids(out)).toEqual(['a1', 'a2', 'a3', 'b']);
    expect(out[0]).toMatchObject({ via: null, movedFrom: 'a' });
    expect(out[2]).toBe(tree[1]);
    expect(liftOut(tree, new Set(['zz']))).toBe(tree);
  });
});

// a leads w1 (b in p2, a's delegate); a also delegated a1 in its own project p1; e is unrelated, in p1.
const trees = { ungrouped: [node('a', [child('a1'), child('b')]), node('e')] };
const sessions = [session('a'), session('a1'), session('b', 'p2'), session('e')];
const w1 = stream('w1', ['a', 'b']);

describe('sidebarHomes with workstreams', () => {
  it('a listed workstream lead is not in its project; its delegates stay there, a level up', () => {
    const h = sidebarHomes({ pins: [], trees, sessions, workstreams: [w1] });
    expect(projectRowIds(sessions, 'p1', h.inProjectList, h.away)).toEqual(['a1', 'e']);
    expect(projectRowIds(sessions, 'p2', h.inProjectList, h.away)).toEqual(['b']);
    expect(activeHome(h, [], sessions, 'a')).toEqual({ section: 'workstreams', workstreamId: 'w1' });
    expect(activeHome(h, [], sessions, 'a1')).toEqual({ section: 'projects', projectId: 'p1', groupId: null });
  });

  it('once complete, the lead is back in its project', () => {
    const h = sidebarHomes({ pins: [], trees, sessions, workstreams: [{ ...w1, status: 'complete' }] });
    expect(projectRowIds(sessions, 'p1', h.inProjectList, h.away)).toEqual(['a', 'e']);
  });

  it('a pinned lead is one PINNED row, drawn as its workstream; a pinned member is drawn inside it, once', () => {
    const h = sidebarHomes({ pins: [pin('b'), pin('a')], trees, sessions, workstreams: [w1] });
    expect(h.pinned).toHaveLength(1);
    expect(h.pinned[0]).toMatchObject({ kind: 'session', id: 'a', workstream: 'w1' });
    expect(projectRowIds(sessions, 'p2', h.inProjectList, h.away)).toEqual([]);
    expect(projectRowIds(sessions, 'p1', h.inProjectList, h.away)).toEqual(['a1', 'e']);
    expect(activeHome(h, [], sessions, 'a')).toEqual({ section: 'pinned' });
    expect([...h.inSessionRows].sort()).toEqual(['a', 'b']);
  });

  it('a pinned lead in a pinned project is still its own workstream row, and the project does not list it', () => {
    const h = sidebarHomes({ pins: [pin('a'), { kind: 'project', id: 'p1' }], trees, sessions, workstreams: [w1] });
    expect(h.pinned.map((r) => r.id)).toEqual(['a', 'p1']);
    expect(projectRowIds(sessions, 'p1', h.inProjectList, h.inSessionRows)).toEqual(['a1', 'e']);
  });

  it('a pinned group draws its tree without a lead lifted out of it', () => {
    const h = sidebarHomes({ pins: [{ kind: 'group', id: 'g' }], trees: { g: [node('a', [child('a1')])], ungrouped: [] }, sessions, workstreams: [w1] });
    expect(ids(h.groupTrees.g!)).toEqual(['a1']);
  });
});
