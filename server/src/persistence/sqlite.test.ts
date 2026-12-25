// Stores written by older versions keep loading. Only this folder may touch node:sqlite.
import { mkdtempSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { removedWorkText } from '../delegation.ts';
import { askCutOffNews } from '../runtime/start-options.ts';
import { sqlitePersistence } from './sqlite.ts';
import { newRun, runJson } from '@kestrel/agent-contract/workflows';
import { parseWorkflow } from '@kestrel/agent-contract/workflows';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';

describe('an older store', () => {
  it('finds the sessions whose reports still wait for a turn, once, and keeps that current', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'kestrel-sqlite-')), 'kestrel.db');
    await sqlitePersistence(path).close();
    const old = new DatabaseSync(path);
    old.exec('DROP INDEX session_wakes_owed; ALTER TABLE session_detail DROP COLUMN wake_owed');
    const insert = old.prepare('INSERT INTO sessions (id, title, agent, state, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const detail = old.prepare('INSERT INTO session_detail (session_id, json) VALUES (?, ?)');
    // A report with a card, news that only goes along with a turn, and none.
    for (const [id, inbox] of [['report', [{ text: 'Part finished' }]], ['ask', [askCutOffNews('Part', 'part-1')]], ['removed', [removedWorkText('Part', 'part-1')]], ['news', ['You were moved']], ['none', []]] as const) {
      insert.run(id, id, 'codex', 'done', '', 1, 2);
      detail.run(id, JSON.stringify({ messages: [], files: [], agentOutput: '', kestrelTools: 'unknown', inbox }));
    }
    old.close();
    const db = sqlitePersistence(path);
    expect(await db.listWakesOwed()).toEqual(expect.arrayContaining(['report', 'ask', 'removed']));
    expect(await db.listWakesOwed()).toHaveLength(3);
    const kept = async (id: string) => (await db.getDetail(id))!;
    await db.putDetail('report', { ...(await kept('report')), inbox: [], wakeOwed: false });
    await db.putDetail('removed', { ...(await kept('removed')), inbox: [], wakeOwed: false });
    await db.putDetail('ask', { ...(await kept('ask')), inbox: [], wakeOwed: false });
    await db.putDetail('none', { ...(await kept('none')), inbox: ['Cut off'], wakeOwed: true });
    expect(await db.listWakesOwed()).toEqual(['none']);
    await db.close();
  });

  it('backfills followups once, rolls back checklist and transcript together and reopens from the partial index', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'kestrel-sqlite-')), 'kestrel.db');
    await sqlitePersistence(path).close();
    const old = new DatabaseSync(path);
    old.exec('DROP INDEX session_followups; ALTER TABLE session_detail DROP COLUMN followups');
    const insert = old.prepare('INSERT INTO sessions (id, title, agent, state, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const detail = old.prepare('INSERT INTO session_detail (session_id, json) VALUES (?, ?)');
    for (const id of ['a', 'b', 'empty']) {
      insert.run(id, id, 'codex', 'done', '', 1, 2);
      const messages = id === 'empty' ? [] : [
        { id: 'start', author: 'you', text: 'Plan?', followup: { title: id, items: [{ text: 'Ship', checked: false }] } },
        { id: 'reply', author: 'agent', text: 'Ship' },
      ];
      detail.run(id, JSON.stringify({ messages, files: [], agentOutput: '', kestrelTools: 'unknown' }));
    }
    old.close();
    const db = sqlitePersistence(path);
    expect((await db.listFollowups()).map(row => row.title).sort()).toEqual(['a', 'b']);
    const empty = (await db.getDetail('empty'))!;
    await expect(db.transaction(async tx => {
      await tx.putDetail('a', empty);
      throw new Error('interrupted');
    })).rejects.toThrow('interrupted');
    expect((await db.getDetail('a'))?.messages).toHaveLength(2);
    await db.putDetail('b', empty);
    await db.close();
    const reopened = sqlitePersistence(path);
    expect((await reopened.listFollowups()).map(row => row.title)).toEqual(['a']);
    await reopened.close();
    const inspector = new DatabaseSync(path);
    const plan = inspector.prepare('EXPLAIN QUERY PLAN SELECT followups FROM session_detail WHERE followups IS NOT NULL').all();
    expect(plan.some(row => String(row.detail).includes('session_followups'))).toBe(true);
    inspector.close();
  });

  it.each([false, true])('reindexes eligible history with previous grouping index present = %s', async (indexed) => {
    const path = join(mkdtempSync(join(tmpdir(), 'kestrel-sqlite-')), 'kestrel.db');
    await sqlitePersistence(path).close();
    const old = new DatabaseSync(path);
    old.exec('DROP INDEX bearings_activity_pending');
    old.exec(indexed ? 'CREATE INDEX bearings_grouping_pending ON bearings_moments(session_id) WHERE history_pending = 1' : 'ALTER TABLE bearings_moments DROP COLUMN history_pending');
    const session = old.prepare('INSERT INTO sessions (id, title, agent, state, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const record = old.prepare('INSERT INTO bearings_moments (session_id, mark, through, newest, json) VALUES (?, ?, ?, ?, ?)');
    for (const [id, metadata] of [
      ['pending', {}], ['legacy', { objective: 'Review Argus', completed: true }], ['old-group', { grouped: true, objective: 'Fix PR 409', completed: true }], ['old-exhausted', { classificationAttempts: 2 }], ['complete', { activityGrouped: true, objective: 'Ship release', completed: false }], ['exhausted', { activityGroupingAttempts: 2 }],
    ] as const) {
      session.run(id, id, 'claude', 'done', '', 1, 1);
      record.run(id, 'answer', 1, 1, JSON.stringify({ mark: 'answer', through: 1, moments: [{ id, at: 1, ...metadata }] }));
    }
    old.close();
    const db = sqlitePersistence(path);
    expect(await db.listUnclassifiedSessionIds()).toEqual(['legacy', 'old-exhausted', 'old-group', 'pending']);
    const pending = (await db.getMoments('pending'))!;
    await db.putMoments('pending', { ...pending, moments: pending.moments.map((moment) => ({ ...moment, activityGroupingAttempts: 2 })) });
    expect(await db.listUnclassifiedSessionIds()).toEqual(['legacy', 'old-exhausted', 'old-group']);
    await db.close();
    const migrated = new DatabaseSync(path);
    expect(migrated.prepare("SELECT name FROM sqlite_master WHERE name = 'bearings_grouping_pending'").get()).toBeUndefined();
    migrated.close();
    const reopened = sqlitePersistence(path);
    expect(await reopened.listUnclassifiedSessionIds()).toEqual(['legacy', 'old-exhausted', 'old-group']);
    await reopened.close();
  });

  it('keeps the agent ids its conversations held apart, filled once from them, so the Import page reads them without the conversations', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'kestrel-sqlite-')), 'kestrel.db');
    await sqlitePersistence(path).close();
    const old = new DatabaseSync(path);
    old.exec('DROP TABLE agent_session_ids');
    const insert = old.prepare('INSERT INTO sessions (id, title, agent, state, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const id of ['a', 'b', 'none']) insert.run(id, id, 'claude', 'done', '', 1, 1);
    const detail = old.prepare('INSERT INTO session_detail (session_id, json) VALUES (?, ?)');
    detail.run('a', JSON.stringify({ messages: [], agentSessionId: 'agent-a' }));
    detail.run('b', JSON.stringify({ messages: [], agentSessionId: 'agent-b' }));
    detail.run('none', JSON.stringify({ messages: [], agentSessionId: null }));
    old.close();
    let db = sqlitePersistence(path);
    expect((await db.listAgentSessionIds()).sort()).toEqual(['agent-a', 'agent-b']);
    await db.close();
    db = sqlitePersistence(path);
    expect((await db.listAgentSessionIds()).sort()).toEqual(['agent-a', 'agent-b']);
    await db.close();
  });

  it('marks each guest with its host from what its detail kept, once, and keeps the mark after a restart', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'kestrel-sqlite-')), 'kestrel.db');
    await sqlitePersistence(path).close();
    const old = new DatabaseSync(path);
    old.exec('ALTER TABLE sessions DROP COLUMN host_id');
    const insert = old.prepare('INSERT INTO sessions (id, title, agent, state, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const id of ['host', 'guest', 'plain', 'odd']) insert.run(id, id, 'claude', 'done', '', 1, 1);
    const detail = old.prepare('INSERT INTO session_detail (session_id, json) VALUES (?, ?)');
    detail.run('guest', JSON.stringify({ messages: [], guest: { hostId: 'host', role: 'design', writes: true } }));
    detail.run('plain', JSON.stringify({ messages: [] }));
    detail.run('odd', JSON.stringify({ messages: [], guest: { hostId: 7 } }));
    old.close();
    let db = sqlitePersistence(path);
    expect((await db.getSession('guest'))!.hostId).toBe('host');
    for (const id of ['host', 'plain', 'odd']) expect((await db.getSession(id))!.hostId).toBeUndefined();
    await db.close();
    db = sqlitePersistence(path);
    expect((await db.getSession('guest'))!.hostId).toBe('host');
    await db.close();
  });

  it('marks each session an agent ran from what its detail kept, once, and keeps the mark after a restart', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'kestrel-sqlite-')), 'kestrel.db');
    await sqlitePersistence(path).close();
    const old = new DatabaseSync(path);
    old.exec('ALTER TABLE sessions DROP COLUMN ran_by');
    const insert = old.prepare('INSERT INTO sessions (id, title, agent, state, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const id of ['ran', 'plain', 'odd']) insert.run(id, id, 'claude', 'done', '', 1, 1);
    const detail = old.prepare('INSERT INTO session_detail (session_id, json) VALUES (?, ?)');
    detail.run('ran', JSON.stringify({ messages: [], roleRun: { role: 'design', brief: 'x', tried: [], agent: { id: 'a1', version: 3 } } }));
    detail.run('plain', JSON.stringify({ messages: [], roleRun: { role: 'design', brief: 'x', tried: [] } }));
    detail.run('odd', JSON.stringify({ messages: [], roleRun: { agent: { id: 7 } } }));
    old.close();
    let db = sqlitePersistence(path);
    expect((await db.getSession('ran'))!.ranBy).toEqual({ id: 'a1', version: 3 });
    for (const id of ['plain', 'odd']) expect((await db.getSession(id))!.ranBy).toBeUndefined();
    await db.close();
    db = sqlitePersistence(path);
    expect((await db.getSession('ran'))!.ranBy).toEqual({ id: 'a1', version: 3 });
    await db.close();
  });

  it('backfills completion dates once, excludes stopped sessions, and preserves them after restart', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'kestrel-sqlite-')), 'kestrel.db');
    await sqlitePersistence(path).close();
    const old = new DatabaseSync(path);
    old.exec('ALTER TABLE sessions DROP COLUMN completed_at');
    const insert = old.prepare('INSERT INTO sessions (id, title, agent, state, note, created_at, updated_at, last_activity_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    insert.run('done', 'Finished', 'claude', 'done', 'Finished', 1, 90, 50);
    insert.run('stopped', 'Stopped', 'claude', 'done', 'Stopped', 1, 90, 60);
    insert.run('running', 'Working', 'claude', 'running', 'Working', 1, 90, 70);
    old.close();
    let db = sqlitePersistence(path);
    expect((await db.getSession('done'))!.completedAt).toBe(50);
    expect((await db.getSession('stopped'))!.completedAt).toBeUndefined();
    expect((await db.getSession('running'))!.completedAt).toBeUndefined();
    await db.updateSession('done', { state: 'running', lastActivityAt: 100 });
    await db.close();
    db = sqlitePersistence(path);
    expect((await db.getSession('done'))!.completedAt).toBe(50);
    expect((await db.getSession('stopped'))!.completedAt).toBeUndefined();
    await db.close();
  });

  it('loads groups that still carry the removed allow_auto flag, and adds new groups beside them', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'kestrel-sqlite-')), 'kestrel.db');
    await sqlitePersistence(path).close();
    const old = new DatabaseSync(path);
    old.exec('ALTER TABLE groups ADD COLUMN allow_auto INTEGER NOT NULL DEFAULT 0');
    old.prepare('INSERT INTO groups (id, name, auto, created_at, allow_auto) VALUES (?, ?, ?, ?, ?)').run('g1', 'Trusted', 0, 1, 1);
    old.close();

    const db = sqlitePersistence(path);
    await db.insertGroup({ id: 'g2', name: 'New', auto: true, createdAt: 2 });
    expect(await db.listGroups()).toEqual([
      { id: 'g1', name: 'Trusted', auto: false, createdAt: 1, projectId: null },
      { id: 'g2', name: 'New', auto: true, createdAt: 2, projectId: null },
    ]);
    await db.close();
  });

  it('written before pins had a place keeps them in the order they were pinned, and new pins go after', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'kestrel-sqlite-')), 'kestrel.db');
    await sqlitePersistence(path).close();
    const old = new DatabaseSync(path);
    old.exec('DROP TABLE pins; CREATE TABLE pins (kind TEXT NOT NULL, id TEXT NOT NULL, pinned_at INTEGER NOT NULL, PRIMARY KEY (kind, id))');
    const insert = old.prepare('INSERT INTO pins (kind, id, pinned_at) VALUES (?, ?, ?)');
    insert.run('group', 'g', 30);
    insert.run('session', 's', 10);
    insert.run('project', 'p', 20);
    old.close();

    const db = sqlitePersistence(path);
    expect((await db.listPins()).map((p) => p.id)).toEqual(['s', 'p', 'g']);
    await db.putPin({ kind: 'session', id: 'new', pinnedAt: 5 });
    expect((await db.listPins()).map((p) => p.id)).toEqual(['s', 'p', 'g', 'new']);
    await db.close();
  });

  // Closing and reopening the on-disk store can exceed five seconds under parallel CI load.
  it('keeps a reordered pin list across a restart', { timeout: 15_000 }, async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'kestrel-sqlite-')), 'kestrel.db');
    const first = sqlitePersistence(path);
    for (const [i, id] of ['a', 'b', 'c'].entries()) await first.putPin({ kind: 'session', id, pinnedAt: i });
    await first.setPinOrder([{ kind: 'session', id: 'c' }, { kind: 'session', id: 'a' }, { kind: 'session', id: 'b' }]);
    await first.close();

    const again = sqlitePersistence(path);
    expect((await again.listPins()).map((p) => p.id)).toEqual(['c', 'a', 'b']);
    await again.close();
  });

  it('written before tags and pins existed opens with every session untagged and nothing pinned', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'kestrel-sqlite-')), 'kestrel.db');
    await sqlitePersistence(path).close();
    const old = new DatabaseSync(path);
    old.exec('DROP TABLE session_tags; DROP TABLE pins');
    old.prepare("INSERT INTO sessions (id, title, agent, state, note, created_at, updated_at) VALUES ('s1', 'Old', 'claude', 'done', '', 1, 1)").run();
    old.close();

    const db = sqlitePersistence(path);
    expect(await db.listTags()).toEqual([]);
    expect(await db.listPins()).toEqual([]);
    await db.setTags('s1', ['PLAT-1', 'infra']);
    expect(await db.tagsOf('s1')).toEqual(['PLAT-1', 'infra']);
    await db.close();
  });

  it('written before sessions kept an activity time takes its last update as one, so a later move does not change it', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'kestrel-sqlite-')), 'kestrel.db');
    await sqlitePersistence(path).close();
    const old = new DatabaseSync(path);
    old.exec('ALTER TABLE sessions DROP COLUMN last_activity_at');
    old.prepare("INSERT INTO sessions (id, title, agent, state, note, created_at, updated_at) VALUES ('s1', 'Old', 'claude', 'done', '', 1, 7)").run();
    old.close();

    const db = sqlitePersistence(path);
    expect((await db.getSession('s1'))!.lastActivityAt).toBe(7);
    await db.setSessionsGroup(['s1'], null, 30); // a move: the record changes, the activity does not
    expect((await db.getSession('s1'))!.lastActivityAt).toBe(7);
    await db.updateSession('s1', { lastActivityAt: 42 });
    await db.close();
    const again = sqlitePersistence(path);
    expect((await again.getSession('s1'))!.lastActivityAt).toBe(42);
    await again.close();
  });

  it('written before waits existed opens with none, and a wait written to it is there after reopening', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'kestrel-sqlite-')), 'kestrel.db');
    await sqlitePersistence(path).close();
    const old = new DatabaseSync(path);
    old.exec('DROP TABLE session_waits');
    old.prepare("INSERT INTO sessions (id, title, agent, state, note, created_at, updated_at) VALUES ('a', 'A', 'claude', 'running', '', 1, 1), ('b', 'B', 'claude', 'running', '', 1, 1)").run();
    old.prepare("INSERT INTO workstreams (id, name, objective, created_at) VALUES ('w', 'W', '', 1)").run();
    old.close();

    const db = sqlitePersistence(path);
    expect(await db.listWaits()).toEqual([]);
    const wait = { workstreamId: 'w', waiterId: 'a', targetId: 'b', reason: 'the endpoint', createdAt: 3 };
    await db.putWait(wait);
    await db.close();
    const again = sqlitePersistence(path);
    expect(await again.listWaits()).toEqual([wait]);
    await again.close();
  });
  it('written before the rename moves its runs from the workflows table into runs once, read in the new words', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'kestrel-sqlite-')), 'kestrel.db');
    await sqlitePersistence(path).close();
    const parsed = parseWorkflow({ name: 'Fix', start: 'build', stages: { build: { does: { role: 'build' }, prompt: 'Build it.', to: [{ stage: 'end' }] } } }, { roles: BUILT_IN_ROLES, agents: [] });
    if (!parsed.ok) throw new Error(parsed.problem);
    const run = newRun({ id: 'w1', workflow: { id: 'f1', version: 2, name: 'Fix' }, def: parsed.workflow, machine: 'm1', lead: null, project: 'p1', input: { kind: 'session', text: 'Broken.', session: null } }, 5);
    // As a computer from before the rename wrote it: the workflow under `factory` only, in a table called workflows.
    const { workflow: _named, ...written } = runJson(run);
    const old = new DatabaseSync(path);
    old.exec('CREATE TABLE workflows (id TEXT PRIMARY KEY, machine TEXT NOT NULL, factory_id TEXT NOT NULL, state TEXT NOT NULL, updated_at INTEGER NOT NULL, json TEXT NOT NULL); CREATE INDEX workflows_updated ON workflows(updated_at);');
    old.prepare('INSERT INTO workflows (id, machine, factory_id, state, updated_at, json) VALUES (?, ?, ?, ?, ?, ?)').run('w1', 'm1', 'f1', run.state, run.updatedAt, JSON.stringify(written));
    old.close();

    const db = sqlitePersistence(path);
    expect(await db.listRuns()).toEqual([run]);
    await db.close();
    const check = new DatabaseSync(path);
    expect(check.prepare("SELECT name FROM sqlite_master WHERE name = 'workflows'").get()).toBeUndefined();
    check.close();
    const again = sqlitePersistence(path);
    expect(await again.listRuns()).toEqual([run]);
    await again.close();
  });
});
