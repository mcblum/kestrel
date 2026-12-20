// The `changed` notice between two real desks of one account (connect.ts and held-feed.ts, on the fake service and
// its relay): with the entries, a write on the Mac mini reaches the laptop's reader with no read of any feed; from a
// service that sends none, every feed is read as before; and the expectations' and hooks' feeds are read only when a
// notice names them.
import { afterEach, describe, expect, it } from 'vitest';
import { createProject } from '../../project-store.ts';
import { until } from '../../test-agent.ts';
import { account, closeDesks } from './two-desks.ts';

afterEach(closeDesks);

type Account = Awaited<ReturnType<typeof account>>;

/** The laptop's feed reads since `from` (an index into the service's requests). */
const feedReads = (a: Account, from: number) =>
  a.service.requests.slice(from).filter((r) => r.deviceId === a.laptop.id() && r.method === 'GET' && r.path.startsWith('/held/changes'));

/** The laptop's body reads since `from`. */
const bodyReads = (a: Account, from: number) =>
  a.service.requests.slice(from).filter((r) => r.deviceId === a.laptop.id() && r.path === '/held/records/read');

/** A session on the Mac mini, its head held and every desk quiet. */
async function withSession(a: Account) {
  a.mini.fake.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'done', delta: 'done', done: true });
  const project = await createProject(a.mini.workspace, { name: 'Shop' });
  const session = await a.mini.runtime.start({ agent: 'claude', projectId: project.id, prompt: 'go' });
  await a.mini.settle();
  await a.mini.desk.held!.run();
  await until(async () => (await a.laptop.workspace.view()).sessions.some((s) => s.id === session.id), 'the laptop lists it');
  await a.quiesce();
  return session;
}

/** The Mac mini marks the session read and writes its seen record; the laptop applies it. */
async function markReadOnMini(a: Account, sessionId: string) {
  await a.mini.workspace.seen.mark([sessionId]);
  await a.mini.desk.seen!.run();
  await until(async () => (await a.laptop.workspace.seen.view())[sessionId] !== undefined, 'the laptop has the mark');
  await a.quiesce();
}

describe('the changed notice, on two desks of one account', () => {
  it('with entries, a seen record written on the Mac mini is applied on the laptop with no read of any feed', async () => {
    const a = await account();
    const session = await withSession(a);
    const from = a.service.requests.length;
    await markReadOnMini(a, session.id);
    expect(feedReads(a, from)).toEqual([]);
  });

  it('with bodies on the notice, the seen record is applied on the laptop with no read of any feed or body', async () => {
    const a = await account();
    a.service.held.pushBodies = true;
    const session = await withSession(a);
    const from = a.service.requests.length;
    await markReadOnMini(a, session.id);
    expect(feedReads(a, from)).toEqual([]);
    expect(bodyReads(a, from)).toEqual([]);
  });

  it('a body sealed under a generation the laptop does not hold is read as before', async () => {
    const a = await account();
    a.service.held.pushBodies = true;
    const session = await withSession(a);
    const ahead = (a.laptop.desk.keys.ready()?.generation ?? 1) + 1;
    a.service.held.noticeOverride = (message, device) => (device === a.laptop.id()
      ? { ...message, held: (message.held as Record<string, unknown>[]).map((e) => ('body' in e ? { ...e, generation: ahead } : e)) }
      : message);
    const from = a.service.requests.length;
    await markReadOnMini(a, session.id);
    expect(bodyReads(a, from).length).toBeGreaterThan(0);
  });

  it('a body pushed after a broken chain still answers its write: the lists are read, the body is not', async () => {
    const a = await account();
    a.service.held.pushBodies = true;
    const session = await withSession(a);
    a.service.held.noticeOverride = (message, device) => (device === a.laptop.id() ? { ...message, after: -1 } : message);
    const from = a.service.requests.length;
    await markReadOnMini(a, session.id);
    expect(feedReads(a, from).length).toBeGreaterThan(0);
    expect(bodyReads(a, from)).toEqual([]);
  });

  it('from a service that sends no entries, the same write has the laptop read every feed it follows', async () => {
    const a = await account();
    a.service.held.changeNotices = false;
    const session = await withSession(a);
    const from = a.service.requests.length;
    await markReadOnMini(a, session.id);
    const lists = new Set(feedReads(a, from).map((r) => new URL(r.path, 'https://x.test').searchParams.get('list')));
    expect(lists.size).toBeGreaterThan(1);
  });

  it('a broken chain, or a notice that says to read the held lists, has the laptop read every feed', async () => {
    for (const change of [(m: Record<string, unknown>) => ({ ...m, after: -1 }), (m: Record<string, unknown>) => ({ ...m, read: ['held'] })]) {
      const a = await account();
      const session = await withSession(a);
      a.service.held.noticeOverride = (message, device) => (device === a.laptop.id() ? change(message) : message);
      const from = a.service.requests.length;
      await markReadOnMini(a, session.id);
      const lists = new Set(feedReads(a, from).map((r) => new URL(r.path, 'https://x.test').searchParams.get('list')));
      expect(lists.size).toBeGreaterThan(1);
      await closeDesks();
    }
  });

  it("the expectations' and hooks' feeds are read only when a notice names them, and both on a notice from an older service", async () => {
    const a = await account();
    const session = await withSession(a);
    const woken: string[] = [];
    a.laptop.desk.onJobNotice(() => woken.push('expectations'));
    a.laptop.desk.onJobNotice(() => woken.push('hooks'), 'hooks');

    await markReadOnMini(a, session.id);
    expect(woken).toEqual([]);

    a.service.held.noticeOverride = (message, device) => (device === a.laptop.id() ? { ...message, read: ['expectations'] } : message);
    const from = a.service.requests.length;
    await a.mini.workspace.seen.markUnread([session.id]);
    await a.mini.desk.seen!.run();
    await until(() => woken.length > 0, 'the expectations reader is woken');
    await a.quiesce();
    expect(woken).toEqual(['expectations']);
    // The seen entry still came with it: no held feed was read.
    expect(feedReads(a, from)).toEqual([]);

    woken.length = 0;
    a.service.held.noticeOverride = (message, device) => (device === a.laptop.id() ? { service: 'changed', seq: message.seq } : message);
    await a.mini.workspace.seen.mark([session.id]);
    await a.mini.desk.seen!.run();
    await until(() => woken.length === 2, 'both readers are woken');
    expect(woken.sort()).toEqual(['expectations', 'hooks']);
  });
});
