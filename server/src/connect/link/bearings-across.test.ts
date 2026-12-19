// Bearings, between two real desks of one account (bearings-sync.ts through the Connect module, the fake service and
// its relay; Matt, 2026-12-06: "The same should be true for Bearings. There's just always one set of things."; design,
// sections 4 and 5): switched on on the laptop, the laptop is the lead and the Mac mini says so and asks nothing; the
// laptop reads a Mac mini session from its replica, and the moments it wrote are on the Mac mini; a correction made on
// the Mac mini is on the laptop; what the laptop spent is in the Mac mini's tally.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { scriptedSideAsk, type SideAskRequest } from '@kestrel/agent-host/agents/side-ask';
import { dailyPeriod } from '../../shared/bearings-status.ts';
import { startBearings } from '../../bearings/start.ts';
import { createProject } from '../../project-store.ts';
import { account, closeDesks, type Desk } from './two-desks.ts';

afterEach(closeDesks);

const MINUTE = 60_000;

/** One decision on the span's last agent message, quoting its first words. */
const answer = (request: SideAskRequest) => {
  const key = [...request.input.matchAll(/\[key=([^\]]+)\] agent:/g)].map((m) => m[1]!).at(-1)!;
  return { text: JSON.stringify({ moments: [{ kind: 'decision', text: 'Ship on Friday.', objective: 'Plan the release', completed: false, quote: 'We ship on Friday', ref: { at: key } }] }), tokens: { input: 100, cacheRead: 0, cacheWrite: 0, output: 10 } };
};

function bearingsOn(desk: Desk, clock: { offset: number }, asks = scriptedSideAsk('claude', [answer])) {
  const service = startBearings({
    db: desk.persistence, workspace: desk.workspace, runtime: desk.runtime, connect: desk.desk,
    dataDir: mkdtempSync(join(tmpdir(), 'kestrel-bearings-')), noAsks: true,
    sideAsks: { claude: asks }, now: () => Date.now() + clock.offset,
  });
  return { service, asks };
}

/** Each desk's Bearings book and moments sent and read, in the order given, twice. */
async function exchange(...desks: Desk[]) {
  for (let round = 0; round < 2; round++) {
    for (const desk of desks) {
      await desk.desk.bearings!.book.run();
      await desk.desk.bearings!.moments.run();
    }
  }
}

describe('Bearings, on two desks of one account', () => {
  it('one lead reads every computer’s sessions; the other shows what it wrote and asks nothing', async () => {
    const { laptop, mini } = await account();
    const clock = { offset: 0 };
    const here = bearingsOn(laptop, clock);
    const there = bearingsOn(mini, clock);

    // Switched on on the laptop: it is the lead, on every computer.
    await here.service.setOn(true);
    await here.service.settled();
    await exchange(laptop, mini);
    const mineStatus = (await there.service.view()).status;
    expect(mineStatus.on).toBe(true);
    expect(mineStatus.lead).toMatchObject({ id: laptop.id(), here: false });
    expect(mineStatus.leadNote).toBe(`${laptop.desk.view().computerName} creates the bearings.`);
    expect((await here.service.view()).status.lead).toMatchObject({ id: laptop.id(), here: true });

    // A session on the Mac mini, after Bearings was switched on.
    mini.fake.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'We ship on Friday, after the schema change.', delta: '', done: true });
    const project = await createProject(mini.workspace, { name: 'Shop' });
    const session = await mini.runtime.start({ agent: 'claude', projectId: project.id, byUser: true, prompt: 'When do we ship?' });
    await mini.settle();
    await mini.desk.held!.run();
    await laptop.desk.replica!.run();

    // Before any outcomes exist, both desks recap the same contribution from the held conversation.
    await laptop.desk.replica!.settled();
    expect(await laptop.workspace.storedDetail(session.id)).toBeNull();
    const end = Date.now() + MINUTE;
    const recap = await there.service.dailySessions(end - 2 * MINUTE, end);
    expect(recap).toEqual([{
      title: session.title,
      sessions: [{ id: session.id, title: session.title, turns: [expect.any(String)] }],
    }]);
    expect(await here.service.dailySessions(end - 2 * MINUTE, end)).toEqual(recap);

    // Its quiet minutes over: the Mac mini asks nothing; the laptop reads it from its replica.
    clock.offset = 10 * MINUTE;
    await there.service.refresh();
    await there.service.settled();
    expect(there.asks.requests).toHaveLength(0);
    await here.service.refresh();
    await here.service.settled();
    expect(here.asks.requests).toHaveLength(1);
    expect((await here.service.view()).moments.map((m) => [m.sessionId, m.text])).toEqual([[session.id, 'Ship on Friday.']]);

    // What the laptop wrote is on the Mac mini, and what it spent too.
    await exchange(laptop, mini);
    const shown = await there.service.view();
    expect(shown.moments.map((m) => [m.sessionId, m.text, m.title])).toEqual([[session.id, 'Ship on Friday.', session.title]]);
    expect(shown.spend.today.byKind.read.asks).toBe(1);
    expect(there.asks.requests).toHaveLength(0);

    // Dismissed on the Mac mini: dismissed on the laptop.
    const id = shown.moments[0]!.id;
    await there.service.dismissFollowUp(id, true);
    await exchange(mini, laptop);
    expect((await here.service.view()).moments.find((m) => m.id === id)?.dismissed).toBe(true);

    here.service.close();
    there.service.close();
  });

  it('shows the lead’s written summary and next step on the desk that owns the session', async () => {
    const { laptop, mini } = await account();
    const clock = { offset: 0 };
    const summary = 'You tested the release build.';
    const next = 'Check the installer.';
    const reader = scriptedSideAsk('claude', [
      { text: JSON.stringify({ moments: [] }), tokens: null },
      { text: JSON.stringify({ features: [{ title: 'Release', sources: [0], summary, next }] }), tokens: null },
    ]);
    const here = bearingsOn(laptop, clock, reader);
    const there = bearingsOn(mini, clock);
    try {
      await here.service.setOn(true);
      await here.service.settled();
      await exchange(laptop, mini);
      mini.fake.script = turn => turn.emit({ type: 'message', id: 'test', text: 'Build passed. Check the installer next.', delta: '', done: true });
      const project = await createProject(mini.workspace, { name: 'Shop' });
      const session = await mini.runtime.start({ agent: 'claude', projectId: project.id, byUser: true, prompt: 'Test the release build.' });
      await mini.settle();
      await mini.desk.held!.run();
      await laptop.desk.replica!.run();
      await laptop.desk.replica!.settled();
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(9, 0, 0, 0);
      clock.offset = +tomorrow - Date.now();
      const { date, end } = dailyPeriod(tomorrow);
      here.service.startRecaps();
      await here.service.settled();
      expect(reader.requests).toHaveLength(2);
      const recap = await here.service.dailySessions(+date, end);
      expect(recap).toMatchObject([{ title: 'Release', summary, next, sessions: [{ id: session.id }] }]);
      await exchange(laptop, mini);
      expect(await there.service.dailySessions(+date, end)).toEqual(recap);
      expect(there.asks.requests).toHaveLength(0);
    } finally {
      here.service.close();
      there.service.close();
    }
  });

  it('a lead picked on another computer takes over; Regenerate is refused where it is not', async () => {
    const { laptop, mini } = await account();
    const clock = { offset: 0 };
    const here = bearingsOn(laptop, clock);
    const there = bearingsOn(mini, clock);
    await here.service.setOn(true);
    await here.service.settled();
    await exchange(laptop, mini);
    await expect(there.service.regenerate()).rejects.toThrow(/Regenerate there/);
    expect((await there.service.view()).status.computers?.map((c) => c.id).sort()).toEqual([laptop.id(), mini.id()].sort());

    await there.service.setSettings({ lead: mini.id() });
    await exchange(mini, laptop);
    expect((await here.service.view()).status).toMatchObject({ lead: { id: mini.id(), here: false }, leadNote: `${mini.desk.view().computerName} creates the bearings.` });
    expect((await there.service.view()).status).toMatchObject({ lead: { id: mini.id(), here: true }, leadNote: null });
    await expect(there.service.setSettings({ lead: 'not-a-computer' })).rejects.toThrow(/Choose a computer/);

    here.service.close();
    there.service.close();
  });
});
