// Asking, noting, waiting for and stopping a session on another computer of the account, between two real desks, and the
// workstream both computers draw.
import { describe, expect, it, vi } from 'vitest';
import { laptopWindow, type Desk } from '../connect/link/two-desks.ts';
import { makeRepo } from '../test-repo.ts';
import { until } from '../test-agent.ts';
import { RESTORED_NOTICE, workstreamRows } from '@kestrel/agent-contract/delegation';
import { notYourStatus, unknownSession } from '@kestrel/agent-contract/delegation';
import { acrossDesks, world, type World, childThere, split, conversation, newsFor, quiet } from './across-test-support.ts';

acrossDesks();

describe('ask_session, send_note, wait_for and stop_session reach a session on another computer', () => {
  it('the split\'s workstream draws the child on the other computer, and keeps it out of the workstream tables', async () => {
    const w = await world();
    const s = await split(w);
    const state = await w.laptop.workspace.state();
    const ws = state.workstreams.find((x) => x.name === 'Release')!;
    expect(ws.sessionIds).toEqual(expect.arrayContaining([s.lead.id, s.away]));
    expect((await w.laptop.workspace.elsewhere()).children[0]).toMatchObject({ childId: s.away, workstreamId: ws.id });
  });

  // Matt, 2026-12-26: a workstream led from another computer said "0 delegated sessions" for the parts not on that computer.
  it('the split\'s workstream is drawn on the other computer with every part, wherever each one runs', async () => {
    const w = await world();
    const s = await split(w);
    await w.laptop.desk.held!.run();
    await w.mini.desk.replica!.run();
    const view = await w.mini.workspace.view();
    const ws = view.workstreams.find((x) => x.name === 'Release')!;
    const docsPart = view.sessions.find((x) => x.title === 'Docs page')!;
    expect(ws.heldOn).toMatchObject({ id: w.laptop.id() });
    expect(ws.sessionIds[0]).toBe(s.lead.id);
    expect(new Set(ws.sessionIds)).toEqual(new Set([s.lead.id, docsPart.id, s.away]));
    const rows = workstreamRows(ws, view.links, view.sessions);
    expect(new Map(rows.map((r) => [r.session.id, r.depth]))).toEqual(new Map([[s.lead.id, 0], [docsPart.id, 1], [s.away, 1]]));
  });

  // Matt, 2026-12-26: a review of a part on another computer ran where nobody could see it.
  it('what a part on the other computer starts there, its reviewer say, is drawn under it in the workstream on both', async () => {
    const w = await world();
    const s = await split(w);
    const made = await w.mini.workspace.delegate(s.away, [{ projectId: w.shopThere.id, brief: 'Review it.', title: 'Review: Screenshots' }], {}, 'workflow');
    const reviewer = made.children[0]!.id;
    expect(made.workstream).toBeNull();
    await w.mini.desk.held!.run();
    await w.laptop.desk.replica!.run();
    await w.laptop.desk.held!.run();
    await w.mini.desk.replica!.run();
    for (const desk of [w.laptop, w.mini]) {
      const view = await desk.workspace.view();
      const rows = workstreamRows(view.workstreams.find((x) => x.name === 'Release')!, view.links, view.sessions);
      const at = rows.findIndex((r) => r.session.id === reviewer);
      expect(rows[at]?.depth).toBe(2);
      expect(rows[at - 1]?.session.id).toBe(s.away);
    }
  });

  // Matt, 2026-12-26: "Remove from workstream" was refused for a part running on another computer than the lead.
  it('a part on the other computer, and what it started, is taken out of the workstream and put back from either computer', async () => {
    const w = await world();
    const s = await split(w);
    const made = await w.mini.workspace.delegate(s.away, [{ projectId: w.shopThere.id, brief: 'Review it.', title: 'Review: Screenshots' }], {}, 'workflow');
    const reviewer = made.children[0]!.id;
    const sync = async () => {
      for (const desk of [w.mini, w.laptop]) await desk.desk.held!.run();
      for (const desk of [w.mini, w.laptop]) await desk.desk.replica!.run();
    };
    const members = async (desk: Desk) => (await desk.workspace.view()).workstreams.find((x) => x.name === 'Release')!.sessionIds;
    await sync();
    const id = (await w.laptop.workspace.state()).workstreams.find((x) => x.name === 'Release')!.id;
    const path = `/api/workstreams/${id}/sessions`;
    const [here, there] = await Promise.all([laptopWindow(w.laptop, true), laptopWindow(w.mini, true)]);

    // The reviewer, which the lead's computer knows only from the account, taken out from the Mac mini.
    const review = await there.call('DELETE', `${path}/${reviewer}`);
    expect(review).toMatchObject({ status: 200, body: { index: 3 } });
    await sync();
    for (const desk of [w.laptop, w.mini]) {
      expect(await members(desk)).not.toContain(reviewer);
      expect(await members(desk)).toContain(s.away);
    }
    expect(await there.call('POST', path, { sessionId: reviewer, index: 3 })).toMatchObject({ status: 204 });
    await sync();
    for (const desk of [w.laptop, w.mini]) expect(await members(desk)).toContain(reviewer);

    // The part itself, from the lead's computer.
    expect(await here.call('DELETE', `${path}/${s.away}`)).toMatchObject({ status: 200, body: { index: 2 } });
    await sync();
    for (const desk of [w.laptop, w.mini]) expect(await members(desk)).not.toContain(s.away);
    expect((await here.call('DELETE', `${path}/${s.away}`)).body?.error).toBe('That session is not in “Release”.');
    expect(await here.call('POST', path, { sessionId: s.away, index: 2 })).toMatchObject({ status: 204 });
    await sync();
    for (const desk of [w.laptop, w.mini]) expect(await members(desk)).toEqual(expect.arrayContaining([s.away, reviewer]));

    await here.call('DELETE', `${path}/${s.away}`);
    await w.laptop.workspace.deleteWorkstream(id);
    expect((await w.laptop.workspace.elsewhere()).left ?? []).toEqual([]);
  });

  /** Both desks' heads sent and read. */
  const syncBoth = async (w: World) => {
    for (const desk of [w.mini, w.laptop]) await desk.desk.held!.run();
    for (const desk of [w.mini, w.laptop]) await desk.desk.replica!.run();
  };

  it('is neither completed by its lead nor archived while only the reviewer of its remote part still works', async () => {
    const w = await world();
    const s = await split(w);
    const reviewer = (await w.mini.workspace.delegate(s.away, [{ projectId: w.shopThere.id, brief: 'Review it.', title: 'Review: Screenshots' }], {}, 'workflow')).children[0]!.id;
    await w.mini.workspace.setState(s.away, 'done');
    for (const x of (await w.laptop.workspace.state()).sessions) if (x.id !== s.lead.id) await w.laptop.workspace.setState(x.id, 'done');
    await syncBoth(w);
    const id = (await w.laptop.workspace.state()).workstreams.find((x) => x.name === 'Release')!.id;
    expect(await s.tools().completeWorkstream({})).toMatchObject({ isError: true, text: expect.stringMatching(/^Not marked complete: “Review: Screenshots”/) });
    await expect(w.laptop.workspace.archiveWorkstream(id)).rejects.toThrow(/Review: Screenshots/);
    await w.mini.workspace.setState(reviewer, 'done');
    await syncBoth(w);
    expect(await w.laptop.workspace.archiveWorkstream(id)).toBe(true);
  });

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

  it.each([true, false])('a message to a remote part makes its complete workstream active on the computer that holds it (archived too: %s)', async (archived) => {
    const w = await world();
    const s = await split(w);
    for (const desk of [w.laptop, w.mini]) for (const x of (await desk.workspace.state()).sessions) await desk.workspace.setState(x.id, 'done');
    await syncBoth(w);
    const id = (await w.laptop.workspace.state()).workstreams.find((x) => x.name === 'Release')!.id;
    await w.laptop.workspace.setWorkstreamStatus(id, 'complete');
    if (archived) await w.laptop.workspace.archiveWorkstream(id);
    // That it is put away, or back in the sidebar, travels as the account's arrangement.
    const arranged = async () => {
      for (const desk of [w.laptop, w.mini, w.laptop]) {
        await desk.desk.arrangement!.run();
        desk.desk.arrangement!.flush();
        await desk.desk.arrangement!.settled();
      }
    };
    await arranged();
    await syncBoth(w);
    const said: string[] = [];
    await w.mini.runtime.delegation.resumeWorkstreamOf(s.away, (text) => said.push(text));
    const stored = async () => { const state = await w.laptop.workspace.state(); return [...state.workstreams, ...state.archivedWorkstreams].find((x) => x.id === id)!; };
    await quiet(async () => (await stored()).status === 'active', 'the laptop makes it active');
    if (archived) await quiet(async () => said.length > 0, 'the Mac mini says so');
    expect(said).toEqual(archived ? [RESTORED_NOTICE] : []);
    await arranged();
    await syncBoth(w);
    for (const desk of [w.laptop, w.mini]) expect((await desk.workspace.view()).workstreams.find((x) => x.id === id)).toMatchObject({ status: 'active', archivedAt: null });
  });

  it('says the workstream is still complete when the computer that holds it cannot be reached', async () => {
    const w = await world();
    const s = await split(w);
    await syncBoth(w);
    const id = (await w.laptop.workspace.state()).workstreams.find((x) => x.name === 'Release')!.id;
    await w.laptop.workspace.setWorkstreamStatus(id, 'complete');
    await syncBoth(w);
    const port = w.mini.runtime.elsewhere!;
    w.mini.runtime.elsewhere = null;
    const said: string[] = [];
    await w.mini.runtime.delegation.resumeWorkstreamOf(s.away, (text) => said.push(text));
    await quiet(async () => said.length > 0, 'the Mac mini says so');
    w.mini.runtime.elsewhere = port;
    expect(said).toEqual([expect.stringMatching(/^“Release” is still marked complete\. ./)]);
  });

  it('archiving a workstream keeps a part\'s own inside it on both computers, and a restore or a message to the part brings it back whole', async () => {
    const w = await world();
    const s = await split(w);
    const billing = await w.mini.runtime.registerProject(makeRepo(), 'Billing');
    const made = await w.mini.workspace.delegate(s.away, [{ projectId: billing.id, brief: 'Add the endpoint.', title: 'Billing endpoint' }]);
    for (const desk of [w.laptop, w.mini]) for (const x of (await desk.workspace.state()).sessions) await desk.workspace.setState(x.id, 'done');
    await syncBoth(w);
    const id = (await w.laptop.workspace.state()).workstreams.find((x) => x.name === 'Release')!.id;
    const drawn = async (desk: Desk) => {
      const view = await desk.workspace.view();
      return { active: view.workstreams.map((x) => x.id), archived: view.archivedWorkstreams.map((x) => x.id), members: [...view.workstreams, ...view.archivedWorkstreams][0]!.sessionIds };
    };
    await w.laptop.workspace.archiveWorkstream(id);
    await syncBoth(w);
    for (const desk of [w.laptop, w.mini]) {
      expect(await drawn(desk)).toMatchObject({ active: [], archived: [id] });
      expect((await drawn(desk)).members).toEqual(expect.arrayContaining([s.lead.id, s.away, made.children[0]!.id]));
    }
    await w.laptop.workspace.restoreWorkstream(id);
    await syncBoth(w);
    for (const desk of [w.laptop, w.mini]) expect(await drawn(desk)).toMatchObject({ active: [id], archived: [] });
    await w.laptop.workspace.archiveWorkstream(id);
    await syncBoth(w);
    expect(await w.mini.workspace.resumeWorkstreamOf(s.away)).toBe(true);
    expect(await drawn(w.mini)).toMatchObject({ active: [id], archived: [] });
  });

  it('a remote part that itself splits work across projects stays in the one workstream, the same on both computers', async () => {
    const w = await world();
    const s = await split(w);
    const billing = await w.mini.runtime.registerProject(makeRepo(), 'Billing');
    // Before the Mac mini has read the laptop's workstream, so it makes one of its own.
    const made = await w.mini.workspace.delegate(s.away, [{ projectId: billing.id, brief: 'Add the endpoint.', title: 'Billing endpoint' }]);
    expect(made.created).toBe(true);
    await syncBoth(w);
    const id = (await w.laptop.workspace.state()).workstreams.find((x) => x.name === 'Release')!.id;
    for (const desk of [w.laptop, w.mini]) {
      const view = await desk.workspace.view();
      expect(view.workstreams.map((x) => x.id)).toEqual([id]);
      const rows = workstreamRows(view.workstreams[0]!, view.links, view.sessions);
      expect(rows.find((r) => r.session.id === s.away)?.depth).toBe(1);
      expect(rows.find((r) => r.session.id === made.children[0]!.id)?.depth).toBe(2);
    }
    // Taken out by hand, the part leads its own again.
    await w.laptop.runtime.delegation.removeFromWorkstream(id, s.away);
    await syncBoth(w);
    for (const desk of [w.laptop, w.mini]) {
      const { workstreams } = await desk.workspace.view();
      expect(workstreams.find((x) => x.id === id)!.sessionIds).not.toContain(s.away);
      expect(workstreams.find((x) => x.id === made.workstream!.id)!.sessionIds).toEqual([s.away, made.children[0]!.id]);
    }
  });

  // Matt, 2026-12-20: the lead's complete_workstream counts every member as the account draws it.
  it('complete_workstream is refused while the part on the other computer still works, naming it', async () => {
    const w = await world();
    const s = await split(w);
    expect(await s.tools().completeWorkstream({})).toMatchObject({ isError: true, text: expect.stringMatching(/^Not marked complete: .*Screenshots/) });
  });

  it('a note goes into its running turn there; a wait is recorded on both sides; a stop ends that turn with who and why', async () => {
    const w = await world();
    const s = await split(w);
    const noted = await s.tools().sendNote({ session: s.away, note: 'Use the dark theme.' });
    expect(noted).toMatchObject({ text: expect.stringMatching(/^Delivered/) });
    await quiet(() => w.mini.fake.turns[0]!.midTurn.some((m) => m.text.includes('Use the dark theme.')), 'the note reaches the running turn');

    const waited = await s.tools().waitFor({ session: s.away, reason: 'the screenshots' });
    expect(waited.text).toMatch(/^Recorded: you are waiting on “Screenshots” \(.+\) on Mac mini for the screenshots\./);
    expect((await w.laptop.workspace.state()).waits).toContainEqual(expect.objectContaining({ waiterId: s.lead.id, targetId: s.away, reason: 'the screenshots' }));
    expect((await w.mini.workspace.elsewhere()).listeners).toContainEqual(expect.objectContaining({ targetId: s.away, whoId: s.lead.id, as: 'waiter' }));

    const stopped = await s.tools().stopSession({ session: s.away, reason: 'the theme changed' });
    expect(stopped.text).toMatch(/^Stopped "Screenshots" \(.+\) on Mac mini: its turn ended/);
    await quiet(async () => (await childThere(w.mini, s.away))?.state === 'done', 'its turn ends there');
    expect(conversation(w.mini, s.away)).toContainEqual(expect.objectContaining({ notice: 'warning', text: `Stopped by the session "${s.lead.title}": the theme changed` }));
    // The stopper knows; its wait ends here, and nothing about the stop is sent back to it.
    await quiet(async () => ((await w.laptop.workspace.state()).waits ?? []).length === 0, 'the wait ends');
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual([]);
    await w.mini.runtime.elsewhereReports.flush();
    expect((await w.mini.workspace.elsewhere()).outbox).toEqual([]);
    expect(newsFor(w.laptop, 'was stopped')).toEqual([]);
  });

  it('stop_session says stopped only once the turn there has ended, and keeps expecting its report when it could not be', async () => {
    const w = await world();
    const s = await split(w);
    await s.tools().waitFor({ session: s.away, reason: 'the screenshots' });
    w.mini.fake.onStop = () => { throw new Error('The agent did not take it.'); };
    const expects = (await w.laptop.workspace.elsewhere()).expects;
    expect(expects).not.toEqual([]);
    const failed = await s.tools().stopSession({ session: s.away, reason: 'the theme changed' });
    expect(failed.text).not.toMatch(/^Stopped/);
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual(expects);
    let stopped!: () => void;
    w.mini.fake.onStop = () => new Promise<void>((resolve) => { stopped = resolve; });
    let told = '';
    const asked = s.tools().stopSession({ session: s.away, reason: 'the theme changed' }).then((r) => (told = r.text));
    // Not `quiet`: that waits for the held stop itself, past the agent's grace.
    await vi.waitFor(() => expect(stopped).toBeDefined(), 5_000);
    // Longer than a person's Stop from another device waits (BEGUN_ANSWER_MS).
    await new Promise((resolve) => setTimeout(resolve, 2_300));
    expect(told).toBe('');
    stopped();
    expect(await asked).toMatch(/its turn ended/);
    expect(w.mini.runtime.isRunning(s.away)).toBe(false);
  });

  it('work asked of it there is a turn of its own, and the asker hears when it ends', async () => {
    const w = await world();
    const s = await split(w, async (turn) => {
      if (turn.text.includes('Add the dark ones too.')) turn.emit({ type: 'message', id: 'm2', text: 'Added 4 dark screenshots.', delta: 'Added 4 dark screenshots.', done: true });
    });
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.done();
    await quiet(async () => (await childThere(w.mini, s.away))?.state === 'done', 'its first turn ends there');
    await quiet(() => newsFor(w.laptop, 'Your delegated session').length > 0, 'the lead hears its delegated part finished');
    const asked = await s.tools().askSession({ session: s.away, message: 'Add the dark ones too.' });
    expect(asked.text).toMatch(/^Sent to "Screenshots" \(.+\) on Mac mini\. It makes the change in its own worktree\./);
    await quiet(() => newsFor(w.laptop, 'finished the turn you asked it for').length > 0, 'the asker hears back');
    expect(newsFor(w.laptop, 'finished the turn you asked it for')[0]!.text).toContain('Its last message: Added 4 dark screenshots.');
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual([]);
    expect((await w.mini.workspace.elsewhere()).listeners).toEqual([]);
    // Asked of the session there as work from an agent, named as the asker.
    expect(w.mini.fake.turns.some((t) => t.text.startsWith(`[Kestrel] The session "${s.lead.title}" (${s.lead.id}) asks you to do this`))).toBe(true);
  });

  it('records remote delegate and ask completions without waking the requester', async () => {
    const w = await world();
    const s = await split(w, undefined, 'record');
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.done();
    expect((await w.mini.workspace.elsewhere()).parents).toContainEqual(expect.objectContaining({ childId: s.away, completion: 'record' }));
    await quiet(async () => (await childThere(w.mini, s.away))?.state === 'done', 'the remote assignment finishes');
    await until(async () => (await w.laptop.workspace.storedDetail(s.lead.id))?.recordedReports?.some((report) => report.includes('Screenshots')) === true, 'the delegate report is recorded');
    expect(newsFor(w.laptop, 'Screenshots')).toEqual([]);
    await s.tools().askSession({ session: s.away, message: 'Push the branch', completion: 'record' });
    await quiet(async () => ((await w.laptop.workspace.storedDetail(s.lead.id))?.recordedReports?.length ?? 0) === 2, 'the remote report is recorded');
    expect(newsFor(w.laptop, 'finished the turn you asked it for')).toEqual([]);
    await w.laptop.runtime.reply(s.lead.id, 'check pipeline');
    await quiet(() => w.laptop.fake.turns.some((t) => /finished the turn you asked it for[\s\S]*check pipeline/.test(t.text)), 'the next turn receives it');
  });

  it('session_status reports a session its child started on the other computer, by the account\'s links, and says an unknown id may not be published yet', async () => {
    const w = await world();
    let grand = '';
    const s = await split(w, async (turn) => {
      if (!turn.text.includes('Take the screenshots.')) return;
      const text = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Crop them.', title: 'Crop' }] })).text;
      grand = (JSON.parse(text.slice(text.indexOf('['))) as { id: string }[])[0]!.id;
    });
    await quiet(() => grand !== '', 'the child there starts one of its own');
    await w.mini.desk.held!.run();
    await w.laptop.desk.replica!.run();
    await quiet(async () => (await w.laptop.workspace.view()).sessions.some((x) => x.id === grand), 'the laptop reads the grandchild\'s head');
    const one = await s.tools().sessionStatus({ id: grand });
    expect(one.isError, one.text).toBeFalsy();
    // What only Mac mini knows of it (files changed) is asked of it through the funnel (session.statusHere).
    expect(JSON.parse(one.text)).toEqual([expect.objectContaining({ id: grand, title: 'Crop', runsOn: 'Mac mini', project: 'Shop', filesChanged: expect.any(Number) })]);
    const all = JSON.parse((await s.tools().sessionStatus({})).text) as { id: string }[];
    expect(all.map((r) => r.id)).toEqual(expect.arrayContaining([s.away, grand]));
    expect(await s.tools().sessionStatus({ id: 'no-such-session' })).toEqual({ isError: true, text: unknownSession('no-such-session') });
    // The child there is not the lead's to ask about the lead: it is known, and not one of its sessions.
    expect(await w.mini.runtime.delegation.hostFor(s.away).sessionStatus({ id: s.lead.id })).toEqual({ isError: true, text: notYourStatus(s.lead.id) });
  });

  it('the child there may not stop the session that started it, nor itself', async () => {
    const w = await world();
    const s = await split(w);
    const notMine = await w.mini.runtime.delegation.hostFor(s.away).stopSession({ session: s.lead.id, reason: 'done here' });
    expect(notMine).toMatchObject({ isError: true });
    expect(notMine.text).toMatch(/is not one of your sessions/);
    const self = await w.mini.runtime.delegation.hostFor(s.away).stopSession({ session: s.away, reason: 'x' });
    expect(self.text).toBe('That is this session. To stop, end your turn.');
  });

  it('the child there may note the session that started it here', async () => {
    const w = await world();
    const s = await split(w);
    const noted = await w.mini.runtime.delegation.hostFor(s.away).sendNote({ session: s.lead.id, note: 'Found 3 broken pages.' });
    expect(noted.text).toMatch(/^".+" \(.+\) is not working now\. It will get the note with its next turn/);
    await w.laptop.runtime.reply(s.lead.id, 'how is it going?');
    await quiet(() => newsFor(w.laptop, 'Found 3 broken pages.').length > 0, 'the note goes with the lead\'s next turn');
  });

  it('a computer that cannot be reached refuses a note, a work request, a wait and a stop, and keeps nothing to send', async () => {
    const w = await world();
    const s = await split(w);
    const port = w.laptop.runtime.elsewhere!;
    w.laptop.runtime.useElsewhere({ ...port, ask: async () => ({ ok: false, reached: false, reason: 'Mac mini did not answer.' }) });
    for (const r of [await s.tools().sendNote({ session: s.away, note: 'x' }), await s.tools().askSession({ session: s.away, message: 'y' }), await s.tools().waitFor({ session: s.away, reason: 'z' }), await s.tools().stopSession({ session: s.away, reason: 'w' })]) {
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/^"Screenshots" runs on Mac mini, which did not take (send_note|ask_session|wait_for|stop_session): Mac mini did not answer\. Nothing was sent or kept to send later\./);
    }
    const record = await w.laptop.workspace.elsewhere();
    expect(record.expects).toEqual([]);
    expect(record.outbox).toEqual([]);
    expect((await w.laptop.workspace.state()).waits).toEqual([]);
  });

  it('a stop or wait on a session the other computer says is not running is refused with its reason', async () => {
    const w = await world();
    const s = await split(w);
    w.mini.fake.turns[0]!.done();
    await quiet(async () => (await childThere(w.mini, s.away))?.state === 'done', 'its turn ends there');
    const r = await s.tools().stopSession({ session: s.away, reason: 'too late' });
    expect(r).toMatchObject({ isError: true, text: 'Mac mini refused it: "Screenshots" is not running a turn, so there is nothing to stop.' });
  });
});
