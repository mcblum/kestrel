// Sessions that share a worktree (shared/worktree-guests.ts, delegation.ts): a role's part done in the asking session's
// worktree with one writer at a time, the hand-back, and what a review of it says.
import { describe, expect, it } from 'vitest';
import { findingsText, guestEditRefusal, guestIntro, handBackText, reviewComment, reviewEndNotice, reviewForRequest, reviewOutcome, reviewReport, reviewPhase, sanitizeGuest, sanitizeReview, verdictOf, writerRefusal } from '@kestrel/factories';
import { designerText } from '@kestrel/factories';
import { NOTHING_TYPED, USER_SAID_HEADING, USER_SAID_ONLY } from '@kestrel/agent-contract/sessions';
import { cleanWhoDoesWhat, noReviewerReason, pickReviewer, reviewersOf } from '@kestrel/agent-contract';
import { until } from '../test-agent.ts';
import { makeRepo } from '../test-repo.ts';
import { guestSessions, who, world, quiet } from './guests-test-support.ts';

guestSessions();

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
