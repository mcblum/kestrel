// A session that works in another session's worktree (0.0.20, matt/kestrel#25 and #26): the
// design agent making its part where the work was asked, the builder carrying on there, a reviewer
// reading it. Matt, 2026-11-20: "one worktree, one writer at a time". The guest is a delegate
// child of the session whose worktree it is (its host); it has no worktree of its own. One session
// writes at a time: the host while no writing guest is at work, a writing guest while it is; a
// reviewer never writes. Pure and browser-safe: the rule and the words.
import { checkFindings, type Finding } from '@kestrel/agent-contract/reviews';
import { asReviewedBy, EARLY_ENDS, earlyEndText, reviewEndId, roundNumbered, type EarlierFinding, type EarlyEnd, type ReviewedBy } from '@kestrel/agent-contract/reviews';
import { kindWrites, partKind, partLabel, sanitizeRolePart, type RoleKind, type RolePart } from '@kestrel/agent-contract/core';
import { DEFAULT_REVIEW_ROUNDS } from './review-rounds.ts';
import type { Machine } from '@kestrel/agent-contract/computers';
import { roleOpening } from './design-work.ts';

export interface Guest extends RolePart {
  /** The session whose worktree it works in. */
  hostId: string;
  /** Its role's kind decides (shared/roles.ts): design and build change files; review and verify only read. */
  writes: boolean;
}

/** Whether a guest of this kind of role changes files in its host's worktree. */
export const guestWrites = (kind: RoleKind): boolean => kindWrites(kind);

/** A guest for a role's part in a host's worktree. */
export const guestFor = (hostId: string, part: RolePart): Guest => ({ hostId, ...part, writes: guestWrites(partKind(part)) });

export function sanitizeGuest(value: unknown): Guest | null {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const part = sanitizeRolePart(v);
  if (typeof v.hostId !== 'string' || !v.hostId || !part) return null;
  return guestFor(v.hostId, part);
}

/** Why a guest may not change a file in its host's worktree, or null when it may. */
export function guestEditRefusal(guest: Guest, path: string): string | null {
  if (guest.writes) return null;
  if (partKind(guest) === 'verify') return `${path} was not changed: you are verifying this work, and a verifier does not change files. Say what you ran, what you saw and what failed; the session that wrote it makes the change.`;
  return `${path} was not changed: you are reviewing this work, and a reviewer does not change files. Say in your findings what should change and why; the session that wrote it makes the change.`;
}

/** What the host is told when it tries to change its own worktree while a guest is writing there. */
export function hostEditRefusal(path: string, guest: { title: string; id: string } & RolePart): string {
  return `${path} was not changed: "${guest.title}" (${guest.id}) is doing the ${partLabel(guest)} part in this worktree now, and one session writes here at a time. You are told when it hands back; make your change then. To stop it, tell the user.`;
}

/** Why another writing guest cannot start in a worktree now, or null when it can. */
export function writerRefusal(busy: ({ title: string } & RolePart) | null, startingWriters: number): string | null {
  if (startingWriters > 1) return 'One session writes in a worktree at a time: start one role here, and the next after it hands back.';
  return busy && startingWriters > 0 ? `"${busy.title}" is doing the ${partLabel(busy)} part in this worktree now, and one session writes here at a time. Start the next part after it hands back.` : null;
}

/** What a guest is told about where it is, before its brief. */
export function guestIntro(role: RolePart, hostTitle: string): string {
  const kind = partKind(role);
  if (kind === 'review') return `You are reviewing the work of the session "${hostTitle}", in its worktree. You can read everything here and run its tests, and you change no file.`;
  if (kind === 'verify') return `You are doing the ${partLabel(role)} part for the session "${hostTitle}", in its worktree: run the work, operate it and say what you saw. You can read everything here and run anything, and you change no file.\n\n${roleOpening(kind)}`;
  const part = `You are doing the ${partLabel(role)} part of the task of the session "${hostTitle}", in its worktree, while it waits: your changes are made here, in its branch, and it carries on from them. Do exactly your part and nothing more, do not commit unless the brief asks, and end by saying what you made and what is left for the rest of the task.`;
  const opening = roleOpening(kind);
  return opening ? `${part}\n\n${opening}` : part;
}

/** What the host is told when a writing guest hands back: Kestrel's routing of what is left. */
export function handBackText(guest: { title: string; id: string; runner: string } & RolePart, said: string, buildRunner: string | null, delegateTool: string): string {
  const next =
    partKind(guest) === 'design'
      ? buildRunner
        ? `If something is left to build, the user has given Build work to ${buildRunner}: call ${delegateTool} with a task for what is left, role "build", saying what ${guest.runner} made and where; it carries on in this same worktree. If nothing is left, tell the user what was done.`
        : 'If something is left to build, carry on with it yourself now, from what was made: do not redo or restyle that part. If nothing is left, tell the user what was done.'
      : 'Check that the whole task is now done, finish anything left yourself, and tell the user what was done.';
  return `[Kestrel] ${guest.runner} finished the ${partLabel(guest)} part ("${guest.title}", ${guest.id}) in your worktree: its changes are here, in your branch; see them with git status and git diff.${said ? ` Its last message: ${said}` : ''} ${next}`;
}

// ---- review ----------------------------------------------------------------------------------

/** The rounds a review record from before they were kept is read as. A new review's come from the setting (shared/review-rounds.ts). */
export const REVIEW_ROUNDS = DEFAULT_REVIEW_ROUNDS;

/** Where a review of a session's work stands. Kept with the session whose work it is. */
export interface Review {
  reviewerId: string;
  /** Who reviews, in words ("Astra (Codex · …)"). */
  reviewer: string;
  /** The same in parts, for its rounds' cards (`RoundFindings.reviewedBy`). Absent on a review from before 2026-12-22. */
  reviewedBy?: ReviewedBy;
  /** The round the reviewer is on, or last finished: 1 is its first look. */
  round: number;
  rounds: number;
  /** `reviewing`: the reviewer is at work. `answering`: the author is acting on its findings. `done`: over. */
  status: 'reviewing' | 'answering' | 'done';
  /** Post how it ended to the session's pull request as a comment (chosen with "Open PR and start review", or from the card after an agent opened one). */
  comment?: boolean;
  /** Advisory findings also need a user decision before an automatic merge. */
  mergeAfterReview?: true;
  askBeforeFixing?: true;
  /**
   * Started by a run of one of the account's workflows (`PRWorkflowChoices.unattended`): an approving review ends without
   * a decision on its findings that do not block, whatever `mergeAfterReview` says; a fix the user asks for is still verified.
   */
  unattended?: true;
  /**
   * A user-requested fix under Autopilot, or in a PR workflow's review step (no `runId`; no `request` when the review
   * comes before the request is opened). The reviewer verifies the author's committed work. `fixIds`: while the reviewer
   * interprets the user's answers and comments, the findings the user explicitly asked to be fixed in the same submission,
   * which go to the author once it has (only those: answers and comments alone ask for no fix). `base`: the commit the
   * work was at when the fix was asked for, so a later answer can be told from no commit at all. `unavailable`: the author
   * committed something and said a requested fix cannot be made; the reviewer checks what was committed, and what it
   * leaves open goes back to the user, not to the author again.
   */
  verification?: { runId?: string; request?: number; ids: string[]; head: string; base?: string; unavailable?: true; feedback?: string; interpreting?: true; fixIds?: string[] };
  /** How it ended, once it has: the reviewer's last verdict. */
  verdict?: 'clean' | 'findings';
  /**
   * Why it ended, when that was not simply its reviewer's last word. `early`: it was cut short before it reached a
   * conclusion, so `verdict` is no finding of the reviewer's and nothing may say it is (`reviewOutcome`).
   */
  ended?: { why: string; early?: EarlyEnd };
  /** The reviewer's last findings, clipped: what a pull request's description can carry. */
  summary?: string;
  /** What the reviewer handed over with `post_review` in the round under way (shared/round-findings.ts); taken when its turn ends. */
  handed?: HandedRound;
  /** The round in which the reviewer, having answered in text only, was asked to hand its findings over properly; and what it had written. */
  asked?: number;
  said?: string;
  /** The message id of the last round's findings card in the author's conversation. */
  lastCard?: string;
  /**
   * Its delegate parent and waiters are owed one report of how it ended (`reviewPhase`), set when it starts and
   * dropped once that report is sent. Absent on a review from before 2026-11-29, which is never reported again.
   */
  reportOwed?: true;
  /**
   * It ended with findings (or was cut short) and the user has not decided on them yet: set in the same write as
   * `done`, before anything else is done to close it, and dropped once its review-end card is closed. So what is
   * stored never says "over" before the user was shown what it found, whatever happens in between (a restart).
   */
  pending?: true;
  /**
   * The session that asked for this review by naming this one (`delegate` with role "review" and `session`; issue 140):
   * it hears how the review ended in the one report, once, beside the delegate parent and waiters (delegation.ts `tell`).
   */
  askedBy?: string;
  /**
   * When `askedBy` runs on another computer of the account (issue 141): its title and that computer, so the one report
   * goes there through the held reports (`session.report` as `review`). Absent for a session of this computer.
   */
  askedFrom?: { title: string; machine: Machine };
}

/** A round's findings as the reviewer hands them over, before Kestrel passes them on. */
export interface HandedRound {
  verdict: 'clean' | 'findings';
  summary: string;
  findings: Finding[];
  /** What became of the round before's findings (shared/round-findings.ts `checkEarlier`). */
  earlier?: EarlierFinding[];
  /** The commit the round read (`RoundFindings.reviewed`). */
  reviewed?: string;
}

function sanitizeHanded(value: unknown): HandedRound | null {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  if (v.verdict !== 'clean' && v.verdict !== 'findings') return null;
  const checked = checkFindings(v.findings);
  if ('problem' in checked) return null;
  const earlier = Array.isArray(v.earlier) ? (v.earlier as EarlierFinding[]).filter((e) => typeof e?.id === 'string' && typeof e.status === 'string') : [];
  return { verdict: v.verdict, summary: typeof v.summary === 'string' ? v.summary : '', findings: checked.findings, ...(earlier.length > 0 ? { earlier } : {}), ...(typeof v.reviewed === 'string' ? { reviewed: v.reviewed } : {}) };
}

function isVerification(value: unknown): value is NonNullable<Review['verification']> {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (v.request === undefined || Number.isInteger(v.request)) && typeof v.head === 'string' && Array.isArray(v.ids) && v.ids.every((id) => typeof id === 'string')
    && (v.fixIds === undefined || (Array.isArray(v.fixIds) && v.fixIds.every((id) => typeof id === 'string')));
}

function endedOf(value: unknown): Pick<Review, 'ended'> {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  if (typeof v.why !== 'string') return {};
  const early = EARLY_ENDS.find((e) => e === v.early);
  return { ended: { why: v.why, ...(early ? { early } : {}) } };
}

/** A review that was cut short, in the words every place that reports it begins with; '' when it finished. */
const cutShort = (review: Pick<Review, 'reviewer' | 'round' | 'ended'>, subject: string): string =>
  review.ended?.early ? `${subject} by ${review.reviewer} ${earlyEndText({ early: review.ended.early, why: review.ended.why }, review.round)} Nothing was concluded` : '';

export function sanitizeReview(value: unknown): Review | null {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  if (typeof v.reviewerId !== 'string' || typeof v.round !== 'number') return null;
  const status = v.status === 'answering' || v.status === 'done' ? v.status : 'reviewing';
  const reviewedBy = asReviewedBy(v.reviewedBy);
  return { reviewerId: v.reviewerId, reviewer: typeof v.reviewer === 'string' ? v.reviewer : 'The reviewer', ...(reviewedBy ? { reviewedBy } : {}), round: v.round, rounds: typeof v.rounds === 'number' ? v.rounds : REVIEW_ROUNDS, status, ...(v.verdict === 'clean' || v.verdict === 'findings' ? { verdict: v.verdict } : {}), ...endedOf(v.ended), ...(typeof v.summary === 'string' ? { summary: v.summary } : {}), ...(v.askBeforeFixing === true ? { askBeforeFixing: true } : {}), ...(v.mergeAfterReview === true ? { mergeAfterReview: true } : {}), ...(v.unattended === true ? { unattended: true } : {}), ...(isVerification(v.verification) ? { verification: v.verification } : {}), ...(v.comment === true ? { comment: true } : {}), ...(sanitizeHanded(v.handed) ? { handed: sanitizeHanded(v.handed)! } : {}), ...(typeof v.asked === 'number' ? { asked: v.asked } : {}), ...(typeof v.said === 'string' ? { said: v.said } : {}), ...(typeof v.lastCard === 'string' ? { lastCard: v.lastCard } : {}), ...(v.reportOwed === true ? { reportOwed: true } : {}), ...(v.pending === true && status === 'done' ? { pending: true } : {}), ...(typeof v.askedBy === 'string' && v.askedBy ? { askedBy: v.askedBy, ...askedFromOf(v.askedFrom) } : {}) };
}

/** A stored `askedFrom`, or nothing when it cannot be read. */
function askedFromOf(value: unknown): { askedFrom?: { title: string; machine: Machine } } {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const m = (typeof v.machine === 'object' && v.machine !== null ? v.machine : {}) as Record<string, unknown>;
  if (typeof m.id !== 'string' || !m.id) return {};
  return { askedFrom: { title: typeof v.title === 'string' ? v.title : 'Session', machine: { id: m.id, name: typeof m.name === 'string' ? m.name : 'another computer' } } };
}

/**
 * Where a review of a session's own work stands for those who hear of the session's turns (Matt, 2026-11-29: an
 * orchestrator was woken by every round of its child's review, to say nothing was new). `under-way`: the reviewer
 * is at work, the author is answering a round, or the review ended with findings and its review-end card is still
 * open, so the user has not decided on them yet; a turn now is a step of it. `over`: it ended and the user decided
 * (or nothing was left to decide), and the one report is still owed: it goes when the author is not working. One that
 * ended early concluded nothing the user could decide for whoever asked: it is over at once, its card open or not.
 * `none`: no review, one whose report was sent, or one stuck with no reviewer at work, which never strands anyone.
 */
export type ReviewPhase = 'none' | 'under-way' | 'over';

export function reviewPhase(review: Pick<Review, 'status' | 'reviewerId' | 'reportOwed'> & Partial<Pick<Review, 'round' | 'verification' | 'ended'>> | null | undefined, messages: readonly { id?: string; reviewEnd?: { state: 'open' | 'closed' } }[], reviewerAtWork: boolean): ReviewPhase {
  if (!review?.reportOwed) return 'none';
  if (review.status === 'answering') return 'under-way';
  if (review.status === 'reviewing') return reviewerAtWork ? 'under-way' : 'none';
  if (review.ended?.early) return 'over';
  return messages.find((m) => m.id === reviewEndId(review.reviewerId, review.verification ? review.round : undefined))?.reviewEnd?.state === 'open' ? 'under-way' : 'over';
}

/** "Finding 2 (A name is unclear.)": a finding named in a report. */
const namedFinding = (f: Finding, number: number | undefined): string => `Finding ${number ?? '?'} (${f.brief.length > 80 ? `${f.brief.slice(0, 79)}…` : f.brief})`;

/**
 * How a review ended, in the words its author's delegate parent and waiters are told once it is over: clean, or
 * what became of each finding of its last round (sent to be fixed, dismissed, left open). One that was cut short says
 * so, why, that nothing was concluded and that it can be started again, beside what an earlier round really found. One
 * that finished with no finding to name (it said something must change in its summary alone) says that: the session told
 * may be on another computer, with nothing else to go by. `problem`: what its review-end card says, for a review stored
 * before `ended` was.
 */
export function reviewOutcome(review: Pick<Review, 'reviewer' | 'round' | 'verdict' | 'summary' | 'ended'>, findings: readonly Finding[], problem = ''): string {
  const rounds = review.round === 1 ? '1 round' : `${review.round} rounds`;
  const head = `the review of its work by ${review.reviewer} is over (${rounds})`;
  const { shown, numberOf } = roundNumbered(findings);
  const kept = shown.filter((f) => !f.dismissed);
  const list = (fs: readonly Finding[]) => fs.map((f) => namedFinding(f, numberOf.get(f.id))).join('; ');
  if (review.verdict === 'clean') return `${head}: nothing must change${kept.length > 0 ? `; it left ${kept.length === 1 ? '1 finding that does' : `${kept.length} findings that do`} not block` : ''}.`;
  const fixing = kept.filter((f) => f.fixAsked);
  const open = kept.filter((f) => !f.fixAsked);
  const dismissed = findings.length - kept.length;
  const parts = [fixing.length > 0 ? `the user asked for ${fixing.length === 1 ? 'one' : fixing.length} to be fixed, and it worked on ${fixing.length === 1 ? 'it' : 'them'}: ${list(fixing)}` : '', open.length > 0 ? `${open.length} left open: ${list(open)}` : '', dismissed > 0 ? `${dismissed} dismissed by the user` : ''].filter(Boolean);
  const cut = cutShort(review, 'the review of its work');
  if (cut) return `${cut}, and it can be started again.${parts.length > 0 ? ` From the last round it finished: ${parts.join('. ')}.` : ''}`;
  const why = review.ended?.why || problem;
  if (parts.length > 0) return `${head} with findings: ${parts.join('. ')}.${why ? ` ${why}` : ''}`;
  const said = review.summary?.trim();
  if (said) return `${head}. It asked for changes but listed no separate findings.${why ? ` ${why}` : ''} What it said: ${said}`;
  return `${head} and left no findings. ${why || 'It did not say why; its conversation has what it wrote.'}`;
}

const VERDICT_CLEAN = 'VERDICT: NOTHING TO FIX';
const VERDICT_FINDINGS = 'VERDICT: FIX FIRST';

/**
 * How a finished review stands, for a run's stage report and the description of the request the run opens: what the
 * reviewer concluded, then each finding of its last round nobody dismissed or sent to be fixed, by number, so findings
 * that do not block are carried forward rather than lost. '' when there was no review or it is not over.
 */
export function reviewReport(review: Pick<Review, 'reviewer' | 'round' | 'status' | 'verdict' | 'ended'> | null, findings: readonly Finding[]): string {
  if (!review || review.status !== 'done') return '';
  const rounds = review.round === 1 ? '1 round' : `${review.round} rounds`;
  const cut = cutShort(review, 'The review');
  const head = cut ? `${cut}.` : review.verdict === 'clean' ? `Reviewed by ${review.reviewer} (${rounds}): nothing must change.` : `Reviewed by ${review.reviewer} (${rounds}): findings were still open after its last round.`;
  const { shown, numberOf } = roundNumbered(findings);
  const left = shown.filter((f) => !f.dismissed && !f.fixAsked);
  if (left.length === 0) return head;
  const label = review.verdict === 'clean' ? 'Not blocking, left for later' : 'Left open';
  return `${head}\n\n${label}:\n${left.map((f) => `- Finding ${numberOf.get(f.id) ?? '?'}${f.priority ? ` (${f.priority})` : ''}: ${f.brief}`).join('\n')}`;
}

/** The reviewer's brief: adversarial, concrete, ending in one of two lines Kestrel reads. */
export function reviewBrief(base: string | null, authorReports = ''): string {
  const range = base ? `Everything since the commit ${base} is the work under review: \`git diff ${base}\` shows it, uncommitted changes included, and \`git log ${base}..HEAD\` its commits.` : 'The work under review is what this branch changes: use `git status`, `git diff` and `git log` to see it.';
  return [
    'Review this work as a sceptical second engineer from another team would, before it becomes a pull request. Your job is to find what is wrong with it, not to approve it.',
    range,
    'Read the changed code and the code around it. Trust the author’s report of passing tests and type checks, including runs before the request was opened. If the code changed afterward, rerun only the affected tests. Run any relevant checks still missing. Look for: bugs and wrong behaviour, cases not handled, things the change breaks elsewhere, tests that do not test what they claim, security and data-loss risks, and anything the change says it does but does not.',
    ...(authorReports ? [`Recent reports from the author (oldest first):\n${authorReports}`] : []),
    'Hand over your findings with the post_review tool, once, as the last thing in your turn. This is required, whatever else you use to review (a review skill or command of your own included): Kestrel shows the user only what comes through post_review, and a round that ends without it is not taken as finished. Give verdict "request_changes" when anything must change before this is merged, "approve" when nothing must; a summary of a few sentences; and findings, most serious first, one problem each, with a brief, the technical detail, a fix, a priority, whether it blocks, and the file and line in refs. When only the user can settle a finding (whether a behaviour is intended, say), put that one question in its question field. Leave out style preferences and praise. If you checked something and it holds, do not list it.',
    `Also end your message with exactly one of these two lines, alone: "${VERDICT_FINDINGS}" when anything must change before this is merged, or "${VERDICT_CLEAN}" when nothing must.`,
  ].join('\n\n');
}

/** What the reviewer's last message concluded; findings unless it plainly said there is nothing to fix. */
export const verdictOf = (said: string): 'clean' | 'findings' => (said.toUpperCase().includes(VERDICT_CLEAN) && !said.toUpperCase().includes(VERDICT_FINDINGS) ? 'clean' : 'findings');

/** What the author is told after a round with findings. */
export function findingsText(review: Pick<Review, 'reviewer' | 'round' | 'rounds'>, said: string): string {
  const after = review.round < review.rounds ? `When your turn ends, ${review.reviewer} looks again (round ${review.round + 1} of ${review.rounds}).` : 'This was the last round: the user decides from here.';
  return `[Kestrel] ${review.reviewer} reviewed your work (round ${review.round} of ${review.rounds}) and found things to fix. Its findings: ${said}\n\nFor each finding: fix it if it is right, and if you disagree say so and why, briefly. Do not argue style. Then say what you changed. ${after}`;
}

/** What the reviewer is asked for the next round. */
export function nextRoundText(review: Pick<Review, 'round' | 'rounds'>, authorSaid: string): string {
  return `[Kestrel] The author acted on your findings.${authorSaid ? ` It says: ${authorSaid}` : ''}\n\nLook again (round ${review.round} of ${review.rounds}): check each finding was really fixed, reuse reported passing checks and rerun only tests affected by later edits, weigh any disagreement on its merits, and look for anything the fixes broke. Hand over with post_review as before, and in its earlier field say what became of every finding of the round before, by its id: "fixed" when you checked it is, "open" when it still holds (it is carried forward as the same finding: do not list it again in findings), or "withdrawn" when the author's disagreement convinces you; with author_says_fixed and the commit when the author says it fixed it in one, and for each open finding a note naming what you checked in the current work and why it still holds. Address the author’s fix or disagreement when given. In findings list only what is new. End with the verdict line.`;
}

/** What a reviewer that answered in text only is asked, once: hand the findings over properly. */
export function handOverAgainText(review: Pick<Review, 'round' | 'rounds'>): string {
  return `[Kestrel] Your findings came only as text, and Kestrel shows the user findings, not text. Hand them over now with the post_review tool, in its fields: for each, a brief, the detail, a fix, a priority, whether it blocks, and the file and line in refs${review.round > 1 ? ', and in earlier what became of each finding of the round before' : ''}. Do not review again; hand over what you found (round ${review.round} of ${review.rounds}), and end your turn.`;
}

/** The line the user sees in the author's conversation when the review is over. */
export function reviewEndNotice(review: Pick<Review, 'reviewer' | 'round' | 'verdict' | 'ended'>): string {
  const cut = cutShort(review, 'The review of this work');
  if (cut) return `${cut}, and it can be started again.`;
  const rounds = review.round === 1 ? '1 round' : `${review.round} rounds`;
  return review.verdict === 'clean'
    ? `${review.reviewer} reviewed this work (${rounds}) and found nothing that must change before it is merged.`
    : `${review.reviewer} reviewed this work (${rounds}) and still has findings. Read them in its conversation and decide which fixes to request.`;
}

const SUMMARY_MAX = 1500;
export const clipSummary = (said: string): string => (said.length > SUMMARY_MAX ? `${said.slice(0, SUMMARY_MAX - 1)}…` : said);

/** What a pull request's description says about the review; '' when there was none or it is not over. */
export function reviewForRequest(review: Review | null): string {
  if (!review || review.status !== 'done') return '';
  const cut = cutShort(review, 'The review');
  if (cut) return review.summary ? `${cut}. Findings from the last round it finished:\n\n${review.summary}` : `${cut}.`;
  const head = review.verdict === 'clean' ? `Reviewed by ${review.reviewer} before opening: nothing that must change.` : `Reviewed by ${review.reviewer} before opening. Open findings from its last round:`;
  return review.verdict === 'clean' || !review.summary ? head : `${head}\n\n${review.summary}`;
}

/** The choices the Create pull request form offers (Matt, 2026-11-20), in his order. */
export const REVIEW_CHOICES = ['before', 'after', 'skip', 'skip-session', 'never'] as const;
export type ReviewChoice = (typeof REVIEW_CHOICES)[number];
export const REVIEW_CHOICE_LABEL: Record<ReviewChoice, string> = {
  before: 'Review before opening PR',
  after: 'Open PR and start review',
  skip: 'Skip review',
  'skip-session': "Don't ask again for this session",
  never: "Don't ask again",
};

/** What is posted to the pull request when a review asked to be posted there ends. */
export function reviewComment(review: Review): string {
  const rounds = review.round === 1 ? '1 round' : `${review.round} rounds`;
  const cut = cutShort(review, 'The review');
  if (cut) return review.summary ? `${cut}. Findings from the last round it finished:\n\n${review.summary}` : `${cut}.`;
  const head = review.verdict === 'clean' ? `**Review by ${review.reviewer}** (${rounds}, run in Kestrel): nothing that must change before this is merged.` : `**Review by ${review.reviewer}** (${rounds}, run in Kestrel): open findings from its last round.`;
  return review.verdict === 'clean' || !review.summary ? head : `${head}\n\n${review.summary}`;
}

/** What the form and the start notice add when the reviewer runs on the author's own agent: it is allowed, and it is not a second provider. */
export const sameAgentNote = (reviewer: string, agentLabel: string): string => `${reviewer} runs on ${agentLabel}, the same agent as this session. For a second opinion from another provider, point Review at another preset in Settings → Models & roles → Who does what.`;

/** The card offered when an agent opened a pull request itself: the form's choices, less the one that is too late. */
/** The review offer's suggestion kind (suggestions/review-kind.ts), named here so the window's card can tell it. */
export const REVIEW_OFFER_KIND = 'review';
export const REVIEW_CARD = { start: 'Start review', always: 'Always start reviews', skip: 'Not now', never: "Don't ask again" } as const;

/** What an agent is told when it asks for a review of its own session's work: the question is the user's, and it is never asked twice. */
export const REVIEW_ASKED = 'The user is being asked whether to have this work reviewed. If they say yes the review starts when your turn ends, in this worktree, and you are given its findings. Do not start a review another way, do not review it yourself, and do not wait for the answer: finish what is left and end your turn.';
export const REVIEW_STARTS = 'A review of this work starts when your turn ends, in this worktree, by the reviewer the user chose; you are given its findings. Do not start another or review it yourself: finish what is left and end your turn.';
