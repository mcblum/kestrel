// A tag renamed or removed everywhere, and put back by Undo (tag-actions.ts): this computer's sessions in one write, a
// session another computer runs through the account's arrangement, the tag's colour and its place in the tag order.
import { beforeEach, describe, expect, test } from 'vitest';
import { ColourPrefs } from './colours/prefs.ts';
import { memoryPersistence } from './persistence/memory.ts';
import type { Persistence } from './persistence/types.ts';
import { DEFAULT_COLOURS } from './shared/colours.ts';
import { orderWithTag, renamedOrder, renameTag } from '@kestrel/session-tags';
import { putTagBack, removeTagEverywhere, renameTagEverywhere, tagRoute } from './tag-actions.ts';
import { Workspace } from './workspace.ts';
import { Refused } from '@kestrel/agent-contract/refused';

const head = (id: string) => ({ id, runsOn: 'mini', title: id, agent: 'claude' as const, state: 'done' as const, note: '', project: null, repos: [], filing: 'unscoped' as const, branch: null, request: null, createdAt: 1, updatedAt: 1, lastActivityAt: 1, messages: 0, chunks: 0 });

describe('the pure rules', () => {
  test('a rename keeps the place; onto a tag it has, the two merge', () => {
    expect(renameTag(['a', 'Old', 'b'], 'old', 'New')).toEqual(['a', 'New', 'b']);
    expect(renameTag(['New', 'old'], 'old', 'new')).toEqual(['New']);
    const tags = ['x'];
    expect(renameTag(tags, 'old', 'new')).toBe(tags);
    expect(renameTag(['plat'], 'plat', 'PLAT')).toEqual(['PLAT']);
  });
  test('the tag order follows a rename, and takes a removed tag back at its place', () => {
    expect(renamedOrder(['a', 'old', 'b'], 'Old', 'New')).toEqual(['a', 'new', 'b']);
    expect(renamedOrder(['new', 'old'], 'old', 'new')).toEqual(['new']);
    expect(orderWithTag(['a', 'b'], 'Old', 1)).toEqual(['a', 'old', 'b']);
    expect(orderWithTag(['a', 'old'], 'old', 0)).toEqual(['a', 'old']);
  });
});

describe('across the sessions', () => {
  let db: Persistence;
  let ws: Workspace;
  let colours: ColourPrefs;
  const deps = () => ({ workspace: ws, colours });
  const tagsOf = async (id: string) => (await ws.view()).sessions.find((s) => s.id === id)!.tags;
  const tagOrder = async () => (await ws.arrangement.orders()).tagOrder ?? [];

  beforeEach(async () => {
    db = memoryPersistence();
    ws = new Workspace(db);
    colours = new ColourPrefs({ settings: db });
    await ws.addProject({ id: 'p', name: 'p', path: '/repos/p', isGit: true });
    for (const id of ['a', 'b', 'c']) await ws.addSession({ id, title: id, agent: 'claude', startedIn: 'p' });
    await ws.tagSession('a', 'Launch');
    await ws.tagSession('a', 'infra');
    await ws.tagSession('b', 'launch');
    await ws.tagSession('c', 'infra');
    // Another computer's session, tagged in the account's arrangement.
    await db.putAccountSessions([head('far')]);
    await ws.arrangement.setElsewhere({ 's|far|tags': ['Launch'] });
    await colours.update(() => ({ ...DEFAULT_COLOURS, tags: { launch: 'blue' } }));
    await db.putSetting('ui-state', JSON.stringify({ sidebar: { order: [], collapsed: [], tagOrder: ['infra', 'launch'] } }));
  });

  test('a rename reaches every session, here and elsewhere; its colour and place follow it', async () => {
    const answer = await renameTagEverywhere(deps(), 'launch', 'Release');
    expect(answer.sessionIds.sort()).toEqual(['a', 'b', 'far']);
    expect(await tagsOf('a')).toEqual(['Release', 'infra']);
    expect(await tagsOf('b')).toEqual(['Release']);
    expect(await tagsOf('far')).toEqual(['Release']);
    expect((await colours.current()).tags).toEqual({ release: 'blue' });
    expect(await tagOrder()).toEqual(['infra', 'release']);
  });

  test('renamed onto another tag, the two merge: each session ends with it once, in its place', async () => {
    await renameTagEverywhere(deps(), 'launch', 'infra');
    expect(await tagsOf('a')).toEqual(['infra']);
    expect(await tagsOf('b')).toEqual(['infra']);
    expect(await tagOrder()).toEqual(['infra']);
    expect((await colours.current()).tags).toEqual({ infra: 'blue' });
  });

  test('a rename has the same checks as adding a tag', async () => {
    await expect(renameTagEverywhere(deps(), 'launch', '  ')).rejects.toBeInstanceOf(Refused);
    await expect(renameTagEverywhere(deps(), 'launch', 'x'.repeat(41))).rejects.toThrow('at most');
  });

  test('Remove tag takes it off every session, and Undo puts it back on exactly those, with its colour and place', async () => {
    const removed = await removeTagEverywhere(deps(), 'LAUNCH');
    expect(removed).toMatchObject({ tag: 'Launch', colour: 'blue', place: 1 });
    expect(removed.sessionIds.sort()).toEqual(['a', 'b', 'far']);
    expect(await tagsOf('a')).toEqual(['infra']);
    expect(await tagsOf('far')).toEqual([]);
    expect((await colours.current()).tags).toEqual({});
    expect(await tagOrder()).toEqual(['infra']);
    // Meanwhile c was tagged too: Undo gives the tag back to those it was taken from, and no others.
    await ws.tagSession('c', 'other');
    const back = await putTagBack(deps(), removed);
    expect(back.sessionIds.sort()).toEqual(['a', 'b', 'far']);
    expect(await tagsOf('a')).toEqual(['infra', 'Launch']);
    expect(await tagsOf('b')).toEqual(['Launch']);
    expect(await tagsOf('c')).toEqual(['infra', 'other']);
    expect(await tagsOf('far')).toEqual(['Launch']);
    expect((await colours.current()).tags).toEqual({ launch: 'blue' });
    expect(await tagOrder()).toEqual(['infra', 'launch']);
  });

  test('the routes: PATCH renames, DELETE removes, POST puts back', async () => {
    const read = (body: Record<string, unknown>) => async () => body;
    expect(await tagRoute(['api', 'tags', 'infra'], 'PATCH', read({ name: 'Ops' }), deps())).toMatchObject({ status: 200, body: { tag: 'Ops' } });
    const removed = await tagRoute(['api', 'tags', 'Ops'], 'DELETE', read({}), deps());
    expect(await tagsOf('c')).toEqual([]);
    const body = removed!.body as { sessionIds: string[] };
    await tagRoute(['api', 'tags', 'Ops'], 'POST', read({ sessionIds: body.sessionIds }), deps());
    expect(await tagsOf('c')).toEqual(['Ops']);
    expect(await tagRoute(['api', 'sessions', 'x'], 'GET', read({}), deps())).toBeNull();
  });
});
