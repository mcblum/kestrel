// followup_read, followup_check and followup_archive (followups/agent-tools.ts): which followups are a session's, how they read, and
// how a check is written (the started-from item as the agent's completion, any other as a plain check).
import { describe, expect, it } from 'vitest';
import type { FollowupRow } from '@kestrel/factories';
import { followupTools, followupsText, ownFollowups } from './agent-tools.ts';

const row = (over: Partial<FollowupRow>): FollowupRow => ({ id: 'f1', turn: 't', at: 0, sessionId: 'src', sessionTitle: 'Source', projectId: null, archived: false, replyId: null, title: 'Ship it', items: [], ...over }) as FollowupRow;

const rows: FollowupRow[] = [
  row({ id: 'offered', sessionId: 'me', title: 'Mine', items: [{ text: 'A', checked: false }, { text: 'B', checked: true, depth: 1 }] }),
  row({ id: 'launched', title: 'Theirs', items: [{ text: 'X', checked: false, launchKey: 'k1', launchedSessionId: 'me' }, { text: 'Y', checked: false, launchKey: 'k2', launchedSessionId: 'other' }] }),
  row({ id: 'unrelated', title: 'Nope', items: [{ text: 'Z', checked: false }] }),
  row({ id: 'finished', title: 'All done', items: [{ text: 'P', checked: true, launchedSessionId: 'me' }, { text: 'R', checked: true, launchedSessionId: 'other' }] }),
  row({ id: 'archived', sessionId: 'me', followupArchived: true, title: 'Old', items: [{ text: 'Q', checked: false }] }),
];

function harness() {
  const patches: { id: string; body: Record<string, unknown> }[] = [];
  const tools = followupTools('me', {
    view: async () => ({ rows }),
    patch: async (r, body) => void patches.push({ id: r.id, body }),
    titleOf: async () => 'My session',
  });
  return { tools, patches };
}

describe('a session’s own followups', () => {
  it('are those it offered and the one holding the item it was started from, never an archived one', () => {
    expect(ownFollowups(rows, 'me').map((r) => r.id)).toEqual(['offered', 'launched', 'finished']);
  });

  it('read with each item numbered, its check, and the started-from item marked', () => {
    const text = followupsText(ownFollowups(rows, 'me'), 'me');
    expect(text).toContain('Followup "Mine" (id: offered), offered by this session');
    expect(text).toContain('1. [x] B');
    expect(text).toContain('0. [ ] X  ← this session was started from this item');
    expect(followupsText([], 'me')).toMatch(/has no followups/);
  });
});

describe('followup_check', () => {
  it('checks the started-from item as the agent’s completion, so the user sees who and can undo', async () => {
    const { tools, patches } = harness();
    const result = await tools.followupCheck({ followup: 'launched', item: 0 });
    expect(result.isError).toBeUndefined();
    expect(patches).toEqual([{ id: 'launched', body: { completion: { key: 'k1', worker: 'me', title: 'My session' } } }]);
  });

  it('checks any item of a followup the session offered, against the outline it read', async () => {
    const { tools, patches } = harness();
    await tools.followupCheck({ followup: 'offered', item: 0 });
    expect(patches[0]!.body).toEqual({ item: 0, checked: true, outline: [['A', 0], ['B', 1]] });
  });

  it('refuses another session’s item, a followup that is not its own, and an item that is not there', async () => {
    const { tools, patches } = harness();
    expect((await tools.followupCheck({ followup: 'launched', item: 1 })).text).toMatch(/belongs to another session/);
    expect((await tools.followupCheck({ followup: 'unrelated', item: 0 })).isError).toBe(true);
    expect((await tools.followupCheck({ followup: 'offered', item: 7 })).text).toMatch(/has no item 7/);
    expect(patches).toEqual([]);
  });

  it('says so, and writes nothing, when the item already is as asked', async () => {
    const { tools, patches } = harness();
    expect((await tools.followupCheck({ followup: 'offered', item: 1 })).text).toMatch(/already checked/);
    expect(patches).toEqual([]);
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
});
