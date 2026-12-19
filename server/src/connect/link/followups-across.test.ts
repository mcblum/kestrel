// The followups, between two real desks of one account (followups-sync.ts through the Connect module, the fake service
// and its relay; Matt, 2026-12-06: "There's just always one set of things."): a checklist a Mac mini session offered
// is listed on the laptop, a check made on the laptop reaches the Mac mini, two checks made on both at once both stand,
// and a followup written by hand and the pin travel too.
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createKestrelServer } from '../../http.ts';
import { FollowupsService } from '../../followups/service.ts';
import { createProject } from '../../project-store.ts';
import { followupId } from '@kestrel/agent-host/shared/followups';
import { account, closeDesks, type Desk } from './two-desks.ts';

afterEach(closeDesks);

const lists = (desk: Desk) => new FollowupsService({ book: desk.workspace.followups, workspace: desk.workspace, runtime: desk.runtime });

/** Each desk's followups sent and read, the laptop's first. */
async function exchange(...desks: Desk[]) {
  for (const desk of desks) await desk.desk.followups!.run();
  for (const desk of desks) await desk.desk.followups!.run();
}

describe('followups, on two desks of one account', () => {
  it('a Mac mini session’s checklist is listed on the laptop, and checks made on both stand on both', async () => {
    const { laptop, mini } = await account();
    mini.fake.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: '1. Merge the schema\n2. Merge the server', delta: '', done: true });
    const project = await createProject(mini.workspace, { name: 'Shop' });
    const session = await mini.runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Plan the release' });
    await mini.settle();
    const turn = mini.runtime.recordOf(session.id)!.messages.find((m) => m.author === 'you')!.id!;
    await mini.runtime.updateFollowup(session, turn, () => ({ title: 'Release', items: [{ text: 'Merge the schema', checked: false }, { text: 'Merge the server', checked: false }] }));
    const there = lists(mini);
    const here = lists(laptop);
    const id = followupId(session.id, turn);
    expect((await there.view()).rows.map((r) => r.id)).toEqual([id]);

    await mini.desk.held!.run();
    await laptop.desk.replica!.run();
    await exchange(mini, laptop);
    const row = (await here.view()).rows.find((r) => r.id === id)!;
    expect(row).toMatchObject({ title: 'Release', sessionTitle: session.title, items: [{ checked: false }, { checked: false }] });

    // Both check a different item before either hears of the other's.
    await here.patch(row, { item: 0, checked: true });
    await there.patch({ id }, { item: 1, checked: true });
    await exchange(laptop, mini);
    for (const desk of [here, there]) expect((await desk.view()).rows.find((r) => r.id === id)!.items.map((i) => i.checked)).toEqual([true, true]);

    // An uncheck on the laptop travels too.
    await here.patch({ id }, { item: 1, checked: false });
    await exchange(laptop, mini);
    expect((await there.view()).rows.find((r) => r.id === id)!.items.map((i) => i.checked)).toEqual([true, false]);
  });

  it('a followup written by hand on the laptop, and the pin, are on the Mac mini; an edit there comes back', async () => {
    const { laptop, mini } = await account();
    const here = lists(laptop);
    const there = lists(mini);
    const made = await here.saveManual(null, { title: 'Before release', items: [{ text: 'Write the notes', checked: false }] });
    const id = made.pinned!;
    await exchange(laptop, mini);
    expect(await there.view()).toMatchObject({ pinned: id, rows: [{ id, title: 'Before release', sessionId: null }] });

    const original = { title: 'Before release', items: [{ text: 'Write the notes', checked: false }] };
    await there.saveManual(id, { original, edit: { title: 'Before the release', items: [{ text: 'Write the notes', checked: false }, { text: 'Post them', checked: false }] }, itemOrigins: [0, null] });
    await there.setPinned(null);
    await exchange(mini, laptop);
    expect(await here.view()).toMatchObject({ pinned: null, rows: [{ id, title: 'Before the release', items: [{ text: 'Write the notes' }, { text: 'Post them' }] }] });
  });

  it('a check and an edit of a Mac mini session’s checklist, made through the laptop’s own HTTP route, reach the Mac mini', async () => {
    const { laptop, mini } = await account();
    mini.fake.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: '1. Merge the schema', delta: '', done: true });
    const project = await createProject(mini.workspace, { name: 'Shop' });
    const session = await mini.runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Plan the release' });
    await mini.settle();
    const turn = mini.runtime.recordOf(session.id)!.messages.find((m) => m.author === 'you')!.id!;
    const original = { title: 'Release', items: [{ text: 'Merge the schema', checked: false }] };
    await mini.runtime.updateFollowup(session, turn, () => original);
    const there = lists(mini);
    laptop.runtime.followups = lists(laptop);
    await there.view();
    await mini.desk.held!.run();
    await laptop.desk.replica!.run();
    await exchange(mini, laptop);

    // The laptop's window, as the page asks it: not forwarded to the Mac mini (which has no operation for it).
    const policy = { token: 'test-token', allowedOrigins: ['http://localhost:5173'], port: 0 };
    const server = createKestrelServer(laptop.workspace, policy, laptop.runtime);
    await server.listen();
    policy.port = (server.server.address() as AddressInfo).port;
    const patch = (body: unknown) => fetch(`http://127.0.0.1:${policy.port}/api/sessions/${encodeURIComponent(session.id)}/followup/${encodeURIComponent(turn)}`, {
      method: 'PATCH', headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json', Origin: 'http://localhost:5173' }, body: JSON.stringify(body),
    });
    try {
      const checked = await patch({ item: 0, checked: true, outline: [['Merge the schema', 0]] });
      expect(checked.status).toBe(200);
      expect((await checked.json()).followup.items[0].checked).toBe(true);
      const edited = await patch({ original: { title: 'Release', items: [{ text: 'Merge the schema', checked: true }] }, edit: { title: 'Release', items: [{ text: 'Merge the schema', checked: true }, { text: 'Tag', checked: false }] }, itemOrigins: [0, null] });
      expect(edited.status).toBe(200);
    } finally {
      await server.close();
    }
    await exchange(laptop, mini);
    expect((await there.view()).rows.find((r) => r.id === followupId(session.id, turn))!.items.map((i) => [i.text, i.checked])).toEqual([['Merge the schema', true], ['Tag', false]]);
  });
});
