// The workstream of work split over two computers of the account, between two real desks: both draw it alike, and it is
// completed, archived and brought back whole.
import { describe, expect, it } from 'vitest';
import { laptopWindow, type Desk } from '../connect/link/two-desks.ts';
import { makeRepo } from '../test-repo.ts';
import { RESTORED_NOTICE, workstreamRows } from '@kestrel/agent-contract/delegation';
import { acrossDesks, world, split, quiet, syncBoth } from './across-test-support.ts';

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
});
