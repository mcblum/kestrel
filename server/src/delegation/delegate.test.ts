// Delegating and spawning: the project an agent names, what is asked first and in which mode, the limits, and what a
// started session is given.
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_LIMITS } from '../limits.ts';
import type { PermissionLevel } from '@kestrel/agent-contract/core';
import { PROTECTED_FILES, PROTECTED_REFUSAL } from '@kestrel/agent-contract/core';
import { SessionRuntime } from '../runtime.ts';
import { until } from '../test-agent.ts';
import { makeRepo } from '../test-repo.ts';
import { delegationTests, world, writeFile } from './delegation-test-support.ts';

delegationTests();

describe('matching the project an agent names', () => {
  it('accepts a name in any case or a path, and lists the valid ones for an unknown name', async () => {
    const w = await world();
    const out: string[] = [];
    w.agents.script = async (turn) => {
      if (turn.text !== 'go') return;
      for (const project of ['REPOB', w.b.folders[0]!.path, 'repo-c']) out.push((await turn.options.tools.handoff({ project, summary: `to ${project}` })).text);
    };
    await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'go' });
    await w.settle();
    expect(out[0]).toMatch(/Handed off to repoB/);
    expect(out[1]).toMatch(/Handed off to repoB/);
    expect(out[2]).toMatch(/No registered project "repo-c"\. Valid projects: repoA \(.+\); repoB \(.+\)\./);
  });
});

describe('delegate', () => {
  async function delegating(w: Awaited<ReturnType<typeof world>>, opts: { permission?: PermissionLevel; groupId?: string } = {}) {
    w.agents.script = async (turn) => {
      if (turn.text === 'both') {
        await w.call(turn, 'delegate', () =>
          turn.options.tools.delegate({ tasks: [{ project: 'repoA', brief: 'Change A\nwith details' }, { project: 'repoB', brief: 'Change B' }] }),
        );
      } else writeFile(turn);
    };
    return w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'both', ...opts });
  }

  it('asks first, showing exactly what would start, and starts nothing until approved', async () => {
    const w = await world();
    const parent = await delegating(w);
    await until(() => w.card(parent.id) !== undefined, 'approval card');
    const card = w.card(parent.id)!;
    expect(card).toMatchObject({ kind: 'approval', tool: 'delegate', title: 'Start 2 sessions' });
    expect(card.delegationTasks).toMatchObject([
      { project: 'repoA', routes: { allow: { provider: 'Claude' } }, brief: 'Change A\nwith details' },
      { project: 'repoB', routes: { allow: { provider: 'Claude' } }, brief: 'Change B' },
    ]);
    expect(card.detail).toContain('repoA · claude');
    expect(card.detail).toContain('Change A');
    expect(card.detail).toContain('repoB · claude');
    expect((await w.session(parent.id)).state).toBe('attention');
    expect(await w.children(parent.id)).toHaveLength(0);
    await w.answer(parent.id, 'allow');
    await w.settle();
    expect(await w.children(parent.id)).toHaveLength(2);
  });

  it('links each child as a delegate, moves nothing, and connects a split across projects with a workstream', async () => {
    const w = await world();
    const parent = await delegating(w, { permission: 'edits' });
    await until(() => w.card(parent.id) !== undefined);
    await w.answer(parent.id, 'allow');
    await w.settle();
    const state = await w.workspace.state();
    const kids = await w.children(parent.id);
    expect(kids.map((k) => k.link.kind)).toEqual(['delegate', 'delegate']);
    // No group is made and nobody is moved: the caller and the children stay filed where they are.
    expect(state.groups).toEqual([]);
    expect((await w.session(parent.id)).groupId).toBeNull();
    expect(kids.every((k) => k.session.groupId === null)).toBe(true);
    // The split reaches repoB, so a workstream points at all three, and the caller's conversation says so.
    expect(state.workstreams).toHaveLength(1);
    expect(state.workstreams[0]!.sessionIds).toEqual([parent.id, ...kids.map((k) => k.session.id)]);
    // A workstream just made is given a colour (Settings → Colours).
    expect((await w.runtime.colours.current()).workstreams[state.workstreams[0]!.id]).toBe('brown');
    expect(w.runtime.overlay(parent.id)!.messages.find((m) => m.notice)?.text).toMatch(/^Created the workstream “.+” to connect this session with repoA · Change A and repoB · Change B\.$/);
    // Children ask before edits, in their own worktrees, whatever the caller's level was.
    const childStarts = w.agents.starts.filter((s) => s.prompt.startsWith('Change'));
    // The children run in the caller's mode (Accept edits here).
    expect(childStarts.map((s) => s.options.permission)).toEqual(['edits', 'edits']);
    expect(new Set(childStarts.map((s) => s.options.directory)).size).toBe(2);
    expect(childStarts[0]!.options.instruction).toMatch(/started by a delegate call/);
    // The tool result lists the children's ids and titles.
    const text = w.toolText.get('delegate')!;
    for (const k of kids) expect(text).toContain(k.session.id);
    expect(text).toContain('Change A');
    // Filed under where their work landed.
    expect(kids.map((k) => k.session.filing.projectId).sort()).toEqual([w.a.id, w.b.id].sort());
  });

  it('starts nothing when declined and tells the agent', async () => {
    const w = await world();
    const parent = await delegating(w);
    await until(() => w.card(parent.id) !== undefined);
    await w.answer(parent.id, 'deny');
    await w.settle();
    expect(await w.children(parent.id)).toHaveLength(0);
    expect(w.toolText.get('delegate')).toMatch(/declined/);
  });

  it('uses saved Auto at the delegate tool entry before the caller is loaded', async () => {
    const w = await world();
    const caller = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'investigate', permission: 'auto' });
    await w.settle();
    await w.runtime.shutdown();
    const next = new SessionRuntime(w.workspace, { claude: w.agents.adapter() }, w.data);
    await next.recoverAfterRestart();
    expect(next.recordOf(caller.id)).toBeUndefined();
    const approval = vi.spyOn(next, 'requestChoice');
    const result = await next.delegation.hostFor(caller.id).delegate({ tasks: [{ project: 'repoB', brief: 'Change B' }] });
    expect(approval).not.toHaveBeenCalled();
    expect(result.isError).toBeFalsy();
    expect(await w.children(caller.id)).toHaveLength(1);
    expect(w.agents.starts.at(-1)!.options).toMatchObject({ permission: 'auto', confineShell: true });
    await next.shutdown();
  });

  for (const permission of ['auto', 'bypass'] as const) {
    it(`runs without a card when the caller is in ${permission} mode; the children run in Auto, never Bypass`, async () => {
      const w = await world();
      const parent = await delegating(w, { permission });
      await w.settle();
      expect(w.card(parent.id)).toBeUndefined();
      expect(await w.children(parent.id)).toHaveLength(2);
      expect(w.agents.starts.filter((s) => s.prompt.startsWith('Change')).map((s) => s.options.permission)).toEqual(['auto', 'auto']);
    });
  }

  it("starts the children in the caller's mode once the user allows the delegate", async () => {
    const w = await world();
    const parent = await delegating(w, { permission: 'edits' });
    await until(() => w.card(parent.id) !== undefined, 'approval card');
    await w.answer(parent.id, 'allow');
    await w.settle();
    expect(w.agents.starts.filter((s) => s.prompt.startsWith('Change')).map((s) => s.options.permission)).toEqual(['edits', 'edits']);
  });

  for (const permission of ['ask', 'edits', 'plan'] as const) {
    it(`asks first when the caller is in ${permission} mode`, async () => {
      const w = await world();
      const parent = await delegating(w, { permission });
      await until(() => w.card(parent.id) !== undefined, 'approval card');
      expect(w.card(parent.id)).toMatchObject({ kind: 'approval', tool: 'delegate' });
      expect(await w.children(parent.id)).toHaveLength(0);
    });
  }
});

describe('spawn', () => {
  it('starts an unrelated session after approval: no link, not in the caller\'s folder, in the caller\'s mode', async () => {
    const w = await world();
    const folder = await w.workspace.addGroup('Mine');
    w.agents.script = async (turn) => {
      if (turn.text === 'go') await turn.options.tools.spawn({ project: 'repoB', brief: 'Unrelated chore in B' });
    };
    const caller = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'go', groupId: folder.id, permission: 'edits' });
    await until(() => w.card(caller.id) !== undefined);
    expect(w.card(caller.id)).toMatchObject({ tool: 'spawn', detail: expect.stringContaining('repoB · claude') });
    await w.answer(caller.id, 'allow');
    await w.settle();
    const state = await w.workspace.state();
    expect(state.links).toHaveLength(0);
    const spawned = state.sessions.find((s) => s.title === 'Unrelated chore in B')!;
    expect(spawned).toMatchObject({ startedIn: w.b.id, groupId: null });
    expect(w.agents.starts.find((s) => s.prompt === 'Unrelated chore in B')!.options.permission).toBe('edits');
  });
});

describe('which modes start sessions without a card', () => {
  const spawning = (w: Awaited<ReturnType<typeof world>>, permission: PermissionLevel) => {
    w.agents.script = async (turn) => {
      if (turn.text === 'go') await w.call(turn, 'spawn', () => turn.options.tools.spawn({ project: 'repoB', brief: 'Chore in B' }));
    };
    return w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'go', permission });
  };

  for (const permission of ['auto', 'bypass'] as const) {
    it(`spawn starts at once from ${permission} mode, and the new session runs in Auto, never Bypass`, async () => {
      const w = await world();
      const caller = await spawning(w, permission);
      await w.settle();
      expect(w.card(caller.id)).toBeUndefined();
      expect(w.toolText.get('spawn')).toMatch(/^Started a separate session/);
      expect(w.agents.starts.find((s) => s.prompt === 'Chore in B')!.options.permission).toBe('auto');
    });
  }

  for (const permission of ['ask', 'edits', 'plan'] as const) {
    it(`spawn asks first from ${permission} mode`, async () => {
      const w = await world();
      const caller = await spawning(w, permission);
      await until(() => w.card(caller.id) !== undefined, 'approval card');
      expect(w.card(caller.id)).toMatchObject({ kind: 'approval', tool: 'spawn' });
      expect(w.agents.starts.some((s) => s.prompt === 'Chore in B')).toBe(false);
    });
  }

  it('add_project still asks in auto mode', async () => {
    const w = await world();
    w.agents.script = async (turn) => {
      if (turn.text === 'go') await turn.options.tools.addProject({ path: makeRepo() });
    };
    const caller = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'go', permission: 'auto' });
    await until(() => w.card(caller.id) !== undefined, 'approval card');
    expect(w.card(caller.id)).toMatchObject({ kind: 'approval', tool: 'add_project' });
    await w.answer(caller.id, 'deny');
    await w.settle();
  });
});

describe('limits', () => {
  it('refuses more than 5 tasks, shows the refusal, and asks nothing', async () => {
    const w = await world();
    let text = '';
    w.agents.script = async (turn) => {
      if (turn.text === 'go') text = (await turn.options.tools.delegate({ tasks: Array.from({ length: DEFAULT_LIMITS.maxChildrenPerDelegate + 1 }, (_, i) => ({ project: 'repoA', brief: `t${i}` })) })).text;
    };
    const s = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'go' });
    await w.settle();
    expect(text).toMatch(/at most 5 tasks; got 6/);
    expect(w.runtime.overlay(s.id)!.messages.some((m) => m.notice === 'error' && /refused delegate/.test(m.text))).toBe(true);
    expect(w.card(s.id)).toBeUndefined();
  });

  it('refuses a tree deeper than 2 levels', async () => {
    const w = await world();
    const answers: string[] = [];
    w.agents.script = async (turn) => {
      const level = /^L(\d)/.exec(turn.text)?.[1];
      if (level === undefined) return;
      answers.push(`${level}:${(await turn.options.tools.delegate({ tasks: [{ project: 'repoB', brief: `L${Number(level) + 1} child` }] })).text.slice(0, 90)}`);
    };
    const root = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'L0 root', permission: 'auto' });
    // A child runs in its caller's mode, so in Auto the whole chain starts without a card: the limit is what stops it.
    await w.settle();
    expect(root.id).toBeDefined();
    expect(answers[0]).toMatch(/^0:Started 1 session/);
    expect(answers[1]).toMatch(/^1:Started 1 session/);
    expect(answers[2]).toMatch(/^2:A session tree can be at most 2 levels deep/);
  });

  it('checks a tool call against the limits set in Settings → Workflow, stating the number in force', async () => {
    const w = await world();
    await w.workspace.limits.set({ maxChildrenPerDelegate: 2, maxDepth: 2, maxLiveSessionsPerTree: 10 });
    let text = '';
    w.agents.script = async (turn) => {
      if (turn.text === 'go') text = (await turn.options.tools.delegate({ tasks: Array.from({ length: 3 }, (_, i) => ({ project: 'repoA', brief: `t${i}` })) })).text;
    };
    await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'go' });
    await w.settle();
    expect(text).toMatch(/at most 2 tasks; got 3/);
  });

  it('refuses when the tree already has 10 live sessions', async () => {
    const w = await world();
    w.agents.hold = true; // sessions stay running
    const results: string[] = [];
    w.agents.script = async (turn) => {
      if (turn.text !== 'root') return;
      for (let i = 0; i < 3; i++) results.push((await turn.options.tools.delegate({ tasks: Array.from({ length: 4 }, (_, j) => ({ project: 'repoB', brief: `c${i}${j}` })) })).text.slice(0, 120));
    };
    const root = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'root', permission: 'auto' });
    await w.runtime.idle(root.id); // its worktree is made after start returns
    await w.agents.settled();
    // 1 root + 4 + 4 = 9 live; a third batch of 4 would make 13.
    expect(results[0]).toMatch(/^Started 4/);
    expect(results[1]).toMatch(/^Started 4/);
    expect(results[2]).toMatch(/at most 10 live sessions; this one has 9/);
  });
});

describe('the standing instruction and the connected check', () => {
  it('routes a scratch session through the project inventory and distinguishes delegation from handoff', async () => {
    const w = await world();
    await w.runtime.start({ agent: 'claude', projectId: null, prompt: 'x' });
    await w.settle();
    const text = w.agents.starts[0]!.options.instruction;
    for (const t of ['list_projects', 'add_project', 'move_to_project', 'handoff', 'delegate', 'spawn', 'session_status']) expect(text).toContain(`mcp__kestrel__${t}`);
    expect(text).toContain('Also delegate when asked');
    expect(text).toContain('Report the result here');
    expect(text).toContain('Stop after handoff');
    expect(text).toMatch(/has no project\. You are in a scratch folder/);
    expect(text).toContain("An edit to a path outside your folder follows this session's permission mode");
    expect(text).toContain('repoA');
    expect(text).toContain('repoB');
  });

  it('records which Kestrel tools are missing so the header can name them', async () => {
    const w = await world();
    const adapter = w.agents.adapter();
    const runtime = new SessionRuntime(w.workspace, { claude: { ...adapter, start: (o, p, emit) => adapter.start(o, p, (e) => emit(e.type === 'started' ? { ...e, kestrelTools: 'missing', missing: ['spawn'] } : e)) } }, w.data);
    const s = await runtime.start({ agent: 'claude', projectId: null, prompt: 'x' });
    await w.settle();
    const detail = (await w.workspace.detail(s.id))!;
    expect(detail).toMatchObject({ kestrelTools: 'missing', kestrelMissing: ['spawn'] });
  });
});

describe('where a started session shows in the conversation', () => {
  it('marks each session in the caller\'s conversation where it was started', async () => {
    const w = await world();
    w.agents.script = async (turn) => {
      if (turn.text === 'both') {
        await turn.options.tools.delegate({ tasks: [{ project: 'repoB', brief: 'Child B' }] });
        await turn.options.tools.spawn({ project: 'repoA', brief: 'Unrelated' });
      }
    };
    const parent = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'both', permission: 'auto' });
    await w.settle();
    const messages = w.runtime.overlay(parent.id)!.messages;
    const started = messages.flatMap((m) => (m.started ? [m.started] : []));
    const state = await w.workspace.state();
    const delegated = state.links.find((l) => l.parentId === parent.id)!.childId;
    const spawned = state.sessions.find((s) => s.id !== parent.id && s.id !== delegated)!.id;
    expect(started).toEqual([{ sessionId: delegated, kind: 'delegate' }, { sessionId: spawned, kind: 'spawn' }]);
    // In the conversation, after the message that asked for them.
    expect(messages.findIndex((m) => m.started?.sessionId === delegated)).toBeGreaterThan(messages.findIndex((m) => m.author === 'you'));
  });
});

describe('abandoned approval', () => {
  it('a stopped caller\'s pending delegate card resolves as declined and nothing starts', async () => {
    const w = await world();
    let text = '';
    w.agents.script = async (turn) => {
      if (turn.text === 'go') text = (await turn.options.tools.delegate({ tasks: [{ project: 'repoB', brief: 'x' }] })).text;
    };
    w.agents.hold = true;
    const s = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'go' });
    await until(() => w.card(s.id) !== undefined);
    await w.runtime.stop(s.id);
    await w.agents.settled();
    expect(text).toMatch(/declined/);
    expect(await w.children(s.id)).toHaveLength(0);
    expect(existsSync(w.data)).toBe(true);
  });
});

describe('a signed commit in a child (0.0.18)', () => {
  it('a child of a repository that signs gets GnuPG read and its agent socket; its parent, not confined, gets nothing', async () => {
    const w = await world(true);
    w.agents.script = async (turn) => {
      if (turn.text === 'split') await turn.options.tools.delegate({ tasks: [{ project: 'repoB', brief: 'Child B' }] });
    };
    await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'split', permission: 'auto' });
    await w.settle();
    const [parent, child] = w.agents.starts;
    expect(parent!.options.commitSigning).toBeUndefined();
    expect(child!.options.confineShell).toBe(true);
    expect(child!.options.commitSigning).toEqual({ read: ['/Users/me/.gnupg'], sockets: ['/Users/me/.gnupg/S.gpg-agent'] });
  });

  it("a child is kept from Kestrel's credential store; the session the user started is not", async () => {
    const w = await world(false);
    w.agents.script = async (turn) => {
      if (turn.text === 'split') await turn.options.tools.delegate({ tasks: [{ project: 'repoB', brief: 'Child B' }] });
    };
    await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'split', permission: 'auto' });
    await w.settle();
    const [parent, child] = w.agents.starts;
    const secrets = child!.options.protectedFiles!;
    expect(secrets.map((f) => basename(f)).sort()).toEqual([PROTECTED_FILES.artifactsPlain, PROTECTED_FILES.artifactsSealed, 'connect.json', 'connect.sealed', 'hooks.json', 'hooks.sealed', 'mcp-servers.json', 'mcp-servers.sealed', 'trackers.json', 'trackers.sealed', 'vault-shares.json', 'vault-shares.sealed']);
    expect(secrets.every((f) => dirname(f) === w.data)).toBe(true);
    expect(await child!.options.intercept!({ tool: 'Read', input: { file_path: join(w.data, 'trackers.json') } })).toEqual({ allow: false, message: PROTECTED_REFUSAL });
    expect(await child!.options.intercept!({ tool: 'Bash', input: { command: `cat ${join(w.data, 'connect.sealed')}` } })).toEqual({ allow: false, message: PROTECTED_REFUSAL });
    // The workflows' hook secrets are kept the same way, by reading and by a command.
    expect(await child!.options.intercept!({ tool: 'Read', input: { file_path: join(w.data, 'hooks.sealed') } })).toEqual({ allow: false, message: PROTECTED_REFUSAL });
    expect(await child!.options.intercept!({ tool: 'Bash', input: { command: `cat ${join(w.data, 'hooks.json')}` } })).toEqual({ allow: false, message: PROTECTED_REFUSAL });
    expect(await child!.options.intercept!({ tool: 'Read', input: { file_path: join(w.data, 'notes.txt') } })).toEqual({ allow: true });
    // The top-level session is not confined: it can read the file, as the user can.
    expect(parent!.options.protectedFiles).toBeUndefined();
    expect(await parent!.options.intercept!({ tool: 'Read', input: { file_path: join(w.data, 'trackers.json') } })).toEqual({ allow: true });
  });

  it('a child of a repository that does not sign gets nothing for signing, nor with the switch off', async () => {
    const w = await world(false);
    w.agents.script = async (turn) => {
      if (turn.text === 'split') await turn.options.tools.delegate({ tasks: [{ project: 'repoB', brief: 'Child B' }] });
    };
    await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'split', permission: 'auto' });
    await w.settle();
    expect(w.agents.starts[1]!.options.commitSigning).toBeUndefined();

    const off = await world(true);
    await off.runtime.commitSigning.setAllowed(false);
    off.agents.script = w.agents.script;
    await off.runtime.start({ agent: 'claude', projectId: off.a.id, prompt: 'split', permission: 'auto' });
    await off.settle();
    expect(off.agents.starts[1]!.options.commitSigning).toBeUndefined();
  });
});
