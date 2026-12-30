// Workstreams and session trees between two real desks of one account (issue 83): a workstream the Mac mini made by
// delegating is drawn in the laptop's window as it is there (its lead, the sessions under it, its name and objective,
// the computer that holds it), a rename there arrives here, and a project kept off Kestrel Connect is never named.
import { afterEach, describe, expect, it } from 'vitest';
import { createProject } from '../../project-store.ts';
import { workstreamRows } from '@kestrel/agent-contract/delegation';
import { account, closeDesks, laptopWindow } from './two-desks.ts';

afterEach(closeDesks);

/** The Mac mini delegates from a lead in Shop to Billing and Secret: a workstream across three projects. */
async function delegated() {
  const a = await account();
  const { mini } = a;
  mini.fake.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'done', delta: 'done', done: true });
  const shop = await createProject(mini.workspace, { name: 'Shop' });
  const billing = await createProject(mini.workspace, { name: 'Billing' });
  const secret = await createProject(mini.workspace, { name: 'Secret' });
  const lead = await mini.runtime.start({ agent: 'claude', projectId: shop.id, prompt: 'split the work' });
  await mini.settle();
  const made = await mini.workspace.delegate(lead.id, [{ projectId: billing.id, brief: 'Add the endpoint', title: 'Billing endpoint' }, { projectId: secret.id, brief: 'Touch the secret', title: 'Secret part' }], { name: 'Invoice export', objective: 'Export invoices' });
  return { ...a, lead, workstream: made.workstream!, children: made.children, secret };
}

describe('a workstream on another computer of the account', () => {
  it('is drawn on the laptop as the Mac mini holds it: its lead, the sessions under it, its name and where it is', async () => {
    const { laptop, mini, lead, workstream, children } = await delegated();
    await mini.desk.held!.run();
    await laptop.desk.replica!.run();

    const view = await laptop.workspace.view();
    const shown = view.workstreams.find((w) => w.id === workstream.id)!;
    expect(shown).toMatchObject({ name: 'Invoice export', objective: 'Export invoices', heldOn: { id: mini.id(), name: 'Mac mini' } });
    expect(shown.sessionIds[0]).toBe(lead.id);
    expect(new Set(shown.sessionIds)).toEqual(new Set([lead.id, ...children.map((c) => c.id)]));
    // The tree under the lead, from the links the heads carry.
    const rows = workstreamRows(shown, view.links, view.sessions);
    expect(rows[0]).toMatchObject({ session: { id: lead.id }, depth: 0 });
    expect(rows.slice(1).map((r) => r.depth)).toEqual([1, 1]);
    // The laptop's own state (what runs, files and counts) holds none of it.
    expect((await laptop.workspace.state()).workstreams).toEqual([]);
  });

  it('marks complete locally and changes status from another desktop through the owner', async () => {
    const { laptop, mini, workstream } = await delegated();
    await mini.desk.held!.run();
    await laptop.desk.replica!.run();
    const [local, remote] = await Promise.all([laptopWindow(mini), laptopWindow(laptop, true)]);
    const path = `/api/workstreams/${workstream.id}`;
    const ownerStatus = async () => (await mini.workspace.state()).workstreams.find((w) => w.id === workstream.id)?.status;
    const replicaStatus = async () => {
      await mini.desk.held!.run();
      await laptop.desk.replica!.run();
      return (await laptop.workspace.view()).workstreams.find((w) => w.id === workstream.id)?.status;
    };

    expect(await local.call('PATCH', path, { status: 'complete' })).toMatchObject({ status: 204 });
    expect(await ownerStatus()).toBe('complete');
    expect(await replicaStatus()).toBe('complete');

    expect(await remote.call('PATCH', path, { status: 'active' })).toMatchObject({ status: 204 });
    expect(await ownerStatus()).toBe('active');
    expect(await replicaStatus()).toBe('active');

    expect(await remote.call('PATCH', path, { status: 'invalid' })).toMatchObject({ status: 400 });
    // Its status goes to the Mac mini and its name is the account's: both from one PATCH.
    expect(await remote.call('PATCH', path, { status: 'complete', name: 'Other' })).toMatchObject({ status: 204 });
    expect(await ownerStatus()).toBe('complete');
    expect(await remote.call('PATCH', path, { status: 'active' })).toMatchObject({ status: 204 });

    expect(await remote.call('PATCH', path, { status: 'complete' })).toMatchObject({ status: 204 });
    expect(await ownerStatus()).toBe('complete');
    expect(await replicaStatus()).toBe('complete');
    expect((await laptop.workspace.state()).workstreams).toEqual([]);
  });

  it('a rename on the Mac mini arrives on the laptop', async () => {
    const { laptop, mini, workstream } = await delegated();
    await mini.desk.held!.run();
    await laptop.desk.replica!.run();
    await mini.workspace.renameWorkstream(workstream.id, 'Exports');
    await mini.desk.held!.run();
    await laptop.desk.replica!.run();
    expect((await laptop.workspace.view()).workstreams.find((w) => w.id === workstream.id)?.name).toBe('Exports');
  });

  // Matt, 2026-12-20: "one account, one view": its name, objective and archive are the account's arrangement.
  it('is renamed, described, archived and restored from the laptop, and the Mac mini takes each from the account', async () => {
    const { laptop, mini, workstream, children } = await delegated();
    // Its parts finished, so it may be archived (`archiveRefusal`).
    for (const child of children) await mini.workspace.setState(child.id, 'done');
    await mini.desk.held!.run();
    await laptop.desk.replica!.run();
    const remote = await laptopWindow(laptop, true);
    const path = `/api/workstreams/${workstream.id}`;
    const sync = async () => {
      for (const desk of [laptop, mini, laptop]) {
        await desk.desk.arrangement!.run();
        desk.desk.arrangement!.flush();
        await desk.desk.arrangement!.settled();
      }
    };
    const owner = async () => (await mini.workspace.state()).workstreams.concat((await mini.workspace.state()).archivedWorkstreams).find((w) => w.id === workstream.id);
    const shown = async () => {
      const view = await laptop.workspace.view();
      return [...view.workstreams, ...view.archivedWorkstreams].find((w) => w.id === workstream.id);
    };

    expect(await remote.call('PATCH', path, { name: '  Exports  ', objective: 'Export every invoice' })).toMatchObject({ status: 204 });
    // Drawn so here at once, before the Mac mini is asked anything.
    expect(await shown()).toMatchObject({ name: 'Exports', objective: 'Export every invoice', heldOn: { name: 'Mac mini' } });
    await sync();
    expect(await owner()).toMatchObject({ name: 'Exports', objective: 'Export every invoice' });

    const archiving = await remote.call('PATCH', path, { archived: true, receipt: true });
    expect(archiving.body?.error ?? null).toBeNull();
    expect(archiving).toMatchObject({ status: 200, body: { changed: true } });
    expect((await shown())?.archivedAt).not.toBeNull();
    await sync();
    expect((await owner())?.archivedAt).not.toBeNull();

    expect(await remote.call('PATCH', path, { archived: false })).toMatchObject({ status: 204 });
    await sync();
    expect((await owner())?.archivedAt).toBeNull();
    expect(await remote.call('PATCH', path, { name: '   ' })).toMatchObject({ status: 409, body: { error: 'A workstream needs a name.' } });
  });

  // Matt, 2026-12-20: its live operations go through the funnel to the Mac mini, from the laptop's own routes.
  it('is stopped, thinned, put back and deleted from the laptop, carried out by the Mac mini', async () => {
    const { laptop, mini, workstream, lead, children } = await delegated();
    mini.fake.script = () => new Promise(() => {});
    await mini.runtime.reply(lead.id, 'keep going');
    await mini.desk.held!.run();
    await laptop.desk.replica!.run();
    const remote = await laptopWindow(laptop, true);
    const path = `/api/workstreams/${workstream.id}`;
    const owner = async () => (await mini.workspace.state()).workstreams.find((w) => w.id === workstream.id);

    expect(await remote.call('POST', `${path}/stop`)).toMatchObject({ status: 200, body: { stopped: 1 } });
    expect(mini.runtime.isRunning(lead.id)).toBe(false);

    const child = children[0]!.id;
    const removed = await remote.call('DELETE', `${path}/sessions/${child}`);
    expect(removed).toMatchObject({ status: 200, body: { index: 1 } });
    expect((await owner())?.sessionIds).not.toContain(child);
    expect(await remote.call('POST', `${path}/sessions`, { sessionId: child, index: 1 })).toMatchObject({ status: 204 });
    expect((await owner())?.sessionIds[1]).toBe(child);
    // The lead is refused with the Mac mini's own reason.
    expect((await remote.call('DELETE', `${path}/sessions/${lead.id}`)).body?.error).toMatch(/leads this workstream/);

    expect(await remote.call('DELETE', path)).toMatchObject({ status: 204 });
    expect(await owner()).toBeUndefined();
  });

  it('is not archived from the laptop while one of its sessions is still working, naming it', async () => {
    const { laptop, mini, workstream, lead } = await delegated();
    mini.fake.script = () => new Promise(() => {});
    await mini.runtime.reply(lead.id, 'keep going');
    await mini.desk.held!.run();
    await laptop.desk.replica!.run();
    const remote = await laptopWindow(laptop, true);
    const answer = await remote.call('PATCH', `/api/workstreams/${workstream.id}`, { archived: true });
    expect(answer.status).toBe(409);
    expect(answer.body?.error).toContain('can be archived once its sessions are done');
  });

  it('a session of a project kept off Kestrel Connect is not referenced: not in the workstream, not as a parent', async () => {
    const { laptop, mini, workstream, children, secret } = await delegated();
    await mini.desk.setHeld({ keptOff: [secret.id] });
    await mini.desk.held!.run();
    await laptop.desk.replica!.run();
    const view = await laptop.workspace.view();
    const hidden = children.find((c) => c.title === 'Secret part')!;
    expect(view.workstreams.find((w) => w.id === workstream.id)!.sessionIds).not.toContain(hidden.id);
    expect(view.links.some((l) => l.childId === hidden.id || l.parentId === hidden.id)).toBe(false);
    expect(view.sessions.some((s) => s.id === hidden.id)).toBe(false);
  });

  it('a session of a project kept off is not named as taken out either, and one taken out before is no longer named once its project is', async () => {
    const { laptop, mini, workstream, children, secret, quiesce } = await delegated();
    const hidden = children.find((c) => c.title === 'Secret part')!;
    const shown = children.find((c) => c.title === 'Billing endpoint')!;
    const said = async () => {
      // Not the laptop's `run()`: it waits only for a read under way, which may have begun before the head was written.
      await quiesce();
      return JSON.stringify((await laptop.workspace.view()).workstreams.find((w) => w.id === workstream.id));
    };
    await mini.runtime.delegation.removeFromWorkstream(workstream.id, hidden.id);
    await mini.runtime.delegation.removeFromWorkstream(workstream.id, shown.id);
    expect(await said()).toContain(hidden.id);
    await mini.desk.setHeld({ keptOff: [secret.id] });
    expect(await said()).not.toContain(hidden.id);
    expect(await said()).toContain(shown.id);
    await mini.workspace.addBackToWorkstream(workstream.id, hidden.id, 1);
    expect(await said()).not.toContain(hidden.id);
    await mini.runtime.delegation.removeFromWorkstream(workstream.id, hidden.id);
    expect(await said()).not.toContain(hidden.id);
  });
});
