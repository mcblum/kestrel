// A review of one of the caller's own sessions' work on another computer of the account, asked for by naming it
// (issue 141; Matt, 2026-11-30: "I do think we need to treat a session as a session, even if it's across
// workstations."). `delegate` with role "review" and `session` is checked on the asking computer by `archiveScope`,
// started there by `session.reviewBy` through that computer's own start (its reviewers, its Who does what, its rounds,
// its checks), and the asker hears once how it ended, through the held reports (`session.report` as `review`). Between
// two real desks; each desk's agents are one fake, so the reviewer's turns are told apart by their first words.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { account, closeDesks, type Desk } from '../connect/link/two-desks.ts';
import type { ToolResult } from '@kestrel/agent-contract';
import type { Agent } from '@kestrel/agent-contract/core';
import { notReached, olderThere, withoutParent } from '@kestrel/agent-contract/delegation';
import { notThatSessionsProject, notTheirSessionToReview, notYourSessionToReview, reviewAlreadyUnderWay, writerAtWork } from '../shared/review-of-session.ts';
import { cleanWhoDoesWhat, type ModelPreset } from '@kestrel/agent-contract';
import { REVIEW_KIND } from '../suggestions/review-kind.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { until, type Turn } from '../test-agent.ts';
import { Refused } from '@kestrel/agent-contract/core';
import { interruptAfterRestart } from '../runtime/start-options.ts';
import { shownReviewEnd } from '@kestrel/agent-contract/reviews';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });
afterEach(closeDesks);

const REMOTE = 'https://example.test/acme/shop.git';
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A bare `origin` with one commit on `main`, cloned once per desk; the account reads both clones as one repository. */
function repos() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-review-across-')));
  const origin = join(root, 'origin.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  const clone = (name: string) => {
    const dir = join(root, name);
    git(root, 'clone', '-q', origin, dir);
    git(dir, 'config', 'user.email', 't@example.com');
    git(dir, 'config', 'user.name', 'T');
    git(dir, 'config', 'commit.gpgsign', 'false');
    git(dir, 'remote', 'set-url', 'origin', REMOTE);
    git(dir, 'config', `url.${origin}.insteadOf`, REMOTE);
    return dir;
  };
  const laptop = clone('laptop');
  writeFileSync(join(laptop, 'a.txt'), 'one\n');
  git(laptop, 'add', '.');
  git(laptop, 'commit', '-q', '-m', 'first');
  git(laptop, 'push', '-q', 'origin', 'main');
  git(laptop, 'remote', 'set-head', 'origin', 'main');
  return { laptop, mini: clone('mini') };
}

const preset = (id: string, agent: Agent, model: string): ModelPreset => ({ id, name: id, agent, model, effort: '', fast: false });
const codexX = preset('Codex X', 'codex', 'x');
const builder = preset('Builder', 'opencode', 'big');

const isReviewer = (turn: Turn) => turn.text.startsWith('You are reviewing the work of the session') || turn.text.includes('[Kestrel] The author acted on your findings');
const say = (turn: Turn, text: string) => turn.emit({ type: 'message', id: `m-${turn.n}-${text.length}`, text, delta: '', done: true });
const childThere = async (mini: Desk, id: string) => (await mini.workspace.state()).sessions.find((s) => s.id === id);
const reviewOver = (desk: Desk) => desk.fake.turns.filter((t) => t.text.startsWith('[Kestrel] You asked for a review of the work of the session'));
const cards = (desk: Desk, id: string) => desk.runtime.overlay(id)?.messages.filter((m) => m.input || m.suggestion?.kind === REVIEW_KIND) ?? [];

/**
 * Two desks of one account with Shop on both. Only the Mac mini sets a reviewer (Codex X): the laptop has none, so a
 * review that starts at all was picked there. A lead on the laptop delegates "Screenshots" to the Mac mini, whose
 * turns run `there` (the first changes a file unless told not to); a reviewer's turn there approves unless `reviewer`
 * says otherwise. `ask` makes the lead's next turn call delegate with a review task naming `session`.
 */
async function world(opts: { writes?: boolean; there?: (turn: Turn) => Promise<void> | void; reviewer?: (turn: Turn) => Promise<void> | void } = {}) {
  const a = await account({}, { projects: true });
  const r = repos();
  const shopHere = await a.laptop.runtime.registerProject(r.laptop, 'Shop');
  await a.mini.runtime.registerProject(r.mini, 'Shop');
  await a.mini.desk.held!.run();
  await a.laptop.desk.projects!.run();
  await until(async () => (await a.laptop.workspace.view()).projects.find((p) => p.id === shopHere.id)?.alsoOn?.some((m) => m.id === a.mini.id()) === true, 'the laptop reads the Mac mini\'s Shop as its own');
  await a.laptop.runtime.whoDoesWhat.set(cleanWhoDoesWhat({ presets: [codexX], reviewers: [], instruction: '' }, () => 'x'));
  await a.mini.runtime.whoDoesWhat.set(cleanWhoDoesWhat({ presets: [codexX, builder], roles: { build: builder.id }, reviewers: [codexX.id], instruction: '' }, () => 'x'));

  let away = '';
  const answers: ToolResult[] = [];
  let next: Record<string, unknown> | null = null;
  a.mini.fake.script = async (turn) => {
    if (isReviewer(turn)) {
      if (opts.reviewer) return opts.reviewer(turn);
      await turn.options.tools.postReview({ verdict: 'approve', summary: 'Nothing to change.' });
      return say(turn, 'Looks right.\n\nVERDICT: NOTHING TO FIX');
    }
    if (turn.n === 1 && opts.writes !== false) writeFileSync(join(turn.options.directory, 'shots.txt'), 'four screenshots\n');
    if (opts.there) await opts.there(turn);
    say(turn, 'Took the screenshots.');
  };
  a.laptop.fake.script = async (turn) => {
    if (turn.text === 'split') {
      const text = (await turn.options.tools.delegate({ tasks: [{ project: 'Shop', brief: 'Take the screenshots.', title: 'Screenshots', machine: 'Mac mini' }] })).text;
      away = (JSON.parse(text.slice(text.indexOf('['))) as { id: string }[])[0]!.id;
    }
    if (turn.text === 'Review it' && next) answers.push(await turn.options.tools.delegate({ tasks: [next as never] }));
  };
  a.mini.fake.hold = true;
  const lead = await a.laptop.runtime.start({ agent: 'claude', projectId: shopHere.id, prompt: 'split', permission: 'auto' });
  await a.laptop.settle();
  await until(async () => (await childThere(a.mini, away))?.state === 'running', 'the screenshots run on the Mac mini');
  await a.mini.desk.held!.run();
  await a.laptop.desk.replica!.run();
  await until(async () => (await a.laptop.workspace.view()).sessions.find((s) => s.id === away) !== undefined, 'the laptop reads its head');

  /** The child there finishes its turn, and the lead heard its delegated part finished. */
  const finish = async () => {
    // The session says running before its agent's turn has begun: wait for the turn itself (held open, so this polls).
    await until(() => a.mini.fake.turns.length > 0, 'its turn begins there');
    a.mini.fake.hold = false;
    a.mini.fake.turns[0]!.done();
    await until(async () => (await childThere(a.mini, away))?.state === 'done', 'its turn ends there');
    await until(() => a.laptop.fake.turns.some((t) => t.text.includes('Your delegated session')), 'the lead hears its delegated part finished');
    await a.laptop.runtime.idle(lead.id);
  };
  const ask = async (task: Record<string, unknown>) => {
    next = task;
    const before = answers.length;
    await a.laptop.runtime.reply(lead.id, 'Review it');
    await until(() => answers.length === before + 1, 'the delegate answer');
    await a.laptop.runtime.idle(lead.id);
    return answers.at(-1)!;
  };
  return { ...a, lead, away: () => away, finish, ask };
}

describe('a review of one of the caller\'s sessions on another computer, asked for by naming it', () => {
  it('starts there at once with no card on either computer, picked by that computer\'s Who does what, and the asker hears once how it ended', async () => {
    const w = await world();
    await w.finish();
    const answer = await w.ask({ role: 'review', session: w.away() });
    expect(answer.isError).toBeUndefined();
    expect(answer.text).toBe(`Started a review of the work of "Screenshots" (${w.away()}) on Mac mini: Codex X (Codex) reviews it in that session's worktree there, without changing it, in up to 2 rounds passed between it and that session as the author. The user decides on the findings in that session. You will receive one message when the review is over, saying how it ended. Do not review or fix that work yourself meanwhile; end your turn if you have nothing else to do.`);
    // The review is the named session's there, asked for by the lead on the laptop.
    const review = w.mini.runtime.delegation.reviewOf(w.away())!;
    expect(review).toMatchObject({ reviewer: 'Codex X (Codex)', askedBy: w.lead.id, askedFrom: { title: w.lead.title, machine: { id: w.laptop.id(), name: 'MacBook Pro' } } });
    expect(w.mini.runtime.recordOf(review.reviewerId)?.guest).toEqual({ hostId: w.away(), role: 'review', writes: false });
    expect(cards(w.laptop, w.lead.id)).toEqual([]);
    expect(cards(w.mini, w.away())).toEqual([]);
    // Over: one report, as the asker, though the lead is also the parent there.
    await until(() => reviewOver(w.laptop).length === 1, 'the one report of how the review ended');
    expect(reviewOver(w.laptop)[0]!.text).toMatch(new RegExp(`^\\[Kestrel\\] You asked for a review of the work of the session "Screenshots" \\(${w.away()}\\), and the review of its work by Codex X \\(Codex\\)`));
    await w.mini.runtime.elsewhereReports.flush();
    expect(reviewOver(w.laptop)).toHaveLength(1);
    expect(w.laptop.fake.turns.filter((t) => t.text.includes(w.away()) && t.text.includes('review'))).toHaveLength(1);
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual([]);
    expect((await w.mini.workspace.elsewhere()).outbox).toEqual([]);
  });

  it('a review cut short there says so and why to the asker here, never only that it had findings', async () => {
    const w = await world({ reviewer: () => { throw new Error('The model went away.'); } });
    await w.finish();
    await w.ask({ role: 'review', session: w.away() });
    const end = () => shownReviewEnd(w.mini.runtime.overlay(w.away())?.messages);
    await until(() => !!end(), 'the review ends early there');
    await w.mini.runtime.reviewEnds.act(w.away(), end()!.id, 'close');
    await until(() => reviewOver(w.laptop).length === 1, 'the asker hears');
    expect(reviewOver(w.laptop)[0]!.text).toContain('failed in round 1: Codex X (Codex) failed before it finished, so the review ended there. Nothing was concluded, and it can be started again.');
    // That computer restarts with the report sent and the session it is about not yet stored as told: it is sent again, and given once.
    const rec = w.mini.runtime.recordOf(w.away())!;
    // To the session that started it, whose link stands for good: a request answered once is refused there anyway.
    const { askedBy: _by, askedFrom: _from, ...review } = rec.review!;
    rec.review = { ...review, reportOwed: true };
    await w.mini.runtime.saveRecordNow(w.away());
    const sent = vi.spyOn(w.mini.runtime.elsewhereReports, 'keep');
    await w.mini.runtime.delegation.recoverReviews();
    await until(() => sent.mock.calls.length === 1, 'the report to be sent again');
    await sent.mock.results[0]!.value;
    await w.mini.runtime.elsewhereReports.settled();
    await w.laptop.settle();
    expect((await w.mini.workspace.elsewhere()).outbox).toEqual([]);
    expect(w.laptop.fake.turns.filter((t) => t.text.includes('failed in round 1'))).toHaveLength(1);
  });

  it('a review’s report not yet stored to be sent stays owed, so a restart in between tells the asker here, once', async () => {
    const w = await world({ reviewer: () => { throw new Error('The model went away.'); } });
    await w.finish();
    let fail = () => undefined as void;
    const cut = new Promise<void>((_, reject) => (fail = () => reject(new Error('disk full'))));
    const storing = vi.spyOn(w.mini.runtime.elsewhereReports, 'keep').mockImplementationOnce(() => cut);
    await w.ask({ role: 'review', session: w.away() });
    await until(() => storing.mock.calls.length === 1, 'the report to be on its way to the outbox');
    // As a stop here would find it, with everything of the author's written.
    await w.mini.runtime.saveRecordNow(w.away());
    expect((await w.mini.workspace.storedDetail(w.away()))!.review).toMatchObject({ status: 'done', reportOwed: true });
    expect((await w.mini.workspace.elsewhere()).outbox).toEqual([]);
    // Nobody looks at it a second time meanwhile.
    await w.mini.runtime.delegation.reviewOver(w.away());
    expect(storing).toHaveBeenCalledTimes(1);
    fail();
    await w.mini.settle();
    expect(w.mini.runtime.delegation.reviewOf(w.away())!.reportOwed).toBe(true);
    await w.mini.runtime.delegation.recoverReviews();
    await until(() => reviewOver(w.laptop).length === 1, 'the asker hears');
    await w.mini.settle();
    expect(w.mini.runtime.delegation.reviewOf(w.away())!.reportOwed).toBeUndefined();
    await w.mini.runtime.delegation.recoverReviews();
    await w.mini.settle();
    await w.laptop.settle();
    expect(reviewOver(w.laptop)).toHaveLength(1);
  });

  it('the report held while the asker\'s computer is away is delivered once it is back, and only once', async () => {
    let release = () => undefined as void;
    const w = await world({
      reviewer: async (turn) => {
        await new Promise<void>((resolve) => (release = resolve));
        await turn.options.tools.postReview({ verdict: 'approve', summary: 'Nothing to change.' });
        say(turn, 'Looks right.\n\nVERDICT: NOTHING TO FIX');
      },
    });
    await w.finish();
    await w.ask({ role: 'review', session: w.away() });
    await until(() => w.mini.fake.turns.some(isReviewer), 'the reviewer works there');
    const port = w.mini.runtime.elsewhere!;
    w.mini.runtime.useElsewhere({ ...port, ask: async () => ({ ok: false, reached: false, reason: 'MacBook Pro did not answer.' }) });
    release();
    await until(async () => (await w.mini.workspace.elsewhere()).outbox.some((x) => x.as === 'review'), 'the report is held there');
    await w.mini.runtime.elsewhereReports.flush();
    expect((await w.mini.workspace.elsewhere()).outbox).toHaveLength(1);
    expect(reviewOver(w.laptop)).toEqual([]);
    w.mini.runtime.useElsewhere(port);
    await w.mini.runtime.elsewhereReports.flush();
    await w.mini.runtime.elsewhereReports.flush();
    await until(() => reviewOver(w.laptop).length === 1, 'the asker hears');
    // Sent again, the same report is not delivered twice.
    const delivered = (await w.laptop.workspace.elsewhere()).delivered.at(-1)!;
    const again = await w.mini.desk.remote.ask(w.laptop.id(), 'session.report', { reportId: delivered, fromId: w.away(), toId: w.lead.id, as: 'review', text: 'again' });
    expect(again).toMatchObject({ ok: true, result: { delivered: false } });
    expect(reviewOver(w.laptop)).toHaveLength(1);
    expect((await w.mini.workspace.elsewhere()).outbox).toEqual([]);
  });
});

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

describe('what a review asked for on another computer refuses', () => {
  it('a session there that is not the caller\'s: checked here, and nothing is asked of that computer', async () => {
    const w = await world();
    await w.finish();
    const own = await w.mini.runtime.start({ agent: 'claude', projectId: (await w.mini.workspace.state()).projects[0]!.id, prompt: 'mine', permission: 'auto' });
    await w.mini.settle();
    await w.mini.desk.held!.run();
    await w.laptop.desk.replica!.run();
    await until(async () => (await w.laptop.workspace.view()).sessions.some((s) => s.id === own.id), 'the laptop reads its head');
    const asked: string[] = [];
    const port = w.laptop.runtime.elsewhere!;
    w.laptop.runtime.useElsewhere({ ...port, ask: async (m, op, args, o) => (asked.push(op), port.ask(m, op, args, o)) });
    const r = await w.ask({ role: 'review', session: own.id });
    expect(r).toMatchObject({ isError: true, text: notYourSessionToReview(own.title) });
    expect(asked).not.toContain('session.reviewBy');
  });

  it('a session there the other computer does not know as the caller\'s: checked again there, refused with its reason', async () => {
    const w = await world();
    await w.finish();
    await w.mini.workspace.updateElsewhere((r) => withoutParent(r, w.away()));
    const r = await w.ask({ role: 'review', session: w.away() });
    expect(r).toMatchObject({ isError: true, text: `Mac mini refused it: ${notTheirSessionToReview('Screenshots', w.lead.title)}` });
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual([]);
    expect(w.mini.runtime.delegation.reviewOf(w.away())).toBeNull();
  });

  it('still working there', async () => {
    const w = await world();
    // It says running while its worktree is still being made, and is refused for having none until then.
    await until(async () => !!(await childThere(w.mini, w.away()))?.worktreePath, 'its worktree is made there');
    const r = await w.ask({ role: 'review', session: w.away() });
    expect(r).toMatchObject({ isError: true, text: 'Mac mini refused it: "Screenshots" is still working. Ask for the review when it has finished.' });
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual([]);
  });

  it('nothing changed there; the project, when given, is that session\'s as the account names it', async () => {
    const w = await world({ writes: false });
    await w.finish();
    expect(await w.ask({ role: 'review', session: w.away(), project: 'Elsewhere' })).toMatchObject({ isError: true, text: notThatSessionsProject('Screenshots', 'Shop') });
    const r = await w.ask({ role: 'review', session: w.away(), project: 'Shop' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(new RegExp(`^Mac mini refused it: "Screenshots" \\(${w.away()}\\) has changed nothing against its base`));
  });

  it('nobody set to review there, whatever is set here', async () => {
    const w = await world();
    await w.finish();
    await w.mini.runtime.whoDoesWhat.set(cleanWhoDoesWhat({ presets: [codexX], reviewers: [], instruction: '' }, () => 'x'));
    const r = await w.ask({ role: 'review', session: w.away() });
    expect(r).toMatchObject({ isError: true, text: 'Mac mini refused it: No agent is set to review. Choose one in Settings → Models & roles → Who does what.' });
  });

  it('already under way there; the first review\'s report is still expected here', async () => {
    let release = () => undefined as void;
    const w = await world({
      reviewer: async (turn) => {
        await new Promise<void>((resolve) => (release = resolve));
        await turn.options.tools.postReview({ verdict: 'approve', summary: 'Nothing to change.' });
        say(turn, 'Looks right.\n\nVERDICT: NOTHING TO FIX');
      },
    });
    await w.finish();
    await w.ask({ role: 'review', session: w.away() });
    await until(() => w.mini.fake.turns.some(isReviewer), 'the reviewer works there');
    const r = await w.ask({ role: 'review', session: w.away() });
    expect(r).toMatchObject({ isError: true, text: `Mac mini refused it: ${reviewAlreadyUnderWay('Screenshots', w.away())}` });
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual([expect.objectContaining({ whoId: w.lead.id, targetId: w.away(), as: 'review' })]);
    release();
    await until(() => reviewOver(w.laptop).length === 1, 'the first review\'s report still arrives');
  });

  it('a part of the work still being written there by a guest', async () => {
    const w = await world();
    await w.finish();
    w.mini.fake.hold = true;
    const guest = await w.mini.runtime.delegation.startRole(w.away(), 'build', 'Polish the shots.');
    await until(async () => (await childThere(w.mini, guest.id))?.state === 'running', 'the build part runs there');
    const r = await w.ask({ role: 'review', session: w.away() });
    expect(r).toMatchObject({ isError: true, text: `Mac mini refused it: ${writerAtWork('Screenshots', { title: guest.title, id: guest.id, role: 'build' })}` });
  });

  it('a computer that cannot be reached: nothing is sent or kept to send', async () => {
    const w = await world();
    await w.finish();
    const port = w.laptop.runtime.elsewhere!;
    w.laptop.runtime.useElsewhere({ ...port, ask: async () => ({ ok: false, reached: false, reason: 'Mac mini did not answer.' }) });
    const r = await w.ask({ role: 'review', session: w.away() });
    expect(r).toMatchObject({ isError: true, text: notReached('delegate', 'Screenshots', 'Mac mini', 'Mac mini did not answer.') });
    const record = await w.laptop.workspace.elsewhere();
    expect(record.expects).toEqual([]);
    expect(record.outbox).toEqual([]);
  });

  it('a computer whose Kestrel does not know the operation: the update it needs, in plain words', async () => {
    const w = await world();
    await w.finish();
    const port = w.laptop.runtime.elsewhere!;
    // What a computer from before answers, word for word as 0.0.34's list says of an operation it does not have.
    w.laptop.runtime.useElsewhere({ ...port, ask: async (m, op, args, o) => (op === 'session.reviewBy' ? { ok: false, reached: true, reason: `A phone cannot ask for "${op}": it is not something Kestrel Connect does.` } : port.ask(m, op, args, o)) });
    const r = await w.ask({ role: 'review', session: w.away() });
    expect(r).toMatchObject({ isError: true, text: olderThere('delegate', 'Screenshots', 'Mac mini') });
    expect(r.text).toBe('"Screenshots" runs on Mac mini, whose Kestrel is older than this computer\'s and cannot take delegate for a session there. Nothing was sent or done there. Tell the user Kestrel on Mac mini must be updated first.');
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual([]);
  });
});
