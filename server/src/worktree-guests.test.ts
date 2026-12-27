// Sessions that share a worktree (shared/worktree-guests.ts, delegation.ts): a role's part done in
// the asking session's worktree with one writer at a time, the hand-back, and a review in rounds.
import { DESIGN_KIND } from '@kestrel/agent-contract/reviews';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from './persistence/memory.ts';
import { SessionRuntime } from './runtime.ts';
import { openCardsOf } from '@kestrel/agent-contract/sessions';
import { shownReviewEnd } from '@kestrel/agent-contract/reviews';
import { newRun, parseWorkflow, STORED } from '@kestrel/agent-contract/workflows';
import { findingsText, guestEditRefusal, guestIntro, handBackText, reviewComment, reviewEndNotice, reviewForRequest, reviewOutcome, reviewReport, reviewPhase, sanitizeGuest, sanitizeReview, verdictOf, writerRefusal } from '@kestrel/factories';
import { designerText } from '@kestrel/factories';
import { NOTHING_TYPED, USER_SAID_HEADING, USER_SAID_ONLY } from '@kestrel/agent-contract/sessions';
import { cleanWhoDoesWhat, noReviewerReason, pickReviewer, reviewersOf, type WhoDoesWhat } from '@kestrel/agent-contract';
import { FakeAgents, type Quiescent, until, whenQuiet, type Turn } from './test-agent.ts';
import * as mergeApi from './pull-requests/merge-api.ts';
import { NO_PUSH_GRACE_MS } from '@kestrel/agent-contract/reviews';
import { headCommit } from './git.ts';
import { makeRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { Workspace } from './workspace.ts';
import type { Agent } from '@kestrel/agent-contract/core';
import { PullRequestStore } from './pull-requests/store.ts';
import type { PullRequest } from '@kestrel/agent-contract/core';
import { ready } from '@kestrel/agent-contract/core';

/** Every server and agent of the test: what `quiet` waits out. */
let quiets: Quiescent[] = [];
beforeEach(() => {
  quiets = [];
});
/** The background work waited out, then `check` must hold (test-agent.ts `whenQuiet`). */
const quiet = (check: () => boolean | Promise<boolean>, what = 'condition') => whenQuiet(check, what, ...quiets);

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const who: WhoDoesWhat = {
  presets: [
    { id: 'astra', name: 'Astra', agent: 'codex', model: 'gpt-6.2-astra', effort: 'high', fast: false },
    { id: 'critic', name: 'Critic', agent: 'codex', model: 'gpt-6.2', effort: '', fast: false },
  ],
  roles: { design: 'astra', build: null, review: 'critic' },
  instruction: '',
};

describe('where a review stands for those who hear of the author\'s turns (Matt, 2026-11-29)', () => {
  const end = (state: 'open' | 'closed') => [{ id: 'review-end-r', reviewEnd: { state } }];
  it('is under way while reviewed, answered or left with the user, over once decided, and none once reported, from before, or stuck', () => {
    const owed = { reviewerId: 'r', reportOwed: true as const };
    expect(reviewPhase({ ...owed, status: 'reviewing' }, [], true)).toBe('under-way');
    expect(reviewPhase({ ...owed, status: 'reviewing' }, [], false)).toBe('none'); // no reviewer at work: nobody is stranded
    expect(reviewPhase({ ...owed, status: 'answering' }, [], false)).toBe('under-way');
    expect(reviewPhase({ ...owed, status: 'done' }, end('open'), false)).toBe('under-way');
    expect(reviewPhase({ ...owed, status: 'done' }, end('closed'), false)).toBe('over');
    expect(reviewPhase({ ...owed, status: 'done' }, [], false)).toBe('over');
    expect(reviewPhase({ reviewerId: 'r', status: 'done' }, [], false)).toBe('none');
    expect(reviewPhase({ reviewerId: 'r', status: 'answering' }, [], false)).toBe('none');
    expect(reviewPhase(null, [], false)).toBe('none');
    expect(sanitizeReview({ reviewerId: 'r', round: 1, reportOwed: true })?.reportOwed).toBe(true);
    expect(sanitizeReview({ reviewerId: 'r', round: 1, reportOwed: 'yes' })?.reportOwed).toBeUndefined();
  });

  it('reads who asked for a review: a session here as issue 140 stored it, or one on another computer (issue 141)', () => {
    expect(sanitizeReview({ reviewerId: 'r', round: 1, reviewedBy: { agent: 'codex', model: 'GPT-6.2' } })?.reviewedBy).toEqual({ agent: 'codex', model: 'GPT-6.2' });
    expect(sanitizeReview({ reviewerId: 'r', round: 1, reviewedBy: { agent: 'other' } })?.reviewedBy).toBeUndefined();
    expect(sanitizeReview({ reviewerId: 'r', round: 1, askedBy: 'lead' })).toMatchObject({ askedBy: 'lead' });
    expect(sanitizeReview({ reviewerId: 'r', round: 1, askedBy: 'lead' })?.askedFrom).toBeUndefined();
    const from = { title: 'Release', machine: { id: 'd-laptop', name: 'MacBook Pro' } };
    expect(sanitizeReview({ reviewerId: 'r', round: 1, askedBy: 'lead', askedFrom: from })).toMatchObject({ askedBy: 'lead', askedFrom: from });
    expect(sanitizeReview({ reviewerId: 'r', round: 1, askedBy: 'lead', askedFrom: { title: 'x', machine: {} } })?.askedFrom).toBeUndefined();
    expect(sanitizeReview({ reviewerId: 'r', round: 1, askedFrom: from })?.askedFrom).toBeUndefined();
  });

  it('says how it ended: clean, or what became of each finding', () => {
    const f = (id: string, brief: string, more = {}) => ({ id, brief, priority: 'high' as const, blocking: true, refs: [], ...more });
    expect(reviewOutcome({ reviewer: 'Critic', round: 1, verdict: 'clean' }, [])).toBe('the review of its work by Critic is over (1 round): nothing must change.');
    expect(reviewOutcome({ reviewer: 'Critic', round: 2, verdict: 'clean' }, [f('f1', 'A note.', { blocking: false })])).toBe('the review of its work by Critic is over (2 rounds): nothing must change; it left 1 finding that does not block.');
    expect(reviewOutcome({ reviewer: 'Critic', round: 2, verdict: 'findings' }, [f('f1', 'Divides by zero.', { fixAsked: true }), f('f2', 'No test.'), f('f3', 'Gone.', { dismissed: true })])).toBe('the review of its work by Critic is over (2 rounds) with findings: the user asked for one to be fixed, and it worked on it: Finding 1 (Divides by zero.). 1 left open: Finding 2 (No test.). 1 dismissed by the user.');
  });

  it('says a review that ended early was cut short, why, that nothing was concluded and that it can be started again', () => {
    const f = (id: string, brief: string, more = {}) => ({ id, brief, priority: 'high' as const, blocking: true, refs: [], ...more });
    const why = 'Kestrel restarted before the review finished, so it ended there.';
    const cut = { reviewer: 'Critic', round: 1, verdict: 'findings' as const, ended: { early: 'interrupted' as const, why } };
    expect(reviewOutcome(cut, [])).toBe(`the review of its work by Critic was interrupted in round 1: ${why} Nothing was concluded, and it can be started again.`);
    expect(reviewOutcome({ ...cut, ended: { early: 'stopped', why: 'The user stopped the review.' } }, [])).toBe('the review of its work by Critic was stopped in round 1: The user stopped the review. Nothing was concluded, and it can be started again.');
    expect(reviewOutcome({ ...cut, ended: { early: 'failed', why: 'It could not look again: gone' } }, [])).toBe('the review of its work by Critic failed in round 1: It could not look again: gone. Nothing was concluded, and it can be started again.');
    // What an earlier round really found is still named.
    expect(reviewOutcome({ ...cut, round: 2 }, [f('f1', 'Divides by zero.', { fixAsked: true }), f('f2', 'No test.')])).toBe(`the review of its work by Critic was interrupted in round 2: ${why} Nothing was concluded, and it can be started again. From the last round it finished: the user asked for one to be fixed, and it worked on it: Finding 1 (Divides by zero.). 1 left open: Finding 2 (No test.).`);
    // Findings that stand for a reason of their own say the reason beside them.
    expect(reviewOutcome({ ...cut, ended: { why: 'The fix commit could not be read.' } }, [f('f1', 'Divides by zero.')])).toBe('the review of its work by Critic is over (1 round) with findings: 1 left open: Finding 1 (Divides by zero.). The fix commit could not be read.');
    // Every other place that says how it ended.
    const over = { ...cut, status: 'done' as const, reviewerId: 'r', rounds: 2 };
    expect(reviewReport(over, [])).toBe(`The review by Critic was interrupted in round 1: ${why} Nothing was concluded.`);
    expect(reviewForRequest(over)).toBe(`The review by Critic was interrupted in round 1: ${why} Nothing was concluded.`);
    expect(reviewComment(over)).not.toContain('open findings');
    expect(reviewEndNotice(over)).not.toContain('still has findings');
    // It survives being stored, and nothing else is read as it.
    expect(sanitizeReview(JSON.parse(JSON.stringify(over)))?.ended).toEqual({ early: 'interrupted', why });
    expect(sanitizeReview({ ...over, ended: { early: 'bored', why: 'x' } })?.ended).toEqual({ why: 'x' });
    expect(sanitizeReview({ ...over, ended: 'x' })?.ended).toBeUndefined();
  });

  it('never says only "with findings": one that left none to name says so, and why it ended', () => {
    const review = { reviewer: 'Critic', round: 1, verdict: 'findings' as const };
    const f = { id: 'f1', brief: 'No test.', priority: 'high' as const, blocking: true, refs: [] };
    expect(reviewOutcome(review, [], 'Critic failed before it finished, so the review ended there.')).toBe('the review of its work by Critic is over (1 round) and left no findings. Critic failed before it finished, so the review ended there.');
    expect(reviewOutcome({ ...review, summary: 'The totals are wrong.' }, [])).toBe('the review of its work by Critic is over (1 round). It asked for changes but listed no separate findings. What it said: The totals are wrong.');
    expect(reviewOutcome(review, [f], 'It could not look again: gone.')).toBe('the review of its work by Critic is over (1 round) with findings: 1 left open: Finding 1 (No test.). It could not look again: gone.');
    expect(reviewOutcome(review, [])).toContain('left no findings. It did not say why');
  });
});

describe('the rule in words', () => {
  it('lets a writing guest write and never a reviewer', () => {
    expect(guestEditRefusal({ hostId: 'h', role: 'design', writes: true }, '/wt/a.css')).toBeNull();
    expect(guestEditRefusal({ hostId: 'h', role: 'review', writes: false }, '/wt/a.css')).toMatch(/a reviewer does not change files/);
    expect(sanitizeGuest({ hostId: 'h', role: 'review', writes: true })).toEqual({ hostId: 'h', role: 'review', writes: false });
    expect(sanitizeGuest({ hostId: 'h', role: 'boss' })).toBeNull();
  });

  it('tells a Design guest how to do Design work once, after where it is, and a Build or Review guest only where it is', () => {
    const design = guestIntro({ role: 'design' }, 'Fix the inputs');
    expect(design).toMatch(/^You are doing the Design part of the task of the session "Fix the inputs", in its worktree/);
    expect(design.split(designerText()).length - 1).toBe(1);
    expect(design.endsWith(`\n\n${designerText()}`)).toBe(true);
    expect(guestIntro({ role: 'build' }, 'Fix the inputs')).toBe('You are doing the Build part of the task of the session "Fix the inputs", in its worktree, while it waits: your changes are made here, in its branch, and it carries on from them. Do exactly your part and nothing more, do not commit unless the brief asks, and end by saying what you made and what is left for the rest of the task.');
    expect(guestIntro({ role: 'review' }, 'Fix the inputs')).toBe('You are reviewing the work of the session "Fix the inputs", in its worktree. You can read everything here and run its tests, and you change no file.');
  });

  it('allows one writer in a worktree at a time', () => {
    expect(writerRefusal(null, 1)).toBeNull();
    expect(writerRefusal(null, 2)).toMatch(/One session writes in a worktree at a time/);
    expect(writerRefusal({ title: 'Inputs', role: 'design' }, 1)).toBe('"Inputs" is doing the Design part in this worktree now, and one session writes here at a time. Start the next part after it hands back.');
    expect(writerRefusal({ title: 'Inputs', role: 'design' }, 0)).toBeNull(); // a reviewer may read meanwhile
  });

  it('routes what is left after a design: to Build when the user gave Build to someone, else to the host', () => {
    const guest = { title: 'Inputs', id: 'g1', role: 'design' as const, runner: 'Astra (Codex · gpt-6.2-astra · High)' };
    expect(handBackText(guest, 'Built TextInput.', null, 'your delegate tool')).toContain('carry on with it yourself now, from what was made');
    expect(handBackText(guest, 'Built TextInput.', '"Deep" (Claude · opus)', 'your delegate tool')).toContain('the user has given Build work to "Deep" (Claude · opus): call your delegate tool with a task for what is left, role "build"');
    expect(handBackText(guest, 'Built TextInput.', null, 'x')).toContain('Its last message: Built TextInput.');
  });

  it('reads the reviewer’s verdict, and says how a review ended', () => {
    expect(verdictOf('1. a bug\n\nVERDICT: FIX FIRST')).toBe('findings');
    expect(verdictOf('All good.\nVERDICT: NOTHING TO FIX')).toBe('clean');
    expect(verdictOf('no verdict line at all')).toBe('findings');
    expect(findingsText({ reviewer: 'Critic', round: 1, rounds: 2 }, '1. a bug')).toContain('Critic looks again (round 2 of 2)');
    expect(findingsText({ reviewer: 'Critic', round: 2, rounds: 2 }, '1. a bug')).toContain('This was the last round');
    expect(reviewEndNotice({ reviewer: 'Critic', round: 1, verdict: 'clean' })).toBe('Critic reviewed this work (1 round) and found nothing that must change before it is merged.');
    expect(reviewEndNotice({ reviewer: 'Critic', round: 2, verdict: 'findings' })).toMatch(/still has findings. Read them in its conversation/);
    expect(reviewForRequest({ reviewerId: 'r', reviewer: 'Critic', round: 2, rounds: 2, status: 'done', verdict: 'findings', summary: '1. a bug' })).toBe('Reviewed by Critic before opening. Open findings from its last round:\n\n1. a bug');
    expect(reviewForRequest({ reviewerId: 'r', reviewer: 'Critic', round: 1, rounds: 2, status: 'reviewing' })).toBe('');
    const advisory = { id: 'f1', brief: 'Improve the message.', detail: '', priority: 'low' as const, blocking: false, refs: [] };
    expect(reviewReport({ reviewer: 'Critic', round: 2, status: 'done', verdict: 'clean' }, [advisory, { ...advisory, id: 'f2', brief: 'Dismissed.', dismissed: true }, { ...advisory, id: 'f3', brief: 'Asked.', fixAsked: true }]))
      .toBe('Reviewed by Critic (2 rounds): nothing must change.\n\nNot blocking, left for later:\n- Finding 1 (low): Improve the message.');
    expect(reviewReport({ reviewer: 'Critic', round: 1, status: 'done', verdict: 'clean' }, [])).toBe('Reviewed by Critic (1 round): nothing must change.');
    expect(reviewReport({ reviewer: 'Critic', round: 1, status: 'reviewing' }, [advisory])).toBe('');
  });
});

async function world(reviewer: Agent = 'codex') {
  const workspace = new Workspace(memoryPersistence());
  const claude = new FakeAgents();
  const codex = new FakeAgents();
  const opencode = new FakeAgents();
  quiets.push(workspace, claude, codex, opencode);
  /** Comments Kestrel posted to a pull request: [request number, host, text]. */
  const posted: [number, string, string][] = [];
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-guests-')));
  const make = () => new SessionRuntime(workspace, { claude: claude.adapter(), codex: codex.adapter(), opencode: opencode.adapter() }, dataDir, { requestComment: async (_cwd, number, body, host) => void posted.push([number, host, body]) });
  const runtime = make();
  /** Kestrel started again over what was stored: a new runtime, with what a start does for sessions and reviews. */
  const restarted = async () => {
    const next = make();
    await next.recoverAfterRestart();
    await next.delegation.recoverReviews();
    return next;
  };
  const project = await runtime.registerProject(makeRepo(), 'app');
  await runtime.whoDoesWhat.set(reviewer === 'codex' ? who : { ...who, presets: [...who.presets, { id: 'other', name: 'Other', agent: reviewer, model: 'm-1', effort: '', fast: false }], roles: { ...who.roles, review: 'other' } });
  const sessions = async () => (await workspace.state()).sessions;
  const notices = (id: string) => runtime.overlay(id)?.messages.filter((m) => m.notice).map((m) => m.text) ?? [];
  const edit = (turn: Turn, file: string) => turn.options.intercept!({ tool: 'Edit', input: { file_path: join(turn.options.directory, file) } });
  const cards = (id: string) => runtime.overlay(id)?.messages.flatMap((m) => (m.suggestion ? [m.suggestion] : [])) ?? [];
  return { workspace, claude, codex, opencode, runtime, project, sessions, notices, edit, posted, cards, restarted };
}

describe('a design part in the asking session’s worktree', () => {
  it('runs the role’s agent there, lets it write while the host may not, and hands back with what is left', async () => {
    const { claude, codex, runtime, project, sessions, edit } = await world();
    const seen: Record<string, unknown> = {};
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    codex.script = async (turn) => {
      seen.guestDirectory = turn.options.directory;
      seen.guestPrompt = turn.text;
      seen.guestEdit = await edit(turn, 'TextInput.css');
      await held; // the design part is still at work
      turn.emit({ type: 'message', id: 'm1', text: 'Built the TextInput component in ui/TextInput.css.', delta: '', done: true });
    };
    claude.script = async (turn) => {
      if (turn.text === 'Fix the inputs') {
        seen.delegated = await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Restyle the text inputs', role: 'design' }] });
        await until(() => codex.turns.length === 1 && seen.guestEdit !== undefined, 'the design session to be at work');
        seen.hostEdit = await edit(turn, 'App.tsx');
        seen.second = await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Wire it in', role: 'build' }] });
        release();
      } else seen.handBack = turn.text;
    };
    const host = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Fix the inputs', permission: 'auto' });
    await until(() => seen.handBack !== undefined, 'the hand-back');
    const all = await sessions();
    const hostRow = all.find((s) => s.id === host.id)!;
    const guest = all.find((s) => s.id !== host.id && s.agent === 'codex')!;

    expect(seen.guestDirectory).toBe(hostRow.worktreePath); // no worktree of its own
    expect(guest.worktreePath).toBeNull();
    expect(codex.starts[0]!.options).toMatchObject({ model: 'gpt-6.2-astra', effort: 'high' });
    expect(seen.guestPrompt).toMatch(/^You are doing the Design part of the task of the session "Fix the inputs", in its worktree, while it waits/);
    expect(seen.guestPrompt).toMatch(/Restyle the text inputs$/);
    // How to do Design work (shared/design-work.ts), once, between where it is and its brief.
    expect((seen.guestPrompt as string).split(designerText()).length - 1).toBe(1);
    expect((seen.delegated as { text: string }).text).toContain('One of them is working in THIS worktree: change no file here until it hands back');
    expect(seen.guestEdit).toEqual({ allow: true });
    expect(seen.hostEdit).toMatchObject({ allow: false, message: expect.stringContaining('is doing the Design part in this worktree now, and one session writes here at a time') });
    // A second writer is not refused: it is queued in the host's Scope of Work behind the one writing (design doc, "The Scope of Work").
    expect((seen.second as { text: string; isError?: boolean }).isError).toBeFalsy();
    expect((seen.second as { text: string }).text).toContain('Queued 1 part in your Scope of Work: "Wire it in"');
    expect((seen.second as { text: string }).text).toContain('waits after "Restyle the text inputs"');
    expect(seen.handBack).toContain('[Kestrel] Astra (Codex · High) finished the Design part');
    expect(seen.handBack).toContain('Its last message: Built the TextInput component in ui/TextInput.css.');
    expect(seen.handBack).toContain('carry on with it yourself now, from what was made');
    expect(seen.handBack).toContain('Your Scope of Work still has a part queued for this worktree ("Wire it in"): Kestrel starts the next one itself now');
  });

  it('gives a role’s task for another project its own worktree, as before', async () => {
    const { claude, codex, runtime, project, sessions } = await world();
    const other = await runtime.registerProject(makeRepo(), 'site');
    let done = false;
    claude.script = async (turn) => {
      if (turn.text === 'go') done = Boolean(await turn.options.tools.delegate({ tasks: [{ project: 'site', brief: 'Restyle', role: 'design' }] }));
    };
    await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'go', permission: 'auto' });
    await quiet(() => done && codex.starts.length === 1, 'the design session');
    // Not a guest, so not told where it is; still told how to do Design work, before its brief.
    // Its caller's prompt was not typed by the user ('go', started as Kestrel would), so it is told the user typed nothing.
    expect(codex.starts[0]!.prompt).toBe(`${designerText()}\n\n${USER_SAID_HEADING}\n${NOTHING_TYPED}\n\nRestyle`);
    const guest = (await sessions()).find((s) => s.agent === 'codex')!;
    await quiet(async () => (await sessions()).find((s) => s.id === guest.id)!.worktreePath !== null, 'its worktree');
    expect(guest.startedIn).toBe(other.id);
  });
});

describe('a review of a session’s work', () => {
  // Matt, 2026-11-24: a Codex reviewer used its own review skill and answered in text ending "VERDICT: FIX FIRST",
  // and the user saw only a warning line. What the user sees are findings, whatever the reviewer's agent.
  it.each(['codex', 'claude', 'opencode'] as const)('takes no text-only round from a %s reviewer: asks once, then shows its words as an unstructured finding, and ends with a card that stays', async (agent) => {
    const w = await world(agent);
    const { runtime, project, sessions, notices, edit } = w;
    const authorAgent: Agent = agent === 'claude' ? 'codex' : 'claude';
    const reviewer: { directory?: string; edit?: unknown; texts: string[] } = { texts: [] };
    w[agent].script = async (turn) => {
      reviewer.texts.push(turn.text);
      reviewer.directory = turn.options.directory;
      reviewer.edit ??= await edit(turn, 'App.tsx');
      const asked = turn.text.includes('Your findings came only as text');
      turn.emit({ type: 'message', id: `r${turn.n}`, text: asked ? 'I listed them above.\n\nVERDICT: FIX FIRST' : `I used the review skill. 1. app.ts:3 still divides by zero (look ${turn.n}).\n\nVERDICT: FIX FIRST`, delta: '', done: true });
    };
    const author: string[] = [];
    w[authorAgent].script = (turn) => {
      author.push(turn.text);
      if (turn.n > 1) turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Guarded the division in abc1234.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: authorAgent, projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);

    const started = await runtime.delegation.startReview(session.id);
    expect(started).toMatchObject({ round: 1, rounds: 2, status: 'reviewing' });
    await expect(runtime.delegation.startReview(session.id)).rejects.toThrow('is already reviewing this work.');
    await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');

    const worktree = (await sessions()).find((s) => s.id === session.id)!.worktreePath;
    expect(reviewer.directory).toBe(worktree);
    expect(reviewer.edit).toMatchObject({ allow: false, message: expect.stringContaining('a reviewer does not change files') });
    expect(reviewer.texts[0]).toMatch(/^You are reviewing the work of the session "Add the average"/);
    expect(reviewer.texts[0]).toContain('This is required, whatever else you use to review (a review skill or command of your own included)');
    // Each round's text-only answer was not taken: the reviewer was asked once to hand the findings over.
    expect(reviewer.texts[1]).toContain('Your findings came only as text');
    expect(reviewer.texts[2]).toContain('The author acted on your findings. It says: Guarded the division in abc1234.');
    expect(reviewer.texts[2]).toContain('in its earlier field say what became of every finding of the round before');
    expect(reviewer.texts[3]).toContain('and in earlier what became of each finding of the round before');
    expect(reviewer.texts).toHaveLength(4);

    const rounds = runtime.overlay(session.id)!.messages.filter((m) => m.roundFindings).map((m) => m.roundFindings!);
    expect(rounds).toHaveLength(2);
    // Round 1: the reviewer's words, whole, as one finding marked unstructured, with why.
    expect(rounds[0]!.findings).toEqual([expect.objectContaining({ id: 'f1', priority: 'high', blocking: true, unstructured: expect.stringContaining('asked twice'), detail: expect.stringContaining('app.ts:3 still divides by zero (look 1)') })]);
    expect(author[1]).toContain('its findings come with this message');
    // Round 2: round 1's finding carried forward, the same one, beside the new words; nobody said what became of it.
    expect(rounds[1]!.findings.map((f) => [f.id, f.since])).toEqual([['f1', 1], ['f2', undefined]]);
    expect(rounds[1]!.findings[1]!.detail).toContain('look 3');
    expect(rounds[1]!.earlier).toEqual([expect.objectContaining({ id: 'f1', status: 'unknown' })]);
    expect(rounds[1]!.at).toBe('r4');
    // Round 1 was passed between reviewer and author; round 2's are the findings as they finally stand.
    expect(rounds.map((r) => r.final)).toEqual([undefined, true]);
    expect(author).toHaveLength(2); // the last round's findings are the user's to weigh, not another turn

    // The end: a card that stays, not a warning line, and the session needs the user.
    const end = runtime.overlay(session.id)!.messages.find((m) => m.reviewEnd);
    expect(end?.reviewEnd).toMatchObject({ reviewerId: started.reviewerId, rounds: 2, card: `round-findings-${started.reviewerId}-2`, at: 'r4', state: 'open' });
    expect(notices(session.id).join(' ')).not.toContain('still has findings');
    expect((await sessions()).find((s) => s.id === session.id)).toMatchObject({ state: 'attention', note: 'Needs you · Review findings' });
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ round: 2, status: 'done', verdict: 'findings', summary: expect.stringContaining('look 3') });
  });

  it('carries a finding the reviewer still holds into the next round as the same finding, with what the author says it fixed and where', async () => {
    const { claude, codex, runtime, project } = await world();
    const handed: unknown[] = [];
    codex.script = async (turn) => {
      const tools = turn.options.tools;
      if (turn.n === 1) {
        handed.push(await tools.postReview({ verdict: 'request_changes', summary: 'Two problems.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true, refs: [{ path: 'app.ts', line: 3 }] }, { brief: 'No test.', priority: 'low', blocking: false }] }));
      } else {
        // Leaving a finding of the round before unaccounted for is refused, with which.
        handed.push(await tools.postReview({ verdict: 'request_changes', summary: 'One left.', findings: [] }).catch((e: Error) => e.message));
        handed.push(await tools.postReview({ verdict: 'request_changes', summary: 'One left, one new.', earlier: [{ id: 'f1', status: 'open', author_says_fixed: true, commit: 'abc1234', note: 'Zero still reaches it.' }, { id: 'f2', status: 'fixed', author_says_fixed: true, commit: 'abc1234' }], findings: [{ brief: 'The fix logs the count.', priority: 'medium', blocking: false }] }));
      }
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'Handed over.', delta: '', done: true });
    };
    claude.script = (turn) => {
      if (turn.n > 1) turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Finding 1: fixed in abc1234. Finding 2: fixed in abc1234.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id, { comment: true });
    await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');

    expect(JSON.stringify(handed[1])).toContain('Say in earlier what became of f1 (\\"Divides by zero.\\"), f2 (\\"No test.\\") from the round before');
    expect(handed[2]).toMatchObject({ text: expect.stringContaining('Handed over: 2 findings (1 still open from the round before) for round 2 of 2') });
    const rounds = runtime.overlay(session.id)!.messages.filter((m) => m.roundFindings).map((m) => m.roundFindings!);
    expect(rounds[1]!.findings.map((f) => [f.id, f.brief, f.since ?? null])).toEqual([
      ['f1', 'Divides by zero.', 1],
      ['f3', 'The fix logs the count.', null],
    ]);
    expect(rounds.map((r) => r.final)).toEqual([undefined, true]);
    expect(rounds[1]!.earlier).toEqual([
      { id: 'f1', brief: 'Divides by zero.', priority: 'high', status: 'open', claimed: true, commit: 'abc1234', note: 'Zero still reaches it.' },
      { id: 'f2', brief: 'No test.', priority: 'low', status: 'fixed', claimed: true, commit: 'abc1234' },
    ]);
    // Asked from the Create pull request form (comment: true): the same card stays at the end.
    expect(runtime.overlay(session.id)!.messages.find((m) => m.reviewEnd)?.reviewEnd).toMatchObject({ state: 'open', card: rounds[1] && expect.stringContaining('-2') });
    expect(runtime.delegation.reviewOf(session.id)?.summary).toContain('Finding 1: still open, though the author says it fixed it in abc1234. Zero still reaches it.');
  });

  it('lets the user ask for chosen findings to be fixed, dismiss one, and carry on, from the card that stays', async () => {
    const { claude, codex, runtime, project, sessions, workspace } = await world();
    codex.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Three problems.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }, { brief: 'No test.', priority: 'low', blocking: false }, { brief: 'Logs a secret.', priority: 'medium', blocking: true }] });
      else await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Still there.', earlier: [{ id: 'f1', status: 'open', note: 'The empty input path still divides by zero.' }, { id: 'f2', status: 'open', note: 'The debug log still includes the credential.' }, { id: 'f3', status: 'open', note: 'The regression case still lacks coverage.' }] });
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'Handed over.', delta: '', done: true });
    };
    const author: string[] = [];
    claude.script = (turn) => {
      author.push(turn.text);
      if (turn.n > 1) turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Did what I could.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    const endId = runtime.overlay(session.id)!.messages.find((m) => m.reviewEnd)!.id!;
    const roundId = runtime.overlay(session.id)!.messages.findLast((m) => m.roundFindings)!.id!;

    // Dismissing is the finding's own action on its round's card; the card that stays reads from there.
    // New findings are numbered highest priority first: f1 high, f2 medium, f3 low ("No test.").
    await runtime.findingActions.act(session.id, roundId, 'f3', 'dismiss');
    await expect(runtime.reviewEnds.act(session.id, endId, 'fix', ['f3'])).rejects.toThrow('not open on this card any more');
    await expect(runtime.reviewEnds.act(session.id, endId, 'fix', [])).rejects.toThrow('Choose the findings to be fixed first.');
    await runtime.reviewEnds.act(session.id, endId, 'fix', ['f1', 'f2']);
    await quiet(() => author.length === 3, 'the author to be asked');
    expect(author[2]).toMatch(/^Please fix these 2 findings from Critic \(Codex\)'s review:/);
    expect(author[2]).toContain('Finding 1 · High priority · Blocks. Divides by zero.');
    expect(author[2]).toContain('Finding 2 · Medium priority · Blocks. Logs a secret.');
    expect(author[2]).toContain('The empty input path still divides by zero.');
    expect(author[2]).not.toContain('The regression case still lacks coverage.');
    expect(author[2]).not.toContain('No test.');
    const round = runtime.overlay(session.id)!.messages.find((m) => m.id === roundId)!.roundFindings!;
    expect(round.findings.filter((f) => f.fixAsked).map((f) => f.id)).toEqual(['f1', 'f2']);
    // Nothing is left to decide on it (one dismissed, a fix asked for the rest): it left by itself (Matt, 2026-11-28).
    expect(runtime.overlay(session.id)!.messages.find((m) => m.id === endId)!.reviewEnd!.state).toBe('closed');
    await expect(runtime.reviewEnds.act(session.id, endId, 'fix', ['f1'])).rejects.toThrow('A fix was asked for already');

    // Carrying on: the card leaves the foot and the session no longer needs the user for it; Undo brings it back.
    await runtime.idle(session.id);
    const revision = () => runtime.overlay(session.id)!.messages.find(m => m.id === endId)!.reviewRevision;
    const closedRevision = revision();
    await workspace.setState(session.id, 'attention', 'Needs you · Review findings');
    expect(await runtime.reviewEnds.act(session.id, endId, 'close')).toMatchObject({ state: 'closed' });
    expect(revision()).toBe(closedRevision);
    expect((await sessions()).find((s) => s.id === session.id)?.state).toBe('done');
    expect(await runtime.reviewEnds.act(session.id, endId, 'reopen')).toMatchObject({ state: 'open' });
    await expect(runtime.reviewEnds.act(session.id, 'nope', 'close')).rejects.toThrow('There is no such review card in this session.');
  });

  it('leaves once a fix is asked for from it, chosen or not; on its round card it leaves once nothing is left to decide (Matt, 2026-11-30)', async () => {
    const { claude, codex, runtime, project, sessions, workspace } = await world();
    codex.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Three problems.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }, { brief: 'No test.', priority: 'low', blocking: false }, { brief: 'Logs a secret.', priority: 'medium', blocking: true }] });
      else await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Still there.', earlier: [{ id: 'f1', status: 'open', note: 'The empty input path still divides by zero.' }, { id: 'f2', status: 'open', note: 'The debug log still includes the credential.' }, { id: 'f3', status: 'open', note: 'The regression case still lacks coverage.' }] });
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'Handed over.', delta: '', done: true });
    };
    claude.script = (turn) => {
      if (turn.n > 1) turn.emit({ type: 'message', id: `a${turn.n}`, text: 'On it.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    const endId = runtime.overlay(session.id)!.messages.find((m) => m.reviewEnd)!.id!;
    const roundId = runtime.overlay(session.id)!.messages.findLast((m) => m.roundFindings)!.id!;
    const state = () => runtime.overlay(session.id)!.messages.find((m) => m.id === endId)!.reviewEnd!.state;

    // Asked for one of three from this card: it leaves all the same (the others stay on the round's card).
    expect(await runtime.reviewEnds.act(session.id, endId, 'fix', ['f1'])).toMatchObject({ state: 'closed' });
    await runtime.idle(session.id);
    // Shown again: a fix asked for on its round's card leaves one undecided, so it stays.
    expect(await runtime.reviewEnds.act(session.id, endId, 'reopen')).toMatchObject({ state: 'open' });
    await runtime.findingActions.act(session.id, roundId, 'f2', 'fix');
    await runtime.idle(session.id);
    expect(state()).toBe('open');
    // The last undecided one dismissed on the round card: it leaves as Carry on makes it, the attention note settled too.
    await workspace.setState(session.id, 'attention', 'Needs you · Review findings');
    await runtime.findingActions.act(session.id, roundId, 'f3', 'dismiss');
    expect(state()).toBe('closed');
    expect((await sessions()).find((s) => s.id === session.id)?.state).toBe('done');
    // Its x on a card already gone is not refused.
    expect(await runtime.reviewEnds.act(session.id, endId, 'close')).toMatchObject({ state: 'closed' });
  });

  it('leaves when one of two findings is asked for, keeps the other open on the round card, and stays gone after the fix turn (issue 138)', async () => {
    const { claude, codex, runtime, project, workspace } = await world();
    await workspace.reviewRounds.set(1);
    codex.script = async (turn) => {
      await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two problems.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }, { brief: 'No test.', priority: 'low', blocking: false }] });
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'Handed over.', delta: '', done: true });
    };
    const author: string[] = [];
    claude.script = (turn) => {
      author.push(turn.text);
      if (turn.n > 1) turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Fixed it.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done' && shownReviewEnd(runtime.overlay(session.id)?.messages) !== null, 'the review to end with its card shown');
    const messages = () => runtime.overlay(session.id)!.messages;
    const shown = shownReviewEnd(messages());
    expect(shown?.end.state).toBe('open');
    const roundId = shown!.end.card!;

    // The card chooses what blocks to begin with: f1 only.
    expect(await runtime.reviewEnds.act(session.id, shown!.id, 'fix', ['f1'])).toMatchObject({ state: 'closed' });
    expect(shownReviewEnd(messages())).toBeNull();
    const round = () => messages().find((m) => m.id === roundId)!.roundFindings!;
    expect(round().findings.find((f) => f.id === 'f2')).not.toMatchObject({ fixAsked: true });
    expect(round().findings.find((f) => f.id === 'f2')?.dismissed).toBeUndefined();
    // The fix turn starts and ends: the card stays gone.
    await until(() => author.length === 2, 'the fix to be asked for');
    expect(author[1]).toContain('Divides by zero.');
    expect(author[1]).not.toContain('No test.');
    await runtime.idle(session.id);
    expect(shownReviewEnd(messages())).toBeNull();
    expect(round().findings.filter((f) => !f.fixAsked && !f.dismissed).map((f) => f.id)).toEqual(['f2']);
  });

  it.each([
    ['an unattended run ends it with no decision', true],
    ['the pull request workflow with Merge holds it for a decision', false],
  ] as const)('an approving review with a finding that does not block: %s', async (_name, unattended) => {
    const { codex, runtime, project } = await world();
    codex.script = async (turn) => {
      await turn.options.tools.postReview({ verdict: 'approve', summary: 'Nothing must change.', findings: [{ brief: 'Improve the error message.', priority: 'low', blocking: false }] });
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'VERDICT: NOTHING TO FIX', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id, { workflow: true, mergeAfterReview: true, ...(unattended ? { unattended: true as const } : {}) });
    await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done' && (!unattended ? shownReviewEnd(runtime.overlay(session.id)?.messages) !== null : true), 'the review to end');
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ verdict: 'clean' });
    if (unattended) {
      expect(runtime.delegation.reviewOf(session.id)?.pending).toBeUndefined();
      expect(shownReviewEnd(runtime.overlay(session.id)?.messages)).toBeNull();
      expect(runtime.reviewUnderWay(session.id)).toBe(false);
    } else {
      expect(shownReviewEnd(runtime.overlay(session.id)?.messages)?.end.state).toBe('open');
      expect(runtime.reviewUnderWay(session.id)).toBe(true);
    }
  });

  it('resumes an interrupted reviewer after restart without reopening a submitted card or waking the author', async () => {
    const { claude, codex, runtime, project, workspace, restarted } = await world();
    await workspace.reviewRounds.set(1);
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    codex.script = async turn => {
      if (codex.turns.length === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One finding.', findings: [
        { brief: 'Divides by zero.', priority: 'high', blocking: true },
      ] });
      else if (codex.turns.length === 2) await new Promise<void>(() => undefined);
      else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Verified.', earlier: [{ id: 'f1', status: 'fixed' }] });
    };
    const review = await runtime.delegation.startReview(session.id, { mergeAfterReview: true });
    await workspace.setPRWorkflow(session.id, { choices: { order: 'review', ci: false, merge: false, pipeline: false, complete: false },
      index: 0, status: 'working', line: '', reviewerId: review.reviewerId });
    await until(() => !!shownReviewEnd(runtime.overlay(session.id)?.messages), 'the decision');
    const card = shownReviewEnd(runtime.overlay(session.id)?.messages)!.end.card!;
    await runtime.findingActions.fix(session.id, card, ['f1']);
    await until(() => codex.turns.length === 2, 'verification to start');
    // The reviewer as it was named when the review started: a round after the restart says the same.
    const reviewedBy = { agent: 'codex' as const, model: 'GPT-6.2' };
    const held = runtime.recordOf(session.id)!;
    held.review = { ...held.review!, reviewedBy };
    await runtime.saveRecordNow(session.id);
    await runtime.saveRecordNow(review.reviewerId);
    const turns = claude.turns.length;
    const next = await restarted();
    expect(shownReviewEnd(next.overlay(session.id)?.messages)).toBeNull();
    await expect(next.findingActions.fix(session.id, card, ['f1'])).rejects.toThrow(/already/);
    next.watchRequestAttention(new PullRequestStore(() => 0));
    const flow = async () => (await workspace.prWorkflowRecords())[session.id];
    // A restart is nobody's to answer for: the workflow goes on by itself after its wait.
    await until(async () => !!(await flow())?.line.startsWith('Trying again'), 'the interrupted workflow');
    const real = Date.now;
    vi.spyOn(Date, 'now').mockImplementation(() => real() + 11_000);
    next['prWorkflow']!.nudge();
    await workspace.background.quiesce();
    expect(codex.turns).toHaveLength(3);
    expect(codex.turns[2]!.text).toContain('Resume the workflow review');
    await until(() => codex.turns.length === 3 && !next.reviewUnderWay(session.id), 'the resumed verification');
    expect(next.delegation.reviewOf(session.id)).toMatchObject({ reviewerId: review.reviewerId, verdict: 'clean' });
    expect(next.overlay(session.id)?.messages.filter((m) => m.roundFindings).at(-1)?.roundFindings).toMatchObject({ summary: 'Verified.', reviewedBy });
    await until(async () => (await flow())?.index === 1, 'the workflow to advance past review');
    expect(claude.turns).toHaveLength(turns);
  });

  it('resumes a failed workflow verification on its own reviewer without replaying the submission', async () => {
    const { claude, codex, runtime, project, workspace } = await world();
    const store = new PullRequestStore(() => 0);
    runtime.watchRequestAttention(store);
    await workspace.reviewRounds.set(1);
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    codex.script = async turn => {
      if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two findings.', findings: [
        { brief: 'Divides by zero.', priority: 'high', blocking: true }, { brief: 'No test.', priority: 'low', blocking: false },
      ] });
      else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Verified.', earlier: [{ id: 'f1', status: 'fixed' }] });
    };
    claude.script = turn => turn.emit({ type: 'message', id: 'fix', text: 'FIX UNAVAILABLE', delta: '', done: true });
    const review = await runtime.delegation.startReview(session.id, { mergeAfterReview: true });
    const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
    const flow = async () => (await workspace.prWorkflowRecords())[session.id];
    await workspace.setPRWorkflow(session.id, { choices: { order: 'review', ci: false, merge: false, pipeline: false, complete: false },
      index: 0, status: 'working', line: '', reviewerId: review.reviewerId });
    await until(() => !!end(), 'the first decision');
    await runtime.findingActions.fix(session.id, end()!.end.card!, ['f1']);
    await until(async () => !!end()?.end.problem && (await flow())?.status === 'failed', 'the failed verification');
    const turns = claude.turns.length;
    await runtime.resumePRWorkflow(session.id, 0, undefined, (await flow())!.id);
    await workspace.background.quiesce();
    expect(end()?.end.reviewerId).toBe(review.reviewerId);
    expect(codex.turns).toHaveLength(1);
    await runtime.reviewEnds.act(session.id, end()!.id, 'close');
    // The findings are nobody's to answer any more: the workflow asks its own agent once more, then the same reviewer.
    await until(() => codex.turns.length === 2 && !runtime.reviewUnderWay(session.id), 'the same reviewer to sign off');
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ reviewerId: review.reviewerId, round: 2, verdict: 'clean', verification: { ids: ['f1'] } });
    expect(claude.turns).toHaveLength(turns + 1);
    expect(claude.turns.at(-1)!.text).toContain('could not provide a committed fix');
  });

  it('keeps a PR workflow on its review step until the reviewer has verified the fix asked for', async () => {
    const { claude, codex, runtime, project, workspace } = await world();
    // Only the review's side is under test: the workflow's own runner stays off, Autopilot is there for Watch CI.
    runtime.watchRequestAttention(new PullRequestStore(() => 0), false, undefined, false);
    await workspace.reviewRounds.set(1);
    codex.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two problems.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }, { brief: 'No test.', priority: 'low', blocking: false }] });
      else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Verified.', earlier: [{ id: 'f1', status: 'fixed' }, { id: 'f2', status: 'fixed' }] });
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'Handed over.', delta: '', done: true });
    };
    let releaseFix!: () => void;
    const fixing = new Promise<void>((resolve) => { releaseFix = resolve; });
    const author: string[] = [];
    claude.script = async (turn) => {
      author.push(turn.text);
      if (turn.n === 1) return;
      await fixing;
      turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Fixed it.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    const review = await runtime.delegation.startReview(session.id, { mergeAfterReview: true });
    // Review first, then open the request: Autopilot is not on yet, and there is no request to push to.
    await workspace.setPRWorkflow(session.id, { choices: { order: 'review', ci: true, merge: true, pipeline: false, complete: false }, index: 0, status: 'working', line: '', reviewerId: review.reviewerId });
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done' && shownReviewEnd(runtime.overlay(session.id)?.messages) !== null, 'the review to end with its card shown');
    expect(await workspace.autopilot(session.id)).toBeNull();

    const shown = shownReviewEnd(runtime.overlay(session.id)!.messages)!;
    await runtime.reviewEnds.act(session.id, shown.id, 'fix', ['f1']);
    // The step is not over: the author answers, then the reviewer looks again.
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ status: 'answering', verification: { ids: ['f1'] } });
    expect(runtime.reviewUnderWay(session.id)).toBe(true);
    await until(() => author.length === 2, 'the fix to be asked for');
    expect(author[1]).toContain('Commit the fix.');
    expect(author[1]).not.toContain('push');
    // A second fix asked for from the round card meanwhile joins the same verification: the reviewer checks it too.
    await runtime.findingActions.act(session.id, shown.end.card!, 'f2', 'fix');
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ status: 'answering', verification: { ids: ['f1', 'f2'] } });
    releaseFix();
    await until(() => codex.turns.length === 2, 'the reviewer to verify the fix');
    await until(() => !runtime.reviewUnderWay(session.id), 'the review to be over');
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ status: 'done', verdict: 'clean' });

    // Watch CI turns Autopilot on for the request opened since: the sign-off is that run's, for that commit only.
    const verified = runtime.delegation.reviewOf(session.id)!.verification!.head;
    expect(verified).not.toBe('');
    await runtime.idle(session.id);
    const pilot = await runtime.autopilot!.turnOn(session.id, { merge: true, watch: false }, 12);
    await runtime.delegation.adoptVerification(session.id, 12);
    expect(runtime.delegation.reviewOf(session.id)!.verification).toMatchObject({ runId: pilot.runId, request: 12, head: verified });
    expect(await runtime.delegation.mayMerge(session.id, 12, verified)).toBe(true);
    expect(await runtime.delegation.mayMerge(session.id, 12, 'moved-since')).toBe(false);
  });

  // Matt, 2026-12-10: "the original ones are still on there, so I end up going through the whole list again."
  it('sends new findings and new reasons to retry, ending only when all three repeat', async () => {
    const { claude, codex, runtime, project, workspace } = await world();
    await workspace.reviewRounds.set(5);
    const problems = [1, 2, 3].map(line => ({ brief: 'Missing guard.', priority: 'high' as const, blocking: true, refs: [{ path: 'app.ts', line }] }));
    codex.script = async (turn) => {
      const earlier = problems.slice(0, turn.n === 1 ? 0 : turn.n === 2 ? 2 : 3)
        .map((_, i) => ({ id: 'f' + (i + 1), status: 'open' as const, note: 'Empty inputs still reach line ' + (i + 1) + '.' }));
      await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Check the guards.', earlier, findings: problems.slice(0, turn.n === 1 ? 2 : 3) });
      turn.emit({ type: 'message', id: 'r' + turn.n, text: 'Handed over.', delta: '', done: true });
    };
    claude.script = turn => turn.emit({ type: 'message', id: 'a' + turn.n, text: 'No new commit.', delta: '', done: true });
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    expect(claude.turns).toHaveLength(4);
    // Round two mixes a new issue with new evidence on two earlier ones.
    expect(claude.turns[2]!.text).toContain('Finding 1: still open. Empty inputs still reach line 1.');
    expect(claude.turns[2]!.text).toContain('Finding 2: still open. Empty inputs still reach line 2.');
    expect(claude.turns[2]!.text).toContain('Finding 3 ·');
    // Round three has only one new explanation. Round four repeats everything.
    expect(claude.turns[3]!.text).toContain('Finding 3: still open. Empty inputs still reach line 3.');
    expect(claude.turns[3]!.text).toContain('Finding 3 ·');
    expect(claude.turns[3]!.text).not.toMatch(/^Finding [12](?: ·|: still open)|reach line [12]/m);
    expect(codex.turns).toHaveLength(4);
    const messages = runtime.overlay(session.id)!.messages;
    const last = messages.find(m => m.id === shownReviewEnd(messages)?.end.card)!.roundFindings!;
    expect(last.findings.map(f => f.id)).toEqual(['f1', 'f2', 'f3']);
  });

  it('does not raise a finding again that the user passed over when they asked for another to be fixed', async () => {
    const { claude, codex, runtime, project, workspace } = await world();
    runtime.watchRequestAttention(new PullRequestStore(() => 0), false, undefined, false);
    await workspace.reviewRounds.set(1);
    const reviewer: string[] = [];
    codex.script = async (turn) => {
      reviewer.push(turn.text);
      if (reviewer.length === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two problems.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }, { brief: 'No test.', priority: 'low', blocking: false }] });
      // It names the passed-over one all the same: its word on it is left out, not refused.
      else await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One new.', earlier: [{ id: 'f1', status: 'fixed' }, { id: 'f2', status: 'open', note: 'There is still no test for the empty case.' }], findings: [{ brief: 'No test.', priority: 'low', blocking: false }, { brief: 'Rounds the wrong way.', priority: 'medium', blocking: true }] });
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'Handed over.', delta: '', done: true });
    };
    claude.script = async (turn) => {
      if (turn.n > 1) turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Fixed it.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    const review = await runtime.delegation.startReview(session.id, { mergeAfterReview: true });
    await workspace.setPRWorkflow(session.id, { choices: { order: 'review', ci: true, merge: true, pipeline: false, complete: false }, index: 0, status: 'working', line: '', reviewerId: review.reviewerId });
    const messages = () => runtime.overlay(session.id)!.messages;
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done' && shownReviewEnd(messages()) !== null, 'the review to end with its card shown');
    const first = shownReviewEnd(messages())!;
    await runtime.reviewEnds.act(session.id, first.id, 'fix', ['f1']);
    await until(() => reviewer.length === 2 && runtime.delegation.reviewOf(session.id)?.status === 'done' && shownReviewEnd(messages()) !== null, 'the verification to end with its card shown');

    expect(reviewer[1]).toContain('The user saw f2 and did not ask for it to be fixed: it is closed.');
    const second = shownReviewEnd(messages())!;
    expect(second.id).not.toBe(first.id);
    const card = messages().find((m) => m.id === second.end.card)!.roundFindings!;
    // Only what is new: the fixed one is listed as fixed, and the one passed over stays on the card it was on.
    expect(card.findings.map((f) => f.id)).toEqual(['f3']);
    expect(card.earlier?.map((e) => [e.id, e.status])).toEqual([['f1', 'fixed']]);
    expect(messages().find((m) => m.id === first.end.card)!.roundFindings!.findings.map((f) => f.id)).toEqual(['f1', 'f2']);
  });

  // Matt, 2026-12-10: "the agent always says 'These were the same {x} findings from the first round'". The author's turn
  // had ended with its fixes handed to a part still at work, and the reviewer looked at an unchanged worktree.
  it('waits for a part still writing in the worktree before the reviewer looks again', async () => {
    const { claude, codex, runtime, project, notices, cards } = await world();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const looks: string[] = [];
    codex.script = async (turn) => {
      if (turn.text.startsWith('You are doing the Design part')) {
        await held;
        turn.emit({ type: 'message', id: 'd1', text: 'Restyled the form.', delta: '', done: true });
        return;
      }
      looks.push(turn.text);
      if (looks.length === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'The form overflows.', priority: 'high', blocking: true }] });
      else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed' }] });
      turn.emit({ type: 'message', id: `r${looks.length}`, text: 'Handed over.', delta: '', done: true });
    };
    const author: string[] = [];
    claude.script = async (turn) => {
      author.push(turn.text);
      if (turn.text.includes('reviewed your work')) {
        await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Fix the form layout', role: 'design' }] });
        turn.emit({ type: 'message', id: 'a-wait', text: 'The fix is with Design.', delta: '', done: true });
      } else if (turn.text.includes('finished the Design part')) turn.emit({ type: 'message', id: 'a-look', text: 'The design is drawn; building waits for your sign-off.', delta: '', done: true });
      else if (turn.text.includes('Go ahead')) turn.emit({ type: 'message', id: 'a-done', text: 'Finding 1: fixed.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the form', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await until(() => author.some((t) => t.includes('reviewed your work')), 'the author to be given the findings');
    await runtime.idle(session.id);
    await until(() => notices(session.id).some((n) => n.includes('looks again once "Fix the form layout" has finished in this worktree.')), 'the hold to be said');

    // The author's turn ended, but its fix is still being made here: that end is not the answer.
    expect(looks).toHaveLength(1);
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ status: 'answering', round: 1 });
    release();
    // The part handed back a design that waits for "Looks right": the hand-back turn's end is not the answer either.
    await until(() => notices(session.id).some((n) => n.includes('looks again once the design that waits for your answer has been signed off and built on.')), 'the hold for the sign-off to be said');
    await runtime.idle(session.id);
    expect(looks).toHaveLength(1);
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ status: 'answering', round: 1 });
    expect(cards(session.id).some((c) => c.kind === DESIGN_KIND && c.state === 'open')).toBe(true);
    // The user's own message releases the design gate, as it does for Build: the turn it starts is the answer.
    await runtime.reply(session.id, 'Go ahead and build it as it is.');
    await until(() => looks.length === 2, 'the reviewer to look again');
    expect(looks[1]).toContain('Finding 1: fixed.');
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ round: 2, verdict: 'clean' });
  });

  it('is not held by a design that was already waiting before the author began answering', async () => {
    const { claude, codex, runtime, project, cards } = await world();
    const looks: string[] = [];
    codex.script = async (turn) => {
      if (turn.text.startsWith('You are doing the Design part')) return void turn.emit({ type: 'message', id: 'd1', text: 'Drew the form.', delta: '', done: true });
      looks.push(turn.text);
      if (looks.length === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
      else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed' }] });
      turn.emit({ type: 'message', id: `r${looks.length}`, text: 'Handed over.', delta: '', done: true });
    };
    claude.script = async (turn) => {
      if (turn.text === 'Design the form') await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Draw the form', role: 'design' }] });
      else if (turn.text.includes('reviewed your work')) turn.emit({ type: 'message', id: 'a-done', text: 'Finding 1: fixed.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Design the form', permission: 'auto' });
    const waiting = () => cards(session.id).some((c) => c.kind === DESIGN_KIND && c.state === 'open');
    await quiet(waiting, 'the design card');
    await runtime.idle(session.id);
    // The author fixes the finding itself, delegating nothing: the old design, still unanswered, is no part of that.
    await runtime.delegation.startReview(session.id);
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    expect(looks).toHaveLength(2);
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ round: 2, verdict: 'clean' });
    expect(waiting()).toBe(true);
  });

  it('is not held by a design that hands back while the findings still wait behind the author’s turn', async () => {
    const { claude, codex, runtime, project, notices, cards } = await world();
    const gate = () => { let open: () => void = () => undefined; const closed = new Promise<void>((resolve) => (open = resolve)); return { open, closed }; };
    const reviewing = gate();
    const drawing = gate();
    const busy = gate();
    const looks: string[] = [];
    codex.script = async (turn) => {
      if (turn.text.startsWith('You are doing the Design part')) {
        await drawing.closed;
        return void turn.emit({ type: 'message', id: 'd1', text: 'Drew the banner.', delta: '', done: true });
      }
      looks.push(turn.text);
      if (looks.length === 1) {
        await reviewing.closed;
        await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
      } else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed' }] });
      turn.emit({ type: 'message', id: `r${looks.length}`, text: 'Handed over.', delta: '', done: true });
    };
    const author: string[] = [];
    claude.script = async (turn) => {
      author.push(turn.text);
      if (turn.text.includes('Draw a banner')) {
        // Unrelated work, on a turn the findings arrive behind.
        await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Draw the banner', role: 'design' }] });
        await busy.closed;
      }
      if (turn.text.includes('reviewed your work')) turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Finding 1: fixed.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await until(() => looks.length === 1, 'the reviewer to start');
    await runtime.reply(session.id, 'Draw a banner for the page.');
    await until(() => codex.turns.length === 2, 'the design part to start');
    // The findings arrive while the author is still on that turn, and wait behind it.
    reviewing.open();
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'answering', 'the findings to be queued for the author');
    // The unrelated design hands back in the meantime: its card is raised after the findings came, before the author has them.
    drawing.open();
    await until(() => cards(session.id).some((c) => c.kind === DESIGN_KIND && c.state === 'open'), 'the design card');
    busy.open();
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    expect(author.some((t) => t.includes('reviewed your work'))).toBe(true);
    expect(looks).toHaveLength(2);
    expect(notices(session.id).some((n) => n.includes('the design that waits for your answer'))).toBe(false);
    expect(cards(session.id).some((c) => c.kind === DESIGN_KIND && c.state === 'open')).toBe(true);
  });

  it('waits for sign-off when the author gives the fix to a Design session that already exists', async () => {
    const { claude, codex, runtime, project, notices, cards, sessions } = await world();
    const looks: string[] = [];
    const drawn: string[] = [];
    codex.script = async (turn) => {
      if (turn.text.startsWith('You are doing the Design part') || turn.text.includes('Redraw the form')) {
        drawn.push(turn.text);
        return void turn.emit({ type: 'message', id: `d${drawn.length}`, text: `Drew the form (${drawn.length}).`, delta: '', done: true });
      }
      looks.push(turn.text);
      if (looks.length === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'The form overflows.', priority: 'high', blocking: true }] });
      else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed' }] });
      turn.emit({ type: 'message', id: `r${looks.length}`, text: 'Handed over.', delta: '', done: true });
    };
    let designerId = '';
    const asked: unknown[] = [];
    claude.script = async (turn) => {
      if (turn.text === 'Design the form') await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Draw the form', role: 'design' }] });
      else if (turn.text.includes('reviewed your work')) asked.push(await turn.options.tools.askSession({ session: designerId, message: 'Redraw the form so it no longer overflows.' }));
      else if (turn.text.includes('Go ahead')) turn.emit({ type: 'message', id: 'a-done', text: 'Finding 1: fixed.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Design the form', permission: 'auto' });
    const open = () => cards(session.id).filter((c) => c.kind === DESIGN_KIND && c.state === 'open');
    await quiet(() => open().length > 0, 'the first design card');
    await runtime.idle(session.id);
    designerId = (await sessions()).find((s) => s.title === 'Draw the form')!.id;
    const before = open()[0]!.createdAt;

    await runtime.delegation.startReview(session.id);
    // The existing designer redraws and hands back a design that waits for sign-off: the author's turn after it is not the answer.
    await until(() => notices(session.id).some((n) => n.includes('looks again once the design that waits for your answer')), 'the hold for the sign-off to be said');
    expect(asked[0]).not.toMatchObject({ isError: true });
    expect(drawn).toHaveLength(2);
    expect(open().some((c) => c.createdAt > before)).toBe(true);
    await runtime.idle(session.id);
    expect(looks).toHaveLength(1);
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ status: 'answering', round: 1 });

    await runtime.reply(session.id, 'Go ahead and build it as it is.');
    await until(() => looks.length === 2, 'the reviewer to look again');
    expect(looks[1]).toContain('Finding 1: fixed.');
  });

  it('is not held by a designer whose queued fix request was taken back before it took it', async () => {
    const { claude, codex, runtime, project, cards, sessions } = await world();
    const gate = () => { let open: () => void = () => undefined; const closed = new Promise<void>((resolve) => (open = resolve)); return { open, closed }; };
    const reviewing = gate();
    const redrawing = gate();
    const looks: string[] = [];
    const drawn: string[] = [];
    codex.script = async (turn) => {
      if (turn.text.startsWith('You are doing the Design part') || turn.text.includes('darker header') || turn.text.includes('Redraw the form')) {
        drawn.push(turn.text);
        if (turn.text.includes('darker header')) await redrawing.closed;
        return void turn.emit({ type: 'message', id: `d${drawn.length}`, text: `Drew it (${drawn.length}).`, delta: '', done: true });
      }
      looks.push(turn.text);
      if (looks.length === 1) {
        await reviewing.closed;
        await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
      } else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed' }] });
      turn.emit({ type: 'message', id: `r${looks.length}`, text: 'Handed over.', delta: '', done: true });
    };
    let designerId = '';
    const calls: { text: string }[] = [];
    claude.script = async (turn) => {
      if (turn.text === 'Design the form') await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Draw the form', role: 'design' }] });
      else if (turn.text.includes('reviewed your work')) {
        // Asked while the designer is on a turn of its own, so it waits in the queue; then taken back, and fixed here.
        calls.push(await turn.options.tools.askSession({ session: designerId, message: 'Redraw the form so it no longer overflows.' }));
        calls.push(await turn.options.tools.takeBackMessages({ session: designerId }));
        turn.emit({ type: 'message', id: 'a-done', text: 'Finding 1: fixed.', delta: '', done: true });
      }
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Design the form', permission: 'auto' });
    const open = () => cards(session.id).filter((c) => c.kind === DESIGN_KIND && c.state === 'open');
    await quiet(() => open().length > 0, 'the first design card');
    await runtime.idle(session.id);
    designerId = (await sessions()).find((s) => s.title === 'Draw the form')!.id;
    await runtime.delegation.startReview(session.id);
    await until(() => looks.length === 1, 'the reviewer to start');
    // The user gives the designer unrelated work of their own; it is still on that turn when the findings arrive.
    await runtime.reply(designerId, 'Try a darker header.');
    await until(() => drawn.length === 2, 'the designer to be on its own turn');
    reviewing.open();
    await until(() => calls.length === 2, 'the request to be taken back');
    expect(calls[0]!.text).toContain('it is busy and gets the message when its turn ends');
    expect(calls[1]).not.toMatchObject({ isError: true });
    await runtime.idle(session.id);
    // Its unrelated hand-back is newer than the request was, and is no part of the fix: nothing holds the answer.
    redrawing.open();
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    expect(drawn).toHaveLength(2);
    expect(looks).toHaveLength(2);
    expect(looks[1]).toContain('Finding 1: fixed.');
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ round: 2, verdict: 'clean' });
  });

  it('is not held when the fix request is removed from a queue that also holds other work of the author’s', async () => {
    const { claude, codex, runtime, project, notices, sessions } = await world();
    const gate = () => { let open: () => void = () => undefined; const closed = new Promise<void>((resolve) => (open = resolve)); return { open, closed }; };
    const reviewing = gate();
    const redrawing = gate();
    const looks: string[] = [];
    const drawn: string[] = [];
    codex.script = async (turn) => {
      if (turn.text.startsWith('You are doing the Design part') || /darker header|Draw icons|Redraw the form/.test(turn.text)) {
        drawn.push(turn.text);
        if (turn.text.includes('darker header')) await redrawing.closed;
        return void turn.emit({ type: 'message', id: `d${drawn.length}`, text: `Drew it (${drawn.length}).`, delta: '', done: true });
      }
      looks.push(turn.text);
      if (looks.length === 1) {
        await reviewing.closed;
        await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
      } else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed' }] });
      turn.emit({ type: 'message', id: `r${looks.length}`, text: 'Handed over.', delta: '', done: true });
    };
    let designerId = '';
    const asked: { text: string }[] = [];
    claude.script = async (turn) => {
      if (turn.text === 'Design the form') await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Draw the form', role: 'design' }] });
      // Unrelated work for the designer, asked before the findings came.
      else if (turn.text.includes('Ask for icons')) asked.push(await turn.options.tools.askSession({ session: designerId, message: 'Draw icons too.' }));
      else if (turn.text.includes('reviewed your work')) {
        asked.push(await turn.options.tools.askSession({ session: designerId, message: 'Redraw the form so it no longer overflows.' }));
        turn.emit({ type: 'message', id: 'a-done', text: 'Finding 1: fixed.', delta: '', done: true });
      }
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Design the form', permission: 'auto' });
    await quiet(async () => (await sessions()).some((s) => s.title === 'Draw the form') && drawn.length === 1, 'the first design');
    await runtime.idle(session.id);
    designerId = (await sessions()).find((s) => s.title === 'Draw the form')!.id;
    await runtime.delegation.startReview(session.id);
    await until(() => looks.length === 1, 'the reviewer to start');
    await runtime.reply(designerId, 'Try a darker header.');
    await until(() => drawn.length === 2, 'the designer to be on its own turn');
    await runtime.reply(session.id, 'Ask for icons from the designer.');
    await until(() => asked.length === 1, 'the unrelated work to be queued');
    await runtime.idle(session.id);
    reviewing.open();
    await until(() => asked.length === 2, 'the fix request to be queued');
    const queued = () => runtime.recordOf(designerId)!.queue.items;
    expect(queued().map((m) => m.from?.body)).toEqual(['Draw icons too.', 'Redraw the form so it no longer overflows.']);
    // Only the fix request is removed: the other message of the same author's stays, and must not stand in for it.
    await runtime.removeQueued(designerId, queued().find((m) => m.from?.body?.startsWith('Redraw'))!.id);
    await runtime.idle(session.id);
    redrawing.open();
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    expect(drawn.some((t) => t.includes('Draw icons'))).toBe(true);
    expect(drawn.some((t) => t.includes('Redraw the form'))).toBe(false);
    expect(notices(session.id).some((n) => n.includes('the design that waits for your answer'))).toBe(false);
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ round: 2, verdict: 'clean' });
  });

  it('wakes the author when the design its answer waited on is withdrawn, so the review does not wait for ever', async () => {
    const { claude, codex, runtime, project, notices, sessions } = await world();
    const looks: string[] = [];
    codex.script = async (turn) => {
      if (turn.text.startsWith('You are doing the Design part')) return void turn.emit({ type: 'message', id: 'd1', text: 'Restyled the form.', delta: '', done: true });
      looks.push(turn.text);
      if (looks.length === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'The form overflows.', priority: 'high', blocking: true }] });
      else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed' }] });
      turn.emit({ type: 'message', id: `r${looks.length}`, text: 'Handed over.', delta: '', done: true });
    };
    const author: string[] = [];
    claude.script = async (turn) => {
      author.push(turn.text);
      if (turn.text.includes('reviewed your work')) await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Fix the form layout', role: 'design' }] });
      else if (turn.text.includes('was withdrawn')) turn.emit({ type: 'message', id: 'a-done', text: 'Finding 1: fixed.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the form', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await until(() => notices(session.id).some((n) => n.includes('looks again once the design that waits for your answer')), 'the hold for the sign-off to be said');
    await runtime.idle(session.id);
    expect(looks).toHaveLength(1);

    // The designer is archived while the author is idle: no sign-off is left to start the author's next turn.
    const designer = (await sessions()).find((s) => s.title === 'Fix the form layout')!;
    expect(await runtime.archiveSession(designer.id)).toBeNull();
    await until(() => looks.length === 2, 'the reviewer to look again');
    expect(author.at(-1)).toContain('The design this session was waiting on was withdrawn');
    expect(looks[1]).toContain('Finding 1: fixed.');
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
  });

  it('leaves when a fix is asked for while the author is working, for the first finding and again for the second (issue 138)', async () => {
    const { claude, codex, runtime, project, workspace } = await world();
    await workspace.reviewRounds.set(1);
    codex.script = async (turn) => {
      await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two problems.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }, { brief: 'No test.', priority: 'low', blocking: false }] });
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'Handed over.', delta: '', done: true });
    };
    claude.midTurn = 'accept';
    let release: () => void = () => undefined;
    const author: string[] = [];
    claude.script = async (turn) => {
      author.push(turn.text);
      if (turn.n > 1) await new Promise<void>((r) => (release = r));
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done' && shownReviewEnd(runtime.overlay(session.id)?.messages) !== null, 'the review to end with its card shown');
    const messages = () => runtime.overlay(session.id)!.messages;
    const { id: endId, end } = shownReviewEnd(messages())!;

    // The user says something first: the author is at work when the fix is asked for.
    await runtime.reply(session.id, 'Look at the logging too.');
    await until(() => author.length === 2, 'the author to be working');
    expect(await runtime.reviewEnds.act(session.id, endId, 'fix', ['f1'])).toMatchObject({ state: 'closed' });
    expect(shownReviewEnd(messages())).toBeNull();
    // Shown again and the second asked for while the first is still being worked on: it leaves again.
    expect(await runtime.reviewEnds.act(session.id, endId, 'reopen')).toMatchObject({ state: 'open' });
    expect(await runtime.reviewEnds.act(session.id, endId, 'fix', ['f2'])).toMatchObject({ state: 'closed' });
    expect(shownReviewEnd(messages())).toBeNull();
    release();
    await until(() => author.length >= 3 || claude.turns.at(-1)!.midTurn.length >= 2, 'both fixes to reach the author');
    release();
    await runtime.idle(session.id);
    expect(shownReviewEnd(messages())).toBeNull();
    const round = messages().find((m) => m.id === end.card)!.roundFindings!;
    expect(round.findings.map((f) => [f.id, f.fixAsked ?? false])).toEqual([['f1', true], ['f2', true]]);
  });

  it('shows the card again when a later review ends with findings (issue 138)', async () => {
    const { claude, codex, runtime, project, workspace } = await world();
    await workspace.reviewRounds.set(1);
    codex.script = async (turn) => {
      await turn.options.tools.postReview({ verdict: 'request_changes', summary: `Look ${turn.n}.`, findings: [{ brief: `Problem ${turn.n}.`, priority: 'high', blocking: true }, { brief: 'No test.', priority: 'low', blocking: false }] });
      turn.emit({ type: 'message', id: `r${turn.n}-${Math.random()}`, text: 'Handed over.', delta: '', done: true });
    };
    claude.script = (turn) => {
      if (turn.n > 1) turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Fixed it.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done' && shownReviewEnd(runtime.overlay(session.id)?.messages) !== null, 'the review to end with its card shown');
    const messages = () => runtime.overlay(session.id)!.messages;
    const first = shownReviewEnd(messages())!;
    await runtime.reviewEnds.act(session.id, first.id, 'fix', ['f1']);
    await runtime.idle(session.id);
    expect(shownReviewEnd(messages())).toBeNull();

    await runtime.delegation.startReview(session.id);
    await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done' && shownReviewEnd(messages()) !== null, 'the second review to end');
    const again = shownReviewEnd(messages())!;
    expect(again.end.state).toBe('open');
    expect(again.end.card).toBeDefined();
    expect(again.end.at === first.end.at && again.end.card === first.end.card).toBe(false);
  });

  it('runs as many rounds as Settings → Workflow says when it starts, and keeps them when the setting changes meanwhile', async () => {
    const { claude, codex, runtime, project, workspace, notices } = await world();
    codex.script = async (turn) => {
      await turn.options.tools.postReview({ verdict: 'request_changes', summary: `Look ${turn.n}.`, findings: [{ brief: `Problem ${turn.n}.`, priority: 'high', blocking: true }] });
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'Handed over.', delta: '', done: true });
    };
    claude.script = (turn) => {
      if (turn.n > 1) turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Fixed some.', delta: '', done: true });
    };
    await workspace.reviewRounds.set(3);
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    expect(await runtime.delegation.startReview(session.id)).toMatchObject({ round: 1, rounds: 3 });
    expect(notices(session.id).join(' ')).toContain('(round 1 of 3)');
    // Changed while it runs: this review keeps its three.
    await workspace.reviewRounds.set(1);
    await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ round: 3, rounds: 3 });
    const rounds = runtime.overlay(session.id)!.messages.filter((m) => m.roundFindings).map((m) => [m.roundFindings!.round, m.roundFindings!.rounds]);
    expect(rounds).toEqual([[1, 3], [2, 3], [3, 3]]);
  });

  it('ends clean after the author fixed everything: the last round shows what was fixed, and asks nothing', async () => {
    const { claude, codex, runtime, project, sessions } = await world();
    codex.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One bug.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
      else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed', author_says_fixed: true, commit: 'abc1234' }] });
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'Handed over.', delta: '', done: true });
    };
    claude.script = (turn) => {
      if (turn.n > 1) turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Finding 1: fixed in abc1234.', delta: '', done: true });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    const rounds = runtime.overlay(session.id)!.messages.filter((m) => m.roundFindings).map((m) => m.roundFindings!);
    expect(rounds.map((r) => [r.round, r.verdict, r.final])).toEqual([[1, 'findings', undefined], [2, 'clean', true]]);
    expect(rounds[1]!.earlier).toEqual([expect.objectContaining({ id: 'f1', status: 'fixed', commit: 'abc1234' })]);
    expect(runtime.overlay(session.id)!.messages.some((m) => m.reviewEnd)).toBe(false);
    expect((await sessions()).find((s) => s.id === session.id)?.state).toBe('done');
  });

  it('ends after one round when there is nothing to fix', async () => {
    const { claude, codex, runtime, project, notices, sessions } = await world();
    claude.script = async (turn) => {
      turn.emit({ type: 'message', id: `a${turn.n}`, text: turn.n === 1 ? 'Ran the unit and integration tests. All passed.' : 'Opened the MR.', delta: '', done: true });
    };
    codex.script = (turn) => turn.emit({ type: 'message', id: 'r1', text: 'Checked the change and its tests.\nVERDICT: NOTHING TO FIX', delta: '', done: true });
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await until(async () => (await sessions()).find((s) => s.id === session.id)?.state === 'done', 'the author to finish testing');
    await runtime.idle(session.id);
    await runtime.reply(session.id, 'Open the MR');
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ round: 1, verdict: 'clean' });
    expect(codex.turns[0]!.text).toContain('Ran the unit and integration tests. All passed.');
    expect(codex.turns[0]!.text).toContain('Opened the MR.');
    expect(notices(session.id).at(-1)).toBe('Critic (Codex) reviewed this work (1 round) and found nothing that must change before it is merged.');
  });

  it('shows findings handed over with post_review as a card in the author’s conversation, and gives them to the author as news', async () => {
    const { claude, codex, runtime, project } = await world();
    const handedOver: unknown[] = [];
    codex.script = async (turn) => {
      if (turn.n > 1) return;
      handedOver.push(await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One bug.', findings: [{ brief: 'app.ts:3 divides by zero.', priority: 'high', blocking: true, refs: [{ path: 'app.ts', line: 3 }], question: 'Is zero a valid count?', answer: 'forged', dismissed: true }] }));
      turn.emit({ type: 'message', id: 'r1', text: 'Handed over.', delta: '', done: true });
    };
    const author: string[] = [];
    claude.script = (turn) => void author.push(turn.text);
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    await quiet(() => author.length > 1, 'the author to be given the findings');
    expect(handedOver[0]).toMatchObject({ text: expect.stringContaining('Handed over: 1 finding for round 1 of 2') });
    const card = runtime.overlay(session.id)?.messages.find((m) => m.roundFindings)?.roundFindings;
    expect(card).toMatchObject({ reviewer: 'Critic (Codex)', reviewedBy: { agent: 'codex' }, round: 1, rounds: 2, verdict: 'findings', summary: 'One bug.' });
    // What only Kestrel sets cannot be handed over by the reviewer.
    expect(card?.findings).toEqual([{ id: 'f1', brief: 'app.ts:3 divides by zero.', priority: 'high', blocking: true, refs: [{ path: 'app.ts', line: 3 }], question: 'Is zero a valid count?' }]);
    expect(author[1]).toContain('Finding 1 · High priority · Blocks. app.ts:3 divides by zero.');
    expect(author[1]).toContain('Question for the user: Is zero a valid count?');
  });

  it('refuses post_review in a session that reviews nothing, with the reason', async () => {
    const { claude, runtime, project } = await world();
    const answers: unknown[] = [];
    claude.script = async (turn) => void answers.push(await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fine.' }).catch((e: Error) => e.message));
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    expect(JSON.stringify(answers[0])).toContain("not reviewing somebody else's pull request or another session's work");
  });

  it('is refused, with what to do, when nobody is set to review or the session is still working', async () => {
    const { claude, runtime, project } = await world();
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.whoDoesWhat.set({ ...who, roles: { ...who.roles, review: null } });
    await expect(runtime.delegation.startReview(session.id)).rejects.toThrow('No agent is set to review. Choose one in Settings → Models & roles → Who does what.');
    await runtime.whoDoesWhat.set(who);
    claude.hold = true;
    await runtime.reply(session.id, 'carry on');
    await expect(runtime.delegation.startReview(session.id)).rejects.toThrow(/is still working. Ask for the review when it has finished/);
  });
});

// Matt, 2026-11-29: an orchestrator was woken by every round of its child's review, and each time said nothing was
// new. A turn of a review under way is a step of it: the delegate parent hears once, when the review is over.
describe('what the delegate parent of a reviewed session hears', () => {
  /** An OpenCode orchestrator that delegated "Add the average" to a Claude session; the reviewer is Codex. */
  async function delegated(rounds: 'findings' | 'clean') {
    const w = await world();
    const { claude, codex, opencode, runtime, project, sessions } = w;
    const parent: string[] = [];
    let delegatedAnswer: unknown;
    opencode.script = async (turn) => {
      if (turn.n === 1) delegatedAnswer = await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Add the average', agent: 'claude' }] });
      else parent.push(turn.text);
    };
    codex.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two problems.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }, { brief: 'No test.', priority: 'low', blocking: false }, { brief: 'Logs a secret.', priority: 'medium', blocking: false }] });
      else if (rounds === 'clean') await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed' }, { id: 'f2', status: 'fixed' }, { id: 'f3', status: 'fixed' }] });
      else await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Still there.', earlier: [{ id: 'f1', status: 'open', note: 'The empty input path still divides by zero.' }, { id: 'f2', status: 'open', note: 'The debug log still includes the credential.' }, { id: 'f3', status: 'open', note: 'The regression case still lacks coverage.' }] });
      turn.emit({ type: 'message', id: `r${turn.n}`, text: 'Handed over.', delta: '', done: true });
    };
    const author: string[] = [];
    claude.script = (turn) => {
      author.push(turn.text);
      turn.emit({ type: 'message', id: `a${turn.n}`, text: turn.n === 1 ? 'Added the average.' : `Worked on the findings (turn ${turn.n}).`, delta: '', done: true });
    };
    const orchestrator = await runtime.start({ agent: 'opencode', projectId: project.id, prompt: 'Orchestrate', permission: 'auto' });
    await quiet(async () => (await sessions()).some((s) => s.agent === 'claude'), `the delegated session (${JSON.stringify(delegatedAnswer)})`);
    const child = (await sessions()).find((s) => s.agent === 'claude')!;
    // The delegated work itself is reported as before: the parent hears it finished.
    await quiet(() => parent.length === 1, 'the parent to hear the work finished');
    expect(parent[0]).toContain('[Kestrel] Your delegated session "Add the average"');
    expect(parent[0]).toContain('Its last message: Added the average.');
    await runtime.idle(child.id);
    await runtime.idle(orchestrator.id);
    return { ...w, parent, author, child, orchestrator };
  }

  it('settles a partial delegated submission without a second client request and refuses replay after reload', async () => {
    const { runtime, workspace, parent, author, child, restarted } = await delegated('findings');
    await runtime.delegation.startReview(child.id);
    const messages = () => runtime.overlay(child.id)!.messages;
    await quiet(() => !!shownReviewEnd(messages()), 'the delegated decision');
    const id = shownReviewEnd(messages())!.end.card!;
    expect(openCardsOf(messages())?.reviews?.[0]?.cardId).toBe(id);
    await runtime.findingActions.fix(child.id, id, ['f1'], {}, { f2: 'Keep this as is.' });
    await runtime.idle(child.id);
    expect(shownReviewEnd(messages())).toBeNull();
    await quiet(() => parent.length === 2, 'a single report to the parent');
    const saved = (await workspace.storedDetail(child.id))!;
    expect(openCardsOf(saved.messages, saved.reviewCards)?.reviews).toBeUndefined();
    const next = await restarted();
    await next.recordFor(child);
    expect(shownReviewEnd(next.overlay(child.id)!.messages)).toBeNull();
    await expect(next.findingActions.fix(child.id, id, ['f1'], {}, { f2: 'Keep this as is.' })).rejects.toThrow(/already/);
    expect(author).toHaveLength(3);
  });

  it('hears nothing of a two-round review with findings until the user decided on them, then once, after the fixing turn, with the outcome', async () => {
    const { runtime, parent, author, child, orchestrator } = await delegated('findings');
    await runtime.delegation.startReview(child.id);
    await quiet(() => runtime.delegation.reviewOf(child.id)?.status === 'done', 'the review to end');
    await runtime.idle(child.id);
    expect(author).toHaveLength(2); // the work, then its answer to round 1: a step of the review
    expect(parent).toHaveLength(1);
    const roundId = runtime.overlay(child.id)!.messages.findLast((m) => m.roundFindings)!.id!;

    // One finding asked for alone: the card still has two undecided, so its turn is a step of the review too.
    await runtime.findingActions.act(child.id, roundId, 'f1', 'fix');
    await quiet(() => author.length === 3, 'the fix turn');
    await runtime.idle(child.id);
    await runtime.idle(orchestrator.id);
    expect(parent).toHaveLength(1);

    // The rest in one message: nothing is left to decide, so the parent hears once, when that turn is done.
    await runtime.findingActions.fix(child.id, roundId, ['f2', 'f3']);
    await quiet(() => parent.length === 2, 'the one report of how the review ended');
    expect(author).toHaveLength(4);
    expect(author[3]).toContain('Please fix these 2 findings');
    expect(parent[1]).toContain('[Kestrel] Your delegated session "Add the average"');
    expect(parent[1]).toContain('finished, and the review of its work by Critic (Codex) is over (2 rounds) with findings: the user asked for 3 to be fixed, and it worked on them');
    expect(parent[1]).toContain('Its last message: Worked on the findings (turn 4).');
    await runtime.idle(child.id);
    await runtime.idle(orchestrator.id);

    // Over and reported: a later fix the user asks for is theirs, as any turn they start.
    await runtime.findingActions.act(child.id, roundId, 'f1', 'restore').catch(() => undefined);
    await runtime.reply(child.id, 'One more thing.');
    await quiet(() => author.length === 5, 'the user\'s own turn');
    await runtime.idle(child.id);
    await runtime.idle(orchestrator.id);
    expect(parent).toHaveLength(2);
  });

  it('hears only after the fix turn when the fix asked for from the review-end card waited in the queue (issue 138)', async () => {
    const { claude, runtime, parent, author, child, orchestrator } = await delegated('findings');
    await runtime.delegation.startReview(child.id);
    await until(() => runtime.delegation.reviewOf(child.id)?.status === 'done' && shownReviewEnd(runtime.overlay(child.id)?.messages) !== null, 'the review to end with its card shown');
    await runtime.idle(child.id);
    const { id: endId } = shownReviewEnd(runtime.overlay(child.id)!.messages)!;
    // The author's agent takes nothing mid-turn: what is sent while it works waits for its turn to end.
    let release: () => void = () => undefined;
    claude.script = async (turn) => {
      author.push(turn.text);
      if (author.length === 3) await new Promise<void>((r) => (release = r));
      turn.emit({ type: 'message', id: `a${turn.n}`, text: `Worked on the findings (turn ${author.length}).`, delta: '', done: true });
    };
    await runtime.reply(child.id, 'Look at the logging too.');
    await until(() => author.length === 3, 'the author to be working');
    expect(await runtime.reviewEnds.act(child.id, endId, 'fix', ['f1'])).toMatchObject({ state: 'closed' });
    expect(author).toHaveLength(3);
    release();
    await until(() => author.length === 4, 'the queued fix to reach the author');
    await until(() => parent.length === 2, 'the one report of how the review ended');
    await runtime.idle(child.id);
    await runtime.idle(orchestrator.id);
    // One report, and it is of the turn that fixed: not of the turn the fix waited behind.
    expect(parent).toHaveLength(2);
    expect(author[3]).toContain('Please fix this finding');
    expect(parent[1]).toContain('Its last message: Worked on the findings (turn 4).');
  });

  it('hears at once on Carry on when only a peer\'s note waits in the idle author\'s queue (issue 138)', async () => {
    const { runtime, parent, author, child, orchestrator } = await delegated('findings');
    await runtime.delegation.startReview(child.id);
    await until(() => runtime.delegation.reviewOf(child.id)?.status === 'done' && shownReviewEnd(runtime.overlay(child.id)?.messages) !== null, 'the review to end with its card shown');
    await runtime.idle(child.id);
    const { id: endId } = shownReviewEnd(runtime.overlay(child.id)!.messages)!;
    // A note to an idle session is kept for its next turn and starts none: it is no step of the review.
    expect(await runtime.note(child.id, 'The branch was renamed.', { sessionId: orchestrator.id, title: 'Orchestrate', body: 'The branch was renamed.', kind: 'note' })).toBe('next-turn');
    const turns = author.length;
    expect(await runtime.reviewEnds.act(child.id, endId, 'close')).toMatchObject({ state: 'closed' });
    await until(() => parent.length === 2, 'the one report of how the review ended');
    expect(parent[1]).toContain('the review of its work by Critic (Codex) is over');
    expect(author).toHaveLength(turns);
    expect(runtime.delegation.reviewOf(child.id)?.reportOwed).toBeUndefined();
    await runtime.idle(orchestrator.id);
  });

  it('sends a finding once when it is asked for from the review-end card and the round card at the same moment (issue 138)', async () => {
    const { runtime, author, child } = await delegated('findings');
    await runtime.delegation.startReview(child.id);
    await until(() => runtime.delegation.reviewOf(child.id)?.status === 'done' && shownReviewEnd(runtime.overlay(child.id)?.messages) !== null, 'the review to end with its card shown');
    await runtime.idle(child.id);
    const { id: endId, end } = shownReviewEnd(runtime.overlay(child.id)!.messages)!;
    const sent = author.length;
    const both = await Promise.allSettled([runtime.reviewEnds.act(child.id, endId, 'fix', ['f1']), runtime.findingActions.fix(child.id, end.card!, ['f1', 'f2'])]);
    // The review-end card marks f1 as asked for before its message goes (saved first, 2026-12-10), so the round card's
    // request finds f1 taken and asks only for f2; either way f1 goes once.
    expect(both[0].status).toBe('fulfilled');
    if (both[1].status === 'rejected') expect(String(both[1].reason)).toContain('That is being sent.');
    else expect(both[1].value.map((f) => f.id)).toEqual(['f1', 'f2']);
    await runtime.idle(child.id);
    expect(author.slice(sent).filter((t) => t.includes('Divides by zero.'))).toHaveLength(1);
  });

  it('hears once, at the end, when a review ends clean after a round the author answered', async () => {
    const { runtime, parent, author, child, orchestrator } = await delegated('clean');
    await runtime.delegation.startReview(child.id);
    await quiet(() => parent.length === 2, 'the one report of how the review ended');
    expect(runtime.delegation.reviewOf(child.id)).toMatchObject({ status: 'done', verdict: 'clean' });
    expect(runtime.delegation.reviewOf(child.id)?.reportOwed).toBeUndefined();
    expect(author).toHaveLength(2);
    expect(parent[1]).toContain('finished, and the review of its work by Critic (Codex) is over (2 rounds): nothing must change.');
    expect(parent[1]).toContain('Its last message: Worked on the findings (turn 2).');
    await runtime.idle(child.id);
    await runtime.idle(orchestrator.id);
    expect(parent).toHaveLength(2);
  });

  it('is not woken by the turn an agreed review waited for: it hears once, when that review is over', async () => {
    const { runtime, parent, author, child, orchestrator } = await delegated('clean');
    // The review was agreed while the child was on a turn (the review card's Start): it starts when the turn ends.
    (runtime as unknown as { reviewsWaiting: Map<string, boolean> }).reviewsWaiting.set(child.id, false);
    await runtime.reply(child.id, 'One more change, please.', {}, { fromAgent: true });
    await until(() => parent.length === 2, 'the one report of how the review ended');
    expect(parent[1]).toContain('the review of its work by Critic (Codex) is over');
    expect(author.length).toBeGreaterThanOrEqual(3);
    await runtime.idle(child.id);
    await runtime.idle(orchestrator.id);
    expect(parent).toHaveLength(2);
  });

  it('hears once when the user carries on from the card that stays, without asking for a fix', async () => {
    const { runtime, parent, child } = await delegated('findings');
    await runtime.delegation.startReview(child.id);
    await quiet(() => runtime.delegation.reviewOf(child.id)?.status === 'done', 'the review to end');
    await runtime.idle(child.id);
    expect(parent).toHaveLength(1);
    const endId = runtime.overlay(child.id)!.messages.find((m) => m.reviewEnd)!.id!;
    await runtime.reviewEnds.act(child.id, endId, 'close');
    await quiet(() => parent.length === 2, 'the one report of how the review ended');
    expect(parent[1]).toContain('with findings: 3 left open: Finding 1 (Divides by zero.); Finding 2 (Logs a secret.); Finding 3 (No test.)');
  });
});

describe('a role started by hand', () => {
  it('runs the typed brief on the role’s agent in this session’s worktree, with no card', async () => {
    const { codex, runtime, project, sessions } = await world();
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the settings page', permission: 'ask' });
    await runtime.idle(session.id);
    const child = await runtime.delegation.startRole(session.id, 'design', '  Make the form look right  ');
    await quiet(() => codex.turns.length === 1, 'the design session');
    const worktree = (await sessions()).find((s) => s.id === session.id)!.worktreePath;
    expect(codex.turns[0]!.options.directory).toBe(worktree);
    // What the user typed is the part, given as the newest of their words with no other brief (shared/user-said.ts).
    expect(codex.turns[0]!.text).toMatch(/^You are doing the Design part of the task of the session "Add the settings page"[\s\S]*The user said[\s\S]*\nMake the form look right\n/);
    expect(codex.turns[0]!.text.endsWith(USER_SAID_ONLY)).toBe(true);
    expect(runtime.recordOf(child.id)?.userSaid?.messages.map((m) => m.text)).toEqual(['Make the form look right']);
    expect(child.agent).toBe('codex');
    expect(runtime.recordOf(child.id)?.guest).toEqual({ hostId: session.id, role: 'design', writes: true });
  });

  it('inherits the saved Auto mode when the host has no live record', async () => {
    const { codex, runtime, project, restarted } = await world();
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add settings', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.shutdown();
    const next = await restarted();
    expect(next.recordOf(session.id)).toBeUndefined();
    await next.whoDoesWhat.set(who);
    await next.delegation.startRole(session.id, 'design', 'Design the form');
    await quiet(() => codex.turns.length === 1, 'the design session');
    expect(codex.turns[0]!.options).toMatchObject({ permission: 'auto', confineShell: true });
  });

  it('is refused, with why, for a role with no agent, an empty brief, a review, and a session still working', async () => {
    const { claude, runtime, project } = await world();
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the settings page', permission: 'auto' });
    await runtime.idle(session.id);
    await expect(runtime.delegation.startRole(session.id, 'build', 'Wire it in')).rejects.toThrow('No agent is set for Build. Choose one in Settings → Models & roles → Who does what.');
    await expect(runtime.delegation.startRole(session.id, 'design', '  ')).rejects.toThrow('Say what the Design part is first.');
    await expect(runtime.delegation.startRole(session.id, 'review', 'Look')).rejects.toThrow('A review is started from the Create pull request form.');
    claude.hold = true;
    await runtime.reply(session.id, 'carry on');
    await expect(runtime.delegation.startRole(session.id, 'design', 'Restyle')).rejects.toThrow(/is still working, and one session writes in a worktree at a time/);
  });
});

describe('a decision left after another session reported', () => {
  it('links the next step to the session whose report the turn was given, and a turn of the user’s own to none', async () => {
    const { claude, codex, runtime, project, sessions } = await world();
    codex.script = (turn) => turn.emit({ type: 'message', id: 'm1', text: 'Two ways to do it: tokens or plain CSS.', delta: '', done: true });
    claude.script = async (turn) => {
      if (turn.text === 'Fix the inputs') await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Restyle the text inputs', role: 'design' }] });
      else await turn.options.tools.nextStep({ recap: 'Design is back.', ask: 'Tokens or plain CSS?', replies: ['Tokens', 'Plain CSS'] });
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Fix the inputs', permission: 'auto' });
    const steps = () => runtime.overlay(session.id)?.messages.flatMap((m) => (m.next ? [m.next] : [])) ?? [];
    await quiet(() => steps().length === 1, 'the next step');
    const guest = (await sessions()).find((s) => s.id !== session.id)!;
    expect(steps()[0]!.about).toEqual([guest.id]);

    await runtime.idle(session.id);
    await runtime.reply(session.id, 'Tokens');
    await quiet(() => steps().length === 2, 'the second next step');
    expect(steps()[1]!.about).toBeUndefined();
  });
});

/** A run of an account workflow (open → CI → merge) led by `lead`, at `at`, held by another computer so nothing here carries its stages out. */
function runOf(lead: string, at: string, data: Record<string, unknown>) {
  const parsed = parseWorkflow({ name: 'Ship a fix', start: 'open', stages: {
    open: { does: { action: 'open-request' }, to: [{ stage: 'ci' }] },
    ci: { does: { action: 'watch-ci' }, to: [{ stage: 'merge' }] },
    merge: { does: { action: 'merge-when-green' }, to: [{ stage: 'end' }] },
  }, limits: { stages: 20, minutes: 600 } }, STORED);
  if (!parsed.ok) throw new Error(parsed.problem);
  const run = newRun({ id: 'run-1', workflow: { id: 'wf-1', version: 1, name: 'Ship a fix' }, def: parsed.workflow, machine: 'elsewhere', lead, project: null, input: { kind: 'you', text: 'Fix it.', session: null } }, Date.now());
  return { ...run, state: 'waiting' as const, at, data: data as never };
}

describe('a pull request the agent opened itself', () => {
  const link = { host: 'github' as const, number: 12, url: 'https://example.test/pr/12', branch: 'b', state: 'open' as const };

  it('offers a review once, and a started one is posted to the pull request when it ends', async () => {
    const { workspace, codex, runtime, project, cards: allCards, posted, notices } = await world();
    // The Autopilot offer (pr-autopilot.md) is raised beside it; these are about the review card.
    const cards = (id: string) => allCards(id).filter((c) => c.kind !== 'autopilot');
    codex.script = (turn) => turn.emit({ type: 'message', id: 'r1', text: 'Read it all.\nVERDICT: NOTHING TO FIX', delta: '', done: true });
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await workspace.recordRequests(session.id, [link]);
    await until(() => cards(session.id).length === 1, 'the offer');
    const card = cards(session.id)[0]!;
    expect(card).toMatchObject({ kind: 'review', title: 'Have Critic (Codex) review this pull request?', state: 'open' });
    expect(card.buttons.map((b) => b.label)).toEqual(['Start review', 'Always start reviews', 'Not now', "Don't ask again"]);
    // Always start reviews is an item of Start review's menu; a client with no menu draws it as a button.
    expect(card.buttons.find((b) => b.id === 'always')).toEqual({ id: 'always', label: 'Always start reviews', menuOf: 'start', choicesOf: 'start' });
    expect(allCards(session.id).find((c) => c.kind === 'autopilot')).toMatchObject({ title: 'Look after pull request #12?', state: 'open' });
    // Seen again by a later lookup: not offered twice.
    await workspace.recordRequests(session.id, [link]);
    expect(cards(session.id)).toHaveLength(1);

    await runtime.suggestions.answer(session.id, card.id, 'start');
    await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
    expect(posted).toEqual([[12, 'github', '**Review by Critic (Codex)** (1 round, run in Kestrel): nothing that must change before this is merged.']]);
    expect(notices(session.id).at(-1)).toMatch(/found nothing that must change before it is merged\. Posted to #12\.$/);
  });

  it('offers nothing for the request a run of the account\'s workflows keeps on its lead, and offers another request on it as usual', async () => {
    const { workspace, runtime, project, cards } = await world();
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await workspace.runs.put(runOf(session.id, 'ci', { request: { number: 12, host: 'github', published: true } }));
    await workspace.recordRequests(session.id, [link]);
    await workspace.background.quiesce();
    expect(cards(session.id)).toEqual([]);
    // A request the run does not keep, on the same session: offered as usual.
    await workspace.recordRequests(session.id, [{ ...link, number: 13, url: 'https://example.test/pr/13' }]);
    await until(() => cards(session.id).some((c) => c.kind === 'review'), 'the offer for the other request');
  });

  it('offers a request opened by hand that a run only found for its Watch CI stage, when the link arrives later', async () => {
    const { workspace, runtime, project, cards } = await world();
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await workspace.runs.put(runOf(session.id, 'ci', { request: { number: 12, host: 'github' } }));
    await workspace.recordRequests(session.id, [link]);
    await until(() => cards(session.id).some((c) => c.kind === 'review'), 'the offer for the request the run only found');
  });

  it('offers a request opened by hand while a run of the account\'s workflows waits at its open stage with nothing published', async () => {
    const { workspace, runtime, project, cards } = await world();
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await workspace.runs.put(runOf(session.id, 'open', {}));
    await workspace.recordRequests(session.id, [link]);
    await until(() => cards(session.id).some((c) => c.kind === 'review'), 'the offer for the request opened by hand');
  });

  it('offers nothing for a request the form made, when nobody reviews, or after "Don’t ask again"', async () => {
    const { workspace, runtime, project, cards: allCards } = await world();
    // The Autopilot offer (pr-autopilot.md) is raised beside it; these are about the review card.
    const cards = (id: string) => allCards(id).filter((c) => c.kind !== 'autopilot');
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    runtime.noteFormRequest(session.id);
    await workspace.recordRequests(session.id, [link]);
    await runtime.idle(session.id);
    expect(cards(session.id)).toEqual([]);

    await workspace.recordRequests(session.id, [{ ...link, number: 13 }]);
    await until(() => cards(session.id).length === 1, 'the offer');
    await runtime.suggestions.answer(session.id, cards(session.id)[0]!.id, 'never');
    expect((await runtime.whoDoesWhat.current()).reviewOffer).toBe(false);
    await workspace.recordRequests(session.id, [{ ...link, number: 14 }]);
    await runtime.idle(session.id);
    expect(cards(session.id).filter((c) => c.state === 'open')).toEqual([]);
  });

  it('asks before a review the agent asked for itself, starts nothing meanwhile, and starts it when the turn ends', async () => {
    const { claude, codex, runtime, project, sessions, cards: allCards } = await world();
    // The Autopilot offer (pr-autopilot.md) is raised beside it; these are about the review card.
    const cards = (id: string) => allCards(id).filter((c) => c.kind !== 'autopilot');
    codex.script = (turn) => turn.emit({ type: 'message', id: 'r1', text: 'VERDICT: NOTHING TO FIX', delta: '', done: true });
    const seen: { told?: string; duringTurn?: number } = {};
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    claude.script = async (turn) => {
      if (turn.text !== 'Add the average') return;
      seen.told = (await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Review my work', role: 'review' }] })).text;
      await held;
      seen.duringTurn = (await sessions()).length;
    };
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await until(() => cards(session.id).length === 1, 'the question');
    expect(seen.told).toMatch(/^The user is being asked whether to have this work reviewed/);
    // The user says yes while the agent is still on its turn: nothing starts under it.
    await runtime.suggestions.answer(session.id, cards(session.id)[0]!.id, 'start');
    expect(cards(session.id)[0]!.line).toBe('Review by Critic (Codex) starts when this turn ends');
    release();
    await until(() => runtime.delegation.reviewOf(session.id) !== null, 'the review to start');
    expect(seen.duringTurn).toBe(1);
    expect(codex.turns).toHaveLength(1);
  });

  it('starts reviews on their own after "Always start reviews", with no question', async () => {
    const { workspace, codex, runtime, project, cards: allCards } = await world();
    // The Autopilot offer (pr-autopilot.md) is raised beside it; these are about the review card.
    const cards = (id: string) => allCards(id).filter((c) => c.kind !== 'autopilot');
    codex.script = (turn) => turn.emit({ type: 'message', id: 'r1', text: 'VERDICT: NOTHING TO FIX', delta: '', done: true });
    const first = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(first.id);
    await workspace.recordRequests(first.id, [link]);
    await until(() => cards(first.id).length === 1, 'the offer');
    await runtime.suggestions.answer(first.id, cards(first.id)[0]!.id, 'always');
    expect((await runtime.whoDoesWhat.current()).reviewAuto).toBe(true);
    expect(cards(first.id)[0]!.line).toMatch(/^Review started: Critic \(Codex\)\. Reviews now start on their own/);

    const second = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the median', permission: 'auto' });
    await runtime.idle(second.id);
    await workspace.recordRequests(second.id, [{ ...link, number: 13 }]);
    await until(() => runtime.delegation.reviewOf(second.id) !== null, 'the second review to start');
    expect(cards(second.id).filter((c) => c.state === 'open')).toEqual([]);
  });

  // Matt, 2026-11-29: the review first, then Autopilot; one decision, on the review card.
  describe('with Autopilot', () => {
    const failing = (): PullRequest => ({ number: 12, title: 'Add the average', state: 'open', checks: 'failing', failedChecks: [{ name: 'lint', url: 'https://ci/lint' }], review: 'none', url: link.url, headSha: '0123456789abcdef0123456789abcdef01234567', baseBranch: 'main', readiness: 'blocked' }) as PullRequest;
    async function withAutopilot() {
      const w = await world();
      const store = new PullRequestStore(() => 0);
      // The review card's own path: the pull request workflow card (pull-requests/workflow.ts) has tests of its own.
      w.runtime.watchRequestAttention(store, false, undefined, false);
      /** Another session whose agent opened a request: its review card. */
      const another = async (prompt: string, number: number) => {
        const session = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt, permission: 'auto' });
        await w.runtime.idle(session.id);
        await store.get(session.id, `k${number}`, async () => ready({ host: 'github' as const, pullRequests: [{ ...failing(), number }] }));
        await w.workspace.recordRequests(session.id, [{ ...link, number }]);
        await until(() => w.cards(session.id).some((c) => c.kind === 'review'), 'the review card');
        return { session, card: w.cards(session.id).find((c) => c.kind === 'review')! };
      };
      return { ...w, store, another, ...(await another('Add the average', 12)) };
    }

    it.each(['fixed', 'open'] as const)('verifies a selected advisory without Autopilot and stops when it is %s in round two', async outcome => {
      const { claude, codex, runtime, session, card, posted } = await withAutopilot();
      codex.script = async turn => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'approve', summary: 'Optional improvement.', findings: [{ brief: 'Check the empty case.', priority: 'low', blocking: false }] });
        else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Checked the fix.', earlier: [{ id: 'f1', status: outcome, note: 'Checked the empty case.' }] });
      };
      const turns = claude.turns.length;
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      const review = () => runtime.delegation.reviewOf(session.id);
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['ask-before-fixing']);
      await quiet(() => !!end(), 'the first round to wait for a decision');
      expect(claude.turns).toHaveLength(turns);
      expect(review()).toMatchObject({ verdict: 'clean', askBeforeFixing: true, round: 1, rounds: 2 });
      expect(posted[0]?.[2]).toContain('nothing that must change');
      await runtime.reviewEnds.act(session.id, end()!.id, 'fix', ['f1']);
      await quiet(() => review()?.round === 2 && review()?.status === 'done', 'the verification round to end');
      expect(review()?.rounds).toBe(2);
      expect(claude.turns).toHaveLength(turns + 1);
      expect(codex.turns).toHaveLength(2);
      if (outcome === 'open') expect(end()?.end.problem).toContain('round limit');
      else expect(end()).toBeNull();
    });

    // A mixed Submit review: one finding asked to be fixed, another answered. The reviewer reads the answer first, and the
    // fix asked for then reaches the author with the feedback (not the decision card again), and is verified on the commit.
    it('sends an explicitly selected fix to the author after the reviewer reads answers given with it', async () => {
      const { claude, codex, runtime, workspace, session, card } = await withAutopilot();
      codex.script = async turn => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two findings.', findings: [
          { brief: 'Handle the empty list.', priority: 'medium', blocking: true },
          { brief: 'Check the wording.', question: 'Which wording?', priority: 'low', blocking: false },
          { brief: 'Rename the helper.', priority: 'low', blocking: false },
        ] });
        // Reading the answers: the fix asked for stays open, the answered one is withdrawn, and one more is opened from the answer.
        else if (turn.n === 2) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Read the answers.', earlier: [
          { id: 'f1', status: 'open', note: 'Return zero for an empty list.' },
          { id: 'f2', status: 'withdrawn', note: 'Answered.' },
          { id: 'f3', status: 'open', note: 'The answer asks for a rename too.' },
        ], findings: [{ brief: 'Document the upstream wording.', priority: 'medium', blocking: true }] });
        else await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Checked the fix. The documentation is still open.', earlier: [
          { id: 'f1', status: 'fixed' },
          { id: 'f4', status: 'open', note: 'The committed guide still uses the old wording.' },
        ] });
      };
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      const review = () => runtime.delegation.reviewOf(session.id);
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['ask-before-fixing']);
      await quiet(() => !!end(), 'the first round to wait for a decision');
      const authorTurns = claude.turns.length;
      await runtime.findingActions.fix(session.id, end()!.end.card!, ['f1'], { f2: 'Use the upstream wording.' });
      await quiet(() => codex.turns.length === 3 && review()?.status === 'done' && end()?.end.rounds === 3, 'the fix to be verified and the new finding to be shown');
      // The reviewer was told which fix was asked for while it read the answer.
      expect(codex.turns[1]?.text).toContain('Use the upstream wording.');
      expect(codex.turns[1]?.text).toContain('asked for these findings to be fixed: f1');
      // The author got the fix asked for, with the feedback; the one opened from the answer was not widened into it.
      expect(claude.turns).toHaveLength(authorTurns + 1);
      const sent = claude.turns.at(-1)!.text;
      expect(sent.match(/Handle the empty list\./g)).toHaveLength(1);
      expect(sent).toContain('Use the upstream wording.');
      expect(sent).not.toContain('Rename the helper.');
      expect(sent).not.toContain('Document the upstream wording.');
      // Verified on the author's committed tree.
      const head = await headCommit((await workspace.state()).sessions.find((s) => s.id === session.id)!.worktreePath!);
      expect(codex.turns[2]?.text).toContain(`Verify the committed tree at ${head}`);
      expect(review()?.verification?.ids).toEqual(['f1']);
      expect(review()?.pending).toBe(true);
      const round = runtime.overlay(session.id)?.messages.find((message) => message.id === end()?.end.card)?.roundFindings;
      expect(round?.findings).toEqual([expect.objectContaining({ id: 'f4', brief: 'Document the upstream wording.' })]);
    });

    it('asks on the review card; ticked, it is on at once, holds through the review’s rounds, then takes over', async () => {
      const { claude, codex, runtime, workspace, session, card, cards } = await withAutopilot();
      expect(card.buttons[0]!.toggles).toEqual([
        { id: 'ask-before-fixing', label: 'Ask me before fixing findings', checked: false },
        { id: 'autopilot', label: 'Then hand it to Autopilot', checked: false },
        { id: 'merge', label: 'Merge it when it is green', checked: false, under: 'autopilot' },
        { id: 'watch', label: 'Watch the main pipeline after merging', checked: false, under: 'autopilot' },
      ]);
      // Always start reviews, in Start review's menu, answers with the same ticks.
      expect(card.buttons.find((b) => b.id === 'always')).toMatchObject({ menuOf: 'start', choicesOf: 'start' });
      // One decision: Autopilot's own card is not raised beside it.
      expect(cards(session.id).some((c) => c.kind === 'autopilot')).toBe(false);

      let release: () => void = () => undefined;
      const reading = new Promise<void>((resolve) => (release = resolve));
      codex.script = async (turn) => {
        const tools = turn.options.tools;
        if (turn.n === 1) {
          await reading;
          await tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
        } else await tools.postReview({ verdict: 'approve', summary: 'Fixed.', earlier: [{ id: 'f1', status: 'fixed' }], findings: [] });
        turn.emit({ type: 'message', id: `r${turn.n}`, text: turn.n === 1 ? 'VERDICT: FIX FIRST' : 'VERDICT: NOTHING TO FIX', delta: '', done: true });
      };
      const reviewActiveAtTurnStart: boolean[] = [];
      claude.script = (turn) => {
        if (turn.n === 1) return;
        reviewActiveAtTurnStart.push(runtime.reviewUnderWay(session.id));
        turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Guarded the division.', delta: '', done: true });
      };
      const answered = await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot']);
      expect(answered.line).toBe('Review started: Critic (Codex). Autopilot takes over when it is done');
      expect(await workspace.autopilot(session.id)).toMatchObject({ number: 12, merge: false, rounds: 0 });

      // The reviewer reads while the author is idle and the checks have failed: Autopilot sends no round of its own.
      await until(() => codex.turns.length === 1, 'the reviewer to be reading');
      await runtime.autopilot!.look();
      const autopilotRounds = () => claude.turns.filter((t) => t.text.startsWith('Autopilot, round'));
      expect(autopilotRounds()).toEqual([]);
      release();
      await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
      expect((await workspace.autopilot(session.id))?.stopped).toBeUndefined();

      // Over, the author idle: Autopilot steps on what the request shows now, with its own first round.
      await quiet(() => autopilotRounds().length === 1, 'Autopilot’s first round');
      expect(autopilotRounds()[0]!.text).toMatch(/^Autopilot, round 1 of 3: #12/);
      // The review held through the author's reply and had ended when Autopilot took over.
      expect(reviewActiveAtTurnStart).toEqual([true, false]);
    });

    it('holds Merge on an approving review with an advisory finding until the user continues without fixes', async () => {
      const { runtime, workspace, codex, session, card, store } = await withAutopilot();
      const merge = vi.spyOn(mergeApi, 'mergeWhenGreen').mockResolvedValue(undefined);
      const green: PullRequest = { ...failing(), checks: 'passing', readiness: 'ready', failedChecks: [] };
      await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [green] }), true);
      codex.script = async (turn) => {
        await turn.options.tools.postReview({ verdict: 'approve', summary: 'No required changes.', findings: [{ brief: 'Improve the error message.', question: 'Use the existing wording?', blocking: false, priority: 'low' }] });
      };
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      const end = () => runtime.overlay(session.id)!.messages.find((m) => m.reviewEnd?.state === 'open');
      await quiet(() => !!end(), 'the advisory finding decision');
      expect(runtime.reviewUnderWay(session.id)).toBe(true);
      await runtime.autopilot!.look();
      expect(merge).not.toHaveBeenCalled();
      await runtime.reviewEnds.act(session.id, end()!.id!, 'close');
      await quiet(() => !runtime.reviewUnderWay(session.id), 'the decision to release Autopilot');
      await runtime.autopilot!.look();
      expect(merge).toHaveBeenCalledTimes(1);
      merge.mockRestore();
      expect((await workspace.autopilot(session.id))?.merge).toBe(true);
    });

    it('lets a run\'s Autopilot merge only while its run is at the merge stage, whatever merge it was kept with', async () => {
      const { runtime, workspace, session, store } = await withAutopilot();
      const merge = vi.spyOn(mergeApi, 'mergeWhenGreen').mockResolvedValue(undefined);
      try {
        const green: PullRequest = { ...failing(), checks: 'passing', readiness: 'ready', failedChecks: [] };
        await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [green] }), true);
        // Kept with Merge on (by the old Watch CI) while its run still waits at CI.
        await workspace.runs.put(runOf(session.id, 'ci', { request: { number: 12, host: 'github' } }));
        await runtime.autopilot!.turnOn(session.id, { merge: true, watch: false }, 12, undefined, 'run-1');
        await runtime.autopilot!.look();
        expect(merge).not.toHaveBeenCalled();
        await workspace.runs.put(runOf(session.id, 'merge', { request: { number: 12, host: 'github' } }));
        await runtime.autopilot!.look();
        expect(merge).toHaveBeenCalledTimes(1);
        // The merge's last look before the host write is one snapshot of the pilot that is merging and its run.
        const [, , , , , pilotRun, allowed] = merge.mock.calls[0]!;
        const last = () => mergeApi.finalMergeCheck(workspace, session.id, pilotRun!, allowed);
        expect(await last()).toBe(true);
        await workspace.runs.put({ ...runOf(session.id, 'merge', { request: { number: 12, host: 'github' } }), state: 'stopped' as const });
        expect(await last()).toBe(false);
        await workspace.runs.put({ ...runOf(session.id, 'merge', { request: { number: 12, host: 'github' } }), state: 'paused' as const });
        expect(await last()).toBe(false);
        await workspace.runs.put(runOf(session.id, 'merge', { request: { number: 12, host: 'github' } }));
        expect(await last()).toBe(true);
        // The pilot that is merging turned off, its run still at the merge: its record keeps the run, and it is held.
        const merging = (await workspace.autopilot(session.id))!;
        await workspace.setAutopilot(session.id, { ...merging, merge: false });
        expect(await last()).toBe(false);
        await workspace.setAutopilot(session.id, merging);
        expect(await last()).toBe(true);
        await runtime.autopilot!.turnOff(session.id, 'Turned off by the user');
        expect(await last()).toBe(false);
        // Replaced by a pilot nobody's run turned on: the check answers only for the one that is merging.
        await runtime.autopilot!.turnOn(session.id, { merge: true, watch: false }, 12);
        expect(await last()).toBe(false);
      } finally {
        merge.mockRestore();
      }
    });

    it.each(['clarification', 'edit', 'unresolvable'])('lets the reviewer interpret findings-card feedback: %s', async (outcome) => {
      const { runtime, workspace, claude, codex, session, card, store } = await withAutopilot();
      const headSha = await headCommit((await workspace.state()).sessions.find((s) => s.id === session.id)!.worktreePath!);
      await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), headSha, readiness: 'ready', failedChecks: [], checks: 'passing' }] }), true);
      const merge = vi.spyOn(mergeApi, 'mergeWhenGreen').mockResolvedValue(undefined);
      try {
        codex.script = async (turn) => {
          if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'approve', summary: 'One question.', findings: [{ brief: 'Check the wording.', question: 'Which wording?', priority: 'low', blocking: false }] });
          else if (turn.n === 2 && outcome !== 'clarification') await turn.options.tools.postReview({ verdict: 'request_changes', summary: outcome === 'edit' ? 'Update the wording.' : 'Upstream owns the wording.\nFIX UNAVAILABLE', earlier: [{ id: 'f1', status: 'open', note: 'The error path still uses the old wording.' }] });
          else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Resolved.', earlier: [{ id: 'f1', status: turn.n === 2 ? 'withdrawn' : 'fixed' }] });
        };
        await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
        const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
        await quiet(() => !!end(), 'the decision card');
        const reply = 'Use the upstream wording.';
        if (outcome === 'clarification') {
          const cardId = end()!.end.card!;
          await runtime.findingActions.act(session.id, cardId, 'f1', 'answer', reply);
          const storedReview = (await workspace.storedDetail(session.id))?.reviewCards?.[cardId];
          expect(storedReview?.roundFindings?.findings[0]?.answer).toBe(reply);
        }
        else await runtime.findingActions.fix(session.id, end()!.end.card!, [], {}, { f1: reply });
        await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the reviewer to resolve the response');
        expect(codex.turns[1]?.text).toContain(reply);
        expect(codex.turns.length).toBe(outcome === 'edit' ? 3 : 2);
        if (outcome === 'edit') expect(claude.turns.at(-1)?.text).toContain(reply);
        await runtime.autopilot!.look();
        if (outcome === 'unresolvable') {
          expect((await workspace.autopilot(session.id))?.stopped?.why).toContain('Upstream owns the wording');
          expect(merge).not.toHaveBeenCalled();
        } else {
          expect(merge).toHaveBeenCalledWith(workspace, store, session.id, 12, headSha, expect.any(String), expect.any(Function), expect.any(Function));
        }
      } finally {
        merge.mockRestore();
      }
    });

    it('refuses an answer in a draft workflow while the request lacks the session’s latest commit, then lets the reviewer read it', async () => {
      const w = await world();
      const store = new PullRequestStore(() => 0);
      w.runtime.watchRequestAttention(store, false, undefined, false);
      const { runtime, workspace, codex } = w;
      codex.script = async (turn) => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'approve', summary: 'One question.', findings: [{ brief: 'Check the wording.', question: 'Which wording?', priority: 'low', blocking: false }] });
        else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Resolved.', earlier: [{ id: 'f1', status: 'withdrawn' }] });
      };
      const session = await runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Add the average', permission: 'auto' });
      await runtime.idle(session.id);
      const head = await headCommit((await workspace.state()).sessions.find((s) => s.id === session.id)!.worktreePath!);
      const onRequest = (headSha: string) => store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), state: 'draft', headSha }] }), true);
      await onRequest(failing().headSha!);
      const review = await runtime.delegation.startReview(session.id, { mergeAfterReview: true });
      await workspace.setPRWorkflow(session.id, { choices: { order: 'draft', ci: true, merge: true, pipeline: false, complete: false }, index: 1, status: 'working', line: '', number: 12, host: 'github', reviewerId: review.reviewerId });
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      await quiet(() => !!end(), 'the decision card');

      // The draft is behind this checkout: nothing is sent, and the decision still waits.
      await expect(runtime.findingActions.fix(session.id, end()!.end.card!, [], {}, { f1: 'Use the upstream wording.' })).rejects.toThrow('does not have this session’s latest commit');
      expect(codex.turns.length).toBe(1);
      expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ status: 'done', pending: true });
      expect(end()).not.toBeNull();

      await onRequest(head);
      await runtime.findingActions.fix(session.id, end()!.end.card!, [], {}, { f1: 'Use the upstream wording.' });
      await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done' && !runtime.reviewUnderWay(session.id), 'the reviewer to resolve the answer');
      expect(codex.turns[1]?.text).toContain('Use the upstream wording.');
      expect(codex.turns[1]?.text).toContain(head);
      expect(runtime.delegation.reviewOf(session.id)?.verification).toMatchObject({ request: 12, head });

      // Watch CI's run, with nothing but the merge check to carry the sign-off into it: only that commit merges.
      await runtime.idle(session.id);
      const pilot = await runtime.autopilot!.turnOn(session.id, { merge: true, watch: false }, 12);
      expect(await runtime.delegation.mayMerge(session.id, 12, 'moved-since')).toBe(false);
      expect(runtime.delegation.reviewOf(session.id)?.verification).toMatchObject({ runId: pilot.runId, request: 12, head });
    });

    it('holds until the user decided on the findings, and asking for fixes from the round card does not take it back', async () => {
      const { claude, codex, runtime, workspace, session, card, store } = await withAutopilot();
      const publishedHead = await headCommit((await workspace.state()).sessions.find((s) => s.id === session.id)!.worktreePath!);
      const merge = vi.spyOn(mergeApi, 'mergeWhenGreen').mockResolvedValue(undefined);
      let allowVerification!: () => void;
      const verifying = new Promise<void>((resolve) => { allowVerification = resolve; });
      codex.script = async (turn) => {
        if (turn.n === 4) await verifying;
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two problems.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }, { brief: 'No test.', priority: 'low', blocking: false }] });
        else if (turn.n === 4) await turn.options.tools.postReview({ verdict: 'approve', summary: 'Verified both fixes.', earlier: [{ id: 'f1', status: 'fixed' }, { id: 'f2', status: 'fixed' }] });
        else await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Still there.', earlier: [{ id: 'f1', status: 'open', note: turn.n === 3 ? 'The new fallback also divides by zero.' : 'The empty input path still divides by zero.' }, { id: 'f2', status: 'open', note: 'The empty-input regression still lacks a test.' }] });
        turn.emit({ type: 'message', id: `r${turn.n}`, text: 'VERDICT: FIX FIRST', delta: '', done: true });
      };
      claude.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Worked on it.', delta: '', done: true });
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      await quiet(() => runtime.overlay(session.id)!.messages.some((m) => m.reviewEnd?.state === 'open'), 'the review-end card');
      await runtime.idle(session.id);
      // Ended with findings the user has not decided on: still held, so no round and no merge behind the card.
      expect(runtime.delegation.reviewOf(session.id)?.status).toBe('done');
      expect(runtime.reviewUnderWay(session.id)).toBe(true);
      await runtime.autopilot!.look();
      const autopilotRounds = () => claude.turns.filter((t) => t.text.startsWith('Autopilot, round'));
      expect(autopilotRounds()).toEqual([]);

      // Both fixes asked for from the round's own card, in one message: a step of the review, Autopilot stays on.
      const roundId = runtime.overlay(session.id)!.messages.findLast((m) => m.roundFindings)!.id!;
      // The host initially still serves the old request SHA after the author's fix turn.
      await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), checks: 'passing', readiness: 'ready', failedChecks: [] }] }), true);
      const lookup = vi.spyOn(runtime, 'pushedRequestHead');
      await runtime.findingActions.fix(session.id, roundId, ['f1', 'f2']);
      expect((await workspace.autopilot(session.id))?.merge).toBe(true);
      expect((await workspace.autopilot(session.id))?.stopped).toBeUndefined();
      expect(runtime.autopilot!.isOn(session.id)).toBe(true);
      await until(() => lookup.mock.settledResults.some((r) => r.type === 'fulfilled' && r.value === failing().headSha), 'the stale host lookup');
      expect(runtime.delegation.reviewOf(session.id)?.status).toBe('answering');
      expect(runtime.reviewUnderWay(session.id)).toBe(true);
      expect((await workspace.autopilot(session.id))?.stopped).toBeUndefined();
      await runtime.autopilot!.look();
      expect(merge).not.toHaveBeenCalled();
      await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), headSha: publishedHead }] }), true);
      await until(() => codex.turns.length === 4, 'the reviewer to inspect the second fix');
      expect(claude.turns.at(-1)!.text).toContain('The new fallback also divides by zero.');
      expect(claude.turns.at(-1)!.text).not.toContain('No test.');
      const headSha = runtime.delegation.reviewOf(session.id)!.verification!.head;
      const request: PullRequest = { ...failing(), headSha, readiness: 'ready', failedChecks: [], checks: 'passing' };
      const checks = (state: PullRequest['checks']) => store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...request, checks: state }] }), true);
      await checks('passing');
      await runtime.autopilot!.look();
      expect(merge).not.toHaveBeenCalled();
      await checks('running');
      allowVerification();
      // An unsuccessful verification gets another fix turn. Only the same reviewer's sign-off releases the hold.
      await quiet(() => !runtime.reviewUnderWay(session.id), 'the hold to end');
      expect(codex.turns.length).toBe(4);
      const verification = runtime.delegation.reviewOf(session.id)?.verification;
      expect(await runtime.delegation.mayMerge(session.id, 12, verification!.head)).toBe(true);
      expect(await runtime.delegation.mayMerge(session.id, 12, 'old-sha')).toBe(false);
      await runtime.idle(session.id);
      await runtime.autopilot!.look();
      expect(merge).not.toHaveBeenCalled();
      await checks('passing');
      await runtime.autopilot!.look();
      expect(merge).toHaveBeenCalledWith(workspace, store, session.id, 12, headSha, expect.any(String), expect.any(Function), expect.any(Function));
      merge.mockRestore();
    });

    it.each(['unavailable', 'unpushed', 'limit', 'repeat', 'retry', 'dismiss', 'partial', 'new-only', 'mixed-feedback'])('handles Autopilot when fix verification reaches %s', async (ending) => {
      const newOnly = ending === 'new-only' || ending === 'mixed-feedback';
      const repeats = newOnly || ['repeat', 'retry', 'dismiss', 'partial'].includes(ending);
      const { runtime, workspace, claude, codex, session, card, store, restarted } = await withAutopilot();
      if (ending === 'limit' || repeats) {
        const headSha = await headCommit((await workspace.state()).sessions.find((s) => s.id === session.id)!.worktreePath!);
        await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), checks: 'running', failedChecks: [], headSha }] }), true);
      }
      if (ending === 'unpushed') {
        const read = runtime.pushedRequestHead.bind(runtime);
        vi.spyOn(runtime, 'pushedRequestHead').mockImplementationOnce(async (...args) => {
          const head = await read(...args);
          // Expire the same grace window without keeping the suite asleep for two minutes.
          const expired = Date.now() + NO_PUSH_GRACE_MS;
          const clock = vi.spyOn(Date, 'now').mockImplementationOnce(() => {
            clock.mockRestore();
            return expired;
          });
          return head;
        });
      }
      await workspace.reviewRounds.set(newOnly || ending === 'retry' ? 2 : repeats ? 3 : 1);
      codex.script = async (turn) => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'approve', summary: 'Optional fix.', findings: [{ brief: 'Improve the error message.', priority: 'low', blocking: false }] });
        else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Still open.',
          ...(turn.n === 3 && (newOnly || ending === 'dismiss' || ending === 'partial') ? { findings: [{ brief: 'Add a test.', priority: 'low', blocking: false }] } : {}), earlier: [{ id: 'f1', status: 'open', note: 'The error path still uses the old wording.' }] });
      };
      claude.script = (turn) => turn.emit({ type: 'message', id: 'fix', text: ending !== 'unavailable' ? 'Fixed the message.' : 'The upstream library owns the message.\nFIX UNAVAILABLE', delta: '', done: true });
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      await quiet(() => !!end(), 'the decision card');
      const before = claude.turns.length;
      await runtime.reviewEnds.act(session.id, end()!.id, 'fix', ['f1']);
      if (repeats) {
        await quiet(() => end()?.end.rounds === 3, 'the repeated finding to await a decision');
        expect((await workspace.autopilot(session.id))?.stopped).toBeUndefined();
        expect(await runtime.delegation.mayMerge(session.id, 12, 'next-head')).toBe(false);
      } else {
        await quiet(async () => !!(await workspace.autopilot(session.id))?.stopped, 'Autopilot to disengage');
        expect((await workspace.autopilot(session.id))?.stopped?.why).toContain(ending === 'limit' ? 'round limit' : ending === 'unpushed' ? 'not been pushed' : 'committed fix');
      }
      expect(codex.turns).toHaveLength(repeats ? 3 : ending === 'limit' ? 2 : 1);
      if (repeats) {
        expect(claude.turns).toHaveLength(before + 2);
        const repeated = end()!.end.card!;
        const round = runtime.overlay(session.id)!.messages.find(m => m.id === repeated)!.roundFindings!;
        expect(round.repeated).toEqual(['f1']);
        expect(round.findings[0]?.fixAsked).toBeUndefined();
        if (newOnly) {
          // A comment on the repeat is not a request to fix it.
          const comments: Record<string, string> = ending === 'mixed-feedback' ? { f1: 'Leaving this as is.' } : {};
          expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ round: 3, rounds: 3 });
          await runtime.findingActions.fix(session.id, repeated, ['f2'], {}, comments);
          expect((await workspace.autopilot(session.id))?.stopped?.why).toContain('round limit');
          expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ round: 3, rounds: 3 });
          expect(codex.turns).toHaveLength(3);
          return;
        }
        if (ending !== 'repeat') {
          const id = ending === 'retry' ? 'f1' : 'f2';
          if (ending === 'dismiss') await runtime.findingActions.act(session.id, repeated, 'f1', 'dismiss');
          codex.script = async turn => {
            await turn.options.tools.postReview({ verdict: 'approve', summary: 'Verified.', earlier: [{ id, status: 'fixed' }] });
          };
          await runtime.findingActions.fix(session.id, repeated, [id]);
          await expect(runtime.findingActions.fix(session.id, repeated, [id])).rejects.toThrow(/already/);
          await quiet(() => runtime.delegation.reviewOf(session.id)?.round === 4 && runtime.delegation.reviewOf(session.id)?.status === 'done', 'verification to finish');
          expect(claude.turns).toHaveLength(before + 3);
          const verified = runtime.delegation.reviewOf(session.id)!;
          if (ending === 'partial') {
            await quiet(() => end()?.end.rounds === 4, 'the outstanding decision');
            expect(await runtime.delegation.mayMerge(session.id, 12, verified.verification!.head)).toBe(false);
            await runtime.reviewEnds.act(session.id, end()!.id, 'close');
          } else expect(verified.verdict).toBe('clean');
          await quiet(() => !runtime.reviewUnderWay(session.id), 'the decision to settle');
          expect(await runtime.delegation.mayMerge(session.id, 12, verified.verification!.head)).toBe(true);
          return;
        }
      }
      if (!repeats) await runtime.autopilot!.turnOn(session.id, { merge: true, watch: false }, 12);
      await runtime.reviewEnds.act(session.id, end()!.id, 'close');
      if (ending === 'repeat') {
        const checked = runtime.delegation.reviewOf(session.id)!;
        const owner = (await workspace.state()).sessions.find(s => s.id === session.id)!;
        await expect(runtime.delegation.resumeReview(owner, checked, 12)).rejects.toThrow(/already checked/);
        expect(codex.turns).toHaveLength(3);
        expect(await runtime.delegation.mayMerge(session.id, 12, checked.verification!.head)).toBe(true);
        await runtime.saveRecordNow(session.id);
        const next = await restarted();
        await next.recordFor(owner);
        expect(next.delegation.reviewOf(session.id)?.reviewerId).toBe(checked.reviewerId);
        expect(await next.delegation.mayMerge(session.id, 12, checked.verification!.head)).toBe(true);
        codex.script = async turn => {
          await turn.options.tools.postReview({ verdict: 'approve', summary: 'Verified.' });
        };
        await runtime.delegation.startReview(session.id);
        await quiet(() => !runtime.reviewUnderWay(session.id), 'a fresh review to finish');
        expect(runtime.delegation.reviewOf(session.id)?.verdict).toBe('clean');
        await runtime.autopilot!.turnOn(session.id, { merge: true, watch: false }, 12);
      }
      expect(await runtime.delegation.mayMerge(session.id, 12, 'next-head')).toBe(true);
      expect((await workspace.autopilot(session.id))?.stopped).toBeUndefined();

    });

    // Seen on "Bearings header width inconsistent across views": after the author could not provide a committed fix, the
    // card came back as it was, with Fix requested on the findings and no way to ask again.
    it('reopens the findings a failed fix was for, says why, holds the merge and lets the user ask again', async () => {
      const { runtime, claude, codex, session, card } = await withAutopilot();
      codex.script = async (turn) => {
        await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two findings.', findings: [
          { brief: 'Improve the error message.', priority: 'medium', blocking: true },
          { brief: 'Add a test.', priority: 'low', blocking: false },
        ] });
      };
      claude.script = (turn) => turn.emit({ type: 'message', id: 'fix', text: 'The upstream library owns the message.\nFIX UNAVAILABLE', delta: '', done: true });
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      await quiet(() => !!end(), 'the decision card');
      const cardId = end()!.end.card!;
      const finding = (id: string) => runtime.overlay(session.id)!.messages.find((m) => m.id === cardId)!.roundFindings!.findings.find((f) => f.id === id)!;
      const turns = claude.turns.length;
      await runtime.reviewEnds.act(session.id, end()!.id, 'fix', ['f1']);
      await quiet(() => end()?.end.problem !== undefined, 'the failed fix');
      // The explanation, the unresolved findings, no stale Fix requested, and the merge held.
      expect(end()!.end.problem).toContain('could not provide a committed fix');
      expect(end()!.end.card).toBe(cardId);
      expect(finding('f1')).toMatchObject({ brief: 'Improve the error message.' });
      expect(finding('f1').fixAsked).toBeUndefined();
      expect(finding('f1').dismissed).toBeFalsy();
      expect(finding('f2').fixAsked).toBeUndefined();
      expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ status: 'done', pending: true });
      expect(await runtime.delegation.mayMerge(session.id, 12, 'next-head')).toBe(false);
      // Asking again reaches the author.
      claude.script = (turn) => turn.emit({ type: 'message', id: 'fix2', text: 'Fixed the message.', delta: '', done: true });
      await runtime.findingActions.fix(session.id, cardId, ['f1']);
      await quiet(() => claude.turns.length === turns + 2, 'the fix asked for again');
      expect(claude.turns.at(-1)!.text).toContain('Improve the error message.');
      expect(finding('f1').fixAsked).toBe(true);
    });

    // Seen on "Fix runner token’s active Hiera path": two fixes asked for, one committed and one out of the author's
    // reach. The whole verification was dropped and both findings came back as they were.
    it('verifies what was committed when the author says one of several fixes cannot be made', async () => {
      const { runtime, workspace, claude, codex, session, card, store } = await withAutopilot();
      await workspace.reviewRounds.set(1);
      const worktree = (await workspace.state()).sessions.find((s) => s.id === session.id)!.worktreePath!;
      codex.script = async (turn) => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two findings.', findings: [
          { brief: 'Improve the error message.', priority: 'medium', blocking: true },
          { brief: 'Add a test.', priority: 'low', blocking: false },
        ] });
        else await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One fixed.', earlier: [
          { id: 'f1', status: 'open', note: 'The upstream library owns the message, as the author says.' },
          { id: 'f2', status: 'fixed' },
        ] });
      };
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      await quiet(() => !!end(), 'the decision card');
      const first = end()!.id;
      claude.script = async (turn) => {
        execFileSync('git', ['-C', worktree, 'commit', '--allow-empty', '-m', 'Add the test'], { stdio: 'ignore' });
        const headSha = await headCommit(worktree);
        await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), checks: 'running', failedChecks: [], headSha }] }), true);
        turn.emit({ type: 'message', id: 'fix', text: 'Added the test. The upstream library owns the message.\nFIX UNAVAILABLE', delta: '', done: true });
      };
      const turns = claude.turns.length;
      await runtime.reviewEnds.act(session.id, first, 'fix', ['f1', 'f2']);
      await quiet(() => end()?.end.problem !== undefined, 'the checked fix');
      // The reviewer looked at the commit; only what it left open is back, with why, and the author is not asked again.
      expect(codex.turns).toHaveLength(2);
      expect(claude.turns).toHaveLength(turns + 1);
      expect(end()!.id).not.toBe(first);
      expect(end()!.end.problem).toBe('The author said it cannot fix Finding 1. Its last message says why.');
      const round = runtime.overlay(session.id)!.messages.find((m) => m.id === end()!.end.card)!.roundFindings!;
      expect(round.findings.map((f) => f.id)).toEqual(['f1']);
      expect(round.findings[0]!.fixAsked).toBeUndefined();
      expect(round.earlier).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'f2', status: 'fixed' })]));
      expect(await runtime.delegation.mayMerge(session.id, 12, await headCommit(worktree))).toBe(false);
    });

    // Seen at work: the fix belonged in another project. The author is told to give it to a session there; the reviewer
    // waits for that session, then weighs the author's report instead of the same card coming back.
    it('waits for a session in another project that the author gave the fix to, then has the reviewer weigh its report', async () => {
      const { runtime, workspace, claude, codex, session, card, store, notices } = await withAutopilot();
      await runtime.registerProject(makeRepo(), 'site');
      await workspace.reviewRounds.set(1);
      const headSha = await headCommit((await workspace.state()).sessions.find((s) => s.id === session.id)!.worktreePath!);
      await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), checks: 'running', failedChecks: [], headSha }] }), true);
      codex.script = async (turn) => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One finding.', findings: [{ brief: 'Improve the error message.', priority: 'medium', blocking: true }] });
        else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed upstream.', earlier: [{ id: 'f1', status: 'withdrawn', note: 'The message now comes from site, where it was fixed.' }] });
      };
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      await quiet(() => !!end(), 'the decision card');
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let given = false;
      claude.script = async (turn) => {
        if (turn.text.includes('Please fix')) {
          expect(turn.text).toContain('give it to the session that owns that work');
          await turn.options.tools.delegate({ tasks: [{ project: 'site', brief: 'Fix the upstream wording', title: 'Upstream wording' }] });
        } else if (!given && turn.text.includes('Fix the upstream wording')) {
          given = true;
          await gate;
          turn.emit({ type: 'message', id: 'there', text: 'Fixed in abc1234.', delta: '', done: true });
        } else turn.emit({ type: 'message', id: 'told', text: 'The fix was made in site by "Upstream wording", in abc1234.', delta: '', done: true });
      };
      await runtime.reviewEnds.act(session.id, end()!.id, 'fix', ['f1']);
      await until(() => notices(session.id).some((n) => n.includes('has finished the fix it was given')), 'the reviewer to wait for the other session');
      expect(codex.turns).toHaveLength(1);
      release();
      await quiet(() => runtime.delegation.reviewOf(session.id)?.round === 2 && runtime.delegation.reviewOf(session.id)?.status === 'done', 'the reviewer to weigh the report');
      expect(codex.turns).toHaveLength(2);
      expect(codex.turns[1]!.text).toContain('The fix was made in site');
      expect(codex.turns[1]!.text).toContain('made no new commit here');
      expect(runtime.delegation.reviewOf(session.id)?.verdict).toBe('clean');
      expect(end()).toBeNull();
    });

    it('has the reviewer check a fix made in another project when the author says another fix cannot be made', async () => {
      const { runtime, workspace, claude, codex, session, card, store } = await withAutopilot();
      await runtime.registerProject(makeRepo(), 'site');
      await workspace.reviewRounds.set(1);
      const headSha = await headCommit((await workspace.state()).sessions.find((s) => s.id === session.id)!.worktreePath!);
      await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), checks: 'running', failedChecks: [], headSha }] }), true);
      codex.script = async (turn) => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Two findings.', findings: [
          { brief: 'Improve the error message.', priority: 'medium', blocking: true },
          { brief: 'Fix the upstream wording.', priority: 'low', blocking: false },
        ] });
        else await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One fixed elsewhere.', earlier: [
          { id: 'f1', status: 'open', note: 'Nobody the author can reach owns the message.' },
          { id: 'f2', status: 'withdrawn', note: 'Fixed in site, where the wording comes from.' },
        ] });
      };
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      await quiet(() => !!end(), 'the decision card');
      let given = false;
      claude.script = async (turn) => {
        if (turn.text.includes('Please fix')) await turn.options.tools.delegate({ tasks: [{ project: 'site', brief: 'Fix the upstream wording there', title: 'Upstream wording' }] });
        else if (!given && turn.text.includes('Fix the upstream wording there')) {
          given = true;
          turn.emit({ type: 'message', id: 'there', text: 'Fixed in abc1234.', delta: '', done: true });
        } else turn.emit({ type: 'message', id: 'told', text: 'Finding 2 was fixed in site by "Upstream wording", in abc1234. Finding 1 has no owner.\nFIX UNAVAILABLE', delta: '', done: true });
      };
      await runtime.reviewEnds.act(session.id, end()!.id, 'fix', ['f1', 'f2']);
      await quiet(() => end()?.end.problem !== undefined, 'the checked answer');
      // No commit here, and one fix declared unavailable: the reviewer still weighs the fix made elsewhere.
      expect(codex.turns).toHaveLength(2);
      expect(codex.turns[1]!.text).toContain('made no new commit here');
      expect(end()!.end.problem).toBe('The author said it cannot fix Finding 1. Its last message says why.');
      const round = runtime.overlay(session.id)!.messages.find((m) => m.id === end()!.end.card)!.roundFindings!;
      expect(round.findings.map((f) => f.id)).toEqual(['f1']);
    });

    /** A review with one finding waiting for the user's decision, verified once a fix is asked for. */
    async function oneFinding(before?: (w: Awaited<ReturnType<typeof withAutopilot>>) => Promise<void>) {
      const w = await withAutopilot();
      await before?.(w);
      await w.runtime.registerProject(makeRepo(), 'site');
      await w.workspace.reviewRounds.set(1);
      const headSha = await headCommit((await w.workspace.state()).sessions.find((s) => s.id === w.session.id)!.worktreePath!);
      await w.store.get(w.session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), checks: 'running', failedChecks: [], headSha }] }), true);
      w.codex.script = async (turn) => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One finding.', findings: [{ brief: 'Improve the error message.', priority: 'medium', blocking: true }] });
        else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed upstream.', earlier: [{ id: 'f1', status: 'withdrawn', note: 'The message was fixed where it comes from.' }] });
      };
      await w.runtime.suggestions.answer(w.session.id, w.card.id, 'start', undefined, ['autopilot', 'merge']);
      const end = () => shownReviewEnd(w.runtime.overlay(w.session.id)?.messages);
      // Not `quiet`: a session `before` left at work never goes quiet.
      await until(() => !!end(), 'the decision card');
      const waits = () => w.notices(w.session.id).some((n) => n.includes('has finished the fix it was given'));
      const over = () => quiet(() => w.runtime.delegation.reviewOf(w.session.id)?.round === 2 && w.runtime.delegation.reviewOf(w.session.id)?.status === 'done', 'the reviewer to look again');
      return { ...w, end, waits, over };
    }

    // The session given the fix is done before its report has reached the author: the author's turn ending in between
    // is not its answer (the reviewer would look before the author had read the report).
    it.each(['delegate', 'ask'] as const)('keeps waiting while the report of a fix given by %s is still on its way to the author', async (how) => {
      const w = await oneFinding();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let other = '';
      w.claude.script = async (turn) => {
        if (turn.text === 'Idle') return;
        if (turn.text.includes('Please fix')) {
          if (how === 'delegate') await turn.options.tools.delegate({ tasks: [{ project: 'site', brief: 'Fix the upstream wording', title: 'Upstream wording' }] });
          else await turn.options.tools.askSession({ session: other, message: 'Fix the upstream wording' });
          await gate;
        } else if (turn.text.includes('Fix the upstream wording') && !turn.text.includes('finished')) turn.emit({ type: 'message', id: 'there', text: 'Fixed in abc1234.', delta: '', done: true });
        else turn.emit({ type: 'message', id: 'told', text: 'The fix was made in abc1234 by the other session.', delta: '', done: true });
      };
      if (how === 'ask') {
        other = (await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Idle', permission: 'auto' })).id;
        await w.runtime.idle(other);
      }
      // The report is held in transit until the author's turn has ended and been looked at.
      const deliver = w.runtime.delegation.deliver.bind(w.runtime.delegation);
      let held = false;
      vi.spyOn(w.runtime.delegation, 'deliver').mockImplementation(async (...args) => {
        if (args[0] === w.session.id && !held) {
          held = true;
          release();
          await until(w.waits, 'the author to end its turn while the report is on its way');
          expect(w.codex.turns).toHaveLength(1);
        }
        return deliver(...args);
      });
      await w.runtime.reviewEnds.act(w.session.id, w.end()!.id, 'fix', ['f1']);
      await w.over();
      expect(held).toBe(true);
      expect(w.codex.turns).toHaveLength(2);
      // The reviewer was given the answer the author wrote after reading the report.
      expect(w.codex.turns[1]!.text).toContain('The fix was made in abc1234 by the other session.');
    });

    // The author already had a request running in that session when it queued the fix there. That request's report is
    // not the fix's: the reviewer waits for the turn that does the fix.
    it('keeps waiting when an earlier request of the author\'s to the same session reports while the fix is still queued', async () => {
      const gates: Record<string, () => void> = {};
      const gate = (name: string) => new Promise<void>((resolve) => { gates[name] = resolve; });
      let other = '';
      const w = await oneFinding(async (w0) => {
        w0.claude.midTurn = 'absent';
        w0.claude.script = async (turn) => {
          if (turn.text === 'Idle') return;
          if (turn.text === 'Ask first') await turn.options.tools.askSession({ session: other, message: 'Earlier request' });
          else if (turn.text.includes('Earlier request') && !turn.text.includes('Earlier done')) {
            await gate('earlier');
            turn.emit({ type: 'message', id: 'earlier', text: 'Earlier done.', delta: '', done: true });
          } else if (turn.text.includes('Please fix')) await turn.options.tools.askSession({ session: other, message: 'Fix the upstream wording' });
          else if (turn.text.includes('Fix the upstream wording') && !turn.text.includes('Fixed in abc1234')) {
            await gate('fix');
            turn.emit({ type: 'message', id: 'there', text: 'Fixed in abc1234.', delta: '', done: true });
          } else turn.emit({ type: 'message', id: `told-${turn.n}`, text: turn.text.includes('Fixed in abc1234') ? 'The fix was made in abc1234 by the other session.' : 'Noted the earlier work.', delta: '', done: true });
        };
        other = (await w0.runtime.start({ agent: 'claude', projectId: w0.project.id, prompt: 'Idle', permission: 'auto' })).id;
        await w0.runtime.idle(other);
        await w0.runtime.reply(w0.session.id, 'Ask first');
        await until(() => !!gates.earlier, 'the earlier request to be running there');
        await w0.runtime.idle(w0.session.id);
      });
      const review = () => w.runtime.delegation.reviewOf(w.session.id);
      await w.runtime.reviewEnds.act(w.session.id, w.end()!.id, 'fix', ['f1']);
      await until(w.waits, 'the reviewer to wait while the fix is queued');
      // The earlier request finishes and reports to the author as its asker; the fix only starts now.
      gates.earlier!();
      await until(() => !!gates.fix && w.claude.turns.some((t) => t.text.includes('Earlier done')), 'the earlier report to reach the author and the fix to start');
      await until(() => !!w.runtime.overlay(w.session.id)?.messages.some((m) => m.text === 'Noted the earlier work.'), 'the author to answer the earlier report');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(w.codex.turns).toHaveLength(1);
      expect(review()?.status).toBe('answering');
      gates.fix!();
      await until(() => review()?.round === 2 && review()?.status === 'done', 'the reviewer to look again once the fix reported');
      expect(w.codex.turns).toHaveLength(2);
      expect(w.codex.turns[1]!.text).toContain('The fix was made in abc1234 by the other session.');
    });

    // Two fixes asked of the same session, done there in separate turns: the first one's report settles the first only.
    it('keeps waiting until both of two fixes asked of the same session have reported', async () => {
      const w = await oneFinding();
      const gates: Record<string, () => void> = {};
      const gate = (name: string) => new Promise<void>((resolve) => { gates[name] = resolve; });
      let other = '';
      w.claude.midTurn = 'absent';
      w.claude.script = async (turn) => {
        if (turn.text === 'Idle') return;
        if (turn.text.includes('Please fix')) {
          await turn.options.tools.askSession({ session: other, message: 'Fix the wording' });
          await turn.options.tools.askSession({ session: other, message: 'Fix the test' });
        } else if (turn.text.includes('Fix the wording') && !turn.text.includes('Wording fixed')) {
          await gate('wording');
          turn.emit({ type: 'message', id: 'wording', text: 'Wording fixed in abc1234.', delta: '', done: true });
        } else if (turn.text.includes('Fix the test') && !turn.text.includes('Test fixed')) {
          await gate('test');
          turn.emit({ type: 'message', id: 'test', text: 'Test fixed in def5678.', delta: '', done: true });
        } else turn.emit({ type: 'message', id: `told-${turn.n}`, text: turn.text.includes('Test fixed') ? 'Both fixes were made by the other session.' : 'The wording is fixed; the test is still to come.', delta: '', done: true });
      };
      other = (await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Idle', permission: 'auto' })).id;
      await w.runtime.idle(other);
      const review = () => w.runtime.delegation.reviewOf(w.session.id);
      await w.runtime.reviewEnds.act(w.session.id, w.end()!.id, 'fix', ['f1']);
      await until(() => !!gates.wording && w.waits(), 'the first fix to be running and the reviewer waiting');
      // The first fix reports; the second only starts now.
      gates.wording!();
      await until(() => !!gates.test, 'the second fix to start');
      await until(() => !!w.runtime.overlay(w.session.id)?.messages.some((m) => m.text === 'The wording is fixed; the test is still to come.'), 'the author to answer the first report');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(w.codex.turns).toHaveLength(1);
      expect(review()?.status).toBe('answering');
      gates.test!();
      await until(() => review()?.round === 2 && review()?.status === 'done', 'the reviewer to look again once both reported');
      expect(w.codex.turns).toHaveLength(2);
      expect(w.codex.turns[1]!.text).toContain('Both fixes were made by the other session.');
    });

    it('keeps waiting when the author\'s turn ends while it is being told the user removed the queued fix', async () => {
      const w = await oneFinding();
      const gates: (() => void)[] = [];
      const gate = () => new Promise<void>((resolve) => { gates.push(resolve); });
      let other = '';
      w.claude.script = async (turn) => {
        if (turn.text === 'Stay busy') await gate();
        else if (turn.text.includes('Please fix')) {
          await turn.options.tools.askSession({ session: other, message: 'Fix the upstream wording' });
          await gate();
        } else turn.emit({ type: 'message', id: 'told', text: 'The fix was not made: the user removed it.', delta: '', done: true });
      };
      w.claude.midTurn = 'absent';
      other = (await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Stay busy', permission: 'auto' })).id;
      await until(() => gates.length === 1, 'the other session to be busy');
      await w.runtime.reviewEnds.act(w.session.id, w.end()!.id, 'fix', ['f1']);
      await until(() => gates.length === 2, 'the author to have asked, still on its turn');
      // The cancellation is paused on its way; the author's turn ends meanwhile.
      const deliver = w.runtime.delegation.deliver.bind(w.runtime.delegation);
      let paused = false;
      vi.spyOn(w.runtime.delegation, 'deliver').mockImplementation(async (...args) => {
        if (args[0] === w.session.id && !paused) {
          paused = true;
          gates[1]!();
          await until(w.waits, 'the author\'s turn to end and still wait');
          expect(w.codex.turns).toHaveLength(1);
          expect(w.runtime.delegation.reviewOf(w.session.id)?.status).toBe('answering');
        }
        return deliver(...args);
      });
      const queued = w.runtime.recordOf(other)!.queue.items.find((m) => m.from?.sessionId === w.session.id)!;
      await w.runtime.removeQueued(other, queued.id);
      await until(() => w.runtime.delegation.reviewOf(w.session.id)?.round === 2 && w.runtime.delegation.reviewOf(w.session.id)?.status === 'done', 'the reviewer to look again');
      expect(paused).toBe(true);
      // The reviewer got the answer the author wrote after hearing of the removal.
      expect(w.codex.turns[1]!.text).toContain('The fix was not made: the user removed it.');
      gates[0]!();
    });

    // The other order: the report starts the author's turn, and that turn ends while the delivery is still returning.
    // Nothing is owed by then, so that end is the answer; no later turn is needed to look again.
    it.each(['delegate', 'ask'] as const)('takes the author\'s answer when its turn on the report of a fix given by %s ends before the delivery returns', async (how) => {
      const w = await oneFinding();
      let other = '';
      w.claude.script = async (turn) => {
        if (turn.text === 'Idle') return;
        if (turn.text.includes('Please fix')) {
          if (how === 'delegate') await turn.options.tools.delegate({ tasks: [{ project: 'site', brief: 'Fix the upstream wording', title: 'Upstream wording' }] });
          else await turn.options.tools.askSession({ session: other, message: 'Fix the upstream wording' });
        } else if (turn.text.includes('Fix the upstream wording') && !turn.text.includes('finished')) {
          // Not before the author's own turn has ended: the report then starts a turn of its own.
          await until(w.waits, 'the author to end its turn first');
          turn.emit({ type: 'message', id: 'there', text: 'Fixed in abc1234.', delta: '', done: true });
        } else turn.emit({ type: 'message', id: 'told', text: 'The fix was made in abc1234 by the other session.', delta: '', done: true });
      };
      if (how === 'ask') {
        other = (await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Idle', permission: 'auto' })).id;
        await w.runtime.idle(other);
      }
      const drain = w.runtime.delegation.drainInbox.bind(w.runtime.delegation);
      let ended = false;
      vi.spyOn(w.runtime.delegation, 'drainInbox').mockImplementation(async (...args) => {
        const result = await drain(...args);
        if (args[0] === w.session.id && !ended && w.claude.turns.some((t) => t.text.includes('finished') || t.text.includes('Fixed in abc1234'))) {
          // The turn the report started has ended before the delivery that started it returns.
          await until(async () => !!w.runtime.overlay(w.session.id)?.messages.some((m) => m.text === 'The fix was made in abc1234 by the other session.')
            && (await w.workspace.state()).sessions.find((s) => s.id === w.session.id)?.state !== 'running', 'the author to answer');
          // Time for that turn's end to be looked at, without waiting on anything this delivery itself holds up.
          await new Promise((resolve) => setTimeout(resolve, 50));
          ended = true;
        }
        return result;
      });
      await w.runtime.reviewEnds.act(w.session.id, w.end()!.id, 'fix', ['f1']);
      await w.over();
      expect(ended).toBe(true);
      expect(w.codex.turns).toHaveLength(2);
      expect(w.codex.turns[1]!.text).toContain('The fix was made in abc1234 by the other session.');
    });

    it('stops waiting, and tells the author, when the user removes the queued fix from the other session', async () => {
      const w = await oneFinding();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let other = '';
      w.claude.script = async (turn) => {
        if (turn.text === 'Stay busy') await gate;
        else if (turn.text.includes('Please fix')) await turn.options.tools.askSession({ session: other, message: 'Fix the upstream wording' });
        else turn.emit({ type: 'message', id: 'told', text: 'The fix was not made: the user removed it.', delta: '', done: true });
      };
      w.claude.midTurn = 'absent';
      other = (await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Stay busy', permission: 'auto' })).id;
      await until(() => w.claude.turns.some((t) => t.text === 'Stay busy'), 'the other session to be busy');
      await w.runtime.reviewEnds.act(w.session.id, w.end()!.id, 'fix', ['f1']);
      await until(w.waits, 'the reviewer to wait while the work is queued');
      const queued = w.runtime.recordOf(other)!.queue.items.find((m) => m.from?.sessionId === w.session.id)!;
      await w.runtime.removeQueued(other, queued.id);
      // The other session is still on its own turn, so nothing here goes quiet: wait on the review itself.
      await until(() => w.runtime.delegation.reviewOf(w.session.id)?.round === 2 && w.runtime.delegation.reviewOf(w.session.id)?.status === 'done', 'the reviewer to look again');
      expect(w.claude.turns.some((t) => t.text.includes(`The user removed the work you asked`) && t.text.includes(other))).toBe(true);
      expect(w.codex.turns[1]!.text).toContain('The fix was not made: the user removed it.');
      release();
    });

    it('waits for a busy session the author asked for the fix until it has done that work, not the turn it was on', async () => {
      const { runtime, workspace, claude, codex, session, card, store, project, notices } = await withAutopilot();
      await workspace.reviewRounds.set(1);
      const headSha = await headCommit((await workspace.state()).sessions.find((s) => s.id === session.id)!.worktreePath!);
      await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), checks: 'running', failedChecks: [], headSha }] }), true);
      codex.script = async (turn) => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One finding.', findings: [{ brief: 'Improve the error message.', priority: 'medium', blocking: true }] });
        else await turn.options.tools.postReview({ verdict: 'approve', summary: 'Fixed upstream.', earlier: [{ id: 'f1', status: 'withdrawn', note: 'The message was fixed where it comes from.' }] });
      };
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      await quiet(() => !!end(), 'the decision card');
      const gates: (() => void)[] = [];
      const gate = () => new Promise<void>((resolve) => { gates.push(resolve); });
      let other = '';
      claude.script = async (turn) => {
        if (turn.text === 'Stay busy') await gate();
        else if (turn.text.includes('Please fix')) await turn.options.tools.askSession({ session: other, message: 'Fix the upstream wording' });
        else if (turn.text.includes('Fix the upstream wording') && !turn.text.includes('finished')) {
          await gate();
          turn.emit({ type: 'message', id: 'there', text: 'Fixed in abc1234.', delta: '', done: true });
        } else turn.emit({ type: 'message', id: 'told', text: 'The fix was made by the other session, in abc1234.', delta: '', done: true });
      };
      other = (await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Stay busy', permission: 'auto' })).id;
      await until(() => gates.length === 1, 'the other session to be busy');
      await runtime.reviewEnds.act(session.id, end()!.id, 'fix', ['f1']);
      await until(() => notices(session.id).some((n) => n.includes('has finished the fix it was given')), 'the reviewer to wait while the work is queued');
      // The turn it was on ends: that is not the fix. The asked work starts, and the reviewer still waits.
      gates[0]!();
      await until(() => gates.length === 2, 'the asked work to start');
      expect(codex.turns).toHaveLength(1);
      expect(runtime.delegation.reviewOf(session.id)?.status).toBe('answering');
      gates[1]!();
      await quiet(() => runtime.delegation.reviewOf(session.id)?.round === 2 && runtime.delegation.reviewOf(session.id)?.status === 'done', 'the reviewer to weigh the report');
      expect(codex.turns).toHaveLength(2);
      expect(end()).toBeNull();
    });

    it('cancels a workflow’s running repair and preserves unrelated queued work', async () => {
      const { claude, runtime, workspace, session, store } = await withAutopilot();
      runtime.watchRequestAttention(store);
      const pilot = await runtime.autopilot!.turnOn(session.id, { merge: false, watch: false }, 12, undefined, 'owned-flow');
      claude.hold = true;
      await runtime.reply(session.id, 'Repair the checks', {}, { autopilot: true, autopilotRun: pilot.runId });
      const live = runtime.recordOf(session.id)!;
      expect(live.autopilotTurn).toBe(pilot.runId);
      live.queue = { held: false, items: [
        { id: 'owned', text: 'Repair again', fromAgent: true, autopilotRun: pilot.runId },
        { id: 'unrelated', text: 'Keep this message' },
      ] };
      await workspace.setPRWorkflow(session.id, {
        id: 'owned-flow', choices: { order: 'skip', ci: true, merge: false, pipeline: false, complete: false },
        index: 1, status: 'working', line: 'Watch CI', number: 12,
      });
      await runtime.cancelPRWorkflow(session.id, 'owned-flow');
      // Answered before the turn has ended; what it owned is stopped right after.
      await until(async () => !(await workspace.prWorkflowRecords())[session.id]?.cancellationPending, 'its work to be handed back');
      expect(runtime.isRunning(session.id)).toBe(false);
      expect(live.queue.items.map(item => item.id)).toEqual(['unrelated']);
      expect((await workspace.autopilot(session.id))?.stopped?.why).toContain('workflow was cancelled');
      expect((await workspace.prWorkflowRecords())[session.id]).toMatchObject({ cancelled: true });
    });

    it('keeps a pending PR workflow when a review offer from before the workflow is dismissed', async () => {
      const { runtime, workspace, session, card, store } = await withAutopilot();
      runtime.watchRequestAttention(store);
      await workspace.setPRWorkflow(session.id, {
        id: 'pending-workflow', existing: 'open', number: 12, host: 'github', awaitingStart: true,
        choices: { order: 'review', ci: true, merge: false, pipeline: false, complete: false },
        index: 1, status: 'working', line: 'Choose how to run this workflow.',
      });
      expect((await runtime.suggestions.dismiss(session.id, card.id)).state).toBe('dismissed');
      expect((await workspace.state()).sessions.find(s => s.id === session.id)?.prWorkflow).toMatchObject({
        id: 'pending-workflow', awaitingStart: true,
      });
    });

    it('closes the open findings once their commit is merged elsewhere, and keeps them when the user restores them', async () => {
      const { codex, runtime, workspace, session, card, store } = await withAutopilot();
      codex.script = async (turn) => {
        await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One remaining issue.', findings: [{ brief: 'Fix edge case', priority: 'high', blocking: true }] });
      };
      const worktree = (await workspace.state()).sessions.find(s => s.id === session.id)!.worktreePath!;
      const before = await headCommit(worktree);
      execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'The reviewed work'], { cwd: worktree });
      const reviewed = await headCommit(worktree);
      await workspace.reviewRounds.set(1);
      await runtime.suggestions.answer(session.id, card.id, 'start');
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      await quiet(() => !!end(), 'the decision card');
      const row = async () => (await workspace.state()).sessions.find(s => s.id === session.id)!;
      expect((await row()).openCards?.reviews).toHaveLength(1);
      const shown = end()!;
      expect(runtime.overlay(session.id)!.messages.find(m => m.id === shown.end.card)?.roundFindings?.reviewed).toBe(reviewed);
      const merged = (number: number, headSha: string) => ({ ...failing(), number, headSha, state: 'merged' as const, mergedAt: Date.now() + 1000 });
      // An earlier request of the session's is merged, without the reviewed commit: the findings still stand.
      await store.get(session.id, 'k12', async () => ready({ host: 'github' as const, pullRequests: [merged(11, before)] }), true);
      await runtime.watchRequestAttention(store, false, undefined, false).look();
      expect(end()?.id).toBe(shown.id);
      await store.get(session.id, 'k12', async () => ready({ host: 'github' as const, pullRequests: [merged(12, reviewed), merged(11, before)] }), true);
      await quiet(() => !end(), 'the merge to close the card');
      expect((await row()).openCards?.reviews).toBeUndefined();
      expect((await row()).state).toBe('done');
      await runtime.reviewEnds.act(session.id, shown.id, 'reopen');
      await quiet(async () => ((await row()).openCards?.reviews?.length ?? 0) === 1, 'the card to come back');
      await runtime.watchRequestAttention(store, false, undefined, false).look();
      expect(end()?.id).toBe(shown.id);
    });

    it('keeps the commit of each round only when the checkout stood still while it was read', async () => {
      const { codex, runtime, workspace, session, card } = await withAutopilot();
      const worktree = (await workspace.state()).sessions.find(s => s.id === session.id)!.worktreePath!;
      const commit = (message: string) => execFileSync('git', ['commit', '-q', '--allow-empty', '-m', message], { cwd: worktree });
      codex.script = async (turn) => {
        if (turn.n === 1) commit('Made while the first round was read');
        if (turn.n === 2) {
          writeFileSync(join(worktree, 'a.txt'), 'Read by the reviewer, then put back');
          execFileSync('git', ['checkout', '--', 'a.txt'], { cwd: worktree });
        }
        await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One issue.', ...(turn.n === 1
          ? { findings: [{ brief: 'Fix edge case', priority: 'high', blocking: true }] }
          : { earlier: [{ id: 'f1', status: 'open', note: 'Still there.' }] }) });
      };
      await workspace.reviewRounds.set(3);
      await runtime.suggestions.answer(session.id, card.id, 'start');
      await quiet(() => !!shownReviewEnd(runtime.overlay(session.id)?.messages), 'the decision card');
      const rounds = runtime.overlay(session.id)!.messages.flatMap(m => m.roundFindings ? [m.roundFindings] : []);
      expect(rounds.map(r => [r.round, r.reviewed])).toEqual([[1, undefined], [2, undefined], [3, await headCommit(worktree)]]);
    });

    it('closes the findings decision and keeps the PR workflow at review without releasing an automatic merge', async () => {
      const { codex, runtime, workspace, session, card, store } = await withAutopilot();
      codex.script = async (turn) => {
        await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One remaining issue.', findings: [{ brief: 'Fix edge case', priority: 'high', blocking: true }] });
      };
      await workspace.reviewRounds.set(1);
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      const end = () => shownReviewEnd(runtime.overlay(session.id)?.messages);
      await quiet(() => !!end(), 'the decision card');
      runtime.watchRequestAttention(store);
      await workspace.setPRWorkflow(session.id, {
        choices: { order: 'review', ci: true, merge: true, pipeline: false, complete: false },
        reviewerId: end()!.end.reviewerId, index: 0, status: 'working', line: 'Adversarial review',
      });
      await runtime.reviewEnds.act(session.id, end()!.id, 'cancel');
      await store.get(session.id, 'k12', async () => ready({ host: 'github', pullRequests: [{ ...failing(), checks: 'passing', readiness: 'ready' }] }), true);
      await runtime.autopilot!.look();
      expect((await workspace.autopilot(session.id))?.stopped?.why).toBe('The review was cancelled.');
      await quiet(async () => (await workspace.state()).sessions.find(s => s.id === session.id)?.prWorkflow?.line === 'The review was cancelled.', 'the workflow to offer a review retry');
      expect((await workspace.prWorkflowRecords())[session.id]).toMatchObject({ index: 0, status: 'failed' });
      expect(end()).toBeNull();
    });

    it('retires verification when its request merges without publishing an open findings card', async () => {
      const { codex, runtime, workspace, session, card } = await withAutopilot();
      let release!: () => void;
      const reading = new Promise<void>(resolve => { release = resolve; });
      codex.script = () => reading;
      try {
        await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
        await until(() => codex.turns.length > 0, 'the reviewer to start');
        const active = runtime.recordOf(session.id)!.review!;
        active.verification = { request: 12, head: 'updated-commit', ids: [] };
        const show = vi.spyOn(runtime, 'showCard');
        await workspace.recordRequests(session.id, [{ ...link, number: 13, state: 'merged' }]);
        expect((await runtime.snapshot(session.id))?.activeReview?.verifyingHead).toBe('updated-commit');
        await workspace.recordRequests(session.id, [{ ...link, number: 12, state: 'merged' }]);
        await until(() => runtime.overlay(session.id)!.messages.some(m => m.reviewEnd?.problem === 'The pull request was merged.'), 'the merge receipt');
        expect((await runtime.snapshot(session.id))?.activeReview).toBeNull();
        expect(show.mock.calls.flatMap(([, card]) => card.reviewEnd ? [card.reviewEnd.state] : [])).toEqual(['closed']);
        expect((await workspace.autopilot(session.id))?.stopped?.why).not.toBe('The user stopped the review.');
      } finally { release(); }
    });

    it('stops a running review from its author’s card and leaves automatic merge off', async () => {
      const { codex, runtime, workspace, session, card, store } = await withAutopilot();
      let release!: () => void;
      const reading = new Promise<void>(resolve => { release = resolve; });
      codex.script = () => reading;
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      await until(() => !!runtime.delegation.reviewOf(session.id), 'the review to start');
      const reviewerId = runtime.delegation.reviewOf(session.id)!.reviewerId;
      try {
        expect((await runtime.snapshot(session.id))?.activeReview?.reviewerId).toBe(reviewerId);
        await expect(runtime.delegation.stopReview(session.id, 'older-review')).rejects.toThrow('ended');
        const live = runtime.recordOf(session.id)!;
        live.queue = { held: true, items: [
          { id: 'review-response', text: 'Review-owned work', fromAgent: true, reviewRun: reviewerId },
          { id: 'unrelated', text: 'Unrelated user work' },
        ] };
        runtime.watchRequestAttention(store);
        await workspace.setPRWorkflow(session.id, {
          choices: { order: 'review', ci: false, merge: false, pipeline: false, complete: false },
          reviewerId, index: 0, status: 'working', line: 'Adversarial review',
        });
        await runtime.stopOwnReview(session.id, reviewerId);
        await until(async () => (await workspace.state()).sessions.find(s => s.id === session.id)?.prWorkflow?.status === 'failed', 'the stopped review to remain in the workflow');
        expect((await runtime.snapshot(session.id))?.activeReview).toBeNull();
        expect(live.queue.items.map(item => item.id)).toEqual(['unrelated']);
        expect(runtime.reviewUnderWay(session.id)).toBe(false);
        expect((await workspace.autopilot(session.id))?.stopped).toBeDefined();
        expect(runtime.overlay(session.id)?.messages.find(m => m.reviewEnd)?.reviewEnd).toMatchObject({ state: 'closed', problem: 'The user stopped the review.' });
      } finally { release(); }
    });

    it('answers a stopped review once its end is saved, though the reviewer takes its time to stop', async () => {
      const { codex, runtime, session, card } = await withAutopilot();
      codex.script = () => new Promise<void>(() => undefined);
      let stopped!: () => void;
      const slow = new Promise<void>(resolve => { stopped = resolve; });
      codex.onStop = () => slow;
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot']);
      await until(() => codex.turns.length === 1, 'the reviewer to be reading');
      const reviewerId = runtime.delegation.reviewOf(session.id)!.reviewerId;
      try {
        await runtime.stopOwnReview(session.id, reviewerId);
        expect(runtime.delegation.reviewOf(session.id)?.status).toBe('done');
        expect(runtime.isRunning(reviewerId)).toBe(true);
      } finally { stopped(); }
      await until(() => !runtime.isRunning(reviewerId), 'the reviewer to stop');
    });

    it('starts no review, and no further round, for a workflow that was cancelled', async () => {
      const { claude, codex, runtime, workspace, session, card } = await withAutopilot();
      const sessions = async () => (await workspace.state()).sessions.length;
      const before = await sessions();
      // Cancelled before anything is made, while the reviewer's row is made, or while its agent is prepared: the look
      // that says so is the first, the second and the last.
      for (const last of [1, 2, 3]) {
        let looks = 0;
        await expect(runtime.delegation.startReview(session.id, { workflow: true, wanted: async () => ++looks < last })).rejects.toThrow('cancelled before it started');
        expect(looks).toBeGreaterThanOrEqual(last);
        await runtime.idle(session.id);
        expect(await sessions()).toBe(before);
        expect(codex.starts).toHaveLength(0);
        expect(runtime.delegation.reviewOf(session.id)).toBeNull();
      }
      let finish!: () => void;
      const reading = new Promise<void>(resolve => { finish = resolve; });
      codex.script = async (turn) => {
        await reading;
        await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One issue.', findings: [{ brief: 'Fix it', priority: 'high', blocking: true }] });
      };
      await workspace.reviewRounds.set(3);
      await runtime.suggestions.answer(session.id, card.id, 'start');
      await until(() => codex.turns.length === 1, 'the reviewer to be reading');
      const reviewerId = runtime.delegation.reviewOf(session.id)!.reviewerId;
      await workspace.setPRWorkflow(session.id, {
        choices: { order: 'review', ci: false, merge: false, pipeline: false, complete: false },
        reviewerId, index: 0, status: 'working', line: 'Adversarial review', cancelled: true, cancellationPending: true,
      });
      const turns = claude.turns.length;
      finish();
      await quiet(() => runtime.overlay(session.id)!.messages.some(m => m.roundFindings), 'the round to be shown');
      await runtime.idle(session.id);
      expect(claude.turns).toHaveLength(turns); // the findings are not sent on
      expect(codex.turns).toHaveLength(1);
    });

    it('sends no further round to a reviewer when the workflow is cancelled while its checkout is read, and keeps what else was queued there', async () => {
      const { codex, runtime, workspace, session, card, store } = await withAutopilot();
      runtime.watchRequestAttention(store);
      codex.script = async (turn) => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One issue.', findings: [{ brief: 'Fix it', priority: 'high', blocking: true }] });
      };
      await workspace.reviewRounds.set(3);
      let release!: () => void;
      const reading = new Promise<void>((resolve) => (release = resolve));
      const before = runtime.delegation.beforePrompt.bind(runtime.delegation);
      let reads = 0;
      const beforePrompt = vi.spyOn(runtime.delegation, 'beforePrompt').mockImplementation(async (id) => {
        const review = runtime.delegation.reviewOf(session.id);
        // While the author answers round one, another session's request is queued at the reviewer: round two would take it along.
        if (id === session.id && review) {
          runtime.recordOf(review.reviewerId)!.queue = { items: [{ id: 'other', text: 'Something else', fromAgent: true, from: { sessionId: session.id, title: 'Another', body: 'Something else', kind: 'work', askId: 'ask-1' } }], held: true };
        }
        if (runtime.recordOf(id)?.guest && ++reads === 2) await reading;
        return before(id);
      });
      await runtime.suggestions.answer(session.id, card.id, 'start');
      await until(() => reads === 2, 'round two to read the checkout');
      const { reviewerId, round } = runtime.delegation.reviewOf(session.id)!;
      expect(round).toBe(2);
      await workspace.setPRWorkflow(session.id, {
        id: 'owned-flow', choices: { order: 'review', ci: false, merge: false, pipeline: false, complete: false },
        reviewerId, index: 0, status: 'working', line: 'Adversarial review',
      });
      await runtime.cancelPRWorkflow(session.id, 'owned-flow');
      release();
      await until(async () => !(await workspace.prWorkflowRecords())[session.id]?.cancellationPending, 'the clean-up');
      expect(codex.turns).toHaveLength(1);
      expect(runtime.isRunning(reviewerId)).toBe(false);
      expect((await workspace.state()).sessions.find((s) => s.id === reviewerId)).toMatchObject({ state: 'done' });
      expect(runtime.recordOf(reviewerId)!.queue.items.map((item) => item.id)).toEqual(['other']);
      expect(runtime.recordOf(reviewerId)).toMatchObject({ askers: [], asks: [] });
      expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ status: 'done', round: 2 });
      beforePrompt.mockRestore();
    });

    it.each(['the message itself', 'one queued before it'] as const)('sends no repair round cancelled on its way to the agent: %s', async (round) => {
      const { claude, runtime, workspace, session, store } = await withAutopilot();
      runtime.watchRequestAttention(store);
      const { runId } = await runtime.autopilot!.turnOn(session.id, { merge: false, watch: false }, 12, undefined, 'owned-flow');
      await workspace.setPRWorkflow(session.id, {
        id: 'owned-flow', choices: { order: 'skip', ci: true, merge: false, pipeline: false, complete: false }, index: 1, status: 'working', line: 'Watch CI', number: 12,
      });
      const turns = claude.turns.length;
      const beforePrompt = vi.spyOn(runtime.delegation, 'beforePrompt').mockImplementationOnce(() => runtime.cancelPRWorkflow(session.id, 'owned-flow').then(() => undefined));
      if (round === 'the message itself') {
        await runtime.reply(session.id, 'Repair the checks', {}, { autopilot: true, autopilotRun: runId });
        expect(beforePrompt).toHaveBeenCalledOnce();
        expect(claude.turns).toHaveLength(turns);
        expect(runtime.isRunning(session.id)).toBe(false);
        expect((await workspace.state()).sessions.find((s) => s.id === session.id)).toMatchObject({ state: 'done' });
      } else {
        runtime.recordOf(session.id)!.queue = { items: [{ id: 'round', text: 'Repair the checks', fromAgent: true, autopilotRun: runId }], held: true };
        await runtime.reply(session.id, 'Say hello', {}, { fromAgent: true });
        expect(beforePrompt).toHaveBeenCalledTimes(2);
        expect(claude.turns).toHaveLength(turns + 1);
        expect(claude.turns.at(-1)!.text).toContain('Say hello');
        expect(claude.turns.at(-1)!.text).not.toContain('Repair the checks');
      }
      expect(runtime.recordOf(session.id)!.queue.items).toEqual([]);
      beforePrompt.mockRestore();
    });

    it('loses nothing when a round is cancelled while the agent is first started', async () => {
      const { claude, runtime, workspace, project, store } = await withAutopilot();
      runtime.watchRequestAttention(store);
      const lead = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'The task', permission: 'auto', prepareOnly: true });
      const rec = runtime.recordOf(lead.id)!;
      const { runId } = await runtime.autopilot!.turnOn(lead.id, { merge: false, watch: false }, 12, undefined, 'owned-flow');
      await workspace.setPRWorkflow(lead.id, {
        id: 'owned-flow', choices: { order: 'skip', ci: true, merge: false, pipeline: false, complete: false }, index: 1, status: 'working', line: 'Watch CI', number: 12,
      });
      rec.queue = { items: [{ id: 'round', text: 'Repair the checks', fromAgent: true, autopilotRun: runId }, { id: 'other', text: 'Something else', fromAgent: true }], held: true };
      const starts = claude.starts.length;
      const beforePrompt = vi.spyOn(runtime.delegation, 'beforePrompt').mockImplementationOnce(() => runtime.cancelPRWorkflow(lead.id, 'owned-flow').then(() => undefined));
      await runtime.sendQueued(lead.id);
      await until(() => claude.starts.length === starts + 1, 'the agent to start');
      expect(beforePrompt).toHaveBeenCalled();
      expect(claude.turns.at(-1)!.text).toContain('The task');
      expect(claude.turns.at(-1)!.text).toContain('Something else');
      await runtime.idle(lead.id);
      await runtime.reply(lead.id, 'Carry on');
      expect(claude.turns.at(-1)!.text).toContain('Carry on');
      beforePrompt.mockRestore();
    });

    it('takes back a round queued behind the reviewer’s other work when the workflow is cancelled', async () => {
      const { claude, codex, runtime, workspace, session, card, store } = await withAutopilot();
      runtime.watchRequestAttention(store);
      codex.script = async (turn) => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One issue.', findings: [{ brief: 'Fix it', priority: 'high', blocking: true }] });
        if (turn.n === 2) await new Promise<void>(() => undefined);
      };
      await workspace.reviewRounds.set(3);
      let fixed!: () => void;
      const fixing = new Promise<void>((resolve) => (fixed = resolve));
      const turns = claude.turns.length;
      claude.script = async () => { if (claude.turns.length === turns + 1) await fixing; };
      await runtime.suggestions.answer(session.id, card.id, 'start');
      await until(() => claude.turns.length === turns + 1, 'the author to have the findings');
      const { reviewerId } = runtime.delegation.reviewOf(session.id)!;
      await until(() => !runtime.isRunning(reviewerId), 'round one to be over');
      await runtime.reply(reviewerId, 'A question of my own');
      await until(() => codex.turns.length === 2, 'the reviewer to be busy');
      fixed();
      const reviewer = runtime.recordOf(reviewerId)!;
      await until(() => reviewer.queue.items.length === 1, 'round two to wait');
      expect(reviewer.queue.items[0]!.roundOf).toEqual({ authorId: session.id, round: 2 });
      const waiting = reviewer.queue.items;
      await workspace.setPRWorkflow(session.id, {
        id: 'owned-flow', choices: { order: 'review', ci: false, merge: false, pipeline: false, complete: false },
        reviewerId, index: 0, status: 'working', line: 'Adversarial review',
      });
      await runtime.cancelPRWorkflow(session.id, 'owned-flow');
      await until(async () => !(await workspace.prWorkflowRecords())[session.id]?.cancellationPending, 'the clean-up');
      expect(reviewer.queue.items).toEqual([]);
      await until(() => !runtime.isRunning(reviewerId), 'the reviewer to be idle');
      await runtime.idle(reviewerId);
      // Even one the clean-up could not take back (stored before a restart, say) is not sent.
      reviewer.queue = { items: waiting, held: true };
      await runtime.reply(reviewerId, 'Another question');
      await until(() => codex.turns.length === 3, 'the reply');
      expect(codex.turns[2]!.text).toContain('Another question');
      expect(codex.turns[2]!.text).not.toContain(waiting[0]!.text);
    });

    it.each(['added', 'removed'] as const)('keeps to the queue as it is when a message is %s while a queued round is looked up', async (change) => {
      const { claude, runtime, workspace, session, store } = await withAutopilot();
      runtime.watchRequestAttention(store);
      const { runId } = await runtime.autopilot!.turnOn(session.id, { merge: false, watch: false }, 12, undefined, 'owned-flow');
      const rec = runtime.recordOf(session.id)!;
      const other = { id: 'other', text: 'Something else', fromAgent: true as const };
      // One round is of a run that is over, so the queue is written once the rest is looked up.
      rec.queue = { held: true, items: [
        { id: 'round', text: 'Repair the checks', fromAgent: true, autopilotRun: runId },
        { id: 'over', text: 'An old round', fromAgent: true, autopilotRun: 'run-over' },
        ...(change === 'removed' ? [other] : []),
      ] };
      const lists = workspace.prWorkflowLists.bind(workspace);
      const lookup = vi.spyOn(workspace, 'prWorkflowLists').mockImplementationOnce(async () => {
        const answer = await lists();
        if (change === 'added') rec.queue = { ...rec.queue, items: [...rec.queue.items, other] };
        else await runtime.removeQueued(session.id, 'other');
        return answer;
      });
      const turns = claude.turns.length;
      await runtime.sendQueued(session.id);
      const { text } = claude.turns.at(-1)!;
      expect(claude.turns).toHaveLength(turns + 1);
      expect(text).toContain('Repair the checks');
      expect(text).not.toContain('An old round');
      expect(text.includes('Something else')).toBe(change === 'added');
      expect(rec.queue.items).toEqual([]);
      lookup.mockRestore();
    });

    it('keeps a message queued while a turn was on its way', async () => {
      const { claude, runtime, session } = await withAutopilot();
      const rec = runtime.recordOf(session.id)!;
      rec.queue = { held: true, items: [{ id: 'first', text: 'Do this', fromAgent: true }] };
      const beforePrompt = vi.spyOn(runtime.delegation, 'beforePrompt').mockImplementationOnce(async () => {
        rec.queue = { ...rec.queue, items: [...rec.queue.items, { id: 'later', text: 'And this', fromAgent: true }] };
      });
      claude.hold = true;
      await runtime.sendQueued(session.id);
      expect(claude.turns.at(-1)!.text).toContain('Do this');
      expect(rec.queue).toMatchObject({ items: [{ id: 'later' }], held: false });
      beforePrompt.mockRestore();
    });

    it('tries again to stop a reviewer whose stop failed, and never a turn begun since', async () => {
      const { codex, runtime, workspace, session, card, store } = await withAutopilot();
      runtime.watchRequestAttention(store);
      codex.script = () => new Promise<void>(() => undefined);
      await runtime.suggestions.answer(session.id, card.id, 'start');
      await until(() => codex.turns.length === 1, 'the reviewer to be reading');
      const reviewerId = runtime.delegation.reviewOf(session.id)!.reviewerId;
      let stops = 0;
      codex.onStop = () => { if (++stops === 1) throw new Error('The agent did not take it.'); };
      await workspace.setPRWorkflow(session.id, {
        id: 'owned-flow', choices: { order: 'review', ci: false, merge: false, pipeline: false, complete: false },
        reviewerId, index: 0, status: 'working', line: 'Adversarial review',
      });
      await runtime.cancelPRWorkflow(session.id, 'owned-flow');
      await until(() => stops === 1, 'the first try');
      await until(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to be over');
      expect(runtime.isRunning(reviewerId)).toBe(true);
      expect((await workspace.prWorkflowRecords())[session.id]).toMatchObject({ cancellationPending: true, reviewerId });
      await until(async () => !(await workspace.prWorkflowRecords())[session.id]?.cancellationPending, 'the second try');
      expect(stops).toBe(2);
      expect(runtime.isRunning(reviewerId)).toBe(false);
    });

    it('leaves a reviewer’s next turn alone when the one that would not stop has ended', async () => {
      const { codex, runtime, session, card } = await withAutopilot();
      codex.script = () => new Promise<void>(() => undefined);
      await runtime.suggestions.answer(session.id, card.id, 'start');
      await until(() => codex.turns.length === 1, 'the reviewer to be reading');
      const reviewerId = runtime.delegation.reviewOf(session.id)!.reviewerId;
      codex.onStop = () => { throw new Error('The agent did not take it.'); };
      await expect(runtime.delegation.stopReview(session.id, reviewerId, false)).rejects.toThrow('did not take it');
      codex.onStop = undefined;
      codex.turns[0]!.done();
      await until(() => !runtime.isRunning(reviewerId), 'that turn to end');
      await runtime.idle(reviewerId);
      await runtime.reply(reviewerId, 'Something else');
      await until(() => codex.turns.length === 2, 'the next turn');
      await runtime.delegation.stopLeftOver(reviewerId);
      expect(runtime.isRunning(reviewerId)).toBe(true);
      await runtime.stop(reviewerId);
    });

    it('keeps the Autopilot the user turned on while a cancelled workflow was still looking its request up', async () => {
      const { runtime, workspace, session, store } = await withAutopilot();
      runtime.watchRequestAttention(store);
      await workspace.setPRWorkflow(session.id, {
        id: 'owned-flow', choices: { order: 'review', ci: true, merge: true, pipeline: false, complete: false }, awaitingStart: true,
        index: 1, status: 'working', line: 'Watch CI', number: 12,
      });
      let looked!: () => void;
      const answer = await store.current(session.id);
      const looking = vi.spyOn(store, 'current').mockImplementationOnce(() => new Promise((resolve) => { looked = () => resolve(answer); }));
      const starting = runtime.autopilot!.turnOn(session.id, { merge: true, watch: false }, 12, undefined, 'owned-flow');
      await until(() => looking.mock.calls.length > 0, 'the lookup');
      await runtime.cancelPRWorkflow(session.id, 'owned-flow');
      const mine = await runtime.autopilot!.turnOn(session.id, { merge: false, watch: false }, 12);
      looked();
      await expect(starting).rejects.toThrow('was cancelled');
      await until(async () => !(await workspace.prWorkflowRecords())[session.id]?.cancellationPending, 'the clean-up');
      expect(await workspace.autopilot(session.id)).toMatchObject({ runId: mine.runId, merge: false });
      expect((await workspace.autopilot(session.id))?.stopped).toBeUndefined();
    });

    it.each(['first', 'later'] as const)('a %s round held for a restart does not begin once its workflow was cancelled', async (round) => {
      const { codex, runtime, workspace, session } = await withAutopilot();
      let finish!: () => void;
      const reading = new Promise<void>(resolve => { finish = resolve; });
      codex.script = async (turn) => {
        await reading;
        await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One issue.', findings: [{ brief: 'Fix it', priority: 'high', blocking: true }] });
      };
      await workspace.reviewRounds.set(3);
      let open = round === 'first' ? runtime.holdForRestart(Infinity) : () => undefined;
      await runtime.delegation.startReview(session.id, { workflow: true });
      const { reviewerId } = runtime.delegation.reviewOf(session.id)!;
      if (round === 'later') {
        await until(() => codex.turns.length === 1, 'the reviewer to be reading');
        open = runtime.holdForRestart(Infinity);
        finish();
        await until(() => runtime.heldTurns.has(session.id), 'the author’s answer to be held');
      } else expect(runtime.heldTurns.has(reviewerId)).toBe(true);
      const before = codex.turns.length;
      if (round === 'later') {
        // The author's own answer is over; what is held now is the reviewer's second look.
        await runtime.heldTurns.drop(session.id);
        await runtime.reply(reviewerId, 'Look again', {}, { fromAgent: true, roundOf: { authorId: session.id, round: runtime.delegation.reviewOf(session.id)!.round } });
      }
      await workspace.setPRWorkflow(session.id, {
        choices: { order: 'review', ci: false, merge: false, pipeline: false, complete: false },
        reviewerId, index: 0, status: 'working', line: 'Adversarial review', cancelled: true, cancellationPending: true,
      });
      open();
      await runtime.heldTurns.settled();
      finish();
      await runtime.idle(reviewerId);
      expect(codex.turns).toHaveLength(before);
      expect(runtime.isRunning(reviewerId)).toBe(false);
      expect(runtime.recordOf(reviewerId)!.queue.items).toEqual([]);
    });

    it.each([true, false])('a first round held over a restart does not begin when its workflow is cancelled while its agent is prepared (%s)', async (cancel) => {
      const { codex, runtime, workspace, session, restarted } = await withAutopilot();
      codex.script = () => new Promise<void>(() => undefined);
      runtime.holdForRestart(Infinity);
      const wanted = vi.fn(async () => true);
      await runtime.delegation.startReview(session.id, { workflow: true, wanted });
      const { reviewerId } = runtime.delegation.reviewOf(session.id)!;
      const flow = { choices: { order: 'review' as const, ci: false, merge: false, pipeline: false, complete: false }, reviewerId, index: 0, status: 'working' as const, line: 'Adversarial review' };
      await workspace.setPRWorkflow(session.id, flow);
      await runtime.saveRecordNow(session.id);
      runtime.autopilot?.stop();
      await runtime.shutdown();
      const asked = wanted.mock.calls.length;

      const next = await restarted();
      const { host } = next as unknown as { host: { startOptions(...args: unknown[]): Promise<unknown> } };
      const real = host.startOptions;
      let go!: () => void;
      const prepared = new Promise<void>((resolve) => (go = resolve));
      const preparing = vi.spyOn(host, 'startOptions').mockImplementation(async (...args) => (await prepared, real(...args)));
      await next.beginHeldTurns();
      await until(() => preparing.mock.calls.length === 1, 'the reviewer to be prepared');
      // Saved as a cancel saves it, and its clean-up has not come to the reviewer yet.
      if (cancel) await workspace.setPRWorkflow(session.id, { ...flow, cancelled: true, cancellationPending: true });
      go();
      if (!cancel) return until(() => codex.turns.length === 1, 'the reviewer to be reading');
      await until(() => !next.isRunning(reviewerId), 'the start to be given up');
      await next.idle(reviewerId);
      expect(codex.starts).toHaveLength(0);
      expect(wanted).toHaveBeenCalledTimes(asked);
      expect((await workspace.state()).sessions.find((s) => s.id === reviewerId)).toMatchObject({ state: 'done' });
    });

    it('ends the review there when the reviewer is stopped before it finished: the card says why, and Autopilot waits for the user', async () => {
      const { codex, runtime, workspace, session, card } = await withAutopilot();
      let release: () => void = () => undefined;
      const reading = new Promise<void>((resolve) => (release = resolve));
      codex.script = async () => {
        await reading;
      };
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      await until(() => codex.turns.length === 1, 'the reviewer to be reading');
      const reviewerId = runtime.delegation.reviewOf(session.id)!.reviewerId;
      await runtime.stop(reviewerId);
      release();
      // Nothing is left marked as reviewing with nobody at work: it ended, pending the user's decision.
      await quiet(() => runtime.delegation.reviewOf(session.id)?.status === 'done', 'the review to end');
      expect(runtime.delegation.reviewOf(session.id)).toMatchObject({ verdict: 'findings', pending: true });
      await quiet(() => runtime.overlay(session.id)!.messages.some((m) => m.reviewEnd?.state === 'open'), 'the review-end card');
      const end = runtime.overlay(session.id)!.messages.find((m) => m.reviewEnd)!;
      expect(end.reviewEnd!.problem).toMatch(/was stopped before it finished, so the review ended there/);
      expect(await runtime.reviewStuck(session.id)).toBe(false);
      // Autopilot is neither stopped nor let loose: it holds until the user decides, then goes on.
      await runtime.autopilot!.look();
      expect((await workspace.autopilot(session.id))?.stopped).toBeUndefined();
      expect(runtime.reviewUnderWay(session.id)).toBe(true);
      await runtime.reviewEnds.act(session.id, end.id!, 'close');
      expect(runtime.delegation.reviewOf(session.id)?.pending).toBeUndefined();
      expect(runtime.reviewUnderWay(session.id)).toBe(false);
    });

    it('after a restart, a review cut off in its rounds is ended with the reason, and Autopilot still holds', async () => {
      const { codex, runtime, workspace, session, card, restarted } = await withAutopilot();
      codex.script = () => new Promise<void>(() => undefined); // reading when Kestrel stops
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      await until(() => codex.turns.length === 1, 'the reviewer to be reading');
      await runtime.saveRecordNow(session.id);
      await runtime.saveRecordNow(runtime.delegation.reviewOf(session.id)!.reviewerId);
      runtime.autopilot?.stop();

      const next = await restarted();
      expect(next.delegation.reviewOf(session.id)).toMatchObject({ status: 'done', verdict: 'findings', pending: true });
      const end = next.overlay(session.id)!.messages.find((m) => m.reviewEnd)!;
      expect(end.reviewEnd).toMatchObject({ state: 'open', problem: 'Kestrel restarted before the review finished, so it ended there.' });
      expect(next.reviewUnderWay(session.id)).toBe(true);
      expect((await workspace.state()).sessions.find((s) => s.id === session.id)!.state).toBe('attention');
    });

    it('after a restart while a review was being closed, the hold is what was stored and the card it owed is raised', async () => {
      const { claude, codex, runtime, workspace, session, card, restarted } = await withAutopilot();
      codex.script = async (turn) => {
        if (turn.n === 1) await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'One problem.', findings: [{ brief: 'Divides by zero.', priority: 'high', blocking: true }] });
        else await turn.options.tools.postReview({ verdict: 'request_changes', summary: 'Still there.', earlier: [{ id: 'f1', status: 'open', note: 'The empty input path still divides by zero.' }] });
        turn.emit({ type: 'message', id: `r${turn.n}`, text: 'VERDICT: FIX FIRST', delta: '', done: true });
      };
      claude.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'Worked on it.', delta: '', done: true });
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge']);
      await quiet(() => runtime.overlay(session.id)!.messages.some((m) => m.reviewEnd?.state === 'open'), 'the review-end card');
      await runtime.idle(session.id);
      await runtime.saveRecordNow(session.id);
      runtime.autopilot?.stop();
      // As stored had Kestrel stopped after "done" was written and before the card was: done, pending, no card.
      const stored = (await workspace.storedDetail(session.id))!;
      expect(stored.review).toMatchObject({ status: 'done', pending: true });
      await workspace.setDetail(session.id, { messages: stored.messages.filter((m) => !m.reviewEnd) });
      await workspace.setState(session.id, 'done', 'Finished');

      const next = await restarted();
      // What a restart finds holds Autopilot by itself, and the card the user was owed is there again.
      expect(next.reviewUnderWay(session.id)).toBe(true);
      expect(next.overlay(session.id)!.messages.find((m) => m.reviewEnd)?.reviewEnd).toMatchObject({ state: 'open', problem: 'Kestrel restarted while the review was being closed.' });
      expect((await workspace.state()).sessions.find((s) => s.id === session.id)!.state).toBe('attention');
    });

    it('takes the watch from its own tick, not from Settings, and says so', async () => {
      const { runtime, workspace, session, card } = await withAutopilot();
      await runtime.gitPrefs.setAutopilot({ watch: false });
      const answered = await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['autopilot', 'merge', 'watch']);
      expect(answered.line).toBe('Review started: Critic (Codex). Autopilot takes over when it is done, and merges it when it is green and watches the main pipeline after merging');
      expect(await workspace.autopilot(session.id)).toMatchObject({ number: 12, merge: true, watch: true });

      // Ticked in Settings but not on the card: not watched.
      const { runtime: other, workspace: otherWorkspace, session: second, card: secondCard } = await withAutopilot();
      await other.gitPrefs.setAutopilot({ watch: true });
      await other.suggestions.answer(second.id, secondCard.id, 'start', undefined, ['autopilot']);
      expect(await otherWorkspace.autopilot(second.id)).toMatchObject({ merge: false, watch: false });
    });

    it('begins the next card with the ticks it was last answered with; Merge and Watch are kept only when Autopilot was ticked', async () => {
      const { runtime, session, card, another } = await withAutopilot();
      await runtime.suggestions.answer(session.id, card.id, 'start', undefined, ['ask-before-fixing', 'autopilot', 'watch']);
      expect(await runtime.gitPrefs.autopilot()).toMatchObject({ afterReview: true, merge: false, watch: true, always: false });
      const next = await another('Add the median', 13);
      expect(next.card.buttons[0]!.toggles!.map((t) => [t.id, t.checked])).toEqual([['ask-before-fixing', true], ['autopilot', true], ['merge', false], ['watch', true]]);

      // Answered with Autopilot unticked: only that is kept, and Merge and Watch stay as they were.
      await runtime.suggestions.answer(next.session.id, next.card.id, 'start', undefined, []);
      expect(await runtime.gitPrefs.autopilot()).toMatchObject({ afterReview: false, merge: false, watch: true });
      const third = await another('Add the mode', 14);
      expect(third.card.buttons[0]!.toggles!.map((t) => [t.id, t.checked])).toEqual([['ask-before-fixing', false], ['autopilot', false], ['merge', false], ['watch', true]]);
    });

    it('Always start reviews from the menu starts this review with the ticks, as Start review does, and reviews start on their own after', async () => {
      const { runtime, workspace, session, card } = await withAutopilot();
      const answered = await runtime.suggestions.answer(session.id, card.id, 'always', undefined, ['autopilot', 'merge']);
      expect(answered.line).toBe('Review started: Critic (Codex). Autopilot takes over when it is done, and merges it when it is green. Reviews now start on their own; change that in Settings → Models & roles → Who does what.');
      expect(await workspace.autopilot(session.id)).toMatchObject({ number: 12, merge: true, watch: false });
      expect((await runtime.whoDoesWhat.current()).reviewAuto).toBe(true);
      // Not Autopilot's Always: that is only ever turned on in Settings, after its warning.
      expect(await runtime.gitPrefs.autopilot()).toMatchObject({ always: false, afterReview: true, merge: true });
    });

    it('answered without a choice about it, or declined, Autopilot is offered on its own card as before', async () => {
      const first = await withAutopilot();
      await first.runtime.suggestions.answer(first.session.id, first.card.id, 'skip');
      await quiet(() => first.cards(first.session.id).some((c) => c.kind === 'autopilot' && c.state === 'open'), 'the Autopilot offer');

      // A phone draws no ticks and sends none: the review starts, and Autopilot is offered on its own card.
      const second = await withAutopilot();
      await second.runtime.suggestions.answer(second.session.id, second.card.id, 'start');
      await quiet(() => second.cards(second.session.id).some((c) => c.kind === 'autopilot' && c.state === 'open'), 'the Autopilot offer');
      expect(await second.workspace.autopilot(second.session.id)).toBeNull();
    });
  });

  it('says so when the reviewer runs on the author’s own agent, and still reviews', async () => {
    const { runtime, project, notices } = await world();
    await runtime.whoDoesWhat.set({ ...who, presets: [...who.presets, { id: 'same', name: 'Second look', agent: 'claude', model: 'opus', effort: '', fast: false }], roles: { ...who.roles, review: 'same' } });
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the average', permission: 'auto' });
    await runtime.idle(session.id);
    await runtime.delegation.startReview(session.id);
    expect(notices(session.id).at(-1)).toContain('Second look (Claude) runs on Claude, the same agent as this session. For a second opinion from another provider');
  });
});

describe('whoever wrote the code does not review it', () => {
  const astra = who.presets[0]!; // Codex · gpt-6.2-astra
  const critic = who.presets[1]!; // Codex · gpt-6.2
  const opus = { id: 'opus', name: 'Deep', agent: 'claude' as const, model: 'opus', effort: '', fast: false };

  it('picks the first reviewer on another agent, else on another model, else nobody', () => {
    expect(pickReviewer([astra, opus], [{ agent: 'codex', model: 'gpt-6.2-astra' }])).toBe(opus);
    expect(pickReviewer([astra, opus], [{ agent: 'claude', model: 'opus' }])).toBe(astra);
    // Claude and Astra both wrote: neither reviews while another Codex model may.
    expect(pickReviewer([astra, critic], [{ agent: 'claude', model: '' }, { agent: 'codex', model: 'gpt-6.2-astra' }])).toBe(critic);
    expect(pickReviewer([astra], [{ agent: 'codex', model: 'gpt-6.2-astra' }])).toBeNull();
    expect(pickReviewer([], [{ agent: 'claude', model: '' }])).toBeNull();
  });

  it('says why nobody can, and what to add', () => {
    expect(noReviewerReason([astra], [{ agent: 'codex', model: 'gpt-6.2-astra' }], () => 'GPT-6.2-Astra')).toBe('This work was written by Codex (GPT-6.2-Astra), and the only reviewer set, "Astra", is the same agent and model. Whoever wrote the code does not review it: add a reviewer on a different agent or model in Settings → Models & roles → Who does what.');
    expect(noReviewerReason([], [], () => '')).toBe('No agent is set to review. Choose one in Settings → Models & roles → Who does what.');
  });

  it('keeps the reviewers in the user’s order, and reads an older record’s single reviewer', () => {
    const several = cleanWhoDoesWhat({ ...who, presets: [...who.presets, opus], reviewers: ['opus', 'astra', 'gone', 'opus'] }, () => 'x');
    expect(several.reviewers).toEqual(['opus', 'astra']);
    expect(several.roles.review).toBe('opus');
    expect(reviewersOf(several).map((p) => p.name)).toEqual(['Deep', 'Astra']);
    expect(cleanWhoDoesWhat(who, () => 'x').reviewers).toEqual(['critic']);
    expect(reviewersOf({ ...several, modes: { design: 'auto', build: 'auto', review: 'off' } })).toEqual([]);
  });

  it('sends a Codex session’s work to the Claude reviewer, and a Claude session’s to the Codex one', async () => {
    const { runtime, project } = await world();
    await runtime.whoDoesWhat.set({ ...who, presets: [...who.presets, opus], reviewers: ['astra', 'opus'] });
    const byCodex = await runtime.start({ agent: 'codex', projectId: project.id, prompt: 'Build the page', model: 'gpt-6.2-astra', permission: 'auto' });
    await runtime.idle(byCodex.id);
    expect((await runtime.delegation.reviewerFor(byCodex.id)).reviewer?.name).toBe('Deep');
    const byClaude = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Build the page', permission: 'auto' });
    await runtime.idle(byClaude.id);
    expect((await runtime.delegation.reviewerFor(byClaude.id)).reviewer?.name).toBe('Astra');
    expect((await runtime.delegation.startReview(byCodex.id)).reviewer).toBe('Deep (Claude)');
  });

  it('counts a design part done in the worktree as written by its agent, and refuses when every reviewer is the one who wrote it', async () => {
    const { codex, runtime, project } = await world();
    await runtime.whoDoesWhat.set({ ...who, reviewers: ['astra'] });
    const session = await runtime.start({ agent: 'claude', projectId: project.id, prompt: 'Add the settings page', permission: 'auto' });
    await runtime.idle(session.id);
    expect((await runtime.delegation.reviewerFor(session.id)).reviewer?.name).toBe('Astra'); // Claude's worktree, and nobody else wrote in it
    codex.script = (turn) => turn.emit({ type: 'tool', id: 'e1', name: 'Edit', summary: 'Edit form.tsx', status: 'finished', paths: ['form.tsx'] });
    const design = await runtime.delegation.startRole(session.id, 'design', 'Make the form look right');
    await quiet(() => codex.turns.length === 1, 'the design part');
    // Finished: a review is refused while a writing guest is still at work in the worktree.
    await runtime.idle(design.id);
    await runtime.idle(session.id);
    // Astra changed the files and Claude changed none: Astra is the one author, and the only reviewer.
    const answer = await runtime.delegation.reviewerFor(session.id);
    expect(answer.reviewer).toBeNull();
    expect(answer.reason).toContain('This work was written by Codex, and the only reviewer set, "Astra", is the same agent and model.');
    await expect(runtime.delegation.startReview(session.id)).rejects.toThrow(/Whoever wrote the code does not review it/);
    // With a second reviewer on another model, that one is used.
    await runtime.whoDoesWhat.set({ ...who, reviewers: ['astra', 'critic'] });
    expect((await runtime.delegation.reviewerFor(session.id)).reviewer?.name).toBe('Critic');
  });
});

