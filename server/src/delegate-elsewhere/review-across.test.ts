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
import type { ToolResult } from '../agents/types.ts';
import type { Agent } from '../model.ts';
import { notReached, olderThere, withoutParent } from '../shared/delegate-elsewhere.ts';
import { notThatSessionsProject, notTheirSessionToReview, notYourSessionToReview, reviewAlreadyUnderWay, writerAtWork } from '../shared/review-of-session.ts';
import { cleanWhoDoesWhat, type ModelPreset } from '../shared/who-does-what.ts';
import { REVIEW_KIND } from '../suggestions/review-kind.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { until, type Turn } from '../test-agent.ts';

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
    expect(answer.text).toBe(`Started a review of the work of "Screenshots" (${w.away()}) on Mac mini: Codex X (Codex · x) reviews it in that session's worktree there, without changing it, in up to 2 rounds passed between it and that session as the author. Its findings warn and never block, and the user sees them in that session. You will receive one message when the review is over, saying how it ended. Do not review or fix that work yourself meanwhile; end your turn if you have nothing else to do.`);
    // The review is the named session's there, asked for by the lead on the laptop.
    const review = w.mini.runtime.delegation.reviewOf(w.away())!;
    expect(review).toMatchObject({ reviewer: 'Codex X (Codex · x)', askedBy: w.lead.id, askedFrom: { title: w.lead.title, machine: { id: w.laptop.id(), name: 'MacBook Pro' } } });
    expect(w.mini.runtime.recordOf(review.reviewerId)?.guest).toEqual({ hostId: w.away(), role: 'review', writes: false });
    expect(cards(w.laptop, w.lead.id)).toEqual([]);
    expect(cards(w.mini, w.away())).toEqual([]);
    // Over: one report, as the asker, though the lead is also the parent there.
    await until(() => reviewOver(w.laptop).length === 1, 'the one report of how the review ended');
    expect(reviewOver(w.laptop)[0]!.text).toMatch(new RegExp(`^\\[Kestrel\\] You asked for a review of the work of the session "Screenshots" \\(${w.away()}\\), and the review of its work by Codex X \\(Codex · x\\)`));
    await w.mini.runtime.elsewhereReports.flush();
    expect(reviewOver(w.laptop)).toHaveLength(1);
    expect(w.laptop.fake.turns.filter((t) => t.text.includes(w.away()) && t.text.includes('review'))).toHaveLength(1);
    expect((await w.laptop.workspace.elsewhere()).expects).toEqual([]);
    expect((await w.mini.workspace.elsewhere()).outbox).toEqual([]);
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
