import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { sqlitePersistence } from '../persistence/sqlite.ts';
import { SessionRuntime } from '../runtime.ts';
import { FakeAgents, quiesce } from '../test-agent.ts';
import type { AccountHead } from '@kestrel/agent-contract/computers';
import { ROLE_REQUEST } from '@kestrel/setup';
import { Workspace } from '../workspace.ts';

describe.each(['memory', 'sqlite'])('onboarding sessions in %s', storage => {
  test('setup creates one real project once and preserves an archive', async () => {
    const db = storage === 'memory' ? memoryPersistence() : sqlitePersistence(':memory:');
    try {
      const ws = new Workspace(db, Date.now, true);
      expect(await ws.onboarding.read()).toEqual({ step: 'welcome' });
      const first = await ws.onboarding.save('complete');
      expect(await ws.onboarding.save('complete')).toEqual({ step: 'complete' });
      const { projects, sessions } = await ws.state();
      expect(projects.map(p => p.name)).toEqual(['Kestrel Onboarding']);
      expect(first.newGuideId).toBe(projects[0]!.id);
      expect(sessions).toHaveLength(7);
      for (const s of sessions) {
        expect(s.startedIn).toBe(projects[0]!.id);
        expect(s.purpose).toBe('onboarding');
        const detail = await ws.storedDetail(s.id);
        expect(detail?.agentSessionId).toBeUndefined();
        expect(detail?.messages.map(m => m.author)).toEqual(['you', 'agent', 'you', 'agent']);
        expect(detail?.messages[0]!.text.length).toBeGreaterThan(200);
        expect(detail?.messages.at(-1)?.question?.choices).toHaveLength(2);
      }
      await ws.setArchived('project', projects[0]!.id, true);
      await ws.onboarding.save('welcome');
      await ws.onboarding.save('complete');
      expect((await ws.state()).projects).toHaveLength(0);
    } finally { await db.close(); }
  });

  test('an upgrade, Settings replay and direct completion cannot create a guide', async () => {
    const db = storage === 'memory' ? memoryPersistence() : sqlitePersistence(':memory:');
    try {
      const ws = new Workspace(db, Date.now, true);
      await ws.onboarding.save('complete');
      const upgraded = new Workspace(db, Date.now, true);
      expect(await upgraded.onboarding.read()).toEqual({ step: 'complete' });
      await upgraded.onboarding.save('welcome');
      await upgraded.onboarding.save('complete');
      expect(await db.isEmpty()).toBe(true);
    } finally { await db.close(); }
  });

  test('an existing workspace without setup progress cannot seed through Run setup', async () => {
    const db = storage === 'memory' ? memoryPersistence() : sqlitePersistence(':memory:');
    try {
      const ws = new Workspace(db, Date.now, true);
      await ws.addProject({ id: 'existing', name: 'Existing' });
      expect(await ws.onboarding.read()).toEqual({ step: 'complete' });
      await ws.onboarding.save('welcome');
      await ws.onboarding.save('complete');
      expect((await ws.state()).projects.map(p => p.id)).toEqual(['existing']);
      expect(await db.listSessions()).toHaveLength(0);
    } finally { await db.close(); }
  });

  test('first-run eligibility survives restart and is consumed even if seeding was skipped', async () => {
    const db = storage === 'memory' ? memoryPersistence() : sqlitePersistence(':memory:');
    try {
      const ws = new Workspace(db, Date.now, true);
      await ws.onboarding.read();
      await ws.onboarding.save('projects');
      await ws.addProject({ id: 'own', name: 'Kestrel Onboarding' });
      const again = new Workspace(db, Date.now, true);
      await again.onboarding.save('complete');
      await again.removeProject('own');
      await again.onboarding.save('welcome');
      await again.onboarding.save('complete');
      expect(await db.isEmpty()).toBe(true);
    } finally { await db.close(); }
  });

  test('the first wizard can resume and finish once, even with concurrent Finish requests', async () => {
    const db = storage === 'memory' ? memoryPersistence() : sqlitePersistence(':memory:');
    try {
      const original = new Workspace(db, Date.now, true);
      await original.onboarding.read();
      await original.onboarding.save('projects');
      await original.addProject({ id: 'own', name: 'My project' });
      const resumed = new Workspace(db, Date.now, true);
      expect(await resumed.onboarding.read()).toEqual({ step: 'projects' });
      const results = await Promise.all([resumed.onboarding.save('complete'), resumed.onboarding.save('complete')]);
      expect(results.filter(r => r.newGuideId)).toHaveLength(1);
      expect(await db.listSessions()).toHaveLength(7);
    } finally { await db.close(); }
  });

  test('equal creation times use the lower device id, keeping unrelated projects and sessions', async () => {
    const db = storage === 'memory' ? memoryPersistence() : sqlitePersistence(':memory:');
    try {
      const ws = new Workspace(db, Date.now, true);
      await ws.onboarding.read();
      await ws.onboarding.save('complete');
      const oldest = Math.min(...(await db.listSessions()).map(s => s.createdAt));
      await ws.addProject({ id: 'personal', name: 'Personal' });
      await ws.addSession({ id: 'keep', title: 'Personal work', agent: 'claude', startedIn: 'personal' });
      const read = async (device: string) => {
        const head: AccountHead = {
          id: device + '-guide', runsOn: device, title: 'Guide', guide: 'onboarding', agent: 'claude', state: 'done', note: '',
          project: { id: device + '-project', name: 'Guide' }, repos: [], filing: 'landed', branch: null, request: null,
          createdAt: oldest, updatedAt: oldest, lastActivityAt: oldest, messages: 4, chunks: 1,
        };
        await ws.account.apply({ here: 'b', heads: [{ machine: { id: device, name: device }, head }], gone: [], members: [device], whole: true, mark: null });
      };
      await read('c');
      expect(await db.listSessions()).toHaveLength(8);
      await read('a');
      expect((await db.listSessions()).map(s => s.id)).toEqual(['keep']);
      expect((await db.listProjects()).map(p => p.id)).toEqual(['personal']);
    } finally { await db.close(); }
  });

  test('a confirmed role request sends the connected model lists to the agent, without adding them to the transcript', async () => {
    const db = storage === 'memory' ? memoryPersistence() : sqlitePersistence(':memory:');
    const ws = new Workspace(db, Date.now, true);
    const fake = new FakeAgents();
    const runtime = new SessionRuntime(ws, {
      codex: { ...fake.adapter(), agent: 'codex', models: async () => ({ fromSdk: true, models: [{ id: 'test-model', label: 'Test' }] }) },
      claude: { ...fake.adapter(), agent: 'claude' },
    }, mkdtempSync(join(tmpdir(), 'guide-')));
    try {
      await ws.onboarding.read();
      await ws.onboarding.save('complete');
      const { id } = (await ws.state()).sessions.find(s => s.title === 'Models & roles')!;
      await runtime.reply(id, ROLE_REQUEST, {}, { agent: 'codex', confirmUsage: true });
      await runtime.idle(id);
      const prompt = fake.starts[0]!.prompt;
      expect(prompt).toContain('"codex":["test-model"]');
      expect(prompt).toContain('"claude":[""]');
      expect(prompt).toContain('kestrel-roles');
      expect(prompt).toContain('exactly one model per listed provider');
      expect((await runtime.snapshot(id))?.messages?.find(m => m.text === ROLE_REQUEST)).toBeDefined();
      await quiesce(ws, fake);
    } finally {
      await runtime.shutdown();
      await db.close();
    }
  });

  test('only a confirmed reply starts the chosen agent, with all sample turns exactly once', async () => {
    const db = storage === 'memory' ? memoryPersistence() : sqlitePersistence(':memory:');
    const ws = new Workspace(db, Date.now, true);
    const fake = new FakeAgents();
    const dataDir = mkdtempSync(join(tmpdir(), 'guide-'));
    const runtime = new SessionRuntime(ws, { codex: { ...fake.adapter(), agent: 'codex' } }, dataDir);
    await ws.onboarding.read();
    await ws.onboarding.save('complete');
    const { id } = (await ws.state()).sessions[0]!;
    const original = (await ws.storedDetail(id))!.messages;
    expect((await runtime.snapshot(id))?.messages).toEqual(original);
    expect(fake.starts).toHaveLength(0);
    await expect(runtime.reply(id, 'why?')).rejects.toThrow(/Confirm provider usage/);
    await expect(runtime.reply(id, 'why?', {}, { fromAgent: true, confirmUsage: true })).rejects.toThrow();
    const opts = { agent: 'codex' as const, confirmUsage: true };
    fake.unavailable = 'Sign in first';
    await expect(runtime.reply(id, 'why?', {}, opts)).rejects.toThrow('Sign in first');
    expect(fake.starts).toHaveLength(0);
    expect((await ws.storedDetail(id))!.messages).toEqual(original);
    fake.unavailable = null;
    await runtime.reply(id, 'My real question', {}, opts);
    await runtime.idle(id);
    expect(fake.starts).toHaveLength(1);
    const prompt = fake.starts[0]!.prompt;
    for (const m of original) expect(prompt).toContain(JSON.stringify(m.text));
    expect(prompt).toContain(JSON.stringify(original.at(-1)!.question));
    expect(prompt.endsWith('My real question')).toBe(true);
    expect((await ws.state()).sessions.find(s => s.id === id)).toMatchObject({ agent: 'codex', purpose: 'onboarding-live' });
    await runtime.reply(id, 'Second question');
    await runtime.idle(id);
    expect(fake.starts).toHaveLength(1);
    expect(fake.turns[1]!.text).toBe('Second question');
    await quiesce(ws, fake);
    await runtime.shutdown();
    const again = new SessionRuntime(ws, { codex: { ...fake.adapter(), agent: 'codex' } }, dataDir);
    expect((await again.snapshot(id))?.messages?.slice(0, 4)).toEqual(original);
    await again.reply(id, 'After restart');
    await again.idle(id);
    expect(fake.resumes).toHaveLength(1);
    expect(fake.turns.at(-1)?.text).toBe('After restart');
    await quiesce(ws, fake);
    await again.shutdown();
    await db.close();
  });
});
