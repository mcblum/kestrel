// Renaming, compacting, archiving and restoring a session on another computer of the account, between two real desks.
import { describe, expect, it } from 'vitest';
import { until } from '../test-agent.ts';
import { archivesOnAccount } from '../arrange-elsewhere.ts';
import { archivedField } from '@kestrel/agent-contract/sidebar';
import { archivedOnAccountTold, restoredOnAccountTold } from '@kestrel/agent-contract/sidebar';
import { ARCHIVE_DECLINED, ARCHIVE_SESSION_KIND, archivedLine, restoredLine } from '@kestrel/navigation';
import { suggestionsIn } from '@kestrel/agent-contract/core';
import { acrossDesks, world, childThere, split, conversation, quiet } from './across-test-support.ts';

acrossDesks();

// Matt, 2026-11-29: "The orchestrator is the boss and should be able to rename things / compact / tweak".
describe('rename_session, restore_session, compact_session, session_commands and take_back_messages on another computer', () => {
  it('a rename is the account\'s arrangement: set here with nothing asked of that computer, and taken there', async () => {
    const w = await world();
    const s = await split(w);
    const r = await s.tools().renameSession({ session: s.away, title: 'Dark screenshots' });
    expect(r).toEqual({ text: `Renamed "Screenshots" (${s.away}) on Mac mini to "Dark screenshots".` });
    // A pass already under way when the change was made does not carry it, and one run before the laptop has
    // stamped the change sends nothing: the passes are asked for until the title has arrived, never only once.
    await quiet(async () => {
      await w.laptop.desk.arrangement!.run();
      await w.laptop.desk.arrangement!.settled();
      await w.mini.desk.arrangement!.run();
      await w.mini.desk.arrangement!.settled();
      return (await childThere(w.mini, s.away))?.title === 'Dark screenshots';
    }, 'the Mac mini takes the title');
  });

  it('compact is refused with that computer\'s reason while it works, and done there once its turn ended, with a line naming who', async () => {
    const w = await world();
    const s = await split(w);
    expect(await s.tools().compactSession({ session: s.away })).toEqual({ isError: true, text: 'Mac mini refused it: The agent is working. Compact once this turn ends, or stop it first.' });
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.done();
    await quiet(async () => (await childThere(w.mini, s.away))?.state === 'done', 'its turn ends there');
    expect((await s.tools().compactSession({ session: s.away })).text).toMatch(/^Compacting "Screenshots" \(.+\) on Mac mini/);
    await quiet(() => w.mini.fake.compactions.length === 1, 'it compacts there');
    expect(conversation(w.mini, s.away)).toContainEqual(expect.objectContaining({ notice: 'info', text: `Compacted at the request of the session "${s.lead.title}".` }));
  });

  it('lists its commands there and stops what it left running in the background, with a line naming who and why', async () => {
    const w = await world();
    const s = await split(w, async (turn) => {
      turn.emit({ type: 'background-tasks', tasks: [{ id: 't9', kind: 'command', description: 'pnpm dev' }] });
    });
    await quiet(() => w.mini.runtime.background.list(s.away).length === 1, 'the work runs there');
    const listed = await s.tools().sessionCommands({ session: s.away, action: 'list' });
    expect(JSON.parse(listed.text)).toEqual([expect.objectContaining({ what: 'pnpm dev', status: 'running', background: true })]);
    const stopped = await s.tools().sessionCommands({ session: s.away, action: 'stop_background', reason: 'port clash' });
    expect(stopped.text).toBe(`Stopped the work "Screenshots" (${s.away}) on Mac mini left running in the background (1).`);
    expect(w.mini.fake.stoppedTasks).toEqual(['t9']);
    expect(conversation(w.mini, s.away)).toContainEqual(expect.objectContaining({ text: `The session "${s.lead.title}" stopped the work left running in the background: port clash` }));
  });

  it('work queued there is taken back, and its report is no longer expected on either side', async () => {
    const w = await world();
    const s = await split(w);
    w.mini.fake.midTurn = 'absent';
    await s.tools().askSession({ session: s.away, message: 'Add the dark ones too.' });
    await quiet(() => (w.mini.runtime.recordOf(s.away)?.queue.items ?? []).length === 1, 'queued there');
    const r = await s.tools().takeBackMessages({ session: s.away });
    expect(r.text).toBe(`Took back the message you had queued for "Screenshots" (${s.away}) on Mac mini; it will not get it. You will not be told about a turn you no longer asked for.`);
    expect(w.mini.runtime.recordOf(s.away)!.queue.items).toEqual([]);
    expect((await w.mini.workspace.elsewhere()).listeners).toEqual([]);
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual([]);
    expect(conversation(w.mini, s.away)).toContainEqual(expect.objectContaining({ text: `The session "${s.lead.title}" took back the message it had queued.` }));
  });

  // Archive and restore are the account's (issue 123; Matt, 2026-11-30): set here by the rule checked here, the line in
  // the caller's conversation, and carried out there when it next reads the account.
  it('archive_session and restore_session set the account\'s field for a child there, with the line here; it is carried out there', async () => {
    const w = await world();
    const s = await split(w);
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.done();
    await quiet(async () => (await childThere(w.mini, s.away))?.state === 'done', 'its turn ends there');
    const passes = async () => {
      for (const desk of [w.laptop, w.mini, w.laptop]) {
        await desk.desk.arrangement!.run();
        await desk.desk.arrangement!.settled();
      }
    };
    const archivedThere = async () => (await w.mini.workspace.state()).archived.sessions.some((x) => x.id === s.away);

    const archived = await s.tools().archiveSession({ session: s.away, reason: 'done with it' });
    expect(archived).toEqual({ text: archivedOnAccountTold('Screenshots', s.away, 'Mac mini') });
    expect((await w.laptop.workspace.view()).archived.sessions.some((x) => x.id === s.away)).toBe(true);
    const [line] = suggestionsIn(conversation(w.laptop, s.lead.id)).filter((x) => x.kind === ARCHIVE_SESSION_KIND);
    expect(line).toMatchObject({ state: 'answered', line: archivedLine('Screenshots', false, 'done with it'), undo: { sessionId: s.away } });
    await until(async () => {
      await passes();
      return archivedThere();
    }, 'archived there');
    // Undo on the line is the same field set back: drawn in sight here at once, and restored there at its next read.
    await w.laptop.runtime.suggestions.undo(s.lead.id, line!.id);
    expect((await w.laptop.workspace.arrangement.book())?.[archivedField(s.away)]?.[1]).toBeNull();
    await until(async () => {
      await passes();
      return !(await archivedThere());
    }, 'restored there by the Undo');
    expect((await s.tools().archiveSession({ session: s.away })).text).toBe(archivedOnAccountTold('Screenshots', s.away, 'Mac mini'));
    await until(async () => {
      await passes();
      return archivedThere();
    }, 'archived there again');

    const restored = await s.tools().restoreSession({ session: s.away, reason: 'one more shot' });
    expect(restored).toEqual({ text: restoredOnAccountTold('Screenshots', s.away, 'Mac mini') });
    expect(conversation(w.laptop, s.lead.id)).toContainEqual(expect.objectContaining({ notice: 'info', text: restoredLine('Screenshots', false) }));
    await until(async () => {
      await passes();
      return !(await archivedThere());
    }, 'restored there');
  });

  it('uses one archive approval for local and account sessions together', async () => {
    const w = await world();
    const s = await split(w);
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.done();
    await quiet(async () => (await childThere(w.mini, s.away))?.state === 'done', 'finished on the other computer');
    const caller = await w.laptop.runtime.start({ agent: 'claude', projectId: w.shopHere.id, prompt: 'Collect checks' });
    await w.laptop.settle();
    const local = (await w.laptop.workspace.state()).links.find(l => l.parentId === s.lead.id && l.kind === 'delegate')!.childId;
    const reply = w.laptop.runtime.delegation.hostFor(caller.id).archiveSession({ sessions: [local, s.away] });
    const pending = () => conversation(w.laptop, caller.id).flatMap(m => m.input && !m.input.resolved ? [m.input] : []);
    await until(() => pending().length > 0, 'one archive card');
    expect(pending()).toMatchObject([{ title: 'Archive 2 sessions?', detail: expect.stringContaining('Mac mini') }]);
    expect(pending()[0]!.detail).toContain('Docs page');
    await w.laptop.runtime.answer(caller.id, pending()[0]!.id, { optionId: 'allow' });
    expect((await reply).isError).toBeFalsy();
    const archived = (await w.laptop.workspace.view()).archived.sessions.map(session => session.id);
    expect(archived).toEqual(expect.arrayContaining([local, s.away]));
    expect(pending()).toHaveLength(0);
  });

  it('a session there that is not the caller\'s own is refused restore with no card; one whose archive is not the account\'s is asked of its computer, or refused', async () => {
    const w = await world();
    const s = await split(w);
    // The Docs child on the laptop did not start the screenshots and leads nothing.
    const docsChild = (await w.laptop.workspace.state()).links.find((l) => l.parentId === s.lead.id && l.kind === 'delegate')!.childId;
    const other = w.laptop.runtime.delegation.hostFor(docsChild);
    expect(await other.restoreSession({ session: s.away })).toMatchObject({ isError: true, text: expect.stringMatching(/is not one of your sessions/) });
    expect((await w.laptop.workspace.arrangement.book())?.[archivedField(s.away)]).toBeUndefined();
    // archive_session asks the user on the card the local rule shows, naming it; a no sets nothing.
    const asking = other.archiveSession({ session: s.away, reason: 'a duplicate' });
    const card = () => w.laptop.runtime.overlay(docsChild)?.messages.map((m) => m.input).find((i) => i && !i.resolved);
    await until(() => card() !== undefined, 'the card');
    expect(card()).toMatchObject({ title: 'Archive “Screenshots”?' });
    await w.laptop.runtime.answer(docsChild, card()!.id, { optionId: 'deny' });
    expect((await asking).text).toBe(ARCHIVE_DECLINED);
    expect((await w.laptop.workspace.arrangement.book())?.[archivedField(s.away)]).toBeUndefined();

    // No head here (its project kept off there): archive_session says why; restore_session asks that computer, as before.
    w.mini.fake.hold = false;
    w.mini.fake.turns[0]!.done();
    await until(async () => (await childThere(w.mini, s.away))?.state === 'done', 'its turn ends there');
    await w.laptop.workspace.account.apply({ heads: [], gone: [s.away], members: [w.mini.id(), w.laptop.id()], whole: false, mark: null });
    expect(await archivesOnAccount(w.laptop.workspace, s.away)).toBe(false);
    expect(await s.tools().archiveSession({ session: s.away })).toMatchObject({ isError: true, text: expect.stringContaining('kept off Kestrel Connect there') });
    await w.mini.workspace.setArchived('session', s.away, true);
    const r = await s.tools().restoreSession({ session: s.away, reason: 'one more shot' });
    expect(r.text).toMatch(/^Restored "Screenshots" \(.+\) on Mac mini/);
    expect(await childThere(w.mini, s.away)).toBeDefined();
    expect(conversation(w.mini, s.away)).toContainEqual(expect.objectContaining({ text: `Restored by the session "${s.lead.title}": one more shot` }));
  });

  it('the child there may not compact or restore the session that started it', async () => {
    const w = await world();
    const s = await split(w);
    const there = w.mini.runtime.delegation.hostFor(s.away);
    for (const r of [await there.compactSession({ session: s.lead.id }), await there.restoreSession({ session: s.lead.id }), await there.sessionCommands({ session: s.lead.id, action: 'list' })]) {
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/is not one of your sessions/);
    }
  });

  it('a computer that cannot be reached refuses each, and nothing is kept to send', async () => {
    const w = await world();
    const s = await split(w);
    const port = w.laptop.runtime.elsewhere!;
    w.laptop.runtime.useElsewhere({ ...port, ask: async () => ({ ok: false, reached: false, reason: 'Mac mini did not answer.' }) });
    const results = [await s.tools().compactSession({ session: s.away }), await s.tools().sessionCommands({ session: s.away, action: 'list' }), await s.tools().takeBackMessages({ session: s.away })];
    for (const r of results) {
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/^"Screenshots" runs on Mac mini, which did not take (compact_session|session_commands|take_back_messages): Mac mini did not answer\. Nothing was sent or kept to send later\./);
    }
    // A restore is the account's: set here, and that computer carries it out when it can (issue 123).
    expect((await s.tools().restoreSession({ session: s.away })).isError).toBeUndefined();
    expect((await w.laptop.workspace.elsewhere()).outbox).toEqual([]);
  });
});
