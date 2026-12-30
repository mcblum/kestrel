// Delegating to another computer of the account, between two real desks (worker-nodes.md section 11.1; Matt,
// 2026-11-29): a session on the laptop delegates to the Mac mini. Kestrel commits the caller's changed files, pushes its
// branch to a real bare `origin`, and starts the child there through `session.start` at that commit; when the child's
// turn ends, its branch is pushed and its report crosses back and reaches the caller as a local child's would. Every
// refusal is said in words an agent can act on, and nothing runs on the laptop instead. Each desk runs one session in a
// test here, so its fake agent's turns are that session's.
import { bookWithRole } from '@kestrel/agent-contract/factories';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Desk } from '../connect/link/two-desks.ts';
import { makeRepo } from '../test-repo.ts';
import { until } from '../test-agent.ts';
import { turnFactoriesOn } from '../test-factories.ts';
import type { ToolResult } from '@kestrel/agent-contract';
import { NOBODY, type WhoDoesWhat } from '@kestrel/agent-contract';
import { acrossDesks, git, world, type World, caller, childThere, quiet } from './across-test-support.ts';

acrossDesks();

describe('delegate naming another computer', () => {
  it('commits and pushes the caller\'s work, starts the child there at that commit, and its report comes back with its branch', async () => {
    const w = await world();
    // The child's turn there: it commits its results and says how it went.
    w.mini.fake.script = async (turn) => {
      writeFileSync(join(turn.options.directory, 'results.txt'), 'all green\n');
      git(turn.options.directory, 'add', '.');
      git(turn.options.directory, 'commit', '-q', '-m', 'test: record the results');
      turn.emit({ type: 'message', id: 'r1', text: 'All 412 tests pass.', delta: 'All 412 tests pass.', done: true });
    };
    let answer = '';
    const session = await caller(w, async (turn) => {
      // Work the caller has not committed: Kestrel commits it before the push.
      writeFileSync(join(turn.options.directory, 'feature.txt'), 'half done\n');
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the full test suite.', title: 'Run the suite', machine: 'mac mini' }] })).text;
    });
    expect(answer).toMatch(/^Started 1 session; you are their orchestrator\./);
    expect(answer).toMatch(/One runs on another computer \(Mac mini\)/);
    const [result] = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string; on: string; from: string; started: boolean }[];
    expect(result).toMatchObject({ on: 'Mac mini', started: true, title: 'Run the suite' });

    // The caller's branch is on origin with its changed file, at the commit the child was given.
    const here = (await w.laptop.workspace.state()).sessions.find((s) => s.id === session.id)!;
    const pushed = git(w.r.origin, 'rev-parse', `refs/heads/${here.branch}`);
    expect(result!.from).toBe(`${here.branch} @ ${pushed.slice(0, 7)}`);
    expect(git(w.r.origin, 'show', `${pushed}:feature.txt`)).toBe('half done');
    expect(git(w.r.origin, 'log', '-1', '--format=%s', pushed)).toBe(`chore: work so far, before "Run the suite" runs on Mac mini`);
    // Pushed, never forced, never the base: main is where it was.
    expect(git(w.r.origin, 'rev-parse', 'refs/heads/main')).not.toBe(pushed);

    // There: a session under that id, a child of the caller, its worktree cut from that commit.
    await quiet(async () => (await childThere(w.mini, result!.id)) !== undefined, 'the child starts on the Mac mini');
    await w.mini.settle();
    const child = (await childThere(w.mini, result!.id))!;
    const first = w.mini.fake.turns[0]!;
    expect(first.text).toMatch(new RegExp(`^\\[Kestrel\\] You start from \`${here.branch}\` at ${pushed.slice(0, 7)}, which "${session.title}" on MacBook Pro pushed`));
    expect(first.text).toMatch(/Run the full test suite\.$/);
    expect(readFileSync(join(first.options.directory, 'feature.txt'), 'utf8')).toBe('half done\n');
    const links = (await w.mini.workspace.state()).links;
    expect(links.find((l) => l.childId === child.id)).toMatchObject({ parentId: session.id, kind: 'delegate' });
    expect(first.options.permission).toBe('auto');
    expect(first.options.outsideInherit?.allows()).toBe(true);
    await w.mini.runtime.sandboxAllow.setInherit(false);
    expect(first.options.outsideInherit?.allows()).toBe(false);
    expect(first.options.outsideInherit?.offerable()).toBe(true);

    // Its turn ended: its branch is on origin, and the caller hears it as a local child's report, once.
    await until(() => w.laptop.fake.turns.some((t) => t.text.includes('Your delegated session')), 'the caller hears back');
    const report = w.laptop.fake.turns.find((t) => t.text.includes('Your delegated session'))!.text;
    const childHead = git(w.r.origin, 'rev-parse', `refs/heads/${child.branch}`);
    expect(git(w.r.origin, 'show', `${childHead}:results.txt`)).toBe('all green');
    expect(report).toContain(`[Kestrel] Your delegated session "${child.title}" (${child.id}) in Shop finished. Its last message: All 412 tests pass.`);
    expect(report).toContain(`Its commits are on \`${child.branch}\` at ${childHead.slice(0, 7)} on \`origin\``);
    expect((await w.mini.workspace.elsewhere()).outbox).toEqual([]);
    const cards = w.laptop.runtime.recordOf(session.id)!.messages.filter((m) => m.delegationReport);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.delegationReport).toEqual({ sessionId: child.id, title: 'Run the suite', markdown: 'All 412 tests pass.' });
    expect(cards[0]?.text).toContain(`Its commits are on \`${child.branch}\` at ${childHead.slice(0, 7)} on \`origin\``);

    // session_status reads it from its head here.
    const status = await w.laptop.runtime.delegation.hostFor(session.id).sessionStatus({});
    expect(JSON.parse(status.text)).toContainEqual(expect.objectContaining({ id: child.id, runsOn: 'Mac mini' }));
  });

  it('a child there starts with the caller\'s tags, and that computer takes them', async () => {
    const w = await world();
    let id = '';
    await caller(w, async (turn) => {
      const [top] = (await w.laptop.workspace.state()).sessions;
      await w.laptop.workspace.tagSession(top!.id, 'PROJ-482');
      const { text } = await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the checks.', machine: 'mac mini' }] });
      id = (JSON.parse(text.slice(text.indexOf('['))) as { id: string }[])[0]!.id;
    });
    await quiet(async () => (await childThere(w.mini, id)) !== undefined, 'the child starts on the Mac mini');
    expect((await w.laptop.workspace.view()).sessions.find((s) => s.id === id)?.tags).toEqual(['PROJ-482']);
    for (const desk of [w.laptop.desk, w.mini.desk]) {
      await desk.arrangement!.run();
      await desk.arrangement!.settled();
    }
    expect((await childThere(w.mini, id))?.tags).toEqual(['PROJ-482']);
  });

  it.each([
    { reason: 'the sender disables inheritance', permission: 'auto', inherit: false },
    { reason: 'the caller is in Manual', permission: 'ask', inherit: true },
  ] as const)('omits command inheritance when $reason', async ({ permission, inherit }) => {
    const w = await world();
    const sent = vi.spyOn(w.laptop.runtime.elsewhere!, 'ask');
    await w.laptop.runtime.sandboxAllow.setInherit(inherit);
    w.laptop.fake.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the checks.', machine: 'Mac mini' }] });
    };
    const parent = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission });
    if (permission === 'ask') {
      const card = () => w.laptop.runtime.overlay(parent.id)?.messages.find((m) => m.input?.tool === 'delegate')?.input;
      await until(() => !!card(), 'the Manual caller asks to delegate');
      await w.laptop.runtime.answer(parent.id, card()!.id, { optionId: 'allow' });
    }
    await until(() => w.mini.fake.starts.length === 1, 'the child starts on the Mac mini');
    const link = sent.mock.calls.find(([, op]) => op === 'session.start')?.[2].link;
    expect(link).toMatchObject({ parentId: parent.id });
    expect(link).not.toHaveProperty('inheritsCommands');
    const options = w.mini.fake.starts[0]!.options;
    expect(options.permission).toBe(permission);
    expect(options.outsideInherit?.allows()).toBe(false);
  });

  it('honors the preset picked on an Ask me first card on the destination', async () => {
    const w = await world();
    const who: WhoDoesWhat = {
      ...NOBODY,
      presets: [
        { id: 'configured', name: 'Configured', agent: 'claude', model: 'sonnet', effort: '', fast: false },
        { id: 'chosen', name: 'Chosen', agent: 'claude', model: 'haiku', effort: '', fast: false },
      ],
      roles: { ...NOBODY.roles, build: 'configured' },
      modes: { design: 'auto', build: 'ask', review: 'auto' },
    };
    await w.mini.runtime.whoDoesWhat.set(who);
    await w.laptop.runtime.whoDoesWhat.set(who);
    let result: ToolResult | undefined;
    w.laptop.fake.script = async (turn) => {
      if (turn.n === 1) result = await turn.options.tools.delegate({
        tasks: [{ project: 'Shop', brief: 'Run the checks.', machine: 'Mac mini', role: 'build' }],
      });
    };
    const parent = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission: 'auto' });
    const card = () => w.laptop.runtime.overlay(parent.id)?.messages.find((message) => message.input?.tool === 'delegate')?.input;
    await until(() => card() !== undefined, 'the delegation choice');
    expect(w.mini.fake.starts).toHaveLength(0);
    await w.laptop.runtime.answer(parent.id, card()!.id, { optionId: 'model-chosen' });
    await until(() => result !== undefined, 'the delegation result');
    expect(result?.text).toMatch(/^Started 1 session/);
    await until(() => w.mini.fake.starts.length === 1, 'the child uses the selected preset');
    expect(w.mini.fake.starts[0]!.options.model).toBe('haiku');
  });

  it.each([['no role', undefined], ['a role', 'build']])('a model named for the part goes with it, checked by what that computer’s agent offers: %s', async (_what, role) => {
    const w = await world();
    const who: WhoDoesWhat = { ...NOBODY, presets: [{ id: 'building', name: 'Building', agent: 'claude', model: 'opus', effort: 'high', fast: false }], roles: { ...NOBODY.roles, build: 'building' } };
    await w.mini.runtime.whoDoesWhat.set(who);
    await w.laptop.runtime.whoDoesWhat.set(who);
    // Only the Mac mini has it: this computer's list says nothing of what runs there.
    w.mini.fake.models = { fromSdk: true, models: [{ id: 'opus', label: 'Opus 5', efforts: ['high'] }, { id: 'sonnet', label: 'Sonnet 5', efforts: ['high'] }] };
    const answers: string[] = [];
    await caller(w, async (turn) => {
      for (const model of ['haiku', 'Sonnet 5']) answers.push((await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Fix the total.', title: 'Total', machine: 'Mac mini', model, role }] })).text);
    });
    expect(answers[0]).toMatch(/“haiku” is not a model Claude.*offers on .*Opus 5 \(opus\), Sonnet 5 \(sonnet\)/);
    expect(answers[1]).toMatch(/^Started 1 session/);
    await quiet(() => w.mini.fake.starts.length === 1, 'the part starts on the Mac mini');
    expect(w.mini.fake.starts[0]!.options).toMatchObject({ model: 'sonnet', ...(role ? { effort: 'high' } : {}) });
  });

  it.each(['delegate', 'spawn', 'handoff'] as const)('%s: an effort named, alone or with a model, is what the session there runs at', async (tool) => {
    const w = await world();
    w.mini.fake.models = { fromSdk: true, models: [{ id: '', label: 'Default', resolves: 'opus', efforts: ['low', 'high'] }, { id: 'opus', label: 'Opus 5', efforts: ['low', 'high'] }, { id: 'sonnet', label: 'Sonnet 5', efforts: ['low', 'high', 'xhigh'] }] };
    const answers: ToolResult[] = [];
    await caller(w, async (turn) => {
      const start = (asked: { model?: string; effort: string }) => tool === 'handoff' ? turn.options.tools.handoff({ project: 'Shop', summary: 'Fix it.', title: 'Total', machine: 'Mac mini', ...asked })
        : tool === 'spawn' ? turn.options.tools.spawn({ project: 'Shop', brief: 'Fix it.', title: 'Total', machine: 'Mac mini', ...asked })
        : turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Fix it.', title: 'Total', machine: 'Mac mini', ...asked }] });
      for (const asked of [{ effort: 'xhigh' }, { effort: 'low' }, { model: 'sonnet', effort: 'xhigh' }]) answers.push(await start(asked));
    });
    expect(answers[0]!.isError).toBe(true);
    expect(answers[0]!.text).toMatch(/“xhigh” is not an effort level .* takes on .*Low \(low\), High \(high\)/);
    expect(answers.slice(1).map((a) => a.isError ?? false), answers.map((a) => a.text).join()).toEqual([false, false]);
    await quiet(() => w.mini.fake.starts.length === 2, 'both start on the Mac mini');
    // Two starts there at once: either may come first.
    expect(w.mini.fake.starts.map(({ options }) => [options.model ?? '', options.effort]).sort()).toEqual([['', 'low'], ['sonnet', 'xhigh']]);
  });

  it('a role the user added goes there by id and runs on its kind\'s presets; a computer without the role yet refuses with the reason', async () => {
    const w = await world();
    const who: WhoDoesWhat = { ...NOBODY, presets: [{ id: 'building', name: 'Building', agent: 'claude', model: 'sonnet', effort: '', fast: false }], roles: { ...NOBODY.roles, build: 'building' } };
    await w.mini.runtime.whoDoesWhat.set(who);
    await w.laptop.runtime.whoDoesWhat.set(who);
    // Added roles apply only with Factories on (Settings → Experimental); each desk is switched on here without the sync.
    await turnFactoriesOn(w.laptop.runtime);
    await turnFactoriesOn(w.mini.runtime);
    // The roles are the account's (agents-sync.ts); both computers hold the same one here without the sync.
    const addRole = (desk: Desk) => desk.workspace.agents.change((b, now) => ({ book: bookWithRole(b, 'r-checkout', { name: 'Checkout fixes', kind: 'build', about: '' }, now), answer: undefined }));
    await addRole(w.laptop);
    let answer = '';
    await caller(w, async (turn) => {
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Fix the total.', title: 'Total', role: 'Checkout fixes', machine: 'mac mini' }] })).text;
    });
    expect(answer).toContain('Mac mini may not have the account\'s roles yet');
    expect(w.mini.fake.starts).toHaveLength(0);

    await addRole(w.mini);
    await caller(w, async (turn) => {
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Fix the total.', title: 'Total', role: 'Checkout fixes', machine: 'mac mini' }] })).text;
    });
    const [result] = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string; started: boolean }[];
    expect(result).toMatchObject({ started: true });
    await quiet(() => w.mini.fake.starts.length === 1, 'the part starts on the Mac mini');
    expect(w.mini.fake.starts[0]!.options.model).toBe('sonnet');
  });

  it('a role part that runs on another agent there is reported and listed as that agent, not the caller\'s', async () => {
    const w = await world();
    const who: WhoDoesWhat = { ...NOBODY, presets: [{ id: 'drawing', name: 'Drawing', agent: 'codex', model: 'x', effort: '', fast: false }], roles: { ...NOBODY.roles, design: 'drawing' } };
    await w.mini.runtime.whoDoesWhat.set(who);
    await w.laptop.runtime.whoDoesWhat.set(who);
    let answer = '';
    await caller(w, async (turn) => {
      answer = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Redraw the checkout page.', title: 'Checkout look', role: 'design', machine: 'mac mini' }] })).text;
    });
    const [result] = JSON.parse(answer.slice(answer.indexOf('['))) as { id: string; started: boolean; agent?: string }[];
    expect(result).toMatchObject({ started: true, agent: 'codex' });
    expect((await childThere(w.mini, result!.id))!.agent).toBe('codex');
    expect((await w.laptop.workspace.view()).sessions.find((s) => s.id === result!.id)).toMatchObject({ agent: 'codex' });
  });

  it('lists which computers have each project, and whether they take work', async () => {
    const w = await world();
    let listed: unknown[] = [];
    await caller(w, async (turn) => {
      listed = await turn.options.tools.listProjects();
    });
    expect(listed).toContainEqual(expect.objectContaining({ name: 'Shop', computers: [expect.objectContaining({ computer: 'Mac mini', has: 'yes' })] }));
  });
});

describe('what delegating to another computer refuses', () => {
  const delegateTo = async (w: World, task: Record<string, unknown>) => {
    let result: ToolResult = { text: '' };
    await caller(w, async (turn) => {
      result = await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run it.', title: 'Run it', ...task }] as never });
    });
    return result;
  };

  it('a name no computer of the account has, listing the computers', async () => {
    const w = await world();
    const r = await delegateTo(w, { machine: 'Linux box' });
    expect(r).toMatchObject({ isError: true, text: 'No computer of your account is called "Linux box". Its other computers: Mac mini.' });
  });

  it('a computer whose starts from other devices are off, in its own words, and nothing is left behind', async () => {
    const w = await world();
    await w.mini.runtime.remoteStarts.setAllowed(false);
    const r = await delegateTo(w, { machine: 'Mac mini' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('Starting sessions on Mac mini from other devices is off in its Settings.');
    expect((await w.laptop.workspace.elsewhere()).children).toEqual([]);
    expect((await w.mini.workspace.state()).sessions).toEqual([]);
  });

  it('a computer that cannot be reached is named, and nothing runs here instead', async () => {
    const w = await world();
    await w.mini.desk.setEnabled(false);
    const r = await delegateTo(w, { machine: 'Mac mini' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/Mac mini cannot be reached/);
    expect((await w.laptop.workspace.state()).sessions).toHaveLength(1);
  });

  it('a project that computer does not have', async () => {
    const w = await world();
    await w.laptop.runtime.registerProject(makeRepo(), 'Notes');
    let result: ToolResult = { text: '' };
    await caller(w, async (turn) => {
      result = await turn.options.tools.delegate({ tasks: [{ project: 'Notes', brief: 'Tidy.', title: 'Tidy', machine: 'Mac mini' }] });
    });
    expect(result).toMatchObject({ isError: true, text: 'Mac mini does not have Notes. Clone it there first, or pick a project it has.' });
  });

  it('a start whose commit is not on that branch on origin, before anything is made there', async () => {
    const w = await world();
    const asked = await w.laptop.desk.remote.ask(w.mini.id(), 'session.start', {
      text: 'go',
      projectId: w.shopThere.id,
      startId: '3f2b8c1e-7d4a-4c9e-9a1b-2c3d4e5f6a7b',
      link: { parentId: 'p1', parentTitle: 'Caller', computer: 'MacBook Pro', kind: 'delegate', depth: 0 },
      from: { branch: 'main', sha: 'b'.repeat(40) },
    });
    expect(asked).toMatchObject({ ok: false, reached: true, reason: 'bbbbbbb is not on `main` on `origin` as Mac mini fetched it, so nothing was started. Push it there and delegate again.' });
    expect((await w.mini.workspace.state()).sessions).toEqual([]);
    expect((await w.mini.workspace.elsewhere()).parents).toEqual([]);
  });

  it('a report about a child this computer did not start there', async () => {
    const w = await world();
    const asked = await w.mini.desk.remote.ask(w.laptop.id(), 'session.report', { reportId: 'r1', fromId: 'c1', toId: 'p1', as: 'parent', text: 'done' });
    expect(asked).toMatchObject({ ok: false, reached: true, reason: 'No session here started, asked or waits on that session, so there is nobody here to tell.' });
    const waiter = await w.mini.desk.remote.ask(w.laptop.id(), 'session.report', { reportId: 'r2', fromId: 'c1', toId: 'p1', as: 'waiter', text: 'done' });
    expect(waiter).toMatchObject({ ok: false, reached: true, reason: 'No session here started, asked or waits on that session, so there is nobody here to tell.' });
  });
});
