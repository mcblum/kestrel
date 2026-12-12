// Settings → Storage's removal route: every worktree that loses nothing, every suggested one, or those chosen.
import { describe, expect, test, vi } from 'vitest';
import { worktreesRoute } from './landing-api.ts';

describe('POST /api/worktrees/remove', () => {
  const runtime = () => ({ worktrees: vi.fn(), removeWorktrees: vi.fn(async () => ({ removed: 1, failed: [] })) });

  test('takes the worktrees chosen, or a bulk choice', async () => {
    const r = runtime();
    expect(await worktreesRoute(['api', 'worktrees', 'remove'], 'POST', false, async () => ({ sessionIds: ['s1', 's2'] }), r)).toEqual({ status: 200, body: { removed: 1, failed: [] } });
    expect(r.removeWorktrees).toHaveBeenCalledWith(['s1', 's2']);
    await worktreesRoute(['api', 'worktrees', 'remove'], 'POST', false, async () => ({ which: 'safe' }), r);
    expect(r.removeWorktrees).toHaveBeenLastCalledWith('safe');
  });

  test('refuses an empty choice or one that is not ids, saying why', async () => {
    const r = runtime();
    expect(await worktreesRoute(['api', 'worktrees', 'remove'], 'POST', false, async () => ({ sessionIds: [] }), r)).toEqual({ status: 400, body: { error: 'Choose the worktrees to remove.' } });
    expect((await worktreesRoute(['api', 'worktrees', 'remove'], 'POST', false, async () => ({ sessionIds: [3] }), r))?.status).toBe(400);
    expect((await worktreesRoute(['api', 'worktrees', 'remove'], 'POST', false, async () => ({}), r))?.status).toBe(400);
    expect(r.removeWorktrees).not.toHaveBeenCalled();
  });
});
