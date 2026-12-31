// followup_read, followup_check and followup_archive (followups/agent-tools.ts): which followups are a session's, how they read, and
// how a check is written (the started-from item as the agent's completion, any other as a plain check).
import { describe, expect, it } from 'vitest';
import type { FollowupRow } from '@kestrel/factories';
import { followupTools, followupsText, ownFollowups } from './agent-tools.ts';

const row = (over: Partial<FollowupRow>): FollowupRow => ({ id: 'f1', turn: 't', at: 0, sessionId: 'src', sessionTitle: 'Source', projectId: null, archived: false, replyId: null, title: 'Ship it', items: [], ...over }) as FollowupRow;

const rows: FollowupRow[] = [
  row({ id: 'offered', sessionId: 'me', title: 'Mine', items: [{ key: 'ka', text: 'A', checked: false }, { key: 'kb', text: 'B', checked: true, depth: 1 }] }),
  row({ id: 'launched', title: 'Theirs', items: [{ key: 'kx', text: 'X', checked: false, launchKey: 'k1', launchedSessionId: 'me' }, { key: 'ky', text: 'Y', checked: false, launchKey: 'k2', launchedSessionId: 'other' }] }),
  row({ id: 'unrelated', title: 'Nope', items: [{ key: 'kz', text: 'Z', checked: false }] }),
  row({ id: 'finished', title: 'All done', items: [{ key: 'kp', text: 'P', checked: true, launchedSessionId: 'me' }, { key: 'kr', text: 'R', checked: true, launchedSessionId: 'other' }] }),
  row({ id: 'archived', sessionId: 'me', followupArchived: true, title: 'Old', items: [{ key: 'kq', text: 'Q', checked: false }] }),
];

function harness(rows_: readonly FollowupRow[] = rows) {
  const patches: { id: string; body: Record<string, unknown> }[] = [];
  const tools = followupTools('me', {
    view: async () => ({ rows: rows_ }),
    patch: async (r, body) => void patches.push({ id: r.id, body }),
    titleOf: async () => 'My session',
  });
  return { tools, patches };
}

describe('a session’s own followups', () => {
  it('are those it offered and the one holding the item it was started from, never an archived one', () => {
    expect(ownFollowups(rows, 'me').map((r) => r.id)).toEqual(['offered', 'launched', 'finished']);
  });

  it('read with each item’s key, its check, and the started-from item marked', () => {
    const text = followupsText(ownFollowups(rows, 'me'), 'me');
    expect(text).toContain('Followup "Mine" (id: offered), offered by this session');
    expect(text).toContain('[x] B (key: kb)');
    expect(text).toContain('[ ] X (key: kx)  ← this session was started from this item');
    expect(followupsText([], 'me')).toMatch(/has no followups/);
  });

  it('read with the details and the notes of what is open, and who wrote which', () => {
    const text = followupsText([row({ sessionId: 'me', items: [
      { key: 'w', text: 'Media', checked: false, context: 'It filled up.', notes: 'List\nonly.', source: { id: 'w', state: 'open', at: 1 } },
      { key: 'h', text: 'Plan', checked: false, context: 'Ask first.' }, { key: 'd', text: 'Done', checked: true, notes: 'Old words' }] })], 'me');
    expect(text).toContain('From the workflow: It filled up.');
    expect(text).toContain('The user’s own notes on this item: List only.');
    expect(text).toContain('Details: Ask first.');
    expect(text).not.toContain('Old words');
  });
});

describe('what a session says it did', () => {
  it('is kept with the item it was started from, on one line', async () => {
    const { tools, patches } = harness();
    await tools.followupCheck({ followup: 'launched', item: 'kx', result: ' Moved it.\nTests pass. ' });
    expect(patches[0]!.body).toEqual({ completion: { key: 'k1', worker: 'me', title: 'My session', result: 'Moved it. Tests pass.' } });
  });

  it('checks nothing when it is too long or holds a key', async () => {
    const { tools, patches } = harness();
    for (const result of ['x'.repeat(601), `Used ghp_${'a1B2'.repeat(9)}`]) expect(await tools.followupCheck({ followup: 'launched', item: 'kx', result })).toMatchObject({ isError: true, text: expect.stringMatching(/checked/) });
    expect(patches).toEqual([]);
  });

  it('says so where it is not kept', async () => {
    expect((await harness().tools.followupCheck({ followup: 'offered', item: 'ka', result: 'Done.' })).text).toMatch(/result was not kept/);
  });

  it('is shown a run’s work only by the session that orchestrates it, which may check nothing there', async () => {
    const tools = followupTools('lead', { view: async () => ({ rows: [row({ id: 'run', runSessionId: 'lead', plan: {} as never, items: [{ key: 'k', text: 'A', checked: false }] })] }), patch: async () => undefined, titleOf: async () => '', workOf: async () => [{ stage: 'loose' }] });
    expect((await tools.followupRead()).text).toMatch(/whose run this session orchestrates[^]*as data[^]*"stage":"loose"/);
    expect(await tools.followupCheck({ followup: 'run', item: 'k' })).toMatchObject({ isError: true });
  });
});

describe('followup_check', () => {
  it('checks the started-from item as the agent’s completion, so the user sees who and can undo', async () => {
    const { tools, patches } = harness();
    const result = await tools.followupCheck({ followup: 'launched', item: 0 });
    expect(result.isError).toBeUndefined();
    expect(patches).toEqual([{ id: 'launched', body: { completion: { key: 'k1', worker: 'me', title: 'My session' } } }]);
  });

  it('checks any item of a followup the session offered, by its key', async () => {
    const { tools, patches } = harness();
    await tools.followupCheck({ followup: 'offered', item: 'ka' });
    expect(patches[0]!.body).toEqual({ itemKey: 'ka', checked: true });
  });

  it('refuses another session’s item, a followup that is not its own, and an item that is not there', async () => {
    const { tools, patches } = harness();
    expect((await tools.followupCheck({ followup: 'launched', item: 'ky' })).text).toMatch(/belongs to another session/);
    expect((await tools.followupCheck({ followup: 'unrelated', item: 0 })).isError).toBe(true);
    expect((await tools.followupCheck({ followup: 'offered', item: 'gone' })).text).toMatch(/has no item with the key "gone"/);
    expect(patches).toEqual([]);
  });

  it('says so, and writes nothing, when the item already is as asked', async () => {
    const { tools, patches } = harness();
    expect((await tools.followupCheck({ followup: 'offered', item: 'kb' })).text).toMatch(/already checked/);
    expect(patches).toEqual([]);
  });

  it('takes a number only from a session given one item, and only for that item', async () => {
    const given = (keys: string[], items: FollowupRow['items']) => row({ id: 'run', title: 'Run', items, plan: { state: 'ready', at: 0, tracks: {}, boxes: {}, places: {}, picks: {}, needs: {}, dates: {}, work: { b: [{ id: 'me', kind: 'session', items: keys, at: 0, state: 'started' }] } } });
    const mine = (key: string) => ({ key, text: `Do ${key}`, checked: false, launchKey: `l${key}`, launchedSessionId: 'me' });
    const one = harness([given(['a'], [{ key: 'z', text: 'New', checked: false }, mine('a')])]);
    // Its item was number 0 when it was told; another item is there now.
    const moved = await one.tools.followupCheck({ followup: 'run', item: 0 });
    expect(moved).toMatchObject({ isError: true });
    expect(moved.text).toContain('"a": Do a');
    expect((await one.tools.followupCheck({ followup: 'run', item: 1 })).isError).toBeUndefined();

    // A list shifted under a session of several items: 1 meant b, and is c now.
    const several = harness([given(['a', 'b', 'c'], [mine('b'), mine('c')])]);
    const unsure = await several.tools.followupCheck({ followup: 'run', item: 1 });
    expect(unsure).toMatchObject({ isError: true });
    expect(unsure.text).toMatch(/key/);
    expect(unsure.text).toContain('"b": Do b');
    // One item of its two is left on the list: a number may still mean the one that is gone.
    const left = harness([given(['a', 'b'], [mine('b')])]);
    expect(await left.tools.followupCheck({ followup: 'run', item: 0 })).toMatchObject({ isError: true });
    // The same for a list it offered.
    const offered = harness();
    expect(await offered.tools.followupCheck({ followup: 'offered', item: 0 })).toMatchObject({ isError: true });
    expect([...several.patches, ...left.patches, ...offered.patches]).toEqual([]);
    expect((await several.tools.followupCheck({ followup: 'run', item: 'c' })).isError).toBeUndefined();
    expect(several.patches).toEqual([{ id: 'run', body: { completion: { key: 'lc', worker: 'me', title: 'My session' } } }]);
  });

  it('unchecks its own item only while it still holds it', async () => {
    const { tools, patches } = harness([row({ id: 'l', items: [{ key: 'kx', text: 'X', checked: true, launchKey: 'k1', launchedSessionId: 'me' }] })]);
    await tools.followupCheck({ followup: 'l', item: 'kx', checked: false });
    expect(patches[0]!.body).toEqual({ itemKey: 'kx', checked: false, expectSession: 'me' });
  });
});

describe('followup_archive', () => {
  it('archives a followup the session offered, and one it was started from once every item is checked', async () => {
    const { tools, patches } = harness();
    expect((await tools.followupArchive({ followup: 'offered' })).text).toMatch(/^Archived “Mine”/);
    await tools.followupArchive({ followup: 'finished' });
    expect(patches).toEqual([{ id: 'offered', body: { followupArchived: true } }, { id: 'finished', body: { followupArchived: true } }]);
  });

  it('refuses one it was started from while items are open, and a followup that is not its own', async () => {
    const { tools, patches } = harness();
    expect((await tools.followupArchive({ followup: 'launched' })).text).toMatch(/still has 2 open items/);
    expect((await tools.followupArchive({ followup: 'unrelated' })).isError).toBe(true);
    expect(patches).toEqual([]);
  });

  it('restores one archived by mistake, and says so when nothing changes', async () => {
    const { tools, patches } = harness();
    expect((await tools.followupArchive({ followup: 'archived' })).text).toMatch(/already archived/);
    expect(patches).toEqual([]);
    await tools.followupArchive({ followup: 'archived', archived: false });
    expect(patches).toEqual([{ id: 'archived', body: { followupArchived: false } }]);
  });
  it('leaves a finished list that is run to the run: its work is still to be brought together', async () => {
    const run = (sessionId: string | null) => row({ id: 'run', ...(sessionId ? { sessionId } : {}), runSessionId: 'lead', plan: { state: 'ready' } as FollowupRow['plan'], title: 'Bugs', items: [{ key: 'k1', text: 'One', checked: true, launchedSessionId: 'me' }] });
    const worker = harness([run(null)]);
    expect(await worker.tools.followupArchive({ followup: 'run' })).toMatchObject({ isError: true, text: expect.stringContaining('still has to be brought together') });
    expect(worker.patches).toEqual([]);
    const offering = harness([run('me')]);
    expect((await offering.tools.followupArchive({ followup: 'run' })).text).toMatch(/^Archived/);
  });
});
