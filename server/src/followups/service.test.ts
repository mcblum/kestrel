import { describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import type { WorkspaceState } from '@kestrel/agent-contract/core';
import { followupForMoment, followupId, followupsView, itemPrompt, type FollowupEntry } from '@kestrel/factories';
import { LIST_IS_FULL, FollowupsService, type FollowupSaved } from './service.ts';
import { FollowupBook } from './book.ts';
import { followupsRoute } from './routes.ts';
import { followupTools } from './agent-tools.ts';
import { changeChecklist } from './edit.ts';

const session = (id: string, title: string, landedIn: string | null = 'p1') => ({ id, title, landedIn, startedIn: null });

function setup() {
  const settings = memoryPersistence();
  let state = { projects: [{ id: 'p1' }], sessions: [session('s1', 'Release preparation'), session('s2', 'Desktop smoke test')], archived: { sessions: [session('s3', 'Old')] } };
  const changes = new Set<() => void>();
  const saves = new Set<(saved: FollowupSaved) => void>();
  const deps = {
    settings,
    book: new FollowupBook(settings),
    // The account's view adds what other computers have: here one session archived on another computer.
    workspace: { state: async () => state as unknown as WorkspaceState,
      view: async () => ({ ...state, archived: { sessions: [...state.archived.sessions, session('s-elsewhere', 'Archived elsewhere')] } }) as unknown as WorkspaceState,
      onChange: (l: () => void) => { changes.add(l); return () => changes.delete(l); } },
    runtime: { onFollowup: (l: (saved: FollowupSaved) => void) => { saves.add(l); return () => saves.delete(l); } },
  };
  const service = new FollowupsService(deps);
  const save = async (saved: FollowupSaved) => {
    const { sessionId, turn, replyId, followup } = saved;
    await settings.putDetail(sessionId, { files: [], agentOutput: '', kestrelTools: 'unknown', messages: [
      { author: 'you', id: turn, text: 'Plan?', time: '', followup, followupCreatedAt: 1000 },
      { author: 'agent', id: replyId ?? 'r1', text: 'Merge in order.', time: '' },
    ] });
    for (const l of saves) l(saved);
    await new Promise((r) => setTimeout(r, 0));
  };
  const rename = (id: string, title: string) => {
    state = { ...state, sessions: state.sessions.map((s) => s.id === id ? { ...s, title } : s) };
    for (const l of changes) l();
  };
  const addSession = (id: string) => {
    state = { ...state, sessions: [...state.sessions, session(id, 'Arrived session')] };
    for (const listener of changes) listener();
  };
  return { service, deps, save, rename, settings, addSession };
}

const merge = { title: 'Release merge order', items: [{ text: 'Merge the schema migration', checked: false }, { text: 'Merge the server changes', checked: false }] };

describe('FollowupsService', () => {
  it('archives the pinned followup by id and keeps it archived across reloads until restored', async () => {
    const { service, deps, save } = setup();
    await save({ sessionId: 's1', turn: 'turn', replyId: 'r1', followup: merge });
    const source = followupId('s1', 'turn');
    const manual = (await service.saveManual(null, merge)).pinned!;
    for (const id of [source, manual]) {
      await service.setPinned(id);
      const route = (lists: FollowupsService, archived: boolean) =>
        followupsRoute(['api', 'followups', 'archive'], 'PUT', async () => ({ id, archived }), lists);
      const archived = await route(service, true);
      const reloaded = new FollowupsService(deps);
      const view = await reloaded.view();
      expect(archived).toEqual({ status: 200, body: view });
      expect(view.pinned).toBe([source, manual].find((other) => other !== id));
      expect(view.rows.filter(row => row.followupArchived).map(row => row.id)).toEqual([id]);
      await route(reloaded, false);
      expect((await reloaded.view()).rows.every(row => !row.followupArchived)).toBe(true);
      reloaded.close();
    }
  });

  it('passes the pin of an archived followup to the next one listed, and leaves a pin on another alone', async () => {
    const { service } = setup();
    for (const title of ['Oldest', 'Middle', 'Newest']) {
      await service.saveManual(null, { ...merge, title });
      await new Promise((r) => setTimeout(r, 2));
    }
    const id = async (title: string) => (await service.view()).rows.find((row) => row.title === title)!.id;
    const archive = async (title: string, followupArchived = true) => service.patch({ id: await id(title) }, { followupArchived }, false);
    const pinned = async () => { const { rows, pinned: at } = await service.view(); return rows.find((row) => row.id === at)?.title ?? null; };
    await service.setPinned(await id('Middle'));
    await archive('Newest');
    expect(await pinned()).toBe('Middle');
    await archive('Newest', false);
    await archive('Middle');
    expect(await pinned()).toBe('Oldest');
    await archive('Oldest');
    expect(await pinned()).toBe('Newest');
    // With none left nothing is shown; restoring the last one shows it again.
    await archive('Newest');
    expect(await pinned()).toBeNull();
    await archive('Newest', false);
    expect(await pinned()).toBe('Newest');
  });

  it('keeps an archived list out of active results when an older refresh finishes late', async () => {
    const { service, deps, save, rename } = setup();
    for (const sessionId of ['s1', 's2']) {
      await save({ sessionId, turn: 't1', replyId: 'r1', followup: merge });
    }
    const id = followupId('s1', 't1');
    const sibling = followupId('s2', 't1');
    await service.view();
    const workspace = await deps.workspace.view();
    let release!: () => void;
    const delayed = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const reading = new Promise<void>(resolve => { started = resolve; });
    vi.spyOn(deps.workspace, 'view').mockImplementationOnce(async () => {
      started();
      await delayed;
      return workspace;
    });
    const active = (json: string) => (JSON.parse(json) as Awaited<ReturnType<typeof service.view>>)
      .rows.filter(row => !row.followupArchived).map(row => row.id);
    const pushes: string[][] = [];
    service.onChange(json => pushes.push(active(json)));
    rename('s1', 'Source');
    const pending = service.viewJson();
    await reading;
    await service.patch({ id }, { followupArchived: true }, false);
    release();
    expect(active(await pending)).toEqual([sibling]);
    expect(pushes).toEqual([[sibling]]);
    expect(active(await new FollowupsService(deps).viewJson())).toEqual([sibling]);
  });

  it('creates and pins a standalone checklist, then keeps edits and checks across a restart', async () => {
    const { service, deps } = setup();
    const created = await followupsRoute(['api', 'followups'], 'POST', async () => merge, service);
    const view = await service.view();
    const id = view.rows[0]!.id;
    expect(created).toMatchObject({ status: 201, body: { pinned: id } });
    expect(view.rows[0]).toMatchObject({ ...merge, sessionId: null });
    const edit = { ...merge, title: 'Before release' };
    await service.saveManual(id, { original: merge, edit });
    await service.saveManual(id, { item: 0, checked: true });
    await expect(service.saveManual(id, { original: edit, edit: merge })).rejects.toThrow('changed');
    const again = new FollowupsService(deps);
    expect(await again.view()).toMatchObject({ pinned: id, rows: [{ title: edit.title, items: [{ checked: true }, { checked: false }] }] });
    expect(await again.saveManual(id, { followupArchived: true })).toMatchObject({ pinned: null });
    await expect(again.saveManual(null, { title: '', items: [] })).rejects.toThrow();
    expect((await again.view()).rows).toHaveLength(1);
  });

  it('lets an item whose session was archived be started again, and keeps the item of a live session', async () => {
    const { service } = setup();
    await followupsRoute(['api', 'followups'], 'POST', async () => merge, service);
    const id = (await service.view()).rows[0]!.id;
    const outline = merge.items.map(entry => [entry.text, 0]);
    await service.saveManual(id, { item: 0, launchKey: 'k0', outline });
    await service.saveManual(id, { item: 1, launchKey: 'k1', outline });
    // s3 is archived: its item goes to the new session.
    await service.saveManual(id, { launchKey: 'k0', launchedSessionId: 's3' });
    await service.saveManual(id, { launchKey: 'k0', launchedSessionId: 's9' });
    await expect(service.saveManual(id, { launchKey: 'k0', launchedSessionId: 'later', expectSession: 's3' })).rejects.toThrow('another session');
    // s1 is live: the item stays with it.
    await service.saveManual(id, { launchKey: 'k1', launchedSessionId: 's1' });
    await expect(service.saveManual(id, { launchKey: 'k1', launchedSessionId: 's9' })).rejects.toThrow('already has an assigned session');
    expect((await service.view()).rows[0]!.items.map(item => item.launchedSessionId)).toEqual(['s9', 's1']);
  });

  it('checks or starts the item that was meant when two say the same and were put in another order', async () => {
    const { service } = setup();
    const twins = { title: 'Release', items: [{ text: 'Verify deployment', checked: false, context: 'Staging.' }, { text: 'Verify deployment', checked: false, context: 'Production.' }] };
    await followupsRoute(['api', 'followups'], 'POST', async () => twins, service);
    const row = (await service.view()).rows[0]!;
    const seen = { item: 0, outline: row.items.map((entry) => [entry.text, entry.depth ?? 0]), expectKey: row.items[0]!.key };
    await service.saveManual(row.id, { original: row, edit: { title: row.title, items: [row.items[1], row.items[0]] }, itemOrigins: [1, 0] });
    const now = async () => (await service.view()).rows[0]!.items;
    expect((await now()).map((i) => i.key)).toEqual([row.items[1]!.key, row.items[0]!.key]);

    await expect(service.saveManual(row.id, { ...seen, checked: true })).rejects.toThrow('The checklist changed.');
    await expect(service.saveManual(row.id, { ...seen, launchKey: 'k', expectSession: null })).rejects.toThrow('The checklist changed.');
    expect((await now()).map((i) => [i.checked, i.launchKey])).toEqual([[false, undefined], [false, undefined]]);
    await service.saveManual(row.id, { ...seen, item: 1, checked: true });
    expect((await now()).map((i) => [i.context, i.checked])).toEqual([['Production.', false], ['Staging.', true]]);
  });

  it('frees an item whose session was archived on another computer', async () => {
    const { service } = setup();
    await followupsRoute(['api', 'followups'], 'POST', async () => merge, service);
    const id = (await service.view()).rows[0]!.id;
    await service.saveManual(id, { item: 0, launchKey: 'k0', outline: merge.items.map(entry => [entry.text, 0]) });
    await service.saveManual(id, { launchKey: 'k0', launchedSessionId: 's-elsewhere' });
    await service.saveManual(id, { launchKey: 'k0', launchedSessionId: 's9' });
    expect((await service.view()).rows[0]!.items[0]!.launchedSessionId).toBe('s9');
  });

  it('protects an assignment before its session arrives, including before creating another session', async () => {
    const { service, save, addSession } = setup();
    await save({ sessionId: 's1', turn: 'turn', replyId: 'reply', followup: {
      title: 'Release', items: [{ text: 'Verify', checked: false, launchKey: 'key', launchedSessionId: 'arriving' }],
    } });
    const row = (await service.view()).rows[0]!;
    const replacement = { launchKey: 'key', launchedSessionId: 'replacement', expectSession: 'arriving' };
    await expect(service.patch(row, { item: 0, outline: [['Verify', 0]], launchKey: 'key', expectSession: 'arriving' })).rejects.toThrow('already has an assigned session');
    await expect(service.patch(row, replacement)).rejects.toThrow('already has an assigned session');
    addSession('arriving');
    await expect(service.patch(row, replacement)).rejects.toThrow('already has an assigned session');
    expect((await service.view()).rows[0]!.items[0]!.launchedSessionId).toBe('arriving');
  });

  it('refuses a check made for the session an item no longer belongs to', async () => {
    const { service } = setup();
    await followupsRoute(['api', 'followups'], 'POST', async () => merge, service);
    const id = (await service.view()).rows[0]!.id;
    const outline = merge.items.map(entry => [entry.text, 0]);
    await service.saveManual(id, { item: 0, launchKey: 'k0', outline });
    await service.saveManual(id, { launchKey: 'k0', launchedSessionId: 's3' });
    await service.saveManual(id, { launchKey: 'k0', launchedSessionId: 's9' });
    // The archived session's completion (or its Undo) must not land on the new session's item.
    await expect(service.saveManual(id, { item: 0, checked: true, outline, expectSession: 's3' })).rejects.toThrow('another session');
    await service.saveManual(id, { item: 0, checked: true, outline, expectSession: 's9' });
    expect((await service.view()).rows[0]!.items[0]!.checked).toBe(true);
  });

  it('keeps the chosen project across a restart and refuses an unavailable project', async () => {
    const { service, deps } = setup();
    await service.saveManual(null, { ...merge, projectId: 'p1' });
    await expect(service.saveManual(null, { ...merge, projectId: 'missing' })).rejects.toThrow('no longer available');
    expect((await new FollowupsService(deps).view()).rows).toMatchObject([{ projectId: 'p1' }]);
  });

  it('changes the project of a followup written by hand in an edit, and leaves it when the edit does not name one', async () => {
    const { service, deps } = setup();
    const id = (await service.saveManual(null, merge)).pinned!;
    const edit = (body: Record<string, unknown>) => service.saveManual(id, { original: merge, edit: merge, itemOrigins: [0, 1], ...body });
    expect((await edit({ projectId: 'p1' })).rows[0]).toMatchObject({ projectId: 'p1', items: merge.items });
    expect((await edit({})).rows[0]!.projectId).toBe('p1');
    await expect(edit({ projectId: 'missing' })).rejects.toThrow('no longer available');
    expect((await new FollowupsService(deps).view()).rows[0]!.projectId).toBe('p1');
    expect((await edit({ projectId: null })).rows[0]!.projectId).toBeNull();
    // What a run has started is in the project it began with.
    const { title, items } = await service.patch({ id }, { runSessionId: 's1' });
    await expect(edit({ original: { title, items }, projectId: 'p1' })).rejects.toThrow('already has a run');
  });

  it('refuses an agent’s archive when the list was reopened, or its item given away, after the agent read it', async () => {
    const { service } = setup();
    const id = (await service.saveManual(null, { title: 'Shared', items: [{ text: 'Mine', checked: false }] })).pinned!;
    await service.saveManual(null, merge);
    await service.setPinned(id);
    const outline = [['Mine', 0]];
    await service.patch({ id }, { item: 0, launchKey: 'k1', outline });
    await service.patch({ id }, { launchKey: 'k1', launchedSessionId: 's1' });
    await service.patch({ id }, { item: 0, checked: true, outline });
    let between = async (): Promise<unknown> => undefined;
    const tools = followupTools('s1', {
      view: async () => { const read = await service.view(); await between(); return read; },
      patch: (row, body, allowed) => service.patch(row, body, true, allowed),
      titleOf: async () => 'Mine',
    });
    between = () => service.patch({ id }, { item: 0, checked: false, outline });
    expect(await tools.followupArchive({ followup: id })).toMatchObject({ isError: true, text: expect.stringContaining('still has 1 open item') });
    const view = await service.view();
    expect(view.pinned).toBe(id);
    expect(view.rows.find((row) => row.id === id)!.followupArchived).toBeFalsy();
    await service.patch({ id }, { item: 0, checked: true, outline });
    const read = (await service.view()).rows.find((row) => row.id === id)!;
    between = () => service.saveManual(id, { original: { title: read.title, items: read.items }, edit: { title: read.title, items: [{ text: 'Another', checked: true }] }, itemOrigins: [null] });
    expect(await tools.followupArchive({ followup: id })).toMatchObject({ isError: true, text: expect.stringContaining('not this session’s any more') });
  });

  it('recovers the committed checklist when an interruption left an empty index', async () => {
    const { service, settings } = setup();
    await settings.putSetting('followups.entries', '[]');
    await settings.insertSession({ ...session('s1', 'Release preparation'), updatedAt: 1000 } as Awaited<ReturnType<typeof settings.listSessions>>[number]);
    await settings.putDetail('s1', { files: [], agentOutput: '', kestrelTools: 'unknown', messages: [
      { id: 't1', author: 'you', text: 'What comes next?', time: '', followup: merge },
      { id: 'r1', author: 'agent', text: 'Merge the schema migration first.', time: '' },
    ] });
    expect((await service.view()).rows).toMatchObject([{ sessionId: 's1', turn: 't1', replyId: 'r1', ...merge }]);
  });

  it('lists a saved followup with its session and keeps checks and the pin across a restart', async () => {
    const { service, deps, save } = setup();
    await save({ sessionId: 's1', turn: 't1', replyId: 'r1', followup: merge });
    const id = followupId('s1', 't1');
    expect((await service.view()).rows).toEqual([expect.objectContaining({ id, sessionTitle: 'Release preparation', projectId: 'p1', replyId: 'r1', archived: false, at: 1000 })]);
    await service.setPinned(id);
    await service.patch({ id }, { item: 0, checked: true });
    const getDetail = vi.spyOn(deps.settings, 'getDetail');
    const again = new FollowupsService(deps);
    const view = await again.view();
    expect(getDetail).not.toHaveBeenCalled();
    expect(view.pinned).toBe(id);
    expect(view.rows[0]).toMatchObject({ replyId: 'r1', items: [{ checked: true }, { checked: false }] });
  });

  it('puts items added one after another at the end in that order, over a list the window has not seen since', async () => {
    const { service, save } = setup();
    await save({ sessionId: 's1', turn: 'turn', replyId: 'r1', followup: merge });
    const id = followupId('s1', 'turn');
    for (const addItem of [' First ', 'Second']) await service.patch({ id }, { addItem }, false);
    const row = (await service.view()).rows.find((r) => r.id === id)!;
    expect(row.items.map((i) => i.text)).toEqual(['Merge the schema migration', 'Merge the server changes', 'First', 'Second']);
    expect(new Set(row.items.map((i) => i.key)).size).toBe(4);
    await expect(service.patch({ id }, { addItem: ' ' }, false)).rejects.toThrow('Each item needs');
    await service.patch({ id }, { followupArchived: true }, false);
    await expect(service.patch({ id }, { addItem: 'Third' }, false)).rejects.toThrow('Restore this followup');
  });

  it('adds an item with details, and refuses details too long or a list too large to share, keeping what is there', async () => {
    const { service, save, deps } = setup();
    await save({ sessionId: 's1', turn: 'turn', replyId: 'r1', followup: merge });
    const id = followupId('s1', 'turn');
    const items = async () => (await new FollowupsService(deps).view()).rows.find((r) => r.id === id)!.items;
    await service.patch({ id }, { addItem: { text: ' Compare ', context: ' Two\nlines ' } }, false);
    expect((await items()).at(-1)).toMatchObject({ text: 'Compare', context: 'Two\nlines' });
    await expect(service.patch({ id }, { addItem: { text: 'Compare', context: 'x'.repeat(1_001) } }, false)).rejects.toThrow('up to 1000');
    let refused = '';
    for (let n = 0; n < 120 && !refused; n++) await service.patch({ id }, { addItem: { text: `Item ${n}`, context: '"'.repeat(1_000) } }, false).catch((e: Error) => { refused = e.message; });
    expect(refused).toBe(LIST_IS_FULL);
    const kept = await items();
    // It can still be checked off, and a shorter item fits.
    await service.patch({ id }, { item: 0, checked: true }, false);
    expect((await items()).length).toBe(kept.length);
  });

  it('keeps launch links and context on the same item across an edit and reload', async () => {
    const { deps, save } = setup();
    const original = { ...merge, items: [{ ...merge.items[0]!, context: 'Wait for CI before editing release.yml.' }, merge.items[1]!] };
    const reserved = changeChecklist(original, { item: 0, launchKey: 'key', outline: original.items.map(item => [item.text, 0]) });
    const moved = changeChecklist(reserved, {
      original: reserved,
      edit: { ...merge, items: [merge.items[1]!, { text: 'Merge schema', checked: false, depth: 1 }] },
      itemOrigins: [1, 0],
    });
    const linked = changeChecklist(moved, { launchKey: 'key', launchedSessionId: 's2' });
    await save({ sessionId: 's1', turn: 't1', replyId: 'r1', followup: linked });
    const reloaded = new FollowupsService(deps);
    const row = (await reloaded.view()).rows[0]!;
    expect(row.items[1]).toMatchObject({ text: 'Merge schema', depth: 1, checked: false, launchedSessionId: 's2',
      context: 'Wait for CI before editing release.yml.' });
    expect(changeChecklist(row, { item: 1, checked: true }).items[1]).toMatchObject({ checked: true, launchedSessionId: 's2' });
    expect(itemPrompt('start', row, 1, 'Use the revised instructions.')).toContain('Source reply: r1');
  });

  it('pushes once per change, and a rename reaches the row', async () => {
    const { service, save, rename } = setup();
    const pushed: string[] = [];
    service.onChange((json) => pushed.push(json));
    await save({ sessionId: 's2', turn: 't', replyId: null, followup: merge });
    rename('s2', 'Smoke test');
    await new Promise((r) => setTimeout(r, 0));
    expect(pushed).toHaveLength(2);
    expect(JSON.parse(pushed[1]!).rows[0].sessionTitle).toBe('Smoke test');
  });

  it('pins through its route, refuses an unknown followup and unpins with null', async () => {
    const { service, save } = setup();
    await save({ sessionId: 's1', turn: 't1', replyId: null, followup: merge });
    const id = followupId('s1', 't1');
    const put = (body: Record<string, unknown>) => followupsRoute(['api', 'followups', 'pinned'], 'PUT', async () => body, service);
    expect(await put({ id })).toMatchObject({ status: 200, body: { pinned: id } });
    expect(await put({ id: 'nope' })).toMatchObject({ status: 409 });
    expect(await put({ id: 4 })).toMatchObject({ status: 400 });
    expect(await put({ id: null })).toMatchObject({ status: 200, body: { pinned: null } });
    expect(await followupsRoute(['api', 'followups'], 'GET', async () => ({}), service)).toMatchObject({ status: 200, body: { rows: [{ id }] } });
  });
});

describe('followupsView', () => {
  const entry = (sessionId: string, turn: string, at: number): FollowupEntry => ({ sessionId, turn, at, replyId: null, ...merge });
  it('leaves out deleted sessions, marks archived ones, sorts newest first and drops a pin that is not listed', () => {
    const view = followupsView([entry('s1', 'a', 1), entry('gone', 'b', 3), entry('s3', 'c', 2)], [session('s1', 'One')], [session('s3', 'Three')], followupId('gone', 'b'));
    expect(view.rows.map((row) => [row.sessionId, row.archived])).toEqual([['s3', true], ['s1', false]]);
    expect(view.pinned).toBeNull();
  });

  it('retains an archived checklist for restoration and hides its pin and daily brief link', () => {
    const item = { ...entry('s1', 'a', 1), followupArchived: true };
    const pin = followupId('s1', 'a');
    const view = followupsView([item], [session('s1', 'One')], [], pin);
    expect(view.rows[0]).toMatchObject({ id: pin, followupArchived: true, archived: false });
    expect(view.pinned).toBeNull();
    expect(followupForMoment(view.rows, { sessionId: 's1', ref: { from: 'a' } })).toBeNull();
  });

  it('finds the followup of a moment by its turn, without linking another turn in the same session', () => {
    const rows = followupsView([entry('s1', 'a', 1), { ...entry('s1', 'b', 2), items: merge.items.map((i) => ({ ...i, checked: true })) }], [session('s1', 'One')], [], null).rows;
    expect(followupForMoment(rows, { sessionId: 's1', ref: { from: 'b' } })?.turn).toBe('b');
    expect(followupForMoment(rows, { sessionId: 's1', ref: { from: 'x' } })).toBeNull();
    expect(followupForMoment(rows, { sessionId: 's2', ref: { from: 'a' } })).toBeNull();
  });

  it('links a moment anchored to steering inside the checklist turn', async () => {
    const { service, settings } = setup();
    await settings.putDetail('s1', { files: [], agentOutput: '', kestrelTools: 'unknown', messages: [
      { author: 'you', id: 'start', time: '', text: 'Plan?', followup: merge },
      { author: 'agent', id: 'first', time: '', text: 'First draft' },
      { author: 'you', id: 'steer', time: '', text: 'Schema first', midTurn: 'read' },
      { author: 'agent', id: 'reply', time: '', text: 'Updated plan' },
      { author: 'you', id: 'later', time: '', text: 'Other task' },
    ] });
    const { rows } = await service.view();
    expect(followupForMoment(rows, { sessionId: 's1', ref: { from: 'steer' } })?.turn).toBe('start');
    expect(followupForMoment(rows, { sessionId: 's1', ref: { from: 'later' } })).toBeNull();
  });

  it('words a started item and a question with the followup they came from', () => {
    const row = {
      title: 'Release merge order', sessionTitle: 'Release preparation', sessionId: 's1', turn: 't1', replyId: 'r1',
      items: [{ text: 'Prepare release', checked: false }, { text: 'Merge it', depth: 1, checked: false, context: 'After CI passes, see release.yml.' }],
    };
    for (const kind of ['start', 'ask'] as const) {
      const prompt = itemPrompt(kind, row, 1, 'Use the latest build.');
      for (const text of ['Use the latest build.', 'Checklist item: "Merge it"', 'Parent task: "Prepare release"', row.items[1]!.context!,
        'Source session: "Release preparation" (s1)', 'Source turn: t1', 'Source reply: r1']) expect(prompt).toContain(text);
    }
    const manual = itemPrompt('start', { ...row, sessionId: null, turn: 'manual', replyId: null }, 0, 'Go ahead.');
    expect(manual).not.toMatch(/Source|Saved item context/);
  });
});
