// Load-based routing (worker-nodes.md section 19) between two real desks of one account.
import { Refused } from '@kestrel/agent-contract/core';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { realPushGit } from '../runtime/node-push.ts';
import { until, type Turn } from '../test-agent.ts';
import type { ToolResult } from '@kestrel/agent-contract';
import { acrossDesks, git, world, type World, caller, childThere, quiet } from './across-test-support.ts';

acrossDesks();

describe('load-based routing (worker-nodes.md section 19)', () => {
  const load = (cpu: number) => ({ load: { v: 1 as const, cpu, cores: 8, load1: null, memTotal: 100, memAvailable: 50 }, at: Date.now(), live: true });
  /** Both desks measured, the Mac mini's offers read, and routing on. */
  async function routing(here: number, there: number) {
    const w = await world();
    const port = w.laptop.runtime.elsewhere!;
    w.laptop.runtime.elsewhere = { ...port, loadHere: () => load(here), loads: () => new Map([[w.mini.id(), load(there)]]) };
    vi.spyOn(w.laptop.workspace.accountOffers, 'view').mockResolvedValue({ [w.mini.id()]: { machine: { id: w.mini.id(), name: 'Mac mini' }, made: 0, offers: {
      here: 'Mac mini', allowed: true, agents: ['claude'], presets: [], start: { agent: 'claude', model: '', effort: '', fast: false, permission: 'auto' }, providers: [], missing: [], projects: [], can: ['mac', 'xcode'],
    } } });
    await w.laptop.runtime.loadRouting.set(true);
    return w;
  }
  const notices = (w: World, id: string) => JSON.stringify(w.laptop.runtime.recordOf(id)!.messages);

  it('sends a part that names no computer to the less busy one, pushed with no question, and says so afterwards', async () => {
    const w = await routing(0.9, 0.1);
    let result: ToolResult | undefined;
    const parent = await caller(w, async (turn) => {
      writeFileSync(join(turn.options.directory, 'new.txt'), 'work\n');
      result = await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the tests.', title: 'Tests' }] });
    });
    expect(result?.isError, result?.text).toBeFalsy();
    const child = (await w.laptop.workspace.elsewhere()).children[0]!;
    expect(child?.machine.name, result?.text).toBe('Mac mini');
    await quiet(async () => (await childThere(w.mini, child.childId)) !== undefined, 'the child is on the Mac mini');
    const branch = git((await w.laptop.workspace.state()).sessions.find((s) => s.id === parent.id)!.worktreePath!, 'branch', '--show-current');
    expect(git(w.r.origin, 'show', `${branch}:new.txt`)).toBe('work');
    expect(w.laptop.runtime.recordOf(parent.id)!.messages.some((m) => m.input?.tool === 'delegate')).toBe(false);
    expect(notices(w, parent.id)).toContain('the least busy computer that can take it (10% CPU, 50% of memory free)');
    expect(notices(w, parent.id)).toContain(`committed the changed files and pushed ${branch} to origin, to send work`);
  });

  it('passes over a less busy computer that does not offer the model named for the part', async () => {
    const w = await routing(0.9, 0.1);
    w.laptop.fake.models = { fromSdk: true, models: [{ id: 'sonnet', label: 'Sonnet 5', efforts: ['high'] }] };
    let result: ToolResult | undefined;
    await caller(w, async (turn) => {
      // The part starts on this computer too, so its first turn runs this as well.
      if (turn.text === 'go') result = await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the tests.', title: 'Tests', model: 'sonnet', effort: 'high' }] });
    });
    expect(result?.isError, result?.text).toBeFalsy();
    expect((await w.laptop.workspace.elsewhere()).children).toHaveLength(0);
    await quiet(() => w.laptop.fake.starts.length === 2, 'the part starts here');
    expect(w.laptop.fake.starts[1]!.options).toMatchObject({ model: 'sonnet', effort: 'high' });
  });

  it.each([['an effort the model saved there does not take', {}], ['an effort with a role, filled there', { role: 'build' }]])('commits and pushes nothing for %s', async (_what, over) => {
    const w = await routing(0.9, 0.1);
    const models = [{ id: 'a', label: 'A', efforts: ['low'] }, { id: 'b', label: 'B', efforts: ['high'] }];
    w.laptop.fake.models = { fromSdk: true, models: [{ id: '', label: 'Default', efforts: ['high'] }, ...models] };
    const { [w.mini.id()]: mini } = await w.laptop.workspace.accountOffers.view();
    vi.spyOn(w.laptop.workspace.accountOffers, 'view').mockResolvedValue({ [w.mini.id()]: { ...mini!, offers: { ...mini!.offers, providers: [
      { agent: 'claude', name: 'Claude', default: 'a', models: models.map(({ id, label, efforts }) => ({ id, name: label, efforts })) },
    ] } } });
    const parent = await caller(w, async (turn) => {
      if (turn.text !== 'go') return;
      writeFileSync(join(turn.options.directory, 'new.txt'), 'work\n');
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the tests.', title: 'Tests', effort: 'high', ...over }] });
    });
    expect((await w.laptop.workspace.elsewhere()).children).toHaveLength(0);
    expect(git(w.r.origin, 'branch', '--format=%(refname:short)')).toBe('main');
    expect(notices(w, parent.id)).not.toContain('pushed');
  });

  it('keeps the part here, and pushes nothing, when this computer is the less busy one or routing is off', async () => {
    const w = await routing(0.1, 0.9);
    const delegate = async (turn: Turn) => void (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the tests.', title: 'Tests' }] }));
    await caller(w, delegate);
    expect((await w.laptop.workspace.elsewhere()).children).toHaveLength(0);
    expect(git(w.r.origin, 'branch', '--list').split('\n')).toHaveLength(1);
  });

  it.each(['running', 'asking'] as const)('never commits what another session is writing in the worktree, %s: the part stays here, queued behind it', async (how) => {
    const w = await routing(0.9, 0.1);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let result: ToolResult | undefined;
    let named: ToolResult | undefined;
    w.laptop.fake.script = async (turn) => {
      if (turn.text.includes('part of the task of the session')) {
        writeFileSync(join(turn.options.directory, 'half.txt'), 'half made\n');
        if (how === 'asking') turn.emit({ type: 'needs-input', request: { id: 'may-i', kind: 'approval', title: 'Run npm install?', detail: '', tool: 'Bash', options: [{ id: 'allow', label: 'Allow', role: 'allow' }] } });
        await held;
      } else if (turn.text === 'go') {
        await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Restyle it.', title: 'Restyle', role: 'design', worktree: 'guest' }] });
      } else if (turn.text.endsWith('more')) {
        result = await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build it.', title: 'Build', role: 'build' }] });
      } else if (turn.text.endsWith('there')) {
        named = await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build it.', title: 'Build', role: 'build', machine: 'Mac mini' }] });
      }
    };
    const parent = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission: 'auto' });
    const tree = async () => (await w.laptop.workspace.state()).sessions.find((s) => s.id === parent.id)!.worktreePath ?? '';
    await until(async () => existsSync(join(await tree(), 'half.txt')), 'the guest has written half its work');
    await until(async () => (await w.laptop.workspace.state()).sessions.find((s) => s.hostId === parent.id)?.state === (how === 'asking' ? 'attention' : 'running'), 'the guest holds the worktree');
    const head = git(await tree(), 'rev-parse', 'HEAD');
    await w.laptop.runtime.reply(parent.id, 'more');
    await until(() => result !== undefined, 'the second delegate answered');
    expect(git(await tree(), 'rev-parse', 'HEAD')).toBe(head);
    expect(git(w.r.origin, 'branch', '--list').split('\n')).toHaveLength(1);
    expect((await w.laptop.workspace.elsewhere()).children).toHaveLength(0);
    expect(result!.text).toContain('"Build"');
    expect(result!.text).toContain('waits after "Restyle"');
    expect(notices(w, parent.id)).not.toContain('runs on this computer');
    // One that names the computer is refused with the reason, and commits nothing either.
    await w.laptop.runtime.reply(parent.id, 'there');
    await until(() => named !== undefined, 'the third delegate answered');
    expect(named).toMatchObject({ isError: true, text: expect.stringContaining('"Restyle" is writing in this worktree now') });
    expect(git(await tree(), 'rev-parse', 'HEAD')).toBe(head);
    release();
    await w.laptop.settle();
  });

  it('two parts in worktrees of their own, one here and one there, start from the one commit of the changed files', async () => {
    const w = await routing(0.1, 0.09);
    let result: ToolResult | undefined;
    const parent = await caller(w, async (turn) => {
      if (turn.text !== 'go') return;
      writeFileSync(join(turn.options.directory, 'new.txt'), 'work\n');
      result = await turn.options.tools.delegate({ tasks: [
        { project: 'Shop', brief: 'Build one.', title: 'One', role: 'build', worktree: 'own' },
        { project: 'Shop', brief: 'Build two.', title: 'Two', role: 'build', worktree: 'own' },
      ] });
    });
    expect(result?.isError, result?.text).toBeFalsy();
    expect(result!.text).not.toContain('"started":false');
    const away = (await w.laptop.workspace.elsewhere()).children;
    const here = (await w.laptop.workspace.state()).sessions.filter((s) => s.ownWorktree);
    expect([away.length, here.length]).toEqual([1, 1]);
    const tree = (await w.laptop.workspace.state()).sessions.find((s) => s.id === parent.id)!.worktreePath!;
    expect(git(tree, 'rev-list', '--count', 'origin/main..HEAD')).toBe('1');
    expect(here[0]!.ownWorktree!.from.sha).toBe(git(tree, 'rev-parse', 'HEAD'));
    expect(away[0]!.part!.from.sha).toBe(git(tree, 'rev-parse', 'HEAD'));
  });

  it('says the branch was pushed even when the other computer then refuses the start, and counts no start there', async () => {
    const w = await routing(0.9, 0.1);
    vi.spyOn(w.mini.runtime, 'start').mockRejectedValue(new Refused('The Mac mini is full.'));
    const parent = await caller(w, async (turn) => {
      writeFileSync(join(turn.options.directory, 'new.txt'), 'work\n');
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the tests.', title: 'Tests' }] });
    });
    const branch = git((await w.laptop.workspace.state()).sessions.find((s) => s.id === parent.id)!.worktreePath!, 'branch', '--show-current');
    expect(git(w.r.origin, 'show', `${branch}:new.txt`)).toBe('work');
    expect(notices(w, parent.id).split(`pushed ${branch} to origin, to send work`)).toHaveLength(2);
    expect(notices(w, parent.id)).toContain('“Tests” was sent to Mac mini, the least busy computer that can take it, but did not start: ');
    expect(notices(w, parent.id)).toContain('The Mac mini is full.');
    expect(w.laptop.runtime.loadRouting.starting(w.mini.id())).toBe(0);
  });

  it('counts a start only once it is approved and made, and an approval holds while only the CPU changes', async () => {
    const w = await routing(0.9, 0.1);
    const answers: ToolResult[] = [];
    w.laptop.fake.script = async (turn) => {
      if (turn.text === 'go' || turn.text === 'again') answers.push(await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the tests.', title: 'Tests' }] }));
    };
    const parent = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission: 'ask' });
    const open = () => w.laptop.runtime.overlay(parent.id)?.messages.map((m) => m.input).find((i) => i?.tool === 'delegate' && !i.resolved);
    await until(() => open() !== undefined, 'the first card');
    const first = open()!;
    await w.laptop.runtime.answer(parent.id, first.id, { optionId: first.options.at(-1)!.id });
    await w.laptop.settle();
    expect(w.laptop.runtime.loadRouting.starting(w.mini.id())).toBe(0);
    const port = w.laptop.runtime.elsewhere!;
    w.laptop.runtime.elsewhere = { ...port, loads: () => new Map([[w.mini.id(), load(0.3)]]) };
    await w.laptop.runtime.reply(parent.id, 'again');
    await until(() => open() !== undefined, 'the second card');
    const second = open()!;
    // What a restart compares (`sameCard`): the destination and the branch, and no reading of the moment.
    expect(second.detail).toBe(first.detail);
    expect(second.detail).toContain('on Mac mini (least busy)');
    await w.laptop.runtime.answer(parent.id, second.id, { optionId: 'allow' });
    await until(() => answers.length === 2, 'the second delegate answered');
    expect((await w.laptop.workspace.elsewhere()).children).toHaveLength(1);
    expect(w.laptop.runtime.loadRouting.starting(w.mini.id())).toBe(1);
  });

  it('sends an unrelated session that only the other computer can run from a base branch, and pushes nothing', async () => {
    const w = await routing(0.1, 0.9);
    vi.spyOn(w.laptop.runtime.loadRouting, 'can').mockResolvedValue(['linux']);
    let result: ToolResult | undefined;
    await caller(w, async (turn) => {
      git(w.r.laptop, 'checkout', '-q', '--detach');
      git(turn.options.directory, 'checkout', '-q', 'main');
      writeFileSync(join(turn.options.directory, 'new.txt'), 'work\n');
      result = await turn.options.tools.spawn({ project: 'Shop', brief: 'Run the iOS tests.', title: 'iOS', needs: ['xcode'] });
    });
    expect(result?.isError, result?.text).toBeFalsy();
    expect(result!.text).toContain('on Mac mini');
    expect(git(w.r.origin, 'branch', '--format=%(refname:short)')).toBe('main');
  });

  it.each(['kept off', 'edited', 'edited and kept off'] as const)('starts nothing there, commits nothing and pushes nothing when the project is %s while the card is open', async (what) => {
    const w = await routing(0.1, 0.09);
    let result: ToolResult | undefined;
    w.laptop.fake.script = async (turn) => {
      if (turn.text !== 'go') return;
      result = await turn.options.tools.delegate({ tasks: [
        { project: 'Shop', brief: 'Build one.', title: 'One', role: 'build', worktree: 'own' },
        { project: 'Shop', brief: 'Build two.', title: 'Two', role: 'build', worktree: 'own' },
      ] });
    };
    const parent = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'go', permission: 'ask' });
    const open = () => w.laptop.runtime.overlay(parent.id)?.messages.map((m) => m.input).find((i) => i?.tool === 'delegate' && !i.resolved);
    await until(() => open() !== undefined, 'the card');
    expect(open()!.detail).toContain('on Mac mini');
    expect(open()!.detail).not.toContain('committed first');
    const tree = (await w.laptop.workspace.state()).sessions.find((s) => s.id === parent.id)!.worktreePath!;
    const head = git(tree, 'rev-parse', 'HEAD');
    const edited = what !== 'kept off';
    if (edited) writeFileSync(join(tree, 'late.txt'), 'late\n');
    if (what !== 'edited') {
      const port = w.laptop.runtime.elsewhere!;
      w.laptop.runtime.elsewhere = { ...port, keptOff: () => [w.shopHere.id] };
    }
    await w.laptop.runtime.answer(parent.id, open()!.id, { optionId: 'allow' });
    await until(() => result !== undefined, 'the delegate answered');
    expect(result!.text).toContain(edited ? 'Files changed in this worktree after this was asked' : 'Shop is kept off Kestrel Connect');
    expect(git(tree, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(w.r.origin, 'branch', '--format=%(refname:short)')).toBe('main');
    expect((await w.laptop.workspace.elsewhere()).children).toHaveLength(0);
    // Changed files refuse the whole call; a project kept off still has its part here.
    expect((await w.laptop.workspace.state()).sessions.filter((s) => s.ownWorktree)).toHaveLength(edited ? 0 : 1);
  });

  it('starts the part here from the commit that was pushed, whatever is edited while the push runs', async () => {
    const w = await routing(0.1, 0.09);
    const push = realPushGit.push;
    vi.spyOn(realPushGit, 'push').mockImplementationOnce(async (worktree, refspec) => {
      const done = await push(worktree, refspec);
      writeFileSync(join(worktree, 'late.txt'), 'late\n');
      return done;
    });
    const parent = await caller(w, async (turn) => {
      if (turn.text !== 'go') return;
      await turn.options.tools.delegate({ tasks: [
        { project: 'Shop', brief: 'Build one.', title: 'One', role: 'build', worktree: 'own' },
        { project: 'Shop', brief: 'Build two.', title: 'Two', role: 'build', worktree: 'own' },
      ] });
    });
    const sessions = (await w.laptop.workspace.state()).sessions;
    const there = (await w.laptop.workspace.elsewhere()).children[0]!.part!.from.sha;
    expect(sessions.find((s) => s.ownWorktree)!.ownWorktree!.from.sha).toBe(there);
    expect(git(sessions.find((s) => s.id === parent.id)!.worktreePath!, 'status', '--porcelain')).toBe('?? late.txt');
  });
});
