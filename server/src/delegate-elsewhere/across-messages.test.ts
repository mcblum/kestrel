// Asking, noting and stopping a session on another computer of the account, between two real desks, and what the session
// there may ask back.
import { describe, expect, it, vi } from 'vitest';
import { until } from '../test-agent.ts';
import { notYourStatus, unknownSession } from '@kestrel/agent-contract/delegation';
import { acrossDesks, world, childThere, split, conversation, newsFor, quiet } from './across-test-support.ts';

acrossDesks();

describe('ask_session, send_note, wait_for and stop_session reach a session on another computer', () => {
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
