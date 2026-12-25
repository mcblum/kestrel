// The feed scene (`pnpm demo --feed`): what it writes before the runtime is up is what the feed posts from.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { FEED_REPOSITORY } from '../agents/scripted-feed.ts';
import { makeStoryProjects } from '../seed-demo.ts';
import { seedFeed } from './seed-feed.ts';
import { seedFeedReviews } from './seed-feed-reviews.ts';
import { Workspace } from '../workspace.ts';

const dataDir = mkdtempSync(join(tmpdir(), 'kestrel-feed-test-'));
afterAll(() => rmSync(dataDir, { recursive: true, force: true }));

describe('the feed scene', () => {
  it('has a review that ended with findings open, and two pull requests on their own branches', async () => {
    const db = memoryPersistence();
    const ws = new Workspace(db);
    await seedFeed(ws, db, makeStoryProjects(dataDir, { api: `https://${FEED_REPOSITORY}.git` }));
    await seedFeedReviews(ws, db, dataDir);
    const { sessions } = await ws.state();
    const by = (id: string) => sessions.find((s) => s.id === id);
    expect(by('feed-findings')).toMatchObject({ state: 'attention' });
    expect((await ws.detail('feed-findings'))!.messages.at(-1)).toMatchObject({ reviewEnd: { state: 'open', card: 'checkout-round' } });
    expect([by('feed-request')?.request, by('feed-conflicts')?.request]).toEqual([expect.anything(), expect.anything()]);
    expect(by('feed-request')?.branch).not.toBe(by('feed-conflicts')?.branch);
    expect(new Set(sessions.map((s) => s.id)).size).toBe(sessions.length);
  });
});
