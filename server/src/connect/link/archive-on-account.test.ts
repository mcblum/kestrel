// A session's archive is the account's (issue 123, stage 2): the laptop's window archives a session the Mac mini runs by
// setting its field, with nothing asked of the Mac mini; the Mac mini carries it out when it next reads the account, or
// sets it back with why, and both computers say so once. Two desks on the fake service; every pass is run by hand.
import { afterEach, describe, expect, it } from 'vitest';
import type { WorkspaceState } from '@kestrel/agent-contract/model';
import { archivedField } from '../../shared/account-archive.ts';
import { archiveRefusalsSince, archiveRefusedBody, refusalsOf } from '../../shared/archive-refusal.ts';
import { DEFAULT_NOTIFY, NOTHING_SEEN, notificationsOf, type NotifySeen } from '../../shared/notifications.ts';
import { until } from '../../test-agent.ts';
import { archivesOnAccount } from '../../arrange-elsewhere.ts';
import { pushSource } from './push.ts';
import { account, closeDesks, laptopWindow, remoteSession, type Desk } from './two-desks.ts';

afterEach(closeDesks);

type Account = Awaited<ReturnType<typeof account>>;
const AWAY = { focused: false, openSessionId: null } as const;

/** One pass each way: the laptop sends what it set, the Mac mini reads and acts, and the laptop reads what it sent back. */
async function passes(a: Account): Promise<void> {
  for (const desk of [a.laptop, a.mini, a.laptop]) {
    await desk.desk.arrangement!.run();
    await desk.desk.arrangement!.settled();
  }
}

const archivedThere = async (desk: Desk, id: string) => (await desk.workspace.state()).archived.sessions.some((s) => s.id === id);
const drawnArchived = async (desk: Desk, id: string) => (await desk.workspace.view()).archived.sessions.some((s) => s.id === id);

/** What the window's notifier is handed from the laptop's view. */
const windowNow = (view: WorkspaceState) => ({ sessions: view.sessions, links: view.links, pullRequests: new Map(), reviewRequests: { requests: [], unread: [] }, tickets: { tickets: [], unread: [], sources: [], settings: { on: false, off: [], show: 'page' as const } } });

describe('the window archives a session another computer runs', () => {
  it('sets the account’s field with nothing asked of that computer, draws it archived at once, and Undo sets it back', async () => {
    const a = await account();
    const session = await remoteSession(a, 'claude', 1);
    const w = await laptopWindow(a.laptop, true);
    // The Mac mini cannot be reached: an ask would be refused, and the window is answered all the same.
    await a.mini.desk.setEnabled(false);
    expect(await w.post('/api/archive', { kind: 'session', id: session.id, archived: true })).toEqual({ status: 204, body: null });
    expect((await a.laptop.workspace.arrangement.book())?.[archivedField(session.id)]?.[1]).toBe(true);
    expect(await drawnArchived(a.laptop, session.id)).toBe(true);
    expect(await archivedThere(a.mini, session.id)).toBe(false);

    expect(await w.post('/api/archive', { kind: 'session', id: session.id, archived: false })).toEqual({ status: 204, body: null });
    expect((await a.laptop.workspace.arrangement.book())?.[archivedField(session.id)]?.[1]).toBeNull();
    expect((await a.laptop.workspace.view()).sessions.some((s) => s.id === session.id)).toBe(true);
    expect(await archivedThere(a.mini, session.id)).toBe(false);
  });

  it('that computer carries it out when it next reads the account, and a restore the same way', async () => {
    const a = await account();
    const session = await remoteSession(a, 'codex', 1);
    const w = await laptopWindow(a.laptop, true);
    expect((await w.post('/api/archive', { kind: 'session', id: session.id, archived: true })).status).toBe(204);
    expect(await archivedThere(a.mini, session.id)).toBe(false);
    await until(async () => {
      await passes(a);
      return archivedThere(a.mini, session.id);
    }, 'the Mac mini archives it');

    expect((await w.post('/api/archive', { kind: 'session', id: session.id, archived: false })).status).toBe(204);
    await until(async () => {
      await passes(a);
      return !(await archivedThere(a.mini, session.id));
    }, 'the Mac mini restores it');
    expect(await drawnArchived(a.laptop, session.id)).toBe(false);
  });

  it('a set-back comes back with why, is news once on both computers, and is gone once the user archives it again', async () => {
    const a = await account();
    const session = await remoteSession(a, 'opencode', 1);
    const w = await laptopWindow(a.laptop, true);
    // Working there: the Mac mini's own archive refuses it.
    a.mini.fake.hold = true;
    await a.mini.runtime.reply(session.id, 'keep going');
    await until(async () => (await a.mini.workspace.state()).sessions.find((s) => s.id === session.id)?.state === 'running', 'it works there');
    const pushes = pushSource(a.mini.workspace, a.mini.runtime, null, null);
    let miniSeen: NotifySeen = notificationsOf(NOTHING_SEEN, await pushes.now(), DEFAULT_NOTIFY, AWAY).seen;
    const beforeView = await a.laptop.workspace.view();
    let laptopSeen: NotifySeen = notificationsOf(NOTHING_SEEN, windowNow(beforeView), DEFAULT_NOTIFY, AWAY).seen;

    expect((await w.post('/api/archive', { kind: 'session', id: session.id, archived: true })).status).toBe(204);
    await until(async () => {
      await passes(a);
      return (await a.laptop.workspace.view()).sessions.find((s) => s.id === session.id)?.archiveRefused !== undefined;
    }, 'the set-back reaches the laptop');
    expect(await archivedThere(a.mini, session.id)).toBe(false);

    // The Mac mini's own push: once.
    const miniLook = notificationsOf(miniSeen, await pushes.now(), DEFAULT_NOTIFY, AWAY);
    expect(miniLook.events).toEqual([expect.objectContaining({ kind: 'failed', sessionId: session.id })]);
    miniSeen = miniLook.seen;
    expect(notificationsOf(miniSeen, await pushes.now(), DEFAULT_NOTIFY, AWAY).events).toEqual([]);

    // The laptop's window: in sight again, why and where, as a toast and a notification, each once.
    const back = await a.laptop.workspace.view();
    const refused = back.sessions.find((s) => s.id === session.id)!.archiveRefused!;
    expect(refused.by).toBe('Mac mini');
    expect(refused.reason).toMatch(/working/i);
    expect(archiveRefusalsSince(beforeView, back).map((r) => r.sessionId)).toEqual([session.id]);
    const laptopLook = notificationsOf(laptopSeen, windowNow(back), DEFAULT_NOTIFY, AWAY);
    expect(laptopLook.events).toEqual([{ kind: 'failed', sessionId: session.id, title: back.sessions.find((s) => s.id === session.id)!.title, body: archiveRefusedBody(refused.reason, 'Mac mini') }]);
    laptopSeen = laptopLook.seen;
    expect(notificationsOf(laptopSeen, windowNow(back), DEFAULT_NOTIFY, AWAY).events).toEqual([]);

    // Archived again: the field is no set-back any more, so nothing carries the reason.
    expect((await w.post('/api/archive', { kind: 'session', id: session.id, archived: true })).status).toBe(204);
    const again = await a.laptop.workspace.view();
    expect(refusalsOf(again)).toEqual([]);
    expect(archiveRefusalsSince(back, again)).toEqual([]);
    a.mini.fake.turns.at(-1)!.done();
    await a.mini.settle();
  });

  it('a session just started there and not yet answered is archived on the account too; its field is kept until that computer has made it', async () => {
    const a = await account();
    await remoteSession(a, 'claude', 1);
    const w = await laptopWindow(a.laptop, true);
    const machine = { id: a.mini.id(), name: 'Mac mini' };
    const now = Date.now();
    const head = { id: 'started-here-1', runsOn: machine.id, title: 'Just started', agent: 'claude' as const, state: 'running' as const, note: '', project: null, repos: [], filing: 'unscoped' as const, branch: null, request: null, createdAt: now, updatedAt: now, lastActivityAt: now, messages: 0, chunks: 0 };
    await a.laptop.workspace.account.started(machine, head);
    expect(await archivesOnAccount(a.laptop.workspace, head.id)).toBe(true);
    expect(await w.post('/api/archive', { kind: 'session', id: head.id, archived: true })).toEqual({ status: 204, body: null });
    expect(await drawnArchived(a.laptop, head.id)).toBe(true);
    // A pass here keeps it: the head this computer made names the session.
    await a.laptop.desk.arrangement!.run();
    await a.laptop.desk.arrangement!.settled();
    expect((await a.laptop.workspace.arrangement.book())?.[archivedField(head.id)]?.[1]).toBe(true);
  });
});

describe('whose archive is the account’s', () => {
  it('a session this computer runs, or one no head names (kept off there, or no account), is not', async () => {
    const a = await account();
    const session = await remoteSession(a, 'claude', 1);
    expect(await archivesOnAccount(a.laptop.workspace, session.id)).toBe(true);
    expect(await archivesOnAccount(a.mini.workspace, session.id)).toBe(false);
    expect(await archivesOnAccount(a.laptop.workspace, 'nowhere')).toBe(false);
  });
});
