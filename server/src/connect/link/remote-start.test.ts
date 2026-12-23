// New session on another computer of the account (issue 52; account-sessions.md, "Starting a session on another
// computer, as built"): the laptop's window posts `POST /api/sessions` naming the Mac mini, the laptop asks it
// `session.start` over a sealed channel, and the Mac mini's dispatcher takes a desktop's start exactly as a phone's,
// with the same switch. The new session is listed on the laptop at once, from the answer.
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { makeRepo } from '../../test-repo.ts';
import { existsSync, readdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ModelOption } from '@kestrel/agent-contract';
import { SELECTABLE_AGENTS } from '@kestrel/agent-contract/core';
import { BYPASS_FROM_ELSEWHERE } from '@kestrel/agent-contract/connect';
import { SESSION_ID_SHAPE_REFUSAL, SESSION_ID_TAKEN_REFUSAL } from '@kestrel/agent-contract/core';
import { until } from '../../test-agent.ts';
import { addFolder } from '../../project-store.ts';
import { testTempDir } from '../../test-temp.ts';
import { askStart } from '../../remote-starts/start-elsewhere.ts';
import { account, closeDesks, laptopWindow, remoteSession } from './two-desks.ts';

afterEach(closeDesks);

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** Two computers, the Mac mini with a project the laptop lists as away, and the laptop's window. */
async function withAwayProject() {
  const a = await account();
  await remoteSession(a, 'claude', 1);
  const w = await laptopWindow(a.laptop, true);
  const project = (await a.laptop.workspace.view()).projects.find((p) => p.away)!;
  return { a, w, project };
}

describe.each(SELECTABLE_AGENTS)('a %s session started on another computer from this one', (agent) => {
  it('starts there in the chosen project and mode with the first message and its picture, and is listed here at once', async () => {
    const { a, w, project } = await withAwayProject();
    await a.laptop.workspace.setSessionTimeoutMinutes(75);
    const photo = await w.upload('draft-new', 'screen.png', 'image/png', PNG);
    const sent = await w.post('/api/sessions', { machine: a.mini.id(), agent, projectId: project.id, prompt: 'fix the build', permission: 'auto', draftId: 'draft-new', attachments: [photo.id] });
    expect(sent.status).toBe(201);
    const id = sent.body!.id as string;
    expect(sent.body).toEqual({ id, runsOn: a.mini.id() });

    await a.mini.settle();
    const there = (await a.mini.workspace.state()).sessions.find((s) => s.id === id)!;
    expect(there).toMatchObject({ agent, startedIn: project.elsewhere!.machines[0]!.projectId });
    expect((await a.mini.workspace.storedDetail(id))?.settings?.dispatchedTimeoutMinutes).toBe(75);
    const turn = a.mini.fake.turns.at(-1)!;
    expect(turn.options.permission).toBe('auto');
    expect(turn.text).toBe('fix the build');
    expect(turn.attachments.map((f) => f.name)).toEqual(['screen.png']);

    // Here at once, from the answer, before the service has its head: in the same project, running there.
    const here = (await a.laptop.workspace.view()).sessions.find((s) => s.id === id);
    expect(here).toMatchObject({ runsOn: a.mini.id(), agent, startedIn: project.id });
    // Sent there, so the draft here is gone.
    expect(() => a.laptop.runtime.attachments.draftFiles({ draftId: 'draft-new', ids: [photo.id] })).toThrow(/no longer there/);
  });
});

describe('a New session box aimed at another computer has its folder, group and "/" commands (one account, one view)', () => {
  it('asks about edits on the holder, includes them there and stashes only on that computer', async () => {
    const { a, w, project } = await withAwayProject();
    const repo = makeRepo();
    const theirs = await addFolder(a.mini.workspace, project.elsewhere!.machines[0]!.projectId!, repo);
    const folderId = theirs.folders[0]!.id;
    writeFileSync(join(repo, 'new.txt'), 'edit on the holder');
    const request = { machine: a.mini.id(), projectId: project.id, folderId, agent: 'claude', prompt: 'use this branch', permission: 'ask', startBranch: 'main', startId: randomUUID() };
    const before = (await a.mini.workspace.state()).sessions.length;
    const asked = await w.post('/api/sessions', { ...request, localWork: 'ask' });
    expect(asked).toMatchObject({ status: 200, body: { localWork: { machine: a.mini.id(), projectId: theirs.id, folderId, edits: 1 } } });
    expect((await a.mini.workspace.state()).sessions).toHaveLength(before);
    const question = asked.body!.localWork as { revision: string };
    const sent = await w.post('/api/sessions', { ...request, localWork: { revision: question.revision, local: true } });
    expect(sent).toMatchObject({ status: 201, body: { id: request.startId } });
    await a.mini.settle();
    const session = (await a.mini.workspace.state()).sessions.find(s => s.id === request.startId)!;
    expect(readFileSync(join(session.worktreePath!, 'new.txt'), 'utf8')).toBe('edit on the holder');
    const stashed = await w.post('/api/start-base/stash', { ...question });
    expect(stashed.status).toBe(200);
    expect(existsSync(join(repo, 'new.txt'))).toBe(false);
    expect(execFileSync('git', ['stash', 'list'], { cwd: repo, encoding: 'utf8' })).toContain('Kestrel session');
  });

  it('starts in the folder of that computer picked and lands in the group picked here', async () => {
    const { a, w, project } = await withAwayProject();
    const theirs = await addFolder(a.mini.workspace, project.elsewhere!.machines[0]!.projectId!, testTempDir('kestrel-shop-'));
    const group = await a.laptop.workspace.addGroup('Release');
    const sent = await w.post('/api/sessions', { machine: a.mini.id(), agent: 'claude', projectId: project.id, folderId: theirs.folders[0]!.id, groupId: group.id, prompt: 'in that folder', permission: 'ask' });
    expect(sent.status).toBe(201);
    const id = sent.body!.id as string;
    await a.mini.settle();
    expect((await a.mini.workspace.state()).sessions.find((s) => s.id === id)).toMatchObject({ startedIn: theirs.id, folderId: theirs.folders[0]!.id });
    await until(async () => (await a.laptop.workspace.view()).sessions.find((s) => s.id === id)?.groupId === group.id, 'the session is in the group here');
  });

  it('refuses a group no longer in the sidebar before anything starts there', async () => {
    const { a, w, project } = await withAwayProject();
    const before = (await a.mini.workspace.state()).sessions.length;
    const sent = await w.post('/api/sessions', { machine: a.mini.id(), agent: 'claude', projectId: project.id, groupId: 'gone', prompt: 'hello', permission: 'ask' });
    expect(sent).toMatchObject({ status: 409, body: { error: expect.stringMatching(/no longer in the sidebar/) } });
    expect((await a.mini.workspace.state()).sessions).toHaveLength(before);
  });

  it('offers the "/" commands of that computer’s agent, asked through the funnel', async () => {
    const { a, w, project } = await withAwayProject();
    const theirs = project.elsewhere!.machines[0]!.projectId!;
    const there = await a.mini.runtime.draftSlashCommands('claude', theirs, null);
    const got = await w.get(`/api/agents/claude/slash-commands?machine=${encodeURIComponent(a.mini.id())}&projectId=${encodeURIComponent(project.id)}`);
    expect(got).toEqual({ commands: there });
  });
});

describe.each(SELECTABLE_AGENTS)('the model of a %s session started on another computer', (agent) => {
  it('is the one saved there while it stands, and Default once the user picks Default, though they share the row', async () => {
    const { a, w, project } = await withAwayProject();
    const models: ModelOption[] = [{ id: '', label: 'Default', resolves: 'wren-3' }, { id: 'kite-1', label: 'Kite 1' }, { id: 'wren', label: 'Wren 3', resolves: 'wren-3', former: true }];
    a.mini.runtime.knownModels = async () => ({ models, fromSdk: true });
    await a.mini.workspace.setUiState(JSON.stringify({ remembered: { agent, projectId: null, byAgent: { [agent]: { model: 'wren' } } } }));
    // No model sent is a draft nobody picked one for: what that computer remembers for the agent.
    for (const [model, started] of [[undefined, 'wren'], ['wren', 'wren'], ['', '']] as const) {
      const sent = await w.post('/api/sessions', { machine: a.mini.id(), agent, ...(model !== undefined ? { model } : {}), projectId: project.id, prompt: 'go', permission: 'ask' });
      expect(sent.status).toBe(201);
      await a.mini.settle();
      expect(a.mini.fake.turns.at(-1)!.options.model ?? '').toBe(started);
    }
  });
});

describe('a start asked of a computer on an older Kestrel', () => {
  it('goes again without each field that Kestrel does not take', async () => {
    const asked: Record<string, unknown>[] = [];
    const older = ['timeoutMinutes', 'modelPicked'];
    const held = {
      attempt: async (_op: string, args: Record<string, unknown>) => {
        asked.push(args);
        const unknown = older.find((field) => field in args);
        return unknown ? { ok: false, reached: true, late: false, reason: `session.start takes no ${unknown}.` } : { ok: true, result: { sessionId: 's1' } };
      },
    };
    const args = { text: 'go', agent: 'claude', model: '', modelPicked: true, timeoutMinutes: 30, startId: randomUUID() };
    const went = await askStart({ id: 'm', name: 'Mac mini' } as never, args, { held: held as never });
    expect(went.ok).toBe(true);
    expect(asked).toHaveLength(3);
    expect(asked.at(-1)).toEqual({ text: 'go', agent: 'claude', model: '', startId: args.startId });
  });
});

describe('what a start on another computer refuses', () => {
  it('is refused with that computer’s own words while its switch is off, and nothing starts there', async () => {
    const { a, w, project } = await withAwayProject();
    await a.mini.runtime.remoteStarts.setAllowed(false);
    const before = (await a.mini.workspace.state()).sessions.length;
    const refused = await w.post('/api/sessions', { machine: a.mini.id(), agent: 'claude', projectId: project.id, prompt: 'hello', permission: 'ask' });
    expect(refused).toEqual({ status: 409, body: { error: 'Starting sessions on Mac mini from other devices is off in its Settings.' } });
    expect((await a.mini.workspace.state()).sessions).toHaveLength(before);
  });

  it('sends no picture for a start that computer already says it refuses, and keeps it in the box here', async () => {
    const { a, w, project } = await withAwayProject();
    await a.mini.runtime.remoteStarts.setAllowed(false);
    const photo = await w.upload('draft-off', 'screen.png', 'image/png', PNG);
    const refused = await w.post('/api/sessions', { machine: a.mini.id(), agent: 'claude', projectId: project.id, prompt: 'hello', permission: 'ask', draftId: 'draft-off', attachments: [photo.id] });
    expect(refused).toEqual({ status: 409, body: { error: 'Starting sessions on Mac mini from other devices is off in its Settings.' } });
    const miniDrafts = join((a.mini.runtime.attachments as unknown as { root: string }).root, 'drafts');
    expect(existsSync(miniDrafts) ? readdirSync(miniDrafts) : []).toEqual([]);
    expect(a.laptop.runtime.attachments.draftFiles({ draftId: 'draft-off', ids: [photo.id] })).toHaveLength(1);
  });

  it('names a computer that cannot be reached, and holds nothing for it', async () => {
    const { a, w, project } = await withAwayProject();
    await a.mini.desk.setEnabled(false);
    const refused = await w.post('/api/sessions', { machine: a.mini.id(), agent: 'claude', projectId: project.id, prompt: 'hello', permission: 'ask' });
    expect(refused.status).toBe(503);
    expect(refused.body?.error).toMatch(/^Mac mini cannot be reached, so nothing was done there\./);
  });

  it('never starts in Bypass, nor in a mode other than Manual or Auto, and asks nothing of the other computer', async () => {
    const { a, w, project } = await withAwayProject();
    const before = (await a.mini.workspace.state()).sessions.length;
    expect(await w.post('/api/sessions', { machine: a.mini.id(), agent: 'claude', projectId: project.id, prompt: 'hello', permission: 'bypass' })).toEqual({ status: 409, body: { error: BYPASS_FROM_ELSEWHERE } });
    expect(await w.post('/api/sessions', { machine: a.mini.id(), agent: 'claude', projectId: project.id, prompt: 'hello', permission: 'plan' })).toEqual({ status: 409, body: { error: 'A session on Mac mini starts in Manual or Auto from here.' } });
    expect((await a.mini.workspace.state()).sessions).toHaveLength(before);
  });

  it('refuses a file that is not a picture, a project that computer does not have, and a computer not of the account', async () => {
    const { a, w } = await withAwayProject();
    const notes = await w.upload('draft-notes', 'run.sh', 'text/x-sh', Buffer.from('echo hi'));
    expect((await w.post('/api/sessions', { machine: a.mini.id(), agent: 'claude', projectId: null, prompt: 'hello', permission: 'ask', draftId: 'draft-notes', attachments: [notes.id] })).body?.error).toBe('Only pictures can go with a message to a session on Mac mini. run.sh is not one.');
    const mine = await a.laptop.workspace.addProject({ id: 'mine', name: 'Mine', path: '/repos/mine', isGit: true });
    expect((await w.post('/api/sessions', { machine: a.mini.id(), agent: 'claude', projectId: mine.id, prompt: 'hello', permission: 'ask' })).body?.error).toBe('Mac mini does not have Mine. Clone it there first, or pick a project it has.');
    expect((await w.post('/api/sessions', { machine: 'not-a-computer', agent: 'claude', projectId: null, prompt: 'hello', permission: 'ask' })).status).toBe(409);
  });
});

describe('the computers a New session may run on', () => {
  it('lists the account’s other computers, and what each offers when asked', async () => {
    const { a, w } = await withAwayProject();
    expect(await w.get('/api/start-computers')).toEqual({ computers: [{ id: a.mini.id(), name: 'Mac mini' }] });
    const offered = (await w.get(`/api/start-computers/${a.mini.id()}`)) as { ok: boolean; choices: { allowed: boolean; providers: { agent: string }[] } };
    expect(offered.ok).toBe(true);
    expect(offered.choices.allowed).toBe(true);
    expect(offered.choices.providers.map((p) => p.agent)).toEqual(expect.arrayContaining(['claude']));
    await a.mini.runtime.remoteStarts.setAllowed(false);
    expect(await w.get(`/api/start-computers/${a.mini.id()}`)).toMatchObject({ ok: true, choices: { allowed: false, refusal: 'Starting sessions on Mac mini from other devices is off in its Settings.' } });
  });

  it('answers from what the computer published, at once and with it out of reach', async () => {
    const { a, w } = await withAwayProject();
    const live = (await w.get(`/api/start-computers/${a.mini.id()}`)) as { ok: true; choices: Record<string, unknown> };
    // What the Mac mini holds on the account, as this computer's copy has it; then the Mac mini goes away.
    const offers = { ...live.choices, here: 'Mac mini (published)' } as never;
    await a.laptop.workspace.accountOffers.apply({ offers: [{ machine: { id: a.mini.id(), name: 'Mac mini' }, made: 1, offers }], gone: [], members: [a.mini.id()], whole: true, mark: null });
    await a.mini.desk.setEnabled(false);
    expect(await w.get(`/api/start-computers/${a.mini.id()}`)).toMatchObject({ ok: true, choices: { here: 'Mac mini (published)' } });
  });

  it('says a computer that cannot be reached cannot be asked', async () => {
    const { a, w } = await withAwayProject();
    await a.mini.desk.setEnabled(false);
    await until(async () => ((await w.get(`/api/start-computers/${a.mini.id()}`)) as { ok: boolean }).ok === false, 'the Mac mini is out of reach');
    expect(await w.get(`/api/start-computers/${a.mini.id()}`)).toEqual({ ok: false, reason: 'Mac mini cannot be reached now.' });
  });
});

// Item 81: Matt started a session on a worker node from his Mac; the first answer came after the Mac gave up, the
// node carried on, and the second Enter made a second session. A start carries an id, is waited for as long as a
// start takes, is asked again with the same id when late, and the other computer answers a repeat with the same session.
describe('a start on another computer is asked once and happens once', () => {
  /** The Mac mini accepts each start only after `ms`, as a cold node's first start does. */
  function slowStarts(a: Awaited<ReturnType<typeof account>>, ms: number): () => number {
    const real = a.mini.runtime.start.bind(a.mini.runtime);
    let starts = 0;
    a.mini.runtime.start = async (req) => {
      starts++;
      await new Promise((resolve) => setTimeout(resolve, ms));
      return real(req);
    };
    return () => starts;
  }
  const sessionsOn = async (d: { workspace: { state: () => Promise<{ sessions: { id: string }[] }> } }) => (await d.workspace.state()).sessions.map((s) => s.id);

  it('a start answered after the wait makes one session, and this computer ends up showing it', async () => {
    const a = await account();
    const w = await laptopWindow(a.laptop, true, { startTimeoutMs: 300 });
    const before = await sessionsOn(a.mini);
    const asked = slowStarts(a, 450);
    const sent = await w.post('/api/sessions', { machine: a.mini.id(), agent: 'claude', projectId: null, prompt: 'hello', permission: 'ask', startId: randomUUID() });
    expect(sent.status).toBe(201);
    const id = sent.body!.id as string;
    await a.mini.settle();
    expect((await sessionsOn(a.mini)).filter((s) => !before.includes(s))).toEqual([id]);
    // The retry waited for the first, which it found under way: one start.
    expect(asked()).toBe(1);
    expect((await a.laptop.workspace.view()).sessions.some((s) => s.id === id)).toBe(true);
  });

  it('the same id asked twice makes one session; no id behaves as before', async () => {
    const a = await account();
    const w = await laptopWindow(a.laptop, true);
    const startId = randomUUID();
    const body = { machine: a.mini.id(), agent: 'claude', projectId: null, prompt: 'hello', permission: 'ask', startId };
    const first = await w.post('/api/sessions', body);
    const second = await w.post('/api/sessions', body);
    expect(first.status).toBe(201);
    // Made there with the id made here (Option A), and a repeat answers that same session.
    expect(first.body!.id).toBe(startId);
    expect(second.body).toEqual(first.body);
    await a.mini.settle();
    expect((await sessionsOn(a.mini)).filter((id) => id === first.body!.id)).toHaveLength(1);

    // An older device sends no id: each start is a start.
    const count = (await sessionsOn(a.mini)).length;
    const ask = () => a.laptop.desk.remote.ask(a.mini.id(), 'session.start', { text: 'old device', mode: 'ask' });
    const [x, y] = [await ask(), await ask()];
    expect(x.ok && y.ok).toBe(true);
    expect((x as { result: { sessionId: string } }).result.sessionId).not.toBe((y as { result: { sessionId: string } }).result.sessionId);
    await a.mini.settle();
    expect(await sessionsOn(a.mini)).toHaveLength(count + 2);
  });

  it('late every time: says it may have started there, and it then starts once', async () => {
    const a = await account();
    const w = await laptopWindow(a.laptop, true, { startTimeoutMs: 200 });
    const before = await sessionsOn(a.mini);
    slowStarts(a, 700);
    const sent = await w.post('/api/sessions', { machine: a.mini.id(), agent: 'claude', projectId: null, prompt: 'hello', permission: 'ask', startId: randomUUID() });
    expect(sent).toEqual({ status: 504, body: { error: 'Mac mini did not answer in time. If the session started there it will show in the sidebar.' } });
    await until(async () => (await sessionsOn(a.mini)).length > before.length, 'it starts there after all');
    await a.mini.settle();
    expect((await sessionsOn(a.mini)).filter((s) => !before.includes(s))).toHaveLength(1);
  });
});

// Option A (Matt, 2026-11-28): the starting device makes the session's id, so the session is listed and open here
// before that computer answers, under the id it will have there.
describe('a start on another computer is listed here before it is answered', () => {
  const ids = async (d: { workspace: { view: () => Promise<{ sessions: { id: string }[] }> } }) => (await d.workspace.view()).sessions.map((s) => s.id);

  it('is listed here under its own id at once, and that computer makes it with that id', async () => {
    const a = await account();
    const w = await laptopWindow(a.laptop, true);
    const real = a.mini.runtime.start.bind(a.mini.runtime);
    let letGo!: () => void;
    const held = new Promise<void>((resolve) => (letGo = resolve));
    a.mini.runtime.start = async (req) => {
      await held;
      return real(req);
    };
    const startId = randomUUID();
    const sent = w.post('/api/sessions', { machine: a.mini.id(), agent: 'codex', projectId: null, prompt: 'fix the build\nand the tests', permission: 'ask', startId });
    await until(async () => (await ids(a.laptop)).includes(startId), 'the row is listed before the answer');
    const row = (await a.laptop.workspace.view()).sessions.find((s) => s.id === startId)!;
    expect(row).toMatchObject({ runsOn: a.mini.id(), agent: 'codex', title: 'fix the build', state: 'running' });
    expect((await a.mini.workspace.state()).sessions.some((s) => s.id === startId)).toBe(false);

    letGo();
    expect(await sent).toEqual({ status: 201, body: { id: startId, runsOn: a.mini.id() } });
    await a.mini.settle();
    expect((await a.mini.workspace.state()).sessions.find((s) => s.id === startId)).toMatchObject({ agent: 'codex' });
    expect((await ids(a.laptop)).filter((id) => id === startId)).toHaveLength(1);
  });

  it('a refused start takes its row back', async () => {
    const { a, w, project } = await withAwayProject();
    await a.mini.runtime.remoteStarts.setAllowed(false);
    const startId = randomUUID();
    const refused = await w.post('/api/sessions', { machine: a.mini.id(), agent: 'claude', projectId: project.id, prompt: 'hello', permission: 'ask', startId });
    expect(refused.status).toBe(409);
    expect(await ids(a.laptop)).not.toContain(startId);
  });

  it('a start not answered after the retry takes its row back, and its own head lists it when it did start', async () => {
    const a = await account();
    const w = await laptopWindow(a.laptop, true, { startTimeoutMs: 150 });
    const real = a.mini.runtime.start.bind(a.mini.runtime);
    a.mini.runtime.start = async (req) => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      return real(req);
    };
    const startId = randomUUID();
    const sent = await w.post('/api/sessions', { machine: a.mini.id(), agent: 'claude', projectId: null, prompt: 'hello', permission: 'ask', startId });
    expect(sent.status).toBe(504);
    expect(await ids(a.laptop)).not.toContain(startId);

    await until(async () => (await a.mini.workspace.state()).sessions.some((s) => s.id === startId), 'it starts there after all');
    await a.mini.settle();
    await a.mini.desk.held!.run();
    await a.laptop.desk.replica!.run();
    await until(async () => (await ids(a.laptop)).includes(startId), 'its own head lists it');
  });

  it('a computer from before, which makes an id of its own: the row moves to the id it answered with', async () => {
    const a = await account();
    const w = await laptopWindow(a.laptop, true);
    const real = a.mini.runtime.start.bind(a.mini.runtime);
    a.mini.runtime.start = ({ id: _given, ...req }) => real(req);
    const startId = randomUUID();
    const sent = await w.post('/api/sessions', { machine: a.mini.id(), agent: 'claude', projectId: null, prompt: 'hello', permission: 'ask', startId });
    expect(sent.status).toBe(201);
    const theirs = sent.body!.id as string;
    expect(theirs).not.toBe(startId);
    const listed = await ids(a.laptop);
    expect(listed).toContain(theirs);
    expect(listed).not.toContain(startId);
  });
});

describe('an id given with a start is checked by the computer that makes the session', () => {
  it('refuses one not in the shape ids are made in, and one that names another session there', async () => {
    const a = await account();
    const taken = await remoteSession(a, 'claude', 1);
    const ask = (startId: string) => a.laptop.desk.remote.ask(a.mini.id(), 'session.start', { text: 'hello', mode: 'ask', startId });
    const count = (await a.mini.workspace.state()).sessions.length;

    const bad = await ask('draft-1');
    expect(bad).toMatchObject({ ok: false });
    expect(JSON.stringify(bad)).toContain(SESSION_ID_SHAPE_REFUSAL);
    const used = await ask(taken.id);
    expect(used).toMatchObject({ ok: false });
    expect(JSON.stringify(used)).toContain(SESSION_ID_TAKEN_REFUSAL);
    expect((await a.mini.workspace.state()).sessions).toHaveLength(count);

    // A good one is used as it is.
    const fresh = randomUUID();
    const made = await ask(fresh);
    expect(made).toMatchObject({ ok: true, result: { sessionId: fresh } });
  });
});

// Issue 126: the session's page is open from Enter, and what it reads beside the conversation was asked of that
// computer before it had made the session, which refused ("That session is no longer in Kestrel."). Such a read waits
// until the start is answered, and is then asked there.
describe.each(SELECTABLE_AGENTS)('a %s session read while it is still being made on another computer', (agent) => {
  it('is asked there only once the start is answered, and answered as for any session there', async () => {
    const a = await account();
    const w = await laptopWindow(a.laptop, true);
    const real = a.mini.runtime.start.bind(a.mini.runtime);
    let arrived!: () => void;
    const startArrived = new Promise<void>((resolve) => (arrived = resolve));
    let letGo!: () => void;
    const held = new Promise<void>((resolve) => (letGo = resolve));
    a.mini.runtime.start = async (req) => {
      arrived();
      await held;
      return real(req);
    };
    // Told when a read waits for the start to be made, rather than going to the Mac mini at once.
    const account_ = a.laptop.workspace.account;
    const made = account_.made.bind(account_);
    let waiting!: () => void;
    const waits = new Promise<void>((resolve) => (waiting = resolve));
    account_.made = (id) => {
      waiting();
      return made(id);
    };
    const startId = randomUUID();
    const sent = w.post('/api/sessions', { machine: a.mini.id(), agent, projectId: null, prompt: 'fix the build', permission: 'ask', startId });
    await startArrived;

    const context = w.call('GET', `/api/sessions/${startId}/context`);
    // Answered before the start was, it was asked too early: say what it answered.
    await Promise.race([waits, context.then((r) => Promise.reject(new Error(`answered while being made: ${r.status} ${JSON.stringify(r.body)}`)))]);

    letGo();
    expect(await sent).toEqual({ status: 201, body: { id: startId, runsOn: a.mini.id() } });
    const answer = await context;
    expect(answer.status).toBe(200);
    await a.mini.settle();
  });
});
