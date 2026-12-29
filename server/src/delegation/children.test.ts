// An orchestrator hearing back from its children, asking a session that already exists, and stopping a workstream.
import { describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS } from '../limits.ts';
import { REPORT_MAX, reportOf } from '../delegation.ts';
import { SessionRuntime } from '../runtime.ts';
import { FakeAgents, until } from '../test-agent.ts';
import { Workspace } from '../workspace.ts';
import { delegationTests, quiets, quiet, world, writeFile } from './delegation-test-support.ts';

delegationTests();

describe('hearing back from children', () => {
  async function orchestrated() {
    const w = await world();
    w.agents.script = async (turn) => {
      if (turn.text === 'both') await turn.options.tools.delegate({ tasks: [{ project: 'repoA', brief: 'Child A' }, { project: 'repoB', brief: 'Child B' }] });
      else if (turn.text.startsWith('Child')) writeFile(turn);
    };
    const parent = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'both', permission: 'auto' });
    await w.settle();
    return { w, parent };
  }

  it('tells the orchestrator about each child exactly once, waking it when idle', async () => {
    const { w, parent } = await orchestrated();
    // Two children may finish while the orchestrator is still on its first wake turn; then their
    // news arrives together. Either way each child is reported once.
    const news = w.agents.turns.filter((t) => t.text.startsWith('[Kestrel]')).map((t) => t.text).join('\n');
    expect(news.match(/"Child A"/g)).toHaveLength(1);
    expect(news.match(/"Child B"/g)).toHaveLength(1);
    expect(news).toMatch(/finished/);
    expect(w.agents.turns.filter((t) => t.text.startsWith('[Kestrel]'))[0]!.options.directory).toBe((await w.session(parent.id)).worktreePath);
    expect(w.runtime.overlay(parent.id)!.messages.some((m) => m.notice === 'info')).toBe(true);
  });

  it('does not tell the parent twice about the same state of a child', async () => {
    const { w, parent } = await orchestrated();
    const [kid] = await w.children(parent.id);
    const before = w.agents.turns.length;
    await w.runtime.delegation.onChildState(kid!.session.id, 'done', '');
    await w.runtime.delegation.onChildState(kid!.session.id, 'done', '');
    await w.settle();
    expect(w.agents.turns.length).toBe(before);
    // A new state change is news again.
    w.runtime.delegation.onSessionRunning(kid!.session.id);
    await w.runtime.delegation.onChildState(kid!.session.id, 'done', '');
    await w.settle();
    expect(w.agents.turns.length).toBe(before + 1);
  });

  it('does not wake the orchestrator for a turn the user started by writing in the child', async () => {
    const { w, parent } = await orchestrated();
    const [kid] = await w.children(parent.id);
    const before = w.agents.turns.filter((t) => t.text.includes('Your delegated session')).length;
    expect(before).toBeGreaterThan(0);
    await w.runtime.reply(kid!.session.id, 'one more thing, from the user');
    await w.settle();
    expect((await w.session(kid!.session.id)).state).toBe('done');
    expect(w.agents.turns.filter((t) => t.text.includes('Your delegated session')).length).toBe(before);
  });

  it('still tells the orchestrator about a delegated turn the user spoke into while it ran', async () => {
    const w = await world();
    w.agents.midTurn = 'accept';
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    w.agents.script = async (turn) => {
      if (turn.text === 'one') await turn.options.tools.delegate({ tasks: [{ project: 'repoB', brief: 'Child B' }] });
      else if (turn.text.startsWith('Child')) {
        await gate; // the delegated turn is still running when the user writes in it
        writeFile(turn);
      }
    };
    const parent = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'one', permission: 'auto' });
    await until(async () => (await w.children(parent.id)).length === 1 && w.agents.starts.some((s) => s.prompt.startsWith('Child')));
    const kidId = (await w.children(parent.id))[0]!.session.id;
    await until(() => w.runtime.recordOf(kidId)?.handle?.busy() === true);
    await expect(w.runtime.reply(kidId, 'also update the changelog')).resolves.toBe('delivered');
    release();
    await w.settle();
    expect(w.agents.turns.filter((t) => t.text.includes('Your delegated session')).length).toBe(1);
  });

  it('records delegated and asked completions once, for the next turn', async () => {
    const w = await world();
    let kidId = '';
    w.agents.script = async (turn) => {
      if (turn.text === 'assign') await turn.options.tools.delegate({ tasks: [{ project: 'repoB', brief: 'Child B', completion: 'record' }] });
      if (turn.text.startsWith('Child B')) turn.emit({ type: 'message', id: 'record-result', text: '**Ready.**', delta: '**Ready.**', done: true });
      if (turn.text.includes('Push the branch')) turn.emit({ type: 'message', id: 'push-result', text: 'Pushed abc123.', delta: 'Pushed abc123.', done: true });
      if (turn.text === 'ask again') await turn.options.tools.askSession({ session: kidId, message: 'Push the branch', completion: 'record' });
    };
    const parent = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'assign', permission: 'auto' });
    await w.settle();
    kidId = (await w.children(parent.id))[0]!.session.id;
    const recorded = await w.workspace.storedDetail(parent.id);
    expect(recorded?.recordedReports).toEqual([expect.stringContaining('Its last message: **Ready.**')]);
    expect(recorded?.messages.filter((m) => m.delegationReport).map((m) => m.delegationReport)).toEqual([
      { sessionId: kidId, title: 'Child B', markdown: '**Ready.**' },
    ]);
    expect(w.runtime.recordOf(parent.id)?.inbox).toEqual([]);
    expect(w.agents.turns.filter((t) => t.text.includes('Your delegated session'))).toHaveLength(0);

    // The first report is part of the next turn, and a later ask wins over the parent role.
    await w.runtime.reply(parent.id, 'read the recorded report');
    await w.settle();
    expect(w.agents.turns.at(-1)?.text).toMatch(/Your delegated session[\s\S]*read the recorded report/);
    await w.runtime.reply(parent.id, 'ask again');
    await w.settle();
    expect((await w.workspace.storedDetail(parent.id))?.recordedReports).toEqual([expect.stringContaining('finished the turn you asked it for')]);
    expect(w.runtime.recordOf(parent.id)?.inbox).toEqual([]);
    await w.runtime.shutdown();
    const workspace = new Workspace(w.db);
    const agents = new FakeAgents();
    const runtime = new SessionRuntime(workspace, { claude: agents.adapter() }, w.data);
    quiets.push(workspace, agents);
    await runtime.recoverAfterRestart();
    await runtime.reply(parent.id, 'check the pipeline');
    await runtime.idle(parent.id);
    expect(agents.turns.at(-1)?.text).toMatch(/finished the turn you asked it for[\s\S]*Pushed abc123\.[\s\S]*check the pipeline/);
    expect((await workspace.storedDetail(parent.id))?.recordedReports).toEqual([]);
  });

  it.each(['failure', 'input'])('wakes the requester on %s in record mode', async (kind) => {
    const w = await world();
    const requester = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'requester', permission: 'auto' });
    const worker = await w.runtime.start({ agent: 'claude', projectId: w.b.id, prompt: 'worker' });
    await w.settle();
    w.agents.script = async (turn) => {
      if (!turn.text.includes('Needs follow-up')) return;
      if (kind === 'failure') throw new Error('Cannot finish');
      turn.emit({ type: 'needs-input', request: { id: 'input', title: 'Choose a branch', kind: 'choice', options: [] } } as never);
    };
    await w.runtime.delegation.hostFor(requester.id).askSession({ session: worker.id, message: 'Needs follow-up', completion: 'record' });
    await w.settle();
    expect(w.agents.turns.filter((t) => t.text.includes('needs attention'))).toHaveLength(1);
  });

  it('tells an orchestrator that asked its own child for a turn once, as the asker', async () => {
    const w = await world();
    let kidId = '';
    w.agents.script = async (turn) => {
      if (turn.text === 'one') await turn.options.tools.delegate({ tasks: [{ project: 'repoB', brief: 'Child B' }] });
      else if (turn.text === 'ask the child') await turn.options.tools.askSession({ session: kidId, message: 'Rename foo' });
    };
    const parent = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'one', permission: 'auto' });
    await w.settle();
    kidId = (await w.children(parent.id))[0]!.session.id;
    const count = (re: RegExp) => w.agents.turns.filter((t) => re.test(t.text)).length;
    const delegated = count(/Your delegated session/);
    await w.runtime.reply(parent.id, 'ask the child');
    await w.settle();
    expect(w.agents.turns.some((t) => t.text.includes('Rename foo'))).toBe(true);
    expect(count(/finished the turn you asked it for/)).toBe(1);
    expect(count(/Your delegated session/)).toBe(delegated);
  });

  it('queues news for a busy orchestrator and delivers it as one turn when it finishes', async () => {
    const w = await world();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    w.agents.script = async (turn) => {
      if (turn.text === 'both') {
        await turn.options.tools.delegate({ tasks: [{ project: 'repoA', brief: 'Child A' }, { project: 'repoB', brief: 'Child B' }] });
        await gate; // the orchestrator is still busy when the children finish
      } else if (turn.text.startsWith('Child')) {
        writeFile(turn);
        const text = turn.text.startsWith('Child A') ? '# First result' : `# Second result\n${'x'.repeat(REPORT_MAX)}`;
        turn.emit({ type: 'message', id: 'result', text, delta: text, done: true });
      }
    };
    const parent = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'both', permission: 'auto' });
    await until(async () => (await w.children(parent.id)).length === 2 && w.agents.starts.filter((s) => s.prompt.startsWith('Child')).length === 2);
    for (const k of await w.children(parent.id)) await until(async () => (await w.session(k.session.id)).state === 'done');
    expect(w.agents.turns.filter((t) => t.text.startsWith('[Kestrel]'))).toHaveLength(0);
    expect(w.runtime.recordOf(parent.id)!.inbox).toHaveLength(2);
    const notice = '[Kestrel] More work is available.';
    await w.runtime.queueNews(await w.session(parent.id), notice);
    release();
    await w.settle();
    const wakes = w.agents.turns.filter((t) => t.text.startsWith('[Kestrel]'));
    expect(wakes).toHaveLength(1);
    expect(wakes[0]!.text.match(/\[Kestrel\] Your delegated session/g)).toHaveLength(2);
    expect(wakes[0]!.text).toContain('Its last message: # First result');
    expect(wakes[0]!.text).toContain('Its last message: # Second result');
    expect(wakes[0]!.text).toContain('[Cut here at 6000 characters.');
    expect(wakes[0]!.text).toContain(notice);
    const messages = w.runtime.recordOf(parent.id)!.messages;
    expect(messages.filter((m) => m.text === notice)).toHaveLength(1);
    const reports = messages.flatMap((m) => m.delegationReport ? [m.delegationReport] : []).sort((a, b) => a.title.localeCompare(b.title));
    expect(reports).toEqual([
      expect.objectContaining({ title: 'Child A', markdown: '# First result' }),
      expect.objectContaining({ title: 'Child B', markdown: `# Second result\n${'x'.repeat(REPORT_MAX)}`.slice(0, REPORT_MAX), truncated: true }),
    ]);
    expect(messages.some((m) => m.text.includes('# First result') || m.text.includes('# Second result'))).toBe(false);
    expect(wakes[0]!.text).toContain('Child A');
    expect(wakes[0]!.text).toContain('Child B');
  });

  it('does not wake an orchestrator the user stopped', async () => {
    const w = await world();
    w.agents.script = async (turn) => {
      if (turn.text === 'both') await turn.options.tools.delegate({ tasks: [{ project: 'repoB', brief: 'Child B' }] });
    };
    w.agents.hold = true;
    const parent = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'both', permission: 'auto' });
    await quiet(async () => w.agents.starts.some((s) => s.prompt === 'Child B'));
    await w.runtime.stop(parent.id);
    const [kid] = await w.children(parent.id);
    w.agents.turns.find((t) => t.text === 'Child B')!.done();
    await w.settle();
    expect((await w.session(kid!.session.id)).state).toBe('done');
    expect(w.agents.turns.filter((t) => t.text.startsWith('[Kestrel]'))).toHaveLength(0);
  });

  it('session_status shows the caller\'s own sessions only', async () => {
    const { w, parent } = await orchestrated();
    const other = await w.runtime.start({ agent: 'claude', projectId: w.b.id, prompt: 'unrelated' });
    await w.settle();
    const host = w.runtime.delegation.hostFor(parent.id);
    const all = JSON.parse((await host.sessionStatus({})).text) as { title: string; state: string; filesChanged: number | null }[];
    expect(all.map((r) => r.title).sort()).toEqual(['Child A', 'Child B']);
    expect(all.every((r) => r.state === 'done' && r.filesChanged === 1)).toBe(true);
    const refused = await host.sessionStatus({ id: other.id });
    expect(refused).toMatchObject({ isError: true, text: expect.stringMatching(/not one of your sessions/) });
  });
});

describe('asking a session that already exists', () => {
  it('sends the work as that session’s next turn after approval, and tells the asker when it ends', async () => {
    const w = await world();
    const target = await w.runtime.start({ agent: 'claude', projectId: w.b.id, prompt: 'target work' });
    await w.settle();
    w.agents.script = async (turn) => {
      if (turn.text === 'ask them') await w.call(turn, 'ask', () => turn.options.tools.askSession({ session: target.id, message: 'Rename foo to bar in src/a.ts' }));
    };
    const asker = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'ask them', permission: 'edits' });
    await until(() => w.card(asker.id) !== undefined, 'the approval card');
    expect(w.card(asker.id)).toMatchObject({ tool: 'ask_session', detail: 'Rename foo to bar in src/a.ts' });
    await w.answer(asker.id, 'allow');
    await w.settle();
    // The target got it as a turn of its own, saying who asked and that only it changes its worktree.
    const asked = w.agents.turns.find((t) => t.text.includes('Rename foo to bar'))!;
    expect(asked.text).toMatch(/^\[Kestrel\] The session ".+" \(.+\) asks you to do this in your worktree/);
    expect(asked.options.directory).toBe((await w.session(target.id)).worktreePath);
    expect(w.toolText.get('ask')).toMatch(/^Sent to ".+"/);
    // When that turn ended the asker was told, once.
    const news = w.agents.turns.filter((t) => t.text.includes('finished the turn you asked it for'));
    expect(news).toHaveLength(1);
    expect(news[0]!.options.directory).toBe((await w.session(asker.id)).worktreePath);
  });

  it('tells the asker the whole report, and refuses asks beyond the limit until the user writes to the asker again', async () => {
    const w = await world();
    const limit = DEFAULT_LIMITS.maxMessagesPerSessionPair;
    const long = `Report: ${'x'.repeat(1500)} END`;
    const target = await w.runtime.start({ agent: 'claude', projectId: w.b.id, prompt: 'target work' });
    await w.settle();
    const answers: string[] = [];
    w.agents.script = async (turn) => {
      if (turn.text.includes('asks you to do this')) turn.emit({ type: 'text', text: long } as never);
      if (turn.text === 'ask past the limit' || turn.text === 'ask once more') {
        const times = turn.text === 'ask past the limit' ? limit + 1 : 1;
        for (let i = 0; i < times; i++) answers.push((await turn.options.tools.askSession({ session: target.id, message: `step ${i}` })).text);
      }
    };
    const asker = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'ask past the limit', permission: 'auto' });
    await w.settle();
    expect(answers.slice(0, limit).every((a) => a.startsWith('Sent to'))).toBe(true);
    expect(answers[limit]).toContain(`${limit} messages since the user last wrote to you. The limit is ${limit}. Do not send it more.`);
    // The user writes to the asker: it may ask again.
    await w.runtime.reply(asker.id, 'ask once more');
    await w.settle();
    expect(answers[limit + 1]).toMatch(/^Sent to/);
  });

  it('reports a long last message whole, and says so when it is cut', () => {
    expect(reportOf('short')).toBe('short');
    const whole = 'y'.repeat(REPORT_MAX);
    expect(reportOf(whole)).toBe(whole);
    const cut = reportOf(`${whole}z`);
    expect(cut.startsWith(whole)).toBe(true);
    expect(cut).toMatch(/Cut here at 6000 characters.*do not ask it to repeat itself/);
  });

  it('refuses itself, a session that is not there, an empty message, and sends nothing when declined', async () => {
    const w = await world();
    const answers: string[] = [];
    w.agents.script = async (turn) => {
      if (turn.text !== 'try') return;
      const self = (await w.workspace.state()).sessions[0]!.id;
      for (const args of [{ session: self, message: 'x' }, { session: 'nope', message: 'x' }, { session: self, message: '  ' }]) answers.push((await turn.options.tools.askSession(args)).text);
    };
    await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'try', permission: 'auto' });
    await w.settle();
    expect(answers[0]).toMatch(/That is this session/);
    expect(answers[1]).toMatch(/No session nope is known/);
    expect(answers[2]).toMatch(/message is empty/);
    expect(w.agents.turns.filter((t) => t.text.startsWith('[Kestrel] The session'))).toHaveLength(0);
  });
});

describe('stopping a workstream', () => {
  it('stops every running session it points at', async () => {
    const w = await world();
    w.agents.hold = true;
    w.agents.script = async (turn) => {
      if (turn.text === 'both') await turn.options.tools.delegate({ tasks: [{ project: 'repoA', brief: 'Child A' }, { project: 'repoB', brief: 'Child B' }] });
    };
    const parent = await w.runtime.start({ agent: 'claude', projectId: w.a.id, prompt: 'both', permission: 'auto' });
    await quiet(async () => w.agents.starts.filter((s) => s.prompt.startsWith('Child')).length === 2);
    const workstream = (await w.workspace.state()).workstreams[0]!.id;
    expect(await w.runtime.delegation.stopWorkstream(workstream)).toBe(3);
    await expect(w.runtime.delegation.stopWorkstream('missing')).rejects.toThrow(/No such workstream/);
    await w.settle();
    const states = (await w.workspace.state()).sessions.map((s) => s.note);
    expect(states).toEqual(['Stopped', 'Stopped', 'Stopped']);
  });
});
