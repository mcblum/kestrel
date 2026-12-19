// Kestrel's own words in the user's place (a start Kestrel composed, an Autopilot round, a review card's fix) are marked
// `composed` (issue 145, part 2), and only `typedByUser` reads that: they are never carried as the user's words, and
// everything else treats them as before. Another session's work is `byAgent`, as it always was.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Autopilot } from './pull-requests/autopilot.ts';
import { memoryPersistence } from './persistence/memory.ts';
import { createProject } from './project-store.ts';
import { SessionRuntime } from './runtime.ts';
import { messagePreview } from '@kestrel/agent-contract/shared/message-preview';
import { typedByUser } from '@kestrel/agent-contract/shared/user-said';
import { FakeAgents, type Quiescent, whenQuiet } from './test-agent.ts';
import { Workspace } from './workspace.ts';

let quiets: Quiescent[] = [];
beforeEach(() => {
  quiets = [];
});
const quiet = (check: () => boolean | Promise<boolean>, what = 'condition') => whenQuiet(check, what, ...quiets);

/** Long enough to be folded, were it marked as another session's (message-preview.ts). */
const LONG = `Review pull request 12 of acme/app.\n\n${'Read every changed file and say what you make of it. '.repeat(40)}`;

async function world() {
  const workspace = new Workspace(memoryPersistence());
  const agents = new FakeAgents();
  quiets.push(workspace, agents);
  const runtime = new SessionRuntime(workspace, { claude: agents.adapter() }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-composed-'))));
  const spoke: string[] = [];
  runtime.autopilot = { userSpoke: async (id: string) => void spoke.push(id) } as unknown as Autopilot;
  const start = async (prompt: string, byUser: boolean) => {
    const session = await runtime.start({ agent: 'claude', projectId: null, prompt, ...(byUser ? { byUser: true } : {}) });
    await quiet(() => !runtime.isRunning(session.id), 'the first turn');
    return session;
  };
  const users = (id: string) => runtime.recordOf(id)!.messages.filter((m) => m.author === 'you');
  return { workspace, agents, runtime, spoke, start, users };
}

describe('a start Kestrel composed', () => {
  it('is drawn as a typed start is (not folded), titled the same, and never counted as the user’s words', async () => {
    const w = await world();
    const composed = await w.start(LONG, false);
    const typed = await w.start(LONG, true);
    const [first] = w.users(composed.id);
    expect(first).toMatchObject({ composed: true });
    expect(first!.byAgent).toBeUndefined();
    expect(messagePreview(first!)).toBeNull();
    expect(typedByUser(first!)).toBe(false);
    expect(typedByUser(w.users(typed.id)[0]!)).toBe(true);
    expect(composed.title).toBe(typed.title);
    // The turn's origin, which unread, notifications and a parent hearing of it read, is as before.
    const sessions = (await w.workspace.state()).sessions;
    expect(sessions.find((s) => s.id === composed.id)!.turnByUser).toBe(sessions.find((s) => s.id === typed.id)!.turnByUser);
  });
});

describe('an Autopilot round or a review card’s fix', () => {
  it('leaves the session with Autopilot, and a message the user types takes it back', async () => {
    const w = await world();
    const session = await w.start('go', true);
    await w.runtime.reply(session.id, 'Fix the failed checks: lint.', {}, { autopilot: true });
    await quiet(() => !w.runtime.isRunning(session.id), 'the round');
    expect(w.spoke).toEqual([]);
    await w.runtime.reply(session.id, 'I will take it from here.');
    await quiet(() => !w.runtime.isRunning(session.id), 'the user’s turn');
    expect(w.spoke).toEqual([session.id]);
  });

  it('is drawn as before (not folded), counts as the user’s turn as before, and is never carried as their words', async () => {
    const w = await world();
    const session = await w.start('go', true);
    await w.runtime.reply(session.id, LONG, {}, { autopilot: true });
    await quiet(() => !w.runtime.isRunning(session.id), 'the round');
    const round = w.users(session.id).at(-1)!;
    expect(round).toMatchObject({ composed: true });
    expect(round.byAgent).toBeUndefined();
    expect(messagePreview(round)).toBeNull();
    expect(typedByUser(round)).toBe(false);
    expect((await w.workspace.state()).sessions.find((s) => s.id === session.id)!.turnByUser).toBe(true);
  });
});

describe('an archived workstream', () => {
  it('comes back on a message the user sends, and not on work another session sends', async () => {
    const w = await world();
    const lead = await w.start('Ship the checkout', true);
    const platform = await createProject(w.workspace, { name: 'Platform' });
    const { workstream, children } = await w.workspace.delegate(lead.id, [{ projectId: platform.id, brief: 'Cache pricing' }]);
    expect(workstream).not.toBeNull();
    await w.workspace.setState(children[0]!.id, 'done');
    await w.workspace.archiveWorkstream(workstream!.id);
    const archived = async () => (await w.workspace.state()).archivedWorkstreams.some((x) => x.id === workstream!.id);
    expect(await archived()).toBe(true);
    await w.runtime.reply(lead.id, 'Work from another session.', {}, { fromAgent: true });
    await quiet(() => !w.runtime.isRunning(lead.id), 'the asked turn');
    expect(await archived()).toBe(true);
    for (const text of ['Address the failed checks.', 'Fix the review findings.']) {
      await w.runtime.reply(lead.id, text, {}, { autopilot: true });
      await quiet(() => !w.runtime.isRunning(lead.id), 'the composed turn');
      expect(await archived()).toBe(true);
    }
    await w.runtime.reply(lead.id, 'One more thing.');
    await quiet(() => !w.runtime.isRunning(lead.id), 'the user’s turn');
    expect(await archived()).toBe(false);
  });
});
