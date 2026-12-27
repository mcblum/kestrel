// A review of one of the caller's own sessions' work, asked for by naming it (issue 140; Matt, 2026-11-30: "If it's
// going to directly start it, too, it doesn't need to pop the card up, it can be a direct command"). `delegate` with
// role "review" and `session`: started at once through the user's one start (`startOwnReview`), in that session's
// worktree, with the reviewer picked from who wrote there; the asker hears once how it ended. Its own work stays the
// user's card.
import { setImmediate as tick } from 'node:timers/promises';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ToolResult } from '@kestrel/agent-contract';
import type { Agent } from '@kestrel/agent-contract/core';
import { memoryPersistence } from './persistence/memory.ts';
import { SessionRuntime } from './runtime.ts';
import { namedTaskProblem, nothingToReview, notYourSessionToReview, reviewAlreadyUnderWay, writerAtWork } from './shared/review-of-session.ts';
import { cleanWhoDoesWhat, type ModelPreset } from '@kestrel/agent-contract';
import { REVIEW_ASKED } from '@kestrel/factories';
import { quitCheckNow } from './quit-check-now.ts';
import { REVIEW_KIND } from './suggestions/review-kind.ts';
import { FakeAgents, quiesce, until, type Turn } from './test-agent.ts';
import { makeRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { Workspace } from './workspace.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const preset = (id: string, agent: Agent, model: string): ModelPreset => ({ id, name: id, agent, model, effort: '', fast: false });
const codexX = preset('Codex X', 'codex', 'x');
const claudeOpus = preset('Claude Opus', 'claude', 'opus');
const builder = preset('Builder', 'opencode', 'big');
const presets = [codexX, claudeOpus, builder];

let edits = 0;
/** The author changes a file in its worktree, and says so as every adapter does for a file tool. */
function write(turn: Turn, file: string): void {
  writeFileSync(join(turn.options.directory, file), `made in turn ${turn.n}\n`);
  turn.emit({ type: 'tool', id: `edit-${++edits}`, name: 'Edit', summary: `Edit ${file}`, status: 'finished', paths: [file] });
}
const say = (turn: Turn, text: string) => turn.emit({ type: 'message', id: `m-${++edits}`, text, delta: '', done: true });
const isReviewer = (turn: Turn) => turn.text.startsWith('You are reviewing the work of the session') || turn.text.includes('[Kestrel] The author acted on your findings');

async function world() {
  const workspace = new Workspace(memoryPersistence());
  const claude = new FakeAgents();
  const codex = new FakeAgents();
  const opencode = new FakeAgents();
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-review-of-session-')));
  /** Kestrel started again over what was stored. */
  const remake = () => new SessionRuntime(workspace, { claude: claude.adapter(), codex: codex.adapter(), opencode: opencode.adapter() }, dataDir);
  const runtime = remake();
  const project = await runtime.registerProject(makeRepo(), 'app');
  const setWho = (extra: Record<string, unknown> = {}) => runtime.whoDoesWhat.set(cleanWhoDoesWhat({ presets, roles: { build: builder.id }, reviewers: [codexX.id, claudeOpus.id], instruction: '', ...extra }, () => 'x'));
  await setWho();
  const sessions = async () => (await workspace.state()).sessions;
  const approvals = (id: string) => runtime.overlay(id)?.messages.filter((m) => m.input) ?? [];
  const reviewCards = (id: string) => runtime.overlay(id)?.messages.filter((m) => m.suggestion?.kind === REVIEW_KIND) ?? [];
  return { workspace, claude, codex, opencode, runtime, project, setWho, sessions, approvals, reviewCards, remake };
}

/**
 * A Claude lead in Auto that delegated "Build the page" to a Codex session, which changed a file. `ask` makes the
 * lead's next turn call delegate with the given review task; the answers and everything the lead was told are kept.
 */
async function ledWorld(opts: { subWrites?: boolean; reviewer?: (turn: Turn) => Promise<void> } = {}) {
  const w = await world();
  const told: string[] = [];
  const answers: ToolResult[] = [];
  let next: Record<string, unknown> | null = null;
  w.claude.script = async (turn) => {
    if (isReviewer(turn)) {
      if (opts.reviewer) await opts.reviewer(turn);
      else {
        await turn.options.tools.postReview({ verdict: 'approve', summary: 'Nothing to change.' });
        say(turn, 'Looks right.\n\nVERDICT: NOTHING TO FIX');
      }
      return;
    }
    if (turn.text === 'Lead it') return void (await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Build the page', agent: 'codex', title: 'Build the page' }] }));
    if (turn.text === 'Review it' && next) return void answers.push(await turn.options.tools.delegate({ tasks: [next as never] }));
    told.push(turn.text);
  };
  const author: string[] = [];
  w.codex.script = (turn) => {
    author.push(turn.text);
    if (turn.n === 1 && opts.subWrites !== false) write(turn, 'page.ts');
    say(turn, turn.n === 1 ? 'Built the page.' : `Worked on the findings (turn ${turn.n}).`);
  };
  const lead = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Lead it', model: 'opus', permission: 'auto' });
  await until(async () => (await w.sessions()).some((s) => s.agent === 'codex'), 'the sub-session');
  const sub = (await w.sessions()).find((s) => s.agent === 'codex')!;
  await w.runtime.idle(sub.id);
  // The sub-session runs on Codex X's model: that reviewer is exactly who wrote the work.
  w.runtime.moveSettings(sub.id, { model: codexX.model });
  await until(() => told.length === 1, 'the lead to hear the work finished');
  await w.runtime.idle(lead.id);
  const ask = async (task: Record<string, unknown>) => {
    next = task;
    const before = answers.length;
    await w.runtime.reply(lead.id, 'Review it');
    await until(() => answers.length === before + 1, 'the delegate answer');
    return answers.at(-1)!;
  };
  return { ...w, lead, sub, told, author, ask };
}

const reviewOver = (told: readonly string[]) => told.filter((t) => t.includes('the review of its work by'));

describe('what the user says about findings in a sub-session', () => {
  const CARD = 'round-feedback';
  const findings = [{ id: 'f1', brief: 'Divides by zero.', priority: 'high' as const, blocking: true, refs: [], question: 'Can it be empty?' }, { id: 'f2', brief: 'Logs too much.', priority: 'low' as const, blocking: false, refs: [] }];
  const withCard = async () => {
    const w = await ledWorld();
    w.runtime.showCard(w.sub.id, { type: 'card', id: CARD, roundFindings: { round: 1, rounds: 2, reviewer: 'Codex', verdict: 'findings', findings } as never });
    return w;
  };
  const recorded = async (w: Awaited<ReturnType<typeof ledWorld>>) => ((await w.workspace.storedDetail(w.lead.id))?.recordedReports ?? []).join('\n');

  it('is kept for the session that started it, in the user’s words, without giving it a turn; its next turn has it', async () => {
    const w = await withCard();
    const turns = w.told.length;
    await w.runtime.findingActions.fix(w.sub.id, CARD, ['f2'], { f1: 'Yes, on a first visit.' }, { f2: 'Keep the error line.' });
    await until(async () => (await recorded(w)).includes('Keep the error line.'), 'the lead is told');
    expect(await recorded(w)).toContain(`The user gave feedback on review findings in “Build the page” (${w.sub.id})`);
    expect(await recorded(w)).toContain('Yes, on a first visit.');
    expect(w.told.slice(turns).filter((t) => t.includes('Keep the error line.'))).toEqual([]);
    await w.runtime.idle(w.lead.id);
    await w.runtime.reply(w.lead.id, 'What did I say?');
    await until(() => w.told.some((t) => t.includes('What did I say?') && t.includes('Keep the error line.')), 'the lead’s next turn has it');
  });

  it('is kept for an archived parent, which has it on its next turn once restored', async () => {
    const w = await withCard();
    await w.runtime.idle(w.lead.id);
    await w.workspace.setArchived('session', w.lead.id, true);
    // News that would wake it: an archived session is given no turn, and nothing is said to be told that is not kept.
    expect(await w.runtime.delegation.tellFeedback(w.lead.id, w.sub.id, 'Yes, on a first visit.', true, w.sub.id)).toBeNull();
    expect(await recorded(w)).toContain('Yes, on a first visit.');
    expect(await w.runtime.delegation.tellFeedback('gone', w.sub.id, 'x', true, w.sub.id)).toBe('it has no conversation any more.');
    await w.workspace.setArchived('session', w.lead.id, false);
    await w.runtime.reply(w.lead.id, 'What did I say?');
    await until(() => w.told.some((t) => t.includes('What did I say?') && t.includes('Yes, on a first visit.')), 'the restored lead has it');
  });

  it('on the card of a session restored without its parent still reaches that archived parent', async () => {
    const w = await withCard();
    await w.runtime.idle(w.lead.id);
    await w.workspace.setArchived('session', w.lead.id, true, { only: [] });
    expect((await w.workspace.state()).links.some((l) => l.childId === w.sub.id)).toBe(false);
    await w.runtime.findingActions.act(w.sub.id, CARD, 'f1', 'answer', 'Yes, on a first visit.');
    expect(await recorded(w)).toContain('Yes, on a first visit.');
  });

  it('keeps the same words given twice as two, and keeps nothing of a delivery that could not be stored', async () => {
    const w = await withCard();
    await w.runtime.idle(w.lead.id);
    const keep = () => w.runtime.keepFeedback(w.lead.id, w.sub.id, 'Yes.', false);
    const count = async () => ((await w.workspace.storedDetail(w.lead.id))?.recordedReports ?? []).filter((t) => t === 'Yes.').length;
    const failing = vi.spyOn(w.workspace, 'setDetail').mockRejectedValueOnce(new Error('disk full'));
    await expect(keep()).rejects.toThrow('disk full');
    failing.mockRestore();
    await keep();
    expect(await count()).toBe(1);
    await keep();
    expect(await count()).toBe(2);
  });

  it('about a session nobody started tells nobody', async () => {
    const w = await withCard();
    w.runtime.showCard(w.lead.id, { type: 'card', id: 'own', roundFindings: { round: 1, rounds: 2, reviewer: 'Codex', verdict: 'findings', findings } as never });
    await w.runtime.findingActions.act(w.lead.id, 'own', 'f1', 'answer', 'Never empty.');
    await w.runtime.idle(w.lead.id);
    expect(await recorded(w)).toBe('');
  });
});

describe('an orchestrator starts a review of its own session’s work by naming it', () => {
  it('starts at once with no card, in that session’s worktree, by the reviewer its authors leave, and is told once how it ended', async () => {
    const { runtime, lead, sub, told, ask, approvals, reviewCards, sessions } = await ledWorld();
    const answer = await ask({ role: 'review', session: sub.id });
    expect(answer.isError).toBeUndefined();
    // Codex X wrote it; the first reviewer set is Codex X itself, the next Claude: Claude reviews (issue 139's rule).
    expect(answer.text).toBe(`Started a review of the work of "Build the page" (${sub.id}): Claude Opus (Claude) reviews it in that session's worktree, without changing it, in up to 2 rounds passed between it and that session as the author. The user decides on the findings in that session. You will receive one message when the review is over, saying how it ended. Do not review or fix that work yourself meanwhile; end your turn if you have nothing else to do.`);
    // No card anywhere: not the approval of a delegate, not the review question.
    for (const id of [lead.id, sub.id]) {
      expect(approvals(id)).toEqual([]);
      expect(reviewCards(id)).toEqual([]);
    }
    const review = runtime.delegation.reviewOf(sub.id)!;
    expect(review).toMatchObject({ reviewer: 'Claude Opus (Claude)', rounds: 2, askedBy: lead.id });
    expect(runtime.recordOf(review.reviewerId)?.guest).toEqual({ hostId: sub.id, role: 'review', writes: false });
    expect((await sessions()).find((s) => s.id === review.reviewerId)?.worktreePath ?? null).toBeNull();
    await until(() => reviewOver(told).length === 1, 'the one report of how the review ended');
    await runtime.idle(sub.id);
    await runtime.idle(lead.id);
    // The lead is both the parent and the asker: told once, as the one who asked.
    expect(reviewOver(told)).toEqual([`[Kestrel] You asked for a review of the work of the session "Build the page" (${sub.id}), and the review of its work by Claude Opus (Claude) is over (1 round): nothing must change. Its last message: Built the page.`]);
    expect(runtime.delegation.reviewOf(sub.id)).toMatchObject({ status: 'done', verdict: 'clean' });
    expect(runtime.delegation.reviewOf(sub.id)?.reportOwed).toBeUndefined();
  });

  it('runs its rounds with that session as the author, and tells the asker once, after the user decided, what was left open', async () => {
    const { workspace, runtime, sub, told, author, ask, setWho } = await ledWorld({
      reviewer: async (turn) => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
        else await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Still there.', earlier: [{ id: 'f1', status: 'open', note: 'The empty input path still divides by zero.' }] });
        say(turn, 'Handed over.');
      },
    });
    await setWho({ reviewers: [claudeOpus.id] });
    await ask({ role: 'review', session: sub.id, project: 'app' });
    await until(() => runtime.delegation.reviewOf(sub.id)?.status === 'done', 'the review to end');
    await runtime.idle(sub.id);
    expect(author).toHaveLength(2); // its work, then its answer to round 1
    expect(reviewOver(told)).toEqual([]); // the user has not decided on the findings yet
    const endId = runtime.overlay(sub.id)!.messages.find((m) => m.reviewEnd)!.id!;
    await runtime.reviewEnds.act(sub.id, endId, 'close');
    await until(() => reviewOver(told).length === 1, 'the one report of how the review ended');
    expect(reviewOver(told)[0]).toContain('You asked for a review of the work of the session "Build the page"');
    expect(reviewOver(told)[0]).toContain('is over (2 rounds) with findings: 1 left open: Finding 1 (Divides by zero.).');
    // The author's row says the reviewer's work was decided, up to the turn that ended with these findings (Kestrel Feed).
    const { sessions } = await workspace.state();
    const reviewerId = runtime.delegation.reviewOf(sub.id)!.reviewerId;
    expect(sessions.find((s) => s.id === sub.id)!.openCards!.settled).toEqual([{ about: reviewerId, through: sessions.find((s) => s.id === reviewerId)!.lastActivityAt }]);
  });

  /** A review the lead asked for whose reviewer is at work and does not finish by itself. */
  const reading = async (reviewer: (turn: Turn) => Promise<void> = () => new Promise(() => undefined)) => {
    const w = await ledWorld({ reviewer });
    await w.setWho({ reviewers: [claudeOpus.id] });
    await w.ask({ role: 'review', session: w.sub.id });
    const reviewerId = w.runtime.delegation.reviewOf(w.sub.id)!.reviewerId;
    /** The asker has its one report: at once for a review that ended early, else once the user has put the review-end card away. */
    const heard = async (runtime = w.runtime) => {
      await until(() => runtime.overlay(w.sub.id)?.messages.some((m) => m.reviewEnd) === true, 'the review to end');
      const end = runtime.overlay(w.sub.id)!.messages.find((m) => m.reviewEnd)!;
      if (end.reviewEnd!.state === 'open' && !end.reviewEnd!.early) await runtime.reviewEnds.act(w.sub.id, end.id!, 'close');
      await until(() => reviewOver(w.told).length === 1, 'the one report of how the review ended');
      return reviewOver(w.told)[0]!;
    };
    return { ...w, reviewerId, heard };
  };
  const AGAIN = 'Nothing was concluded, and it can be started again.';

  it('a review Kestrel’s restart cut off is reported as interrupted, with nothing concluded', async () => {
    const w = await reading();
    await until(() => w.runtime.isRunning(w.reviewerId), 'the reviewer to be reading');
    await w.runtime.idle(w.lead.id);
    for (const id of [w.lead.id, w.sub.id, w.reviewerId]) await w.runtime.saveRecordNow(id);
    const next = w.remake();
    await next.recoverAfterRestart();
    await next.delegation.recoverReviews();
    const report = await w.heard(next);
    expect(report).toContain(`was interrupted in round 1: Kestrel restarted before the review finished, so it ended there. ${AGAIN}`);
    expect(report).not.toContain('with findings');
  });

  it('a review under way when Kestrel stops cleanly is interrupted by the restart too, not stopped by its reviewer', async () => {
    const w = await reading();
    await until(() => w.runtime.isRunning(w.reviewerId), 'the reviewer to be reading');
    await w.runtime.idle(w.lead.id);
    await w.runtime.shutdown();
    const next = w.remake();
    await next.recoverAfterRestart();
    await next.delegation.recoverReviews();
    await next.beginHeldTurns();
    expect(await w.heard(next)).toContain(`was interrupted in round 1: Kestrel restarted before the review finished, so it ended there. ${AGAIN}`);
  });

  const twoRounds = async (turn: Turn): Promise<void> => {
    if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
    else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed', note: 'Guarded.' }] });
    say(turn, 'Handed over.');
  };

  it('is work from its start until it is over, also in the moments no turn runs in it: nothing sees the computer as idle', async () => {
    const w = await ledWorld({ reviewer: twoRounds });
    await w.setWho({ reviewers: [claudeOpus.id] });
    await quiesce(w.workspace, w.claude, w.codex, w.opencode);
    // The author's and the reviewer's rows, read alone as the rule read them before, against the whole answer.
    const rowsOnly = { overlay: (id: string) => w.runtime.overlay(id), goingOn: async () => ({ sessions: new Set<string>(), runs: [] }) };
    const idle = async (live: Parameters<typeof quitCheckNow>[1]) => (await quitCheckNow(w.workspace, live)).working.length === 0;
    expect(await idle(w.runtime)).toBe(true);
    await w.runtime.delegation.startReview(w.sub.id);
    const under = () => w.runtime.delegation.reviewOf(w.sub.id)?.status !== 'done';
    let gaps = 0;
    let missed = 0;
    while (under()) {
      const rows = await idle(rowsOnly);
      const whole = await idle(w.runtime);
      if (under() && rows) gaps++;
      if (under() && whole) missed++;
      await tick();
    }
    expect(gaps).toBeGreaterThan(0);
    expect(missed).toBe(0);
    // Over, with nobody's turn running: what is left is the user's, and holds nothing back.
    await quiesce(w.workspace, w.claude, w.codex, w.opencode);
    expect(await idle(w.runtime)).toBe(true);
  });

  it('whose next round a restart held goes on with it afterwards, once, and is not reported as cut short', async () => {
    const w = await reading(twoRounds);
    const reviews = () => w.claude.turns.filter(isReviewer).length;
    // The restart's last look is behind it when the author, answering round 1, hands the work back.
    const answering = w.codex.script;
    w.codex.script = async (turn) => {
      w.runtime.holdForRestart(Infinity);
      await answering(turn);
    };
    await until(() => w.author.length === 2, 'the author to answer');
    await quiesce(w.workspace, w.claude, w.codex, w.opencode);
    expect(reviews()).toBe(1);
    expect(w.runtime.delegation.reviewOf(w.sub.id)?.status).toBe('reviewing');
    // Kept with the round it is for, by which a cancel meanwhile is told from it.
    expect(w.runtime.recordOf(w.reviewerId)!.queue.items.map((m) => m.roundOf)).toEqual([{ authorId: w.sub.id, round: 2 }]);
    await w.runtime.shutdown();
    const next = w.remake();
    expect(await next.recoverAfterRestart()).toBe(0);
    await next.delegation.recoverReviews();
    await next.beginHeldTurns();
    await until(() => reviewOver(w.told).length === 1, 'the one report of how the review ended');
    const report = reviewOver(w.told)[0]!;
    expect(reviews()).toBe(2);
    expect(report).not.toContain('interrupted');
    expect(report).toContain('is over (2 rounds)');
  });

  it('a review the user stopped, or whose reviewer was stopped or failed, is reported as what happened', async () => {
    const stopped = await reading();
    await stopped.runtime.stopOwnReview(stopped.sub.id, stopped.reviewerId);
    expect(await stopped.heard()).toContain(`was stopped in round 1: The user stopped the review. ${AGAIN}`);

    const reviewer = await reading();
    await until(() => reviewer.runtime.isRunning(reviewer.reviewerId), 'the reviewer to be reading');
    await reviewer.runtime.stop(reviewer.reviewerId);
    expect(await reviewer.heard()).toMatch(/was stopped in round 1: .* was stopped before it finished, so the review ended there\. Nothing was concluded/);

    const failed = await reading(() => Promise.reject(new Error('The connection dropped.')));
    expect(await failed.heard()).toMatch(/failed in round 1: .* failed before it finished, so the review ended there\. Nothing was concluded/);
  });

  it('an interrupted review is told at once, with its card still up, and whoever asked can start it again, which replaces the card', async () => {
    const w = await reading();
    await until(() => w.runtime.isRunning(w.reviewerId), 'the reviewer to be reading');
    await w.runtime.idle(w.lead.id);
    for (const id of [w.lead.id, w.sub.id, w.reviewerId]) await w.runtime.saveRecordNow(id);
    const next = w.remake();
    await next.recoverAfterRestart();
    await next.delegation.recoverReviews();
    await until(() => reviewOver(w.told).length === 1, 'the asker to be told');
    const ends = () => next.overlay(w.sub.id)!.messages.flatMap((m) => (m.reviewEnd ? [m.reviewEnd.state] : []));
    const row = async () => (await w.workspace.state()).sessions.find((s) => s.id === w.sub.id)!;
    expect(ends()).toEqual(['open']);
    expect(await row()).toMatchObject({ state: 'attention', note: 'Needs you · Review interrupted' });
    // Another restart owes nobody anything.
    await next.delegation.recoverReviews();
    await next.idle(w.lead.id);
    await next.delegation.startReview(w.sub.id, { askedBy: w.lead.id });
    expect(next.delegation.reviewOf(w.sub.id)).toMatchObject({ status: 'reviewing', round: 1 });
    expect(ends()).toEqual(['closed']);
    expect((await row()).state).toBe('done');
    await next.idle(w.lead.id);
    expect(reviewOver(w.told)).toHaveLength(1);
  });

  it('a stopped review whose requester had not been told when Kestrel stopped is told after the restart, once', async () => {
    const w = await reading();
    await until(() => w.runtime.isRunning(w.reviewerId), 'the reviewer to be reading');
    await w.runtime.idle(w.lead.id);
    // Kestrel stops after the closed card is stored and before anyone is told.
    const never = vi.spyOn(w.runtime.delegation, 'reviewOver').mockImplementation(async () => undefined);
    await w.runtime.stopOwnReview(w.sub.id, w.reviewerId);
    await until(() => !w.runtime.isRunning(w.reviewerId), 'the reviewer to stop');
    for (const id of [w.lead.id, w.reviewerId]) await w.runtime.saveRecordNow(id);
    expect((await w.workspace.storedDetail(w.sub.id))!.review).toMatchObject({ status: 'done', reportOwed: true });
    const next = w.remake();
    await next.recoverAfterRestart();
    await next.delegation.recoverReviews();
    await until(() => reviewOver(w.told).length === 1, 'the asker to be told');
    expect(reviewOver(w.told)[0]).toContain('was stopped in round 1');
    await next.delegation.recoverReviews();
    await next.idle(w.lead.id);
    await next.saveRecordNow(w.sub.id);
    never.mockRestore();
    const third = w.remake();
    await third.recoverAfterRestart();
    await third.delegation.recoverReviews();
    await third.idle(w.lead.id);
    expect(reviewOver(w.told)).toHaveLength(1);
    expect(third.overlay(w.sub.id)?.messages.flatMap((m) => (m.reviewEnd ? [m.reviewEnd.state] : [])) ?? ['closed']).toEqual(['closed']);
  });

  it('a finished review still owed its report after a restart is told then, and not again when it was given already', async () => {
    const w = await reading(async (turn) => {
      await turn.options.tools.postReview({ verdict: 'approve', summary: 'Nothing to change.' });
      say(turn, 'Looks right.\n\nVERDICT: NOTHING TO FIX');
    });
    await until(() => reviewOver(w.told).length === 1, 'the one report');
    await w.runtime.idle(w.lead.id);
    await w.runtime.saveRecordNow(w.lead.id);
    // The author as it was stored before it was known to be told.
    const owe = async (runtime: typeof w.runtime) => {
      const rec = runtime.recordOf(w.sub.id)!;
      rec.review = { ...rec.review!, reportOwed: true };
      await runtime.saveRecordNow(w.sub.id);
    };
    await owe(w.runtime);
    const next = w.remake();
    await next.recoverAfterRestart();
    await next.delegation.recoverReviews();
    await next.idle(w.lead.id);
    expect(reviewOver(w.told)).toHaveLength(1);
    expect(next.delegation.reviewOf(w.sub.id)!.reportOwed).toBeUndefined();
    // And one that never was given.
    next.recordOf(w.lead.id)!.receipts = [];
    await next.saveRecordNow(w.lead.id);
    await owe(next);
    const third = w.remake();
    await third.recoverAfterRestart();
    await third.delegation.recoverReviews();
    await until(() => reviewOver(w.told).length === 2, 'the asker to be told');
    expect(reviewOver(w.told)[1]).toContain('nothing must change');
  });

  it('a restart right after the requester was given a stopped review’s report, before that is stored with the author, tells it once', async () => {
    const w = await reading();
    await until(() => w.runtime.isRunning(w.reviewerId), 'the reviewer to be reading');
    await w.runtime.idle(w.lead.id);
    // Kestrel stops with the report written to the requester's inbox: nothing of the author's is stored after that.
    const real = w.workspace.setDetail.bind(w.workspace);
    let given = false;
    const cut = vi.spyOn(w.workspace, 'setDetail').mockImplementation(async (id, ...rest) => {
      if (!given || id !== w.sub.id) await real(id, ...rest);
      if (id === w.lead.id && JSON.stringify((await w.workspace.storedDetail(id))!.inbox).includes('was stopped in round 1')) given = true;
    });
    const wake = vi.spyOn(w.runtime.delegation, 'wakeIfIdle').mockImplementation(async () => undefined);
    await w.runtime.stopOwnReview(w.sub.id, w.reviewerId);
    await until(() => given && !w.runtime.isRunning(w.reviewerId), 'the report to be in the inbox');
    await w.runtime.saveRecordNow(w.reviewerId);
    expect(reviewOver(w.told)).toHaveLength(0);
    expect((await w.workspace.storedDetail(w.sub.id))!.review).toMatchObject({ status: 'done', reportOwed: true });
    // A stopped Kestrel writes nothing more: a save it still had waiting would put the report back in the inbox once it was read.
    const dies = (runtime: SessionRuntime) => { for (const [, rec] of runtime.liveRecords()) clearTimeout(rec.persistTimer ?? undefined); };
    dies(w.runtime);
    const next = w.remake();
    await next.recoverAfterRestart();
    await next.delegation.recoverReviews();
    await next.delegation.releaseWakes();
    await until(() => reviewOver(w.told).length > 0, 'the asker to be told');
    await next.idle(w.lead.id);
    expect(w.told.join('\n').split('was stopped in round 1')).toHaveLength(2);
    // And once more, with the report read by its agent already and still owed by the author's stored record.
    await next.saveRecordNow(w.lead.id);
    expect((await w.workspace.storedDetail(w.sub.id))!.review).toMatchObject({ reportOwed: true });
    dies(next);
    const third = w.remake();
    await third.recoverAfterRestart();
    await third.delegation.recoverReviews();
    await third.delegation.releaseWakes();
    await third.idle(w.lead.id);
    expect(w.told.join('\n').split('was stopped in round 1')).toHaveLength(2);
    wake.mockRestore();
    cut.mockRestore();
  });

  it('a review that ended early over findings of an earlier round is told at once too, and those stay the user’s before another starts', async () => {
    const w = await reading(async (turn) => {
      if (turn.n > 1) return new Promise(() => undefined);
      await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
      say(turn, 'Handed over.');
    });
    await until(() => w.runtime.delegation.reviewOf(w.sub.id)?.round === 2 && w.runtime.isRunning(w.reviewerId), 'round 2');
    await w.runtime.stop(w.reviewerId);
    await until(() => reviewOver(w.told).length === 1, 'the asker to be told');
    expect(reviewOver(w.told)[0]).toContain('The user is asked about those findings; a new review can start once they have decided.');
    expect((await w.workspace.state()).sessions.find((s) => s.id === w.sub.id)!.note).toBe('Needs you · Review findings');
    await expect(w.runtime.delegation.startReview(w.sub.id, { askedBy: w.lead.id })).rejects.toThrow(/left a finding the user has not decided on/);
    // The user decides later: nobody is told a second time.
    const end = w.runtime.overlay(w.sub.id)!.messages.find((m) => m.reviewEnd)!;
    await w.runtime.reviewEnds.act(w.sub.id, end.id!, 'close');
    await w.runtime.idle(w.lead.id);
    expect(reviewOver(w.told)).toHaveLength(1);
  });

  it('a reviewer that ended without post_review and wrote nothing is reported as having handed nothing over', async () => {
    const silent = await reading(async () => undefined);
    const nothing = await silent.heard();
    expect(nothing).toContain(`handed over no review and wrote nothing, though it was asked again. ${AGAIN}`);
    expect(nothing).not.toContain('with findings');
  });

  it('a later round that wrote nothing is not given the round before’s words as a finding', async () => {
    const w = await reading(async (turn) => {
      if (turn.n > 1) return;
      await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
      say(turn, 'Handed over.');
    });
    const report = await w.heard();
    expect(report).toContain('failed in round 2:');
    expect(report).toContain('handed over no review and wrote nothing, though it was asked again.');
    expect(report).toContain('1 left open: Finding 1 (Divides by zero.).');
    expect(report).not.toContain('Handed over.');
  });

  it('a round whose words came only in the second answer still has them as its finding', async () => {
    const w = await reading(async () => undefined);
    // The first turn says nothing; the words come when the reviewer is asked to hand its findings over.
    const others = w.claude.script;
    w.claude.script = async (turn) => {
      if (turn.text.startsWith('[Kestrel] Your findings came only as text')) return say(turn, 'It divides by zero.');
      await others(turn);
    };
    const report = await w.heard();
    expect(report).toContain('is over (2 rounds) with findings: 1 left open: Finding 1 (');
    expect(report).toContain('says something must change, but gave its findings only as');
  });

  it('a review interrupted in a later round still lists what the round before found', async () => {
    const w = await reading(async (turn) => {
      if (turn.n > 1) return new Promise(() => undefined);
      await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
      say(turn, 'Handed over.');
    });
    await until(() => w.runtime.delegation.reviewOf(w.sub.id)?.round === 2 && w.runtime.isRunning(w.reviewerId), 'round 2');
    await w.runtime.stop(w.reviewerId);
    const report = await w.heard();
    expect(report).toContain('was stopped in round 2:');
    expect(report).toContain('From the last round it finished: 1 left open: Finding 1 (Divides by zero.).');
  });

  it('tells a workstream lead that asked, and the session’s own parent, once each', async () => {
    const w = await world();
    const lib = await w.runtime.registerProject(makeRepo(), 'lib');
    // Lead, its child, the leaf, and the leaf's reviewer: three levels below the lead.
    await w.workspace.limits.set({ maxChildrenPerDelegate: 5, maxDepth: 3, maxLiveSessionsPerTree: 10 });
    await w.setWho({ reviewers: [claudeOpus.id] });
    const leadTold: string[] = [];
    const middleTold: string[] = [];
    let answer: ToolResult | null = null;
    let leaf = '';
    w.claude.script = async (turn) => {
      if (isReviewer(turn)) {
        await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fine.' });
        return say(turn, 'VERDICT: NOTHING TO FIX');
      }
      if (turn.text === 'Lead it') return void (await turn.options.tools.delegate({ tasks: [{ project: 'lib', brief: 'Plan the library', agent: 'codex', title: 'Plan the library' }], name: 'Library', objective: 'A library.' }));
      if (turn.text === 'Review it') return void (answer = await turn.options.tools.delegate({ tasks: [{ role: 'review', session: leaf }] }));
      leadTold.push(turn.text);
    };
    w.codex.script = async (turn) => {
      if (turn.n === 1) return void (await turn.options.tools.delegate({ tasks: [{ project: 'lib', brief: 'Write the library', agent: 'opencode', title: 'Write the library' }] }));
      middleTold.push(turn.text);
    };
    w.opencode.script = (turn) => {
      if (turn.n === 1) write(turn, 'lib.ts');
      say(turn, 'Wrote it.');
    };
    const lead = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Lead it', model: 'opus', permission: 'auto' });
    await until(async () => (await w.sessions()).some((s) => s.agent === 'opencode'), 'the leaf session');
    leaf = (await w.sessions()).find((s) => s.agent === 'opencode')!.id;
    await w.runtime.idle(leaf);
    await until(() => middleTold.length === 1, 'the middle to hear');
    await until(() => leadTold.length === 1, 'the lead to hear');
    const state = await w.workspace.state();
    expect(state.workstreams.find((ws) => ws.sessionIds.includes(leaf))).toBeTruthy();
    expect(state.links.find((l) => l.childId === leaf)?.parentId).not.toBe(lead.id);
    expect((await w.sessions()).find((s) => s.id === leaf)?.startedIn).toBe(lib.id);
    for (const s of await w.sessions()) await w.runtime.idle(s.id);
    await w.runtime.reply(lead.id, 'Review it');
    await until(() => answer !== null, 'the delegate answer');
    expect(answer!.text).toContain('Started a review of the work of "Write the library"');
    await until(() => reviewOver(leadTold).length === 1 && reviewOver(middleTold).length === 1, 'both reports');
    for (const s of await w.sessions()) await w.runtime.idle(s.id);
    expect(reviewOver(leadTold)).toHaveLength(1);
    expect(reviewOver(leadTold)[0]).toContain('[Kestrel] You asked for a review of the work of the session "Write the library"');
    expect(reviewOver(middleTold)).toHaveLength(1);
    expect(reviewOver(middleTold)[0]).toContain('[Kestrel] Your delegated session "Write the library"');
  });

  it('asks nothing of the user even when the orchestrator runs in Manual: naming the session is the command', async () => {
    const { runtime, lead, sub, ask, approvals } = await ledWorld();
    runtime.moveSettings(lead.id, { permission: 'ask' });
    expect((await ask({ role: 'review', session: sub.id })).text).toContain('Started a review of the work of "Build the page"');
    expect(approvals(lead.id)).toEqual([]);
  });

  it('naming itself still asks the user, on the review card, as a review task for its own work always has', async () => {
    const { lead, ask, reviewCards } = await ledWorld();
    const answer = await ask({ role: 'review', session: lead.id });
    expect(answer.text).toBe(REVIEW_ASKED);
    expect(reviewCards(lead.id)).toHaveLength(1);
  });
});

describe('a review named by another session is refused, with the reason', () => {
  it('when the call is not one review task with role "review" and no computer', () => {
    expect(namedTaskProblem([{ session: 's' }], { session: 's' })).toBe('session names the session whose work is reviewed, and is given only with role "review". Leave it out to start new work.');
    expect(namedTaskProblem([{ session: 's', role: 'review' }, {}], { session: 's', role: 'review' })).toBe('A review of a session\'s work is asked for on its own: call delegate again with only that task, after the others.');
    expect(namedTaskProblem([{ session: 's', role: 'review', machine: 'Mac mini' }], { session: 's', role: 'review', machine: 'Mac mini' })).toBe('A review of a session\'s work runs where that session\'s worktree is: leave machine out.');
    expect(namedTaskProblem([{ session: 's', role: 'review' }], { session: 's', role: 'review' })).toBeNull();
  });

  it('when the session is not one of the caller’s own: no card, nothing started', async () => {
    const { runtime, project, claude, approvals } = await world();
    const other = await runtime.start({ agent: 'codex', projectId: project.id, prompt: 'Something else', permission: 'auto' });
    await runtime.idle(other.id);
    let answer: ToolResult | null = null;
    claude.script = async (turn) => void (answer = await turn.options.tools.delegate({ tasks: [{ role: 'review', session: other.id }] }));
    const caller = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Review that', permission: 'auto' });
    await until(() => answer !== null, 'the answer');
    expect(answer).toEqual({ isError: true, text: notYourSessionToReview('Something else') });
    expect(approvals(caller.id)).toEqual([]);
    expect(runtime.delegation.reviewOf(other.id)).toBeNull();
  });

  it('when it names a session that does not exist, or a project that is not that session’s', async () => {
    const { runtime, sub, ask } = await ledWorld();
    expect((await ask({ role: 'review', session: 'nobody' })).text).toMatch(/^No session nobody is known on this computer or in the account's view\. Check the id \(session_status/);
    await runtime.registerProject(makeRepo(), 'other');
    expect((await ask({ role: 'review', session: sub.id, project: 'other' })).text).toBe('"Build the page" works in app, not in the project you named. Leave project out: the review runs in that session\'s worktree.');
  });

  it('when that session has changed nothing against its base', async () => {
    const { sub, ask, runtime } = await ledWorld({ subWrites: false });
    expect((await ask({ role: 'review', session: sub.id })).text).toBe(nothingToReview('Build the page', sub.id));
    expect(runtime.delegation.reviewOf(sub.id)).toBeNull();
  });

  it('when a review of it is already under way', async () => {
    const { sub, ask, runtime, claude } = await ledWorld();
    claude.hold = true;
    await runtime.delegation.startReview(sub.id);
    expect((await ask({ role: 'review', session: sub.id })).text).toBe(reviewAlreadyUnderWay('Build the page', sub.id));
  });

  it('when it is still working', async () => {
    const { sub, ask, runtime, codex } = await ledWorld();
    codex.hold = true;
    await runtime.reply(sub.id, 'carry on');
    expect((await ask({ role: 'review', session: sub.id })).text).toBe('"Build the page" is still working. Ask for the review when it has finished.');
  });

  it('when a writing guest is at work in its worktree', async () => {
    const { sub, ask, runtime, opencode, sessions } = await ledWorld();
    opencode.hold = true;
    const guest = await runtime.delegation.startRole(sub.id, 'build', 'Write the tests');
    await until(async () => (await sessions()).find((s) => s.id === guest.id)?.state === 'running', 'the build part to run');
    expect((await ask({ role: 'review', session: sub.id })).text).toBe(writerAtWork('Build the page', { title: guest.title, id: guest.id, role: 'build' }));
  });

  it('when nobody is set to review, or the Review role is off', async () => {
    const { sub, ask, setWho } = await ledWorld();
    const none = 'No agent is set to review. Choose one in Settings → Models & roles → Who does what.';
    await setWho({ reviewers: [] });
    expect((await ask({ role: 'review', session: sub.id })).text).toBe(none);
    await setWho({ modes: { review: 'off' } });
    expect((await ask({ role: 'review', session: sub.id })).text).toBe(none);
  });

  it('when every reviewer set is exactly who wrote it (issue 139’s words)', async () => {
    const { sub, ask, setWho, runtime } = await ledWorld();
    await setWho({ reviewers: [codexX.id] });
    const { reviewer, reason } = await runtime.delegation.reviewerFor(sub.id);
    expect(reviewer).toBeNull();
    expect(reason).toMatch(/^This work was written by Codex, .*the only reviewer set, "Codex X", is the same agent and model/);
    expect((await ask({ role: 'review', session: sub.id })).text).toBe(reason);
  });

  it('when a session on another computer is not one of the caller\'s: checked here, and nothing is asked of that computer (issue 141)', async () => {
    const { runtime, ask } = await ledWorld();
    const away = (runtime.delegation as unknown as { away: { whereRuns: (id: string) => Promise<unknown>; review: () => Promise<never> } }).away;
    away.whereRuns = async (id: string) => (id === 'there-1' ? { id, title: 'Fix it there', machine: { id: 'm2', name: 'Mac mini' } } : null);
    away.review = async () => {
      throw new Error('asked that computer');
    };
    expect((await ask({ role: 'review', session: 'there-1' })).text).toBe(notYourSessionToReview('Fix it there'));
  });
});
