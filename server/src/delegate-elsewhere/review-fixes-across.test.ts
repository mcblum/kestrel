// Fixes for review findings, and other requests, given to a session on another computer of the account, between two real
// desks: each is expected until that session reports it, however its turns there fall.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { cleanWhoDoesWhat } from '@kestrel/agent-contract';
import { until, type Turn } from '../test-agent.ts';
import { Refused } from '@kestrel/agent-contract/core';
import { interruptAfterRestart } from '../runtime/start-options.ts';
import { shownReviewEnd } from '@kestrel/agent-contract/reviews';
import { reviewDesks, codexX, isReviewer, say, world } from './review-across-test-support.ts';

reviewDesks();

// A session is a session, wherever it runs (Matt, 2026-12-16): an author answering review findings that gives the fix to
// a session on another computer is not done answering until that session reports back.
describe('a fix for review findings given to a session on another computer', () => {
  /** The lead's own work under review on the laptop, one finding waiting for the user; `fix` is the lead's turn that answers it. */
  async function reviewed(fix: (turn: Turn, w: Awaited<ReturnType<typeof world>>) => Promise<void>) {
    const w = await world();
    await w.finish();
    await w.laptop.runtime.whoDoesWhat.set(cleanWhoDoesWhat({ presets: [codexX], reviewers: [codexX.id], instruction: '' }, () => 'x'));
    const lead = (await w.laptop.workspace.state()).sessions.find((s) => s.id === w.lead.id)!;
    writeFileSync(join(lead.worktreePath!, 'caption.txt'), 'a caption\n');
    const seen = { reviews: 0 };
    w.laptop.fake.script = async (turn) => {
      if (isReviewer(turn)) {
        seen.reviews += 1;
        if (seen.reviews === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One finding.', findings: [{ brief: 'The caption does not match the screenshots.', priority: 'medium', blocking: true }] });
        else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed there.', earlier: [{ id: 'f1', status: 'withdrawn', note: 'The screenshots were retaken to match.' }] });
        return say(turn, seen.reviews === 1 ? 'One finding.\n\nVERDICT: FIX FIRST' : 'Fixed.\n\nVERDICT: NOTHING TO FIX');
      }
      if (turn.text.includes('Please fix')) await fix(turn, w);
      else say(turn, 'The fix was made by Screenshots on the Mac mini.');
    };
    const review = () => w.laptop.runtime.delegation.reviewOf(w.lead.id);
    const end = () => shownReviewEnd(w.laptop.runtime.overlay(w.lead.id)?.messages);
    const waits = () => (w.laptop.runtime.overlay(w.lead.id)?.messages ?? []).some((m) => m.notice && m.text.includes('"Screenshots" on Mac mini has finished the fix it was given'));
    const ask = async () => {
      await w.laptop.runtime.delegation.startReview(w.lead.id, { askBeforeFixing: true });
      await until(() => !!end(), 'the findings to wait for a decision');
      await w.laptop.runtime.reviewEnds.act(w.lead.id, end()!.id, 'fix', ['f1']);
    };
    const over = () => until(() => review()?.round === 2 && review()?.status === 'done', 'the reviewer to look again');
    return { w, seen, review, end, waits, ask, over };
  }
  const retake = (turn: Turn, w: Awaited<ReturnType<typeof world>>) => turn.options.tools.askSession({ session: w.away(), message: 'Retake the screenshots to match the caption.' });

  it('holds the reviewer until that session reports, then has it look again', async () => {
    const r = await reviewed(async (turn, w) => void (await retake(turn, w)));
    r.w.mini.fake.hold = true;
    const before = r.w.mini.fake.turns.length;
    await r.ask();
    // The lead's turn ended, having only asked: the reviewer does not look at an unchanged tree meanwhile.
    await until(r.waits, 'the reviewer to wait for the Mac mini');
    await until(() => r.w.mini.fake.turns.length === before + 1, 'the asked work to begin there');
    expect(r.seen.reviews).toBe(1);
    expect(r.review()?.status).toBe('answering');
    r.w.mini.fake.hold = false;
    r.w.mini.fake.turns.at(-1)!.done();
    await r.over();
    expect(r.seen.reviews).toBe(2);
    expect(r.review()?.verdict).toBe('clean');
    expect(r.end()).toBeNull();
  });

  it('does not wait for work it took back from that session\'s queue', async () => {
    const r = await reviewed(async (turn, w) => {
      await retake(turn, w);
      await until(() => (w.mini.runtime.recordOf(w.away())?.queue.items ?? []).length === 1, 'queued there');
      expect((await turn.options.tools.takeBackMessages({ session: w.away() })).isError).toBeUndefined();
      say(turn, 'Took the request back: the caption is right as it is.');
    });
    // Busy there, so the ask waits in its queue until it is taken back: no report will ever come for it.
    r.w.mini.fake.hold = true;
    r.w.mini.fake.midTurn = 'absent';
    const before = r.w.mini.fake.turns.length;
    await r.w.mini.runtime.reply(r.w.away(), 'Stay busy');
    await until(() => r.w.mini.fake.turns.length === before + 1, 'the session there to be busy');
    await r.ask();
    await r.over();
    expect(r.waits()).toBe(false);
    expect(r.w.mini.runtime.recordOf(r.w.away())!.queue.items).toEqual([]);
    r.w.mini.fake.hold = false;
    r.w.mini.fake.turns.at(-1)!.done();
  });

  it('stops waiting, and the author is told, when the user removes the queued work in that computer\'s window', async () => {
    const r = await reviewed(async (turn, w) => void (await retake(turn, w)));
    r.w.mini.fake.hold = true;
    r.w.mini.fake.midTurn = 'absent';
    const before = r.w.mini.fake.turns.length;
    await r.w.mini.runtime.reply(r.w.away(), 'Stay busy');
    await until(() => r.w.mini.fake.turns.length === before + 1, 'the session there to be busy');
    await r.ask();
    await until(r.waits, 'the reviewer to wait for the Mac mini');
    const queued = () => r.w.mini.runtime.recordOf(r.w.away())?.queue.items ?? [];
    await until(() => queued().length === 1, 'queued there');
    expect(r.seen.reviews).toBe(1);
    // The user removes it there: no turn will ever run for it, so the asker is told and the review goes on.
    await r.w.mini.runtime.removeQueued(r.w.away(), queued()[0]!.id);
    await r.over();
    expect(r.w.laptop.fake.turns.some((t) => t.text.includes('The user removed the work you asked "Screenshots"'))).toBe(true);
    expect(r.seen.reviews).toBe(2);
    expect((await r.w.mini.workspace.elsewhere()).listeners).toEqual([]);
    expect((await r.w.laptop.workspace.elsewhere()).expects.filter((e) => e.as === 'asker')).toEqual([]);
    r.w.mini.fake.hold = false;
    r.w.mini.fake.turns.at(-1)!.done();
  });

  // The lead already had a request running in that session there when it queued the fix behind it: each turn there
  // reports once, and only the one that did the fix releases the reviewer.
  it('keeps waiting when an earlier request to that session reports while the fix is still queued there', async () => {
    const r = await reviewed(async (turn, w) => void (await retake(turn, w)));
    const reviewScript = r.w.laptop.fake.script!;
    r.w.laptop.fake.script = async (turn) => {
      if (turn.text === 'Ask first') return void (await turn.options.tools.askSession({ session: r.w.away(), message: 'Crop the screenshots.' }));
      return reviewScript(turn);
    };
    r.w.mini.fake.hold = true;
    r.w.mini.fake.midTurn = 'absent';
    const before = r.w.mini.fake.turns.length;
    await r.w.laptop.runtime.reply(r.w.lead.id, 'Ask first');
    await until(() => r.w.mini.fake.turns.length === before + 1, 'the earlier request to be running there');
    await r.w.laptop.runtime.idle(r.w.lead.id);
    await r.ask();
    await until(r.waits, 'the reviewer to wait for the Mac mini');
    await until(() => (r.w.mini.runtime.recordOf(r.w.away())?.queue.items ?? []).length === 1, 'the fix queued there');
    expect((await r.w.laptop.workspace.elsewhere()).expects.filter((e) => e.as === 'asker')).toEqual([expect.objectContaining({ asks: [expect.any(String), expect.any(String)] })]);
    // The earlier request ends there and reports to the lead; the fix starts only now.
    const told = () => r.w.laptop.fake.turns.filter((t) => t.text.includes('"Screenshots"') && t.text.includes('asked')).length;
    const heard = told();
    r.w.mini.fake.turns.at(-1)!.done();
    await until(() => r.w.mini.fake.turns.length === before + 2, 'the fix to start there');
    await until(() => told() === heard + 1, 'the earlier report to reach the lead');
    await r.w.laptop.runtime.idle(r.w.lead.id);
    expect(r.seen.reviews).toBe(1);
    expect(r.review()?.status).toBe('answering');
    r.w.mini.fake.hold = false;
    r.w.mini.fake.turns.at(-1)!.done();
    await r.over();
    expect(r.seen.reviews).toBe(2);
    expect((await r.w.laptop.workspace.elsewhere()).expects.filter((e) => e.as === 'asker')).toEqual([]);
    expect((await r.w.mini.workspace.elsewhere()).listeners).toEqual([]);
  });

  // Only the computer doing the fix restarts: the turn is cut off there and will never report as a turn. The lead's
  // review and what it waits on are still here, so it is told, and the request is settled by name.
  it('goes on when the computer doing the fix restarts after the fix has started', async () => {
    const r = await reviewed(async (turn, w) => void (await retake(turn, w)));
    r.w.mini.fake.hold = true;
    const before = r.w.mini.fake.turns.length;
    await r.ask();
    await until(r.waits, 'the reviewer to wait for the Mac mini');
    await until(() => r.w.mini.fake.turns.length === before + 1, 'the fix to start there');
    expect(r.seen.reviews).toBe(1);
    // What a start after a restart does there for a session found running (`recoverAfterRestart`), with what was stored
    // by then: nothing is saved by hand, the request was written out before the ask was answered.
    expect((await r.w.mini.workspace.storedDetail(r.w.away()))?.asks).toEqual([{ who: r.w.lead.id, id: expect.any(String) }]);
    expect(await interruptAfterRestart(r.w.mini.workspace)).toBe(1);
    await r.w.mini.runtime.elsewhereReports.flush();
    await r.over();
    expect(r.w.laptop.fake.turns.some((t) => t.text.includes('was cut off when Kestrel restarted'))).toBe(true);
    expect(r.seen.reviews).toBe(2);
    expect((await r.w.laptop.workspace.elsewhere()).expects.filter((e) => e.as === 'asker')).toEqual([]);
    expect((await r.w.mini.workspace.elsewhere()).listeners).toEqual([]);
    // (The stored requests are not read again here: this test's runtime there is still alive, as no restarted one's
    // would be, and its own save timer may write its memory back.)
  });

  // Recovery there stops part way (the write that holds the report fails): nothing was cleared yet, so the next start
  // finds the request again and reports it, once.
  it('still reports the cut-off when the recovery that should have reported it failed part way', async () => {
    const r = await reviewed(async (turn, w) => void (await retake(turn, w)));
    r.w.mini.fake.hold = true;
    const before = r.w.mini.fake.turns.length;
    await r.ask();
    await until(r.waits, 'the reviewer to wait for the Mac mini');
    await until(() => r.w.mini.fake.turns.length === before + 1, 'the fix to start there');
    const stored = async () => r.w.mini.workspace.storedDetail(r.w.away());
    vi.spyOn(r.w.mini.workspace, 'updateElsewhere').mockRejectedValueOnce(new Error('the disk is full'));
    await expect(interruptAfterRestart(r.w.mini.workspace)).rejects.toThrow('the disk is full');
    // Nothing lost: the session is still to be recovered, with who asked and for what.
    expect((await r.w.mini.workspace.state()).sessions.find((s) => s.id === r.w.away())?.state).toBe('running');
    expect((await stored())?.askers).toEqual([r.w.lead.id]);
    expect((await stored())?.asks).toEqual([{ who: r.w.lead.id, id: expect.any(String) }]);
    expect(r.seen.reviews).toBe(1);
    // The next start recovers it.
    expect(await interruptAfterRestart(r.w.mini.workspace)).toBe(1);
    await r.w.mini.runtime.elsewhereReports.flush();
    await r.over();
    expect(r.w.laptop.fake.turns.filter((t) => t.text.includes('was cut off when Kestrel restarted'))).toHaveLength(1);
    expect(r.seen.reviews).toBe(2);
    expect((await r.w.laptop.workspace.elsewhere()).expects.filter((e) => e.as === 'asker')).toEqual([]);
  });

  // A crash after a queued request's turn started and before the queue without it was written: the stored session has
  // the same request both being done and queued. It is reported as cut off once, and does not run again on resume.
  it('drops the queued copy of a request it reports as cut off', async () => {
    const r = await reviewed(async (turn, w) => void (await retake(turn, w)));
    r.w.mini.fake.hold = true;
    const before = r.w.mini.fake.turns.length;
    await r.ask();
    await until(r.waits, 'the reviewer to wait for the Mac mini');
    await until(() => r.w.mini.fake.turns.length === before + 1, 'the fix to start there');
    const away = r.w.away();
    const stored = async () => (await r.w.mini.workspace.storedDetail(away))!;
    // That snapshot: the request in the turn under way, and still in the queue, beside one of the user's own.
    await r.w.mini.runtime.saveRecordNow(away);
    const [doing] = (await stored()).asks!;
    const copy = { id: 'queued-copy', text: 'Retake the screenshots to match the caption.', fromAgent: true as const, from: { sessionId: r.w.lead.id, title: r.w.lead.title, body: 'Retake the screenshots to match the caption.', kind: 'work' as const, askId: doing!.id } };
    await r.w.mini.workspace.setDetail(away, { queue: { held: false, items: [copy, { id: 'mine', text: 'And tidy up.' }] } });
    expect(await interruptAfterRestart(r.w.mini.workspace)).toBe(1);
    expect((await stored()).queue?.items.map((m) => m.id)).toEqual(['mine']);
    // Nothing of the asker's is left to do there, so its relation is gone and the cut-off is its one report.
    expect((await r.w.mini.workspace.elsewhere()).listeners).toEqual([]);
    await r.w.mini.runtime.elsewhereReports.flush();
    await r.over();
    expect(r.w.laptop.fake.turns.filter((t) => t.text.includes('was cut off when Kestrel restarted'))).toHaveLength(1);
    expect(r.seen.reviews).toBe(2);
  });

  it('a request that waits in the queue there is stored before the ask is answered', async () => {
    let answered = false;
    const r = await reviewed(async (turn, w) => {
      await retake(turn, w);
      // As the ask returns, with nothing saved by hand: what a crash there now would find.
      const stored = await w.mini.workspace.storedDetail(w.away());
      expect(stored?.queue?.items.map((m) => m.from?.sessionId)).toEqual([w.lead.id]);
      expect(stored?.queue?.items[0]?.from?.askId).toEqual(expect.any(String));
      answered = true;
    });
    r.w.mini.fake.hold = true;
    r.w.mini.fake.midTurn = 'absent';
    const before = r.w.mini.fake.turns.length;
    await r.w.mini.runtime.reply(r.w.away(), 'Stay busy');
    await until(() => r.w.mini.fake.turns.length === before + 1, 'the session there to be busy');
    await r.ask();
    await until(r.waits, 'the reviewer to wait for the Mac mini');
    expect(answered).toBe(true);
  });

  // A computer whose Kestrel does not know request ids refuses the field; the request goes again without it, and its
  // report names none. That report may arrive before the second send is answered: the hold must already expect it.
  it.each(['sent', 'refused'] as const)('with an older computer, a report that arrives before the fallback ask is answered is counted (fallback %s)', async (fallback) => {
    const r = await reviewed(async (turn, w) => {
      const answer = await retake(turn, w);
      if (fallback === 'refused') say(turn, `Could not ask: ${answer.text}`);
    });
    const away = (r.w.laptop.runtime.delegation as unknown as { away: { askThere: (...args: unknown[]) => Promise<unknown> } }).away;
    const send = away.askThere.bind(away);
    let sends = 0;
    vi.spyOn(away, 'askThere').mockImplementation(async (...args) => {
      const sent = args[3] as Record<string, unknown>;
      if (args[2] !== 'session.ask') return send(...args);
      sends += 1;
      // As an older Kestrel answers an unknown field.
      if ('askId' in sent) throw new Refused('Mac mini refused it: session.ask takes no askId.');
      if (fallback === 'refused') throw new Refused('Mac mini refused it: that session is archived.');
      const answer = await send(...args);
      await until(async () => !(await r.w.laptop.workspace.elsewhere()).expects.some((e) => e.whoId === r.w.lead.id && e.as === 'asker'), 'its report to arrive before the fallback is answered');
      return answer;
    });
    await r.ask();
    await r.over();
    expect(sends).toBe(2);
    expect(r.seen.reviews).toBe(2);
    expect(r.waits()).toBe(false);
    expect((await r.w.laptop.workspace.elsewhere()).expects.filter((e) => e.as === 'asker')).toEqual([]);
  });

  it('counts a report that arrives before the ask is answered here', async () => {
    const r = await reviewed(async (turn, w) => void (await retake(turn, w)));
    const away = (r.w.laptop.runtime.delegation as unknown as { away: { askSession: (...args: unknown[]) => Promise<{ queued: boolean }> } }).away;
    const send = away.askSession.bind(away);
    vi.spyOn(away, 'askSession').mockImplementationOnce(async (...args) => {
      const answer = await send(...args);
      // Its turn there has ended and its report was taken here, before the tool call returns.
      await until(async () => !(await r.w.laptop.workspace.elsewhere()).expects.some((e) => e.whoId === r.w.lead.id && e.as === 'asker'), 'its report to arrive first');
      return answer;
    });
    await r.ask();
    await r.over();
    expect(r.seen.reviews).toBe(2);
    expect(r.review()?.verdict).toBe('clean');
  });
});

// Each request to a session on another computer is expected by its own id (Matt, 2026-12-16: "treat a session as a
// session"): a report names the requests its turn settled, so nothing is left expected after the last, however the
// turns there fell.
describe('requests to one session on another computer, each expected by its own id', () => {
  /** The lead asks "Screenshots" twice in one turn while it is busy on a turn of the user's, so both wait in its queue there. */
  async function twoQueued() {
    const w = await world();
    await w.finish();
    w.laptop.fake.script = async (turn) => {
      if (turn.text !== 'Ask twice') return;
      await turn.options.tools.askSession({ session: w.away(), message: 'Crop the screenshots.' });
      await turn.options.tools.askSession({ session: w.away(), message: 'Add the dark ones too.' });
    };
    w.mini.fake.hold = true;
    w.mini.fake.midTurn = 'absent';
    const before = w.mini.fake.turns.length;
    await w.mini.runtime.reply(w.away(), 'Stay busy');
    await until(() => w.mini.fake.turns.length === before + 1, 'the session there to be busy');
    await w.laptop.runtime.reply(w.lead.id, 'Ask twice');
    const queued = () => w.mini.runtime.recordOf(w.away())?.queue.items ?? [];
    await until(() => queued().length === 2, 'both queued there');
    await w.laptop.runtime.idle(w.lead.id);
    const expects = async () => (await w.laptop.workspace.elsewhere()).expects.filter((e) => e.as === 'asker');
    expect(await expects()).toEqual([expect.objectContaining({ asks: [expect.any(String), expect.any(String)] })]);
    const told = () => w.laptop.fake.turns.filter((t) => t.text.includes('"Screenshots"') && !['split', 'Ask twice'].includes(t.text));
    return { w, before, queued, expects, told };
  }

  it('two queued requests done in one turn there are settled by its one report: nothing stays expected', async () => {
    const { w, before, expects, told } = await twoQueued();
    const heard = told().length;
    w.mini.fake.turns.at(-1)!.done();
    await until(() => w.mini.fake.turns.length === before + 2, 'the queue to go as one turn there');
    expect(w.mini.fake.turns.at(-1)!.text).toContain('Crop the screenshots.');
    expect(w.mini.fake.turns.at(-1)!.text).toContain('Add the dark ones too.');
    w.mini.fake.hold = false;
    w.mini.fake.turns.at(-1)!.done();
    await until(async () => (await expects()).length === 0, 'nothing to stay expected');
    await until(() => told().length === heard + 1, 'the lead to hear once');
    expect((await w.mini.workspace.elsewhere()).listeners).toEqual([]);
    await w.mini.runtime.elsewhereReports.flush();
    expect(told()).toHaveLength(heard + 1);
  });

  it('one of them removed by the user there is reported at once, and the other still reports', async () => {
    const { w, before, queued, expects, told } = await twoQueued();
    const heard = told().length;
    await w.mini.runtime.removeQueued(w.away(), queued()[0]!.id);
    await until(() => w.laptop.fake.turns.some((t) => t.text.includes('The user removed the work you asked "Screenshots"')), 'the lead to hear of the removal');
    expect(await expects()).toEqual([expect.objectContaining({ asks: [expect.any(String)] })]);
    w.mini.fake.turns.at(-1)!.done();
    await until(() => w.mini.fake.turns.length === before + 2, 'the request left to start there');
    w.mini.fake.hold = false;
    w.mini.fake.turns.at(-1)!.done();
    await until(async () => (await expects()).length === 0, 'nothing to stay expected');
    await until(() => told().length === heard + 2, 'the lead to hear of the request that was done');
    expect((await w.mini.workspace.elsewhere()).listeners).toEqual([]);
  });
});
