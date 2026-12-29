// The report of a child on another computer of the account, between two real desks: stored before it counts as delivered,
// given once, and kept until the caller's computer can be reached.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeRepo } from '../test-repo.ts';
import { until } from '../test-agent.ts';
import { acrossDesks, git, world, caller, childThere, quiet } from './across-test-support.ts';

acrossDesks();

describe('delegate naming another computer', () => {
  it('wakes the caller for the child\'s report when its agent process went with a restart', async () => {
    const w = await world();
    w.mini.fake.hold = true;
    const parent = await caller(w, async (turn) => {
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build the part.', title: 'Part', machine: 'mac mini' }] });
    });
    await quiet(() => w.mini.fake.turns.length > 0, 'the child is at work');
    w.laptop.runtime.recordOf(parent.id)!.handle = null;
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.done();
    await until(() => w.laptop.fake.turns.some((t) => t.text.includes('Your delegated session')), 'the caller hears back');
    await w.laptop.settle();
    expect(w.laptop.fake.turns.filter((t) => t.text.includes('Your delegated session'))).toHaveLength(1);
    expect(w.laptop.fake.resumes).toHaveLength(1);
  });

  it.each(['wake', 'record'] as const)('a "%s" report is stored with its session before it counts as delivered, and once however often it is sent', async (completion) => {
    const w = await world();
    w.mini.fake.hold = true;
    const parent = await caller(w, async (turn) => {
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build the part.', title: 'Part', machine: 'mac mini', completion }] });
    });
    await quiet(() => w.mini.fake.turns.length > 0, 'the child is at work');
    const id = (await w.laptop.workspace.elsewhere()).children[0]!.childId;
    const desk = w.laptop.workspace;
    const told = async () => {
      const kept = (await desk.storedDetail(parent.id))!;
      return [...(kept.inbox ?? []), ...(kept.recordedReports ?? [])].filter((n) => JSON.stringify(n).includes('Your delegated session')).length;
    };
    const held = async () => (await w.mini.workspace.elsewhere()).outbox;
    // Starting: nothing wakes, so what is stored is what a stop here would leave.
    w.laptop.runtime.delegation.holdWakes();

    const update = desk.updateElsewhere.bind(desk);
    let refused = 0;
    desk.updateElsewhere = (change, session) => update(change, session && { ...session, detail: () => {
      refused += 1;
      throw new Error('disk full');
    } });
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.emit({ type: 'message', id: 'said', text: 'Built.', delta: 'Built.', done: true });
    w.mini.fake.turns[0]!.done();
    await until(() => refused > 0, 'the laptop could not store it');
    await w.mini.runtime.elsewhereReports.settled();
    const report = (await held())[0]!;
    expect(report).toMatchObject({ fromId: id });
    expect((await desk.elsewhere()).delivered).toEqual([]);

    // Kept with its session but not marked delivered (as an earlier version could leave it): sent again, once there.
    await w.laptop.settle();
    expect(await told()).toBe(0);
    desk.updateElsewhere = async (_change, session) => {
      if (session) await desk.setDetail(session.id, {}, undefined, session.detail);
      throw new Error('disk full');
    };
    await w.mini.runtime.elsewhereReports.flush();
    expect(await held()).toHaveLength(1);

    desk.updateElsewhere = update;
    await w.mini.runtime.elsewhereReports.flush();
    expect(await held()).toEqual([]);
    expect(await told()).toBe(1);
    await w.laptop.runtime.delegation.releaseWakes();
    if (completion === 'record') await w.laptop.runtime.reply(parent.id, 'What came back?');
    await w.laptop.settle();
    expect(w.laptop.fake.turns.map((t) => t.text).join('\n').split('Your delegated session')).toHaveLength(2);
    expect(w.laptop.runtime.recordOf(parent.id)!.messages.filter((m) => m.delegationReport)).toHaveLength(1);
  });

  it('a report wakes nobody before the branch and commit it names are stored', async () => {
    const w = await world();
    w.mini.fake.hold = true;
    const parent = await caller(w, async (turn) => {
      await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Build the part.', title: 'Part', role: 'build', machine: 'mac mini', worktree: 'own' }] });
    });
    await quiet(() => w.mini.fake.turns.length > 0, 'the child is at work');
    const child = w.mini.fake.turns[0]!;
    writeFileSync(join(child.options.directory, 'part.txt'), 'built\n');
    git(child.options.directory, 'add', '.');
    git(child.options.directory, 'commit', '-q', '-m', 'feat: the part');
    const head = git(child.options.directory, 'rev-parse', 'HEAD');
    const desk = w.laptop.workspace;
    const part = async () => (await desk.elsewhere()).children[0]!.part as { head?: string } | undefined;
    const partAtWake: string[] = [];
    w.laptop.fake.script = async () => void partAtWake.push(JSON.stringify(await part()));
    const update = desk.updateElsewhere.bind(desk);
    let writing = false;
    let write = () => undefined as void;
    const held = new Promise<void>((resolve) => { write = resolve; });
    desk.updateElsewhere = async (change, session) => {
      if (session) {
        writing = true;
        await held;
      }
      return update(change, session);
    };
    w.mini.fake.hold = false;
    child.done();
    await until(() => writing, 'the report is being written');
    // Whatever else looks at it meanwhile finds nothing to wake it for.
    const turns = w.laptop.fake.turns.length;
    await w.laptop.runtime.delegation.wakeIfIdle(parent.id);
    await w.laptop.runtime.keepFeedback(parent.id, 'other', 'Known for later.', false);
    expect(JSON.stringify(await part())).not.toContain(head);
    expect(w.laptop.fake.turns).toHaveLength(turns);
    // That stored the session's record without it: Kestrel starting now would wake nobody for a branch it does not know.
    const stored = (await desk.storedDetail(parent.id))!;
    expect(stored.recordedReports).toEqual(['Known for later.']);
    expect(stored.inbox).toEqual([]);
    expect(await desk.wakesOwed()).toEqual([]);
    write();
    await until(() => partAtWake.length > 0, 'the caller is woken');
    expect(partAtWake[0]).toContain(head);
  });

  it('a child there whose computer has something archived is still its parent\'s child: its head says so and its report comes back', async () => {
    const w = await world();
    // Anything archived on the Mac mini: its state then keeps only the links between sessions it shows.
    const old = await w.mini.runtime.registerProject(makeRepo(), 'Old');
    await w.mini.workspace.setArchived('project', old.id, true);
    w.mini.fake.script = async (turn) => {
      turn.emit({ type: 'message', id: 'r1', text: 'The simulator would not start.', delta: 'The simulator would not start.', done: true });
    };
    let id = '';
    const session = await caller(w, async (turn) => {
      const text = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Run the simulator tests.', title: 'Simulator tests', machine: 'Mac mini' }] })).text;
      id = (JSON.parse(text.slice(text.indexOf('['))) as { id: string }[])[0]!.id;
    });
    await until(async () => (await childThere(w.mini, id)) !== undefined, 'the child starts on the Mac mini');
    await w.mini.settle();
    expect((await w.mini.workspace.state()).links.find((l) => l.childId === id)).toMatchObject({ parentId: session.id, kind: 'delegate' });
    await until(() => w.laptop.fake.turns.some((t) => t.text.includes('Your delegated session')), 'the caller hears back');
    expect(w.laptop.fake.turns.find((t) => t.text.includes('Your delegated session'))!.text).toContain('Its last message: The simulator would not start.');
    // Its published head carries the link, so the laptop draws it under its caller.
    await w.mini.desk.held!.run();
    await until(async () => (await w.laptop.workspace.view()).links.some((l) => l.childId === id && l.parentId === session.id), 'the laptop reads the child\'s link from its head');
  });

  it('feedback on a child\'s findings waits for its parent\'s computer, is asked for again until stored there, and is kept once, for an archived parent too', async () => {
    const w = await world();
    w.mini.fake.script = (turn) => turn.emit({ type: 'message', id: `m${turn.n}`, text: 'Checked.', delta: '', done: true });
    let id = '';
    const parent = await caller(w, async (turn) => {
      if (turn.n > 1) return;
      const text = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Check it.', title: 'Check', machine: 'Mac mini' }] })).text;
      id = (JSON.parse(text.slice(text.indexOf('['))) as { id: string }[])[0]!.id;
    });
    await until(() => w.laptop.fake.turns.some((t) => t.text.includes('Your delegated session')), 'the parent hears the child finished');
    await w.laptop.settle();
    const finding = { id: 'f1', brief: 'Divides by zero.', priority: 'high' as const, blocking: true, refs: [], question: 'Can it be empty?' };
    w.mini.runtime.showCard(id, { type: 'card', id: 'round', roundFindings: { round: 1, rounds: 2, reviewer: 'Codex', verdict: 'findings', findings: [finding] } as never });
    const held = async () => (await w.mini.workspace.elsewhere()).outbox.filter((r) => r.as === 'feedback');
    const kept = async () => ((await w.laptop.workspace.storedDetail(parent.id))?.recordedReports ?? []).filter((t) => t.includes('Only on a first visit.'));

    // The parent's computer is asleep: written down here before the answer is done.
    const port = w.mini.runtime.elsewhere!;
    w.mini.runtime.useElsewhere({ ...port, ask: async () => ({ ok: false, reached: false, reason: 'MacBook Pro did not answer.' }) });
    await w.mini.runtime.findingActions.act(id, 'round', 'f1', 'answer', 'Only on a first visit.');
    expect(await held()).toHaveLength(1);
    const report = (await held())[0]!;
    await w.mini.runtime.elsewhereReports.settled();
    expect(await held()).toHaveLength(1);

    // Awake, but it could not store it: not counted as delivered, so it stays held.
    await w.laptop.workspace.setArchived('session', parent.id, true);
    const update = w.laptop.workspace.updateElsewhere.bind(w.laptop.workspace);
    w.laptop.workspace.updateElsewhere = (change, session) => update(change, session && { ...session, detail: () => { throw new Error('disk full'); } });
    w.mini.runtime.useElsewhere(port);
    await w.mini.runtime.elsewhereReports.flush();
    expect(await held()).toHaveLength(1);
    expect(await kept()).toEqual([]);

    // Stored: taken off, there for the archived parent, and the same report sent again changes nothing.
    w.laptop.workspace.updateElsewhere = update;
    await w.mini.runtime.elsewhereReports.flush();
    expect(await held()).toEqual([]);
    expect(await kept()).toHaveLength(1);
    const again = await w.mini.desk.remote.ask(w.laptop.id(), 'session.report', { reportId: report.id, fromId: id, toId: parent.id, as: 'feedback', text: report.text, completion: 'record' });
    expect(again).toMatchObject({ ok: true, result: { delivered: false } });
    expect(await kept()).toHaveLength(1);
  });

  it('a report held while the caller\'s computer cannot be reached is delivered once it can, and only once', async () => {
    const w = await world();
    w.mini.fake.hold = true;
    w.mini.fake.script = () => undefined;
    let id = '';
    const session = await caller(w, async (turn) => {
      const text = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Check it.', title: 'Check', machine: 'Mac mini' }] })).text;
      id = (JSON.parse(text.slice(text.indexOf('['))) as { id: string }[])[0]!.id;
    });
    await until(async () => (await childThere(w.mini, id))?.state === 'running', 'the child runs there');
    await until(() => w.mini.fake.turns.length === 1, 'the remote agent starts its turn');
    // The laptop cannot be reached: every ask of it comes back unanswered, as Kestrel Connect says when it is asleep.
    const port = w.mini.runtime.elsewhere!;
    w.mini.runtime.useElsewhere({ ...port, ask: async () => ({ ok: false, reached: false, reason: 'MacBook Pro did not answer.' }) });
    w.mini.fake.turns[0]!.emit({ type: 'message', id: 'held-report', text: '**Checked.**', delta: '**Checked.**', done: true });
    w.mini.fake.turns[0]!.done();
    await until(async () => (await w.mini.workspace.elsewhere()).outbox.length === 1, 'the report is held there');
    expect(w.laptop.fake.turns.some((t) => t.text.includes('Your delegated session'))).toBe(false);
    // Asked again while it is still away: the report stays.
    await w.mini.runtime.elsewhereReports.flush();
    expect((await w.mini.workspace.elsewhere()).outbox).toHaveLength(1);
    w.mini.runtime.useElsewhere(port);
    await w.mini.runtime.elsewhereReports.flush();
    await w.mini.runtime.elsewhereReports.flush();
    await until(() => w.laptop.fake.turns.some((t) => t.text.includes('Your delegated session')), 'the caller hears back');
    expect(w.laptop.fake.turns.filter((t) => t.text.includes('Your delegated session'))).toHaveLength(1);
    expect((await w.mini.workspace.elsewhere()).outbox).toEqual([]);
    expect((await w.laptop.workspace.elsewhere()).delivered).toHaveLength(1);
    expect(w.laptop.runtime.recordOf(session.id)?.messages.flatMap((m) => m.delegationReport ? [m.delegationReport] : [])).toEqual([
      { sessionId: id, title: 'Check', markdown: '**Checked.**' },
    ]);
  });
});
