// Waiting for a session on another computer of the account, between two real desks: which wait a report or a cancellation
// settles, on both computers.
import { describe, expect, it, vi } from 'vitest';
import { laptopWindow } from '../connect/link/two-desks.ts';
import { until } from '../test-agent.ts';
import { acrossDesks, world, split, conversation, newsFor, quiet, syncBoth } from './across-test-support.ts';

acrossDesks();

describe('ask_session, send_note, wait_for and stop_session reach a session on another computer', () => {
  it('taking a remote part out ends the waits on it and on what left with it, on both computers, and Undo restores only the membership', async () => {
    const w = await world();
    const s = await split(w);
    const reviewer = (await w.mini.workspace.delegate(s.away, [{ projectId: w.shopThere.id, brief: 'Review it.', title: 'Review: Screenshots' }], {}, 'workflow')).children[0]!.id;
    await syncBoth(w);
    await s.tools().waitFor({ session: s.away, reason: 'the screenshots' });
    await s.tools().waitFor({ session: reviewer, reason: 'the review' });
    expect((await w.laptop.workspace.elsewhere()).expects.map((e) => e.targetId).sort()).toEqual([s.away, reviewer].sort());
    expect((await w.laptop.workspace.view()).waits!.map((x) => x.targetId).sort()).toEqual([s.away, reviewer].sort());
    const id = (await w.laptop.workspace.state()).workstreams.find((x) => x.name === 'Release')!.id;
    const here = await laptopWindow(w.laptop, true);
    expect(await here.call('DELETE', `/api/workstreams/${id}/sessions/${s.away}`)).toMatchObject({ status: 200, body: { index: 2 } });
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual([]);
    await quiet(async () => (await w.mini.workspace.elsewhere()).listeners.length === 0, 'the Mac mini stops listening for them');
    expect(await here.call('POST', `/api/workstreams/${id}/sessions`, { sessionId: s.away, index: 2 })).toMatchObject({ status: 204 });
    expect((await w.laptop.workspace.state()).workstreams.find((x) => x.id === id)!.sessionIds).toContain(s.away);
    expect((await w.laptop.workspace.view()).waits ?? []).toEqual([]);
  });

  it.each(['the part that waits', 'the session it waits on'])('a wait a remote part declared ends on its own computer when %s is taken out', async (which) => {
    const w = await world();
    const s = await split(w);
    await syncBoth(w);
    const docs = (await w.laptop.workspace.state()).sessions.find((x) => x.title === 'Docs page')!;
    await w.laptop.workspace.setState(docs.id, 'running');
    await syncBoth(w);
    const waited = await w.mini.runtime.delegation.hostFor(s.away).waitFor({ session: docs.id, reason: 'the page' });
    expect(waited.text).toMatch(/^Recorded: you are waiting on “Docs page”/);
    // Declared on the Mac mini in a workstream the laptop holds: shown there.
    expect((await w.mini.workspace.view()).waits).toContainEqual(expect.objectContaining({ waiterId: s.away, targetId: docs.id }));
    expect((await w.laptop.workspace.elsewhere()).listeners).toHaveLength(1);
    const id = (await w.laptop.workspace.state()).workstreams.find((x) => x.name === 'Release')!.id;
    const taken = which === 'the part that waits' ? s.away : docs.id;
    const { index } = await w.laptop.runtime.delegation.removeFromWorkstream(id, taken);
    await syncBoth(w);
    await quiet(async () => (await w.mini.workspace.elsewhere()).expects.length === 0, 'the Mac mini ends the wait');
    await quiet(async () => (await w.laptop.workspace.elsewhere()).listeners.length === 0, 'the laptop stops listening for it');
    await w.laptop.workspace.addBackToWorkstream(id, taken, index);
    await syncBoth(w);
    for (const desk of [w.laptop, w.mini]) {
      const view = await desk.workspace.view();
      expect(view.workstreams.find((x) => x.id === id)!.sessionIds).toContain(taken);
      expect(view.waits ?? []).toEqual([]);
    }
  });

  it.each(['the part that waits', 'the session it waits on'])('a wait a remote part declared ends when %s is taken out and put back before its computer reads of either', async (which) => {
    const w = await world();
    const s = await split(w);
    const docs = (await w.laptop.workspace.state()).sessions.find((x) => x.title === 'Docs page')!;
    await w.laptop.workspace.setState(docs.id, 'running');
    await syncBoth(w);
    const wait = () => w.mini.runtime.delegation.hostFor(s.away).waitFor({ session: docs.id, reason: 'the page' });
    await wait();
    const id = (await w.laptop.workspace.state()).workstreams.find((x) => x.name === 'Release')!.id;
    const taken = which === 'the part that waits' ? s.away : docs.id;
    const { index } = await w.laptop.runtime.delegation.removeFromWorkstream(id, taken);
    // Not told any more, whenever the Mac mini reads of it.
    expect((await w.laptop.workspace.elsewhere()).listeners).toEqual([]);
    await w.laptop.workspace.addBackToWorkstream(id, taken, index);
    await syncBoth(w);
    await quiet(async () => (await w.mini.workspace.elsewhere()).expects.length === 0, 'the Mac mini ends the wait');
    for (const desk of [w.laptop, w.mini]) {
      const view = await desk.workspace.view();
      expect(view.workstreams.find((x) => x.id === id)!.sessionIds).toContain(taken);
      expect(view.waits ?? []).toEqual([]);
    }
    // One declared after that stands, however often the heads are read.
    await wait();
    await syncBoth(w);
    await w.mini.runtime.delegation.endWaitsTakenOut();
    expect((await w.mini.workspace.elsewhere()).expects).toHaveLength(1);
    expect((await w.laptop.workspace.elsewhere()).listeners).toHaveLength(1);
  });

  it('a cancellation that arrives late does not end a new wait between the same two, which still hears when it finishes', async () => {
    const w = await world();
    const s = await split(w);
    // The part on the Mac mini waits on its sibling here: it is not its parent, so only the wait tells it.
    const docs = (await w.laptop.workspace.state()).sessions.find((x) => x.title === 'Docs page')!;
    w.laptop.fake.hold = true;
    await w.laptop.runtime.reply(docs.id, 'One more page.');
    await quiet(() => w.laptop.fake.turns.some((t) => t.text.includes('One more page.')), 'Docs is at work');
    await syncBoth(w);
    const wait = (reason: string) => w.mini.runtime.delegation.hostFor(s.away).waitFor({ session: docs.id, reason });
    const waiting = async () => (await w.laptop.workspace.elsewhere()).listeners.filter((l) => l.as === 'waiter');
    await wait('the old reason');
    const [old] = await waiting();
    // The clear is held on its way to the laptop.
    const attempt = w.mini.runtime.held.attempt.bind(w.mini.runtime.held);
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const cleared: Promise<unknown>[] = [];
    const spy = vi.spyOn(w.mini.runtime.held, 'attempt').mockImplementation((async (op: never, args: { clear?: boolean }, opts: never) => {
      if (op !== 'session.wait' || !args.clear) return attempt(op, args as never, opts);
      const sent = gate.then(() => attempt(op, args as never, opts));
      cleared.push(sent);
      return sent;
    }) as never);
    const id = (await w.laptop.workspace.state()).workstreams.find((x) => x.name === 'Release')!.id;
    const { index } = await w.laptop.runtime.delegation.removeFromWorkstream(id, s.away);
    await w.laptop.workspace.addBackToWorkstream(id, s.away, index);
    for (const desk of [w.mini, w.laptop]) await desk.desk.held!.run();
    await w.mini.desk.replica!.run();
    await until(() => cleared.length === 1, 'the Mac mini ends the old wait');
    expect((await wait('the new reason')).text).toMatch(/^Recorded/);
    release();
    expect(await cleared[0]).toMatchObject({ ok: true });
    spy.mockRestore();

    const kept = await waiting();
    expect(kept).toMatchObject([{ whoId: s.away, reason: 'the new reason' }]);
    expect(kept[0]!.waitId).not.toBe(old!.waitId);
    expect((await w.mini.workspace.elsewhere()).expects).toMatchObject([{ waitId: kept[0]!.waitId }]);
    w.laptop.fake.hold = false;
    w.laptop.fake.turns.find((t) => t.text.includes('One more page.'))!.done();
    await until(async () => (await w.mini.workspace.elsewhere()).expects.length === 0, 'the report settles the new wait');
    const heard = () => JSON.stringify([conversation(w.mini, s.away), w.mini.fake.turns.map((t) => [t.text, t.midTurn])]);
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.done();
    await until(() => heard().includes('which you were waiting on (the new reason), finished'), 'the part hears that Docs finished');
    expect(heard()).not.toContain('which you were waiting on (the old reason)');
  });

  it('a report held since before its wait was cleared does not settle a newer wait between the same two', async () => {
    const w = await world();
    const s = await split(w);
    const docs = (await w.laptop.workspace.state()).sessions.find((x) => x.title === 'Docs page')!;
    await quiet(async () => (await w.laptop.workspace.elsewhere()).outbox.length === 0, 'nothing is held yet');
    w.laptop.fake.hold = true;
    const work = async (text: string) => {
      await w.laptop.runtime.reply(docs.id, text);
      const turn = () => w.laptop.fake.turns.find((t) => t.text.includes(text));
      await quiet(() => !!turn(), `Docs works on: ${text}`);
      await syncBoth(w);
      return () => turn()!.done();
    };
    const part = w.mini.runtime.delegation.hostFor(s.away);
    const expected = async () => (await w.mini.workspace.elsewhere()).expects.filter((e) => e.as === 'waiter');
    const heldHere = async () => (await w.laptop.workspace.elsewhere()).outbox.filter((r) => r.as === 'waiter');

    // Its first turn ends while the Mac mini cannot be told.
    const first = await work('One more page.');
    await part.waitFor({ session: docs.id, reason: 'the first page' });
    const [old] = await expected();
    const attempt = w.laptop.runtime.held.attempt.bind(w.laptop.runtime.held);
    const spy = vi.spyOn(w.laptop.runtime.held, 'attempt').mockImplementation((async (op: never, args: never, opts: never) =>
      op === 'session.report' ? { ok: false, reached: false, reason: 'asleep' } : attempt(op, args, opts)) as never);
    first();
    await quiet(async () => (await heldHere()).length === 1, 'the report is held');
    expect((await heldHere())[0]!.waitId).toBe(old!.waitId);

    // Cleared, and declared again on its next turn, before the held report arrives.
    await part.waitFor({ session: docs.id, clear: true });
    const second = await work('And the index.');
    await part.waitFor({ session: docs.id, reason: 'the index' });
    const [fresh] = await expected();
    expect(fresh!.waitId).not.toBe(old!.waitId);
    spy.mockRestore();
    await w.laptop.runtime.elsewhereReports.flush();
    expect(await heldHere()).toEqual([]);
    expect(await expected()).toEqual([fresh]);

    second();
    await until(async () => (await expected()).length === 0, 'the second report settles the new wait');
    const heard = () => JSON.stringify([conversation(w.mini, s.away), w.mini.fake.turns.map((t) => [t.text, t.midTurn])]);
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.done();
    await until(() => heard().includes('which you were waiting on (the index), finished'), 'the part hears that the index is done');
    expect(heard()).not.toContain('which you were waiting on (the first page)');
  });

  it('a lead that waits on its own part there is told once, as its lead, and waits no more', async () => {
    const w = await world();
    const s = await split(w);
    await s.tools().waitFor({ session: s.away, reason: 'the screenshots' });
    expect((await w.laptop.workspace.state()).waits).toHaveLength(1);
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.done();
    await until(() => newsFor(w.laptop, 'Your delegated session "Screenshots"').length === 1, 'the lead hears');
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual([]);
    expect((await w.laptop.workspace.state()).waits ?? []).toEqual([]);
    expect(newsFor(w.laptop, 'which you were waiting on')).toEqual([]);
  });

  it('a wait on a session of an older Kestrel, which knows no wait ids, is recorded and cleared without one', async () => {
    const w = await world();
    const s = await split(w);
    const port = w.laptop.runtime.elsewhere!;
    const ask = port.ask.bind(port);
    port.ask = (async (machine: string, op: string, args: Record<string, unknown>, opts?: { timeoutMs?: number }) =>
      op === 'session.wait' && 'waitId' in args ? { ok: false, reached: true, reason: 'session.wait takes no waitId.' } : ask(machine, op as never, args as never, opts)) as typeof port.ask;
    expect((await s.tools().waitFor({ session: s.away, reason: 'the screenshots' })).text).toMatch(/^Recorded/);
    expect((await w.laptop.workspace.elsewhere()).expects.find((e) => e.as === 'waiter')).not.toHaveProperty('waitId');
    expect((await w.mini.workspace.elsewhere()).listeners.filter((l) => l.as === 'waiter')).toHaveLength(1);
    await s.tools().waitFor({ session: s.away, clear: true });
    expect((await w.mini.workspace.elsewhere()).listeners.filter((l) => l.as === 'waiter')).toEqual([]);
  });
});
