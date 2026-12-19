// The release scene (`pnpm demo --release`, seed-release.ts): what it promises there is to try.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WorkspaceState } from '@kestrel/agent-contract/model';
import { memoryPersistence } from './persistence/memory.ts';
import { RELEASE_IDS, seedRelease } from './seed-release.ts';
import { sanitize } from '@kestrel/agent-contract/shared/tabs';
import { tagKey } from '@kestrel/session-tags';
import { sessionDot, type Seen } from '@kestrel/agent-contract/shared/unread';
import { Workspace } from './workspace.ts';

let dir: string;
let db: ReturnType<typeof memoryPersistence>;
let ws: Workspace;
let state: WorkspaceState;
let seen: Seen;

const session = (id: string): WorkspaceState['sessions'][number] => state.sessions.find((s) => s.id === id)!;
const childrenOf = (id: string): string[] => state.links.filter((l) => l.kind === 'delegate' && l.parentId === id).map((l) => l.childId);
const subtree = (id: string): string[] => [id, ...childrenOf(id).flatMap(subtree)];
const unread = (ids: readonly string[]): string[] => ids.filter((id) => sessionDot(session(id), seen) === 'unread');
const workstreamOf = (leadId: string) => state.workstreams.find((w) => w.sessionIds[0] === leadId)!;
const projectsOf = (ids: readonly string[]): Set<string | null> => new Set(ids.map((id) => session(id).filing.projectId));

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'kestrel-demo-release-'));
  db = memoryPersistence();
  await seedRelease(db, dir);
  // As the app reads it: a workspace of its own on the seeded store.
  ws = new Workspace(db);
  state = await ws.state();
  seen = await ws.seen.view();
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('the release scene', () => {
  it('has a delegate tree with four unread rows two levels deep, and one with a single unread row', () => {
    const big = subtree(RELEASE_IDS.readTree);
    expect(childrenOf(RELEASE_IDS.readTree).length).toBeGreaterThanOrEqual(3);
    expect(childrenOf(RELEASE_IDS.readTree).some((id) => childrenOf(id).length > 0)).toBe(true);
    expect(unread(big)).toHaveLength(4);
    expect(unread(big)).toContain(RELEASE_IDS.readTree);
    expect(unread(subtree(RELEASE_IDS.oneUnreadTree))).toHaveLength(1);
    expect(childrenOf(RELEASE_IDS.oneUnreadTree).length).toBeGreaterThanOrEqual(3);
  });

  it('has Harbor with 64 sessions over weeks, short instructions and two files', async () => {
    const harbor = state.sessions.filter((s) => s.filing.projectId === 'harbor');
    expect(harbor.length).toBeGreaterThanOrEqual(60);
    expect(new Set(harbor.map((s) => s.title)).size).toBe(harbor.length);
    const days = harbor.map((s) => (Date.now() - s.updatedAt) / (24 * 60 * 60 * 1000));
    expect(Math.max(...days)).toBeGreaterThan(50);
    expect(new Set(harbor.map((s) => s.agent))).toEqual(new Set(['claude', 'codex', 'opencode']));
    expect((await ws.projectMaterial.instructions('harbor'))?.text.split('\n').length).toBeLessThan(8);
    expect((await ws.projectMaterial.files('harbor')).map((f) => f.name).sort()).toEqual(['brand-guidelines.md', 'release-checklist.md']);
  });

  it('has workstreams working, waiting, idle, pinned by their lead and complete, each across projects', () => {
    const [working, waiting, idle, pinned, complete] = [RELEASE_IDS.working, RELEASE_IDS.waiting, RELEASE_IDS.idle, RELEASE_IDS.pinnedLead, RELEASE_IDS.complete].map(workstreamOf);
    for (const w of [working, waiting, idle, pinned, complete]) {
      expect(w).toBeDefined();
      expect(projectsOf(w!.sessionIds).size).toBeGreaterThanOrEqual(2);
    }
    const states = (w: typeof working) => w!.sessionIds.map((id) => session(id).state);
    expect(states(working)).toContain('running');
    expect(states(waiting)).toContain('attention');
    expect(states(idle).every((s) => s === 'done')).toBe(true);
    expect(complete!.status).toBe('complete');
    for (const w of [working, waiting, idle, pinned]) expect(w!.status).not.toBe('complete');
    const pins = new Set(state.pins.map((p) => `${p.kind}:${p.id}`));
    expect(pins.has(`session:${RELEASE_IDS.pinnedLead}`)).toBe(true);
    expect(pinned!.sessionIds.slice(1).some((id) => pins.has(`session:${id}`))).toBe(true);
    for (const w of [working, waiting, idle]) expect(pins.has(`session:${w!.sessionIds[0]}`)).toBe(false);
  });

  it('puts each lead in a project with other sessions and a delegate child of its own there', () => {
    for (const lead of [RELEASE_IDS.working, RELEASE_IDS.waiting, RELEASE_IDS.idle, RELEASE_IDS.pinnedLead, RELEASE_IDS.complete]) {
      const project = session(lead).filing.projectId;
      expect(childrenOf(lead).some((id) => session(id).filing.projectId === project)).toBe(true);
      const others = state.sessions.filter((s) => s.filing.projectId === project && !workstreamOf(lead).sessionIds.includes(s.id));
      expect(others.length).toBeGreaterThan(0);
    }
  });

  it('pins a plain session, a project and a group', () => {
    const kinds = new Set(state.pins.map((p) => p.kind));
    expect(kinds).toEqual(new Set(['session', 'project', 'group']));
    const inAWorkstream = new Set(state.workstreams.flatMap((w) => w.sessionIds));
    expect(state.pins.some((p) => p.kind === 'session' && !inAWorkstream.has(p.id))).toBe(true);
  });

  it('has six coloured tags: two on many sessions, two with near names, one on a single session', async () => {
    const counts = new Map<string, number>();
    for (const s of state.sessions) for (const t of s.tags ?? []) counts.set(tagKey(t), (counts.get(tagKey(t)) ?? 0) + 1);
    expect(counts.get('v2.3')).toBeGreaterThanOrEqual(10);
    expect(counts.get('perf')).toBeGreaterThanOrEqual(10);
    expect(counts.get('frontend')).toBeGreaterThan(0);
    expect(counts.get('front-end')).toBeGreaterThan(0);
    expect(counts.get('spike')).toBe(1);
    expect(counts.size).toBe(6);
    const colours = JSON.parse((await db.getSetting('colours'))!) as { tags: Record<string, string> };
    expect(Object.keys(colours.tags).sort()).toEqual([...counts.keys()].sort());
  });

  it('has a group inside a project and one across projects', () => {
    expect(state.groups.some((g) => g.projectId)).toBe(true);
    expect(state.groups.some((g) => !g.projectId)).toBe(true);
  });

  it('has sessions in every state on all three agents', () => {
    for (const agent of ['claude', 'codex', 'opencode'] as const) {
      const mine = state.sessions.filter((s) => s.agent === agent);
      expect(new Set(mine.map((s) => s.state)).size, agent).toBeGreaterThanOrEqual(2);
    }
    expect(new Set(state.sessions.map((s) => s.state))).toEqual(new Set(['running', 'attention', 'done']));
  });

  it('opens on a session with sessions under it, in a group in a project, with the section, project and group folded', async () => {
    const ui = JSON.parse((await ws.getUiState())!) as { tabs: unknown; sidebar: { collapsed: string[] } };
    const tabs = sanitize(ui.tabs);
    const open = tabs.tabs.find((t) => t.id === tabs.activeId);
    expect(open).toMatchObject({ kind: 'session', sessionId: RELEASE_IDS.oneUnreadTree });
    const lead = session(RELEASE_IDS.oneUnreadTree);
    const group = state.groups.find((g) => g.id === lead.groupId)!;
    expect(group.projectId).toBe('platform');
    expect(childrenOf(lead.id).length).toBeGreaterThan(0);
    expect(ui.sidebar.collapsed).toEqual(expect.arrayContaining(['projects', group.id]));
    expect(ui.sidebar.collapsed).not.toContain('open:platform');
  });
});
