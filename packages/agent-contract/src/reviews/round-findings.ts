// The findings of one round of the review of a session's own work (delegation.ts `startReview`), as
// a card in that session's conversation (2026-11-24). The reviewer hands them over with
// `post_review`, in the one finding shape (shared/findings.ts); the author is given them as news for
// its next turn and the user sees the card, drawn by the same component as a pull-request review's.
// They warn and never block: nothing waits on the card, and the user may act on any finding at any
// time (ask for it to be fixed, answer the reviewer's question about it, dismiss it, or talk it over
// in a sidebar). Pure and browser-safe.
//
// What the user sees are always findings (Matt, 2026-11-24): a reviewer that answers only in text is
// asked once to hand them over properly, and if it still does not, its words become one finding
// marked as unstructured, with why (`unstructuredFinding`). From the second round the reviewer says
// what became of each finding of the round before (`earlier`): fixed, still open or withdrawn, and
// whether and in which commit the author says it fixed it. A finding still open is carried forward,
// the same finding with the same number (`carryForward`), not a new one.
//
// When the review ends with findings still open, the author's conversation gets a card that stays
// above the message box until the user asks for fixes from it or carries on (`ReviewEnd`). It reads the
// findings from the last round's card, so there is one copy of them, and every action on it is a finding's own.
import { blockingFindings, BRIEF_MAX, DETAIL_MAX, findingText, FINDING_PRIORITIES, idNumber, keptFindings, numberedFindings, orderFindings, type Finding, type FindingPriority } from './findings.ts';
import type { ReviewVerdict } from './review-reply.ts';
import { isSelectableAgent, type Agent } from '../core/model.ts';

/** What became of a finding of the round before, as the reviewer says when it looks again. */
export type EarlierStatus = 'fixed' | 'open' | 'withdrawn' | 'unknown';
export const EARLIER_STATUSES: readonly Exclude<EarlierStatus, 'unknown'>[] = ['fixed', 'open', 'withdrawn'];

export interface EarlierFinding {
  /** The finding of the round before (its id, so its number). */
  id: string;
  /** Its brief and priority as they were, so the card can name a fixed one that is on no later card. */
  brief: string;
  priority: FindingPriority;
  /** `fixed`: the reviewer checked it is. `open`: it still holds, and is carried forward. `withdrawn`: the reviewer accepts the author's disagreement. `unknown`: the reviewer did not say (it never handed over findings). */
  status: EarlierStatus;
  /** The author says it fixed it. */
  claimed?: boolean;
  /** The commit the author says it fixed it in. */
  commit?: string;
  /** The reviewer's few words on it. */
  note?: string;
}

/** A reviewer's agent, and its model by name; no `model` when its name was not known. */
export interface ReviewedBy {
  agent: Agent;
  model?: string;
}

/** A stored `reviewedBy`, or null when it cannot be read. */
export function asReviewedBy(value: unknown): ReviewedBy | null {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  if (!isSelectableAgent(v.agent)) return null;
  return { agent: v.agent, ...(typeof v.model === 'string' && v.model ? { model: v.model } : {}) };
}

export interface RoundFindings {
  /** Who reviewed, in words ("Astra (Codex · …)"). */
  reviewer: string;
  /** Who that is in parts, the model by the name it had then; read anywhere. Absent on rounds from before, whose text may hold a model's id. Added 2026-12-22. */
  reviewedBy?: ReviewedBy;
  /** The reviewer's session. */
  reviewerId: string;
  /** The round these are of, from 1, and how many there are. */
  round: number;
  rounds: number;
  /** `findings`: something must change before this is merged; `clean`: nothing must. */
  verdict: 'clean' | 'findings';
  /** The reviewer's few sentences on the work. */
  summary: string;
  findings: Finding[];
  /** From the second round: what became of each finding of the round before. Added 2026-11-24. */
  earlier?: EarlierFinding[];
  /** The reviewer's message its round ended on: where "Open the review" takes the user. Added 2026-11-24. */
  at?: string;
  /**
   * The review ended with this round: these are the findings as they finally stand, drawn as the full
   * findings card with its actions. A round before it (absent) was passed between reviewer and author
   * and is drawn as one quiet folded line (Matt, 2026-11-24: "at the point where the parent has heard
   * from the sub-agent and the findings are the findings, then the parent should display the findings
   * cards"). Added 2026-11-24.
   */
  final?: true;
  /** Successful bulk submission on this card. Comments are scoped to this round for replay detection. */
  submitted?: { comments: Record<string, string[]> };
  /** Previously requested fixes carried with no new evidence. Only an explicit selection requests another attempt. */
  repeated?: string[];
  /**
   * Cancel review, or Done, on a final card no review-end card decides (design/card-cancel/, 2026-12-18): it no longer
   * stands above the message box anywhere, after a reload or on another device; its findings stay in the conversation.
   */
  closed?: true;
  /**
   * The commit this round read, when none of the work was uncommitted: a merge that contains it closes the findings
   * nobody decided on (pull-requests/merged-findings.ts). Absent on older cards.
   */
  reviewed?: string;
  /** When the reviewer's turn with these ended (its activity time): a later one is work this does not show. */
  endedAt?: number;
}

export const NOTE_MAX = 600;
const COMMIT = /^[0-9a-f]{7,40}$/i;

/** What the reviewer's hand-over concluded: something must change when it asked for changes or a kept finding blocks. */
export const roundVerdict = (verdict: ReviewVerdict, findings: readonly Finding[]): 'clean' | 'findings' => (verdict === 'request_changes' || blockingFindings(findings).length > 0 ? 'findings' : 'clean');

/** A rounds card's numbering: each finding keeps its own number from round to round. */
export const roundNumbered = <T extends Pick<Finding, 'id' | 'blocking' | 'priority' | 'dismissed'>>(findings: readonly T[]) => numberedFindings(findings, true);

/** "Finding 2" for a finding's id. */
const named = (id: string): string => `Finding ${idNumber(id)}`;

/** One earlier finding's fate in words: "Finding 2: fixed, in abc1234." */
export function earlierText(e: EarlierFinding): string {
  const commit = e.commit ? ` in ${e.commit.slice(0, 7)}` : '';
  const said = e.claimed ? `the author says it fixed it${commit}` : '';
  const fate =
    e.status === 'fixed'
      ? `fixed${commit}`
      : e.status === 'withdrawn'
        ? 'withdrawn by the reviewer'
        : e.status === 'open'
          ? `still open${said ? `, though ${said}` : ''}`
          : `the reviewer did not say what became of it${said ? ` (${said})` : ''}`;
  return `${named(e.id)}: ${fate}.${e.note ? ` ${e.note}` : ''}`;
}

/** The findings in plain text, numbered as the card numbers them: what the author is told and a pull request's description carries. */
export function roundFindingsText(card: Pick<RoundFindings, 'summary' | 'findings' | 'earlier'>): string {
  const { shown, numberOf } = roundNumbered(card.findings);
  const kept = shown.filter((f) => !f.dismissed);
  const earlier = card.earlier?.length ? `Since the round before:\n${card.earlier.map(earlierText).join('\n')}` : '';
  return [card.summary, earlier, ...kept.map((f) => findingText(f, numberOf.get(f.id)))].filter(Boolean).join('\n\n');
}

/** The line the author's conversation shows with the card; the findings themselves reach the agent as news with it. */
export function roundNotice(card: Pick<RoundFindings, 'reviewer' | 'round' | 'rounds'>): string {
  const after = card.round < card.rounds ? `When your turn ends, ${card.reviewer} looks again (round ${card.round + 1} of ${card.rounds}).` : 'This was the last round: the user decides from here.';
  return `[Kestrel] ${card.reviewer} reviewed your work (round ${card.round} of ${card.rounds}); its findings come with this message. For each: fix it if it is right, and if you disagree say so and why, briefly. Do not argue style, and leave a question the reviewer put to the user for the user. Then say what you did with each, by its number, and the commit a fix is in when you committed it ("Finding 2: fixed in abc1234", "Finding 3: not changed, because …"). ${after}`;
}

/** The findings as news for the author's turn: what the card shows, in words. */
export const roundNews = (card: RoundFindings): string => `[Kestrel] ${card.reviewer}'s findings, round ${card.round} of ${card.rounds}:\n\n${roundFindingsText(card)}`;

/** What the user's "Ask to fix" sends to the session whose work it is. */
export function fixMessage(f: Finding, number: number | undefined, reviewer: string): string {
  return fixAllMessage([{ finding: f, number }], reviewer);
}

/** What "Ask to fix" sends for several findings at once, from the card that stays after the review. */
export function fixAllMessage(findings: readonly { finding: Finding; number: number | undefined }[], reviewer: string, earlier: readonly EarlierFinding[] = []): string {
  const what = findings.length === 1 ? 'this finding' : `these ${findings.length} findings`;
  const details = findings.map(({ finding, number }) => {
    const latest = earlier.find((e) => e.id === finding.id && e.status === 'open');
    return [findingText(finding, number), latest?.note && earlierText(latest)].filter(Boolean).join('\n');
  });
  return `Please fix ${what} from ${reviewer}'s review:\n\n${details.join('\n\n')}`;
}

/** What answering a finding's question sends to the session the card is in. */
export function answerMessage(f: Finding, number: number | undefined, answer: string): string {
  return `About ${number !== undefined ? `finding ${number}` : 'a finding'} of the review ("${f.brief}"), the question was: ${f.question ?? ''}\n\nMy answer: ${answer}`;
}

// ---- carried forward ---------------------------------------------------------------------------

/**
 * The reviewer's word on the round before's findings, checked against them: every kept finding of
 * that round accounted for once, or the reason it is not. `previous` is that round's card's findings.
 */
export function checkEarlier(given: unknown, previous: readonly Finding[]): { earlier: EarlierFinding[] } | { problem: string } {
  const owed = keptFindings(previous);
  const list = given === undefined || given === null ? [] : given;
  if (!Array.isArray(list)) return { problem: 'earlier must be a list of { id, status }.' };
  if (owed.length === 0) return list.length === 0 ? { earlier: [] } : { problem: 'There is no finding of an earlier round to account for: leave earlier out.' };
  const byId = new Map(owed.map((f) => [f.id, f]));
  const earlier: EarlierFinding[] = [];
  for (const raw of list) {
    const e = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    const id = typeof e.id === 'string' ? e.id.trim() : '';
    const was = byId.get(id);
    if (!was) return { problem: `earlier names "${id}", which is not a finding of the round before. Its findings are ${owed.map((f) => f.id).join(', ')}.` };
    if (earlier.some((x) => x.id === id)) return { problem: `earlier names ${id} twice.` };
    if (!EARLIER_STATUSES.includes(e.status as never)) return { problem: `${id}: status must be one of ${EARLIER_STATUSES.join(', ')}.` };
    const commit = typeof e.commit === 'string' ? e.commit.trim() : '';
    if (commit && !COMMIT.test(commit)) return { problem: `${id}: commit must be a commit's hash (7 to 40 hex characters).` };
    const note = typeof e.note === 'string' ? e.note.trim() : '';
    if (e.status === 'open' && (!note || [was.brief, was.detail, was.fix].includes(note))) {
      return { problem: `${id}: explain in note what you checked in the current work and why the finding still holds.` };
    }
    if (note.length > NOTE_MAX) return { problem: `${id}: note is longer than ${NOTE_MAX} characters.` };
    earlier.push({ id, brief: was.brief, priority: was.priority, status: e.status as EarlierStatus, ...(e.author_says_fixed === true ? { claimed: true } : {}), ...(commit ? { commit } : {}), ...(note ? { note } : {}) });
  }
  const missing = owed.filter((f) => !earlier.some((e) => e.id === f.id));
  if (missing.length > 0) return { problem: `Say in earlier what became of ${missing.map((f) => `${f.id} ("${f.brief.slice(0, 60)}")`).join(', ')} from the round before: fixed, open or withdrawn.` };
  return { earlier: orderEarlier(earlier) };
}

/**
 * The findings of the round before that the reviewer answers for when it looks again. Every one of them, except after
 * the user decided on that round's card (`final`) and asked for some to be fixed (`requested`: the ids they asked
 * for, commented on or answered): then only those. A finding the user was shown and passed over is not raised with
 * them again (Matt, 2026-12-10: "the original ones are still on there, so I end up going through the whole list
 * again"); it stays on the card it was on.
 */
export function owedFindings(previous: Pick<RoundFindings, 'findings' | 'final'> | null, requested?: readonly string[]): Finding[] {
  if (!previous) return [];
  if (!previous.final || !requested) return previous.findings;
  return previous.findings.filter((f) => requested.includes(f.id));
}

/** What a reviewer verifying requested fixes is told about the findings the user passed over; '' when there is none. */
export function passedOverText(previous: Pick<RoundFindings, 'findings' | 'final'> | null, requested?: readonly string[]): string {
  const owed = new Set(owedFindings(previous, requested).map((f) => f.id));
  const passed = keptFindings(previous?.findings ?? []).filter((f) => !owed.has(f.id));
  if (passed.length === 0) return '';
  return `The user saw ${passed.map((f) => f.id).join(', ')} and did not ask for ${passed.length === 1 ? 'it' : 'them'} to be fixed: ${passed.length === 1 ? 'it is' : 'they are'} closed. Leave ${passed.length === 1 ? 'it' : 'them'} out of earlier and do not raise ${passed.length === 1 ? 'it' : 'them'} again in findings.`;
}

/** Earlier findings, the ones still open first, then by priority. */
const orderEarlier = (earlier: readonly EarlierFinding[]): EarlierFinding[] => {
  const rank = (e: EarlierFinding) => (e.status === 'open' ? 0 : 1) * 10 + FINDING_PRIORITIES.indexOf(e.priority);
  return [...earlier].sort((a, b) => rank(a) - rank(b));
};

/** Every earlier finding marked `unknown`: the reviewer never said (it answered in text only). */
export const earlierUnknown = (previous: readonly Finding[]): EarlierFinding[] => keptFindings(previous).map((f) => ({ id: f.id, brief: f.brief, priority: f.priority, status: 'unknown' }));

/** The highest finding number a card has used, its earlier findings included. */
export const lastNumber = (card: Pick<RoundFindings, 'findings' | 'earlier'> | null): number => Math.max(0, ...(card?.findings ?? []).map((f) => idNumber(f.id)), ...(card?.earlier ?? []).map((e) => idNumber(e.id)));

/** The highest finding number used on any of a review's round cards. */
export const highestNumber = (cards: readonly Pick<RoundFindings, 'findings' | 'earlier'>[]): number => Math.max(0, ...cards.map(lastNumber));

// A reviewer can repeat an old finding in the new list, even after the user passed it over.
// Match the reported issue and location, independent of numbering, priority and proposed remedy.
export function newFindings(history: readonly RoundFindings[], incoming: readonly Finding[]): Finding[] {
  const key = (f: Finding) => JSON.stringify([f.brief, f.detail, f.question, f.refs.map(r => [r.path, r.line, r.end]).sort()]);
  // A resolved id can regress. Keep suppressing copies of any newer occurrence still open or passed over.
  const resolved = new Set(history.flatMap(card => (card.earlier ?? [])
    .filter(e => e.status === 'fixed' || e.status === 'withdrawn').map(e => e.id)));
  const seen = new Set(history.flatMap(card => card.findings.filter(f => !resolved.has(f.id)).map(key)));
  return incoming.filter(f => {
    const identity = key(f);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

// Both automatic rounds and requested fixes can retry a finding when the reviewer explains
// a new failure. Comparing by id keeps the same explanation useful on a different finding.
export function newOpenNotes(card: RoundFindings, history: readonly RoundFindings[]): Set<string> {
  const previous = history.filter(r => r.round < card.round);
  return new Set((card.earlier ?? []).filter(e => e.status === 'open' && e.note &&
    !previous.some(r => r.earlier?.some(old => old.id === e.id && old.status === 'open' && old.note === e.note))
  ).map(e => e.id));
}

/** Verification can carry a submitted fix for the record without asking for it again.
 * An actual failure to verify (unknown status) stays retryable. */
export function markRepeatedFixes(card: RoundFindings, history: readonly RoundFindings[], fresh = newOpenNotes(card, history)): RoundFindings {
  const submitted = new Set(history.flatMap(r => r.findings.filter(f => f.fixAsked && !f.pendingRelay).map(f => f.id)));
  const repeated = (card.earlier ?? []).filter(e => e.status === 'open' && e.note && submitted.has(e.id) && !fresh.has(e.id)).map(e => e.id);
  if (!repeated.length) return card;
  return { ...card, repeated };
}

/**
 * A round's findings: the round before's findings the reviewer still holds, the same findings (same
 * id, same number, marked with the round they were first raised in), then the new ones, numbered on
 * from the last number used, highest priority first.
 */
export function carryForward(previous: RoundFindings | null, earlier: readonly EarlierFinding[], fresh: readonly Finding[], used = lastNumber(previous)): Finding[] {
  const open = new Set(earlier.filter((e) => e.status === 'open').map((e) => e.id));
  const carried = (previous?.findings ?? []).filter((f) => open.has(f.id) && !f.dismissed).map(({ fixAsked: _f, pendingRelay: _relay, ...f }) => ({ ...f, since: f.since ?? previous!.round }));
  // `used`: the highest number the whole review has used, when the caller knows it. The round before may no longer
  // hold the highest (a finding the user passed over stays on its own card), and a number is never given twice.
  let next = Math.max(used, lastNumber(previous));
  const added = orderFindings(fresh).map((f) => ({ ...f, id: `f${(next += 1)}` }));
  return [...carried, ...added];
}

/** The reviewer's text as the one finding, when it never handed over findings: nothing it said is lost, and the card says why it looks this way. */
export function unstructuredFinding(said: string, reviewer: string, previous: RoundFindings | null, used = lastNumber(previous)): Finding {
  const text = said.trim() || '(It wrote nothing.)';
  return {
    id: `f${Math.max(used, lastNumber(previous)) + 1}`,
    brief: `${reviewer} says something must change, but gave its findings only as text. Its words are under the explanation.`.slice(0, BRIEF_MAX),
    detail: text.length > DETAIL_MAX ? `${text.slice(0, DETAIL_MAX - 1)}…` : text,
    priority: 'high',
    blocking: true,
    refs: [],
    unstructured: `${reviewer} was asked twice to hand its findings over as findings and answered in text both times, so Kestrel could not give them a priority or a line of code.`,
  };
}

// ---- after the review ---------------------------------------------------------------------------

/** A review that ended before it reached a conclusion: Kestrel restarted, someone stopped it, or a step of it failed. */
export const EARLY_ENDS = ['interrupted', 'stopped', 'failed'] as const;
export type EarlyEnd = (typeof EARLY_ENDS)[number];

/** How a review that reached no conclusion ended, in words: "was interrupted in round 2: Kestrel restarted …". */
export function earlyEndText(ended: { early: EarlyEnd; why: string }, round: number): string {
  const why = ended.why.trim();
  return `${ended.early === 'failed' ? 'failed' : `was ${ended.early}`} in round ${round}: ${/[.!?]$/.test(why) ? why : `${why}.`}`;
}

/** How the review of this session's work ended with findings still open: a card that stays until the user asks for fixes from it or carries on. Added 2026-11-24. */
export interface ReviewEnd {
  reviewer: string;
  reviewerId: string;
  /** How many rounds it ran. */
  rounds: number;
  /** The message id of its last round's card, in the same conversation: the findings are read there. Absent when that round left none. */
  card?: string;
  /** The reviewer's message its last round ended on. */
  at?: string;
  /** `open`: shown above the message box, and the session needs the user. `closed`: the user asked for fixes from it, carried on, or decided every finding on its round's card. */
  state: 'open' | 'closed';
  /** The user explicitly chose Continue without fixes. Automatic closure is not consent. */
  continued?: true;
  /** The user brought the card back after it closed: a merge of the work does not close it again. */
  reopened?: true;
  /** How many times it was brought back: each is an ending of its own to a window that put it away. Absent from older computers. */
  restores?: number;
  /** Why it ended early, when it did (the reviewer could not look again). */
  problem?: string;
  /** It ended before it reached a conclusion, and how; `problem` says why. Absent when it finished. */
  early?: EarlyEnd;
}

/** A review-end card's message id. */
export const reviewEndId = (reviewerId: string, verificationRound?: number): string =>
  `review-end-${reviewerId}${verificationRound === undefined ? '' : `-fix-${verificationRound}`}`;

export function sanitizeReviewEnd(value: unknown): ReviewEnd | null {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  if (typeof v.reviewer !== 'string' || typeof v.reviewerId !== 'string') return null;
  return {
    reviewer: v.reviewer,
    reviewerId: v.reviewerId,
    rounds: typeof v.rounds === 'number' ? v.rounds : 1,
    ...(typeof v.card === 'string' ? { card: v.card } : {}),
    ...(typeof v.at === 'string' ? { at: v.at } : {}),
    state: v.state === 'closed' ? 'closed' : 'open',
    ...(v.state === 'closed' && v.continued === true ? { continued: true as const } : {}),
    ...(v.reopened === true ? { reopened: true as const } : {}),
    ...(typeof v.restores === 'number' && Number.isSafeInteger(v.restores) && v.restores > 0 ? { restores: v.restores } : {}),
    ...(typeof v.problem === 'string' && v.problem ? { problem: v.problem } : {}),
    ...(EARLY_ENDS.some((e) => e === v.early) ? { early: v.early as EarlyEnd } : {}),
  };
}

type Messages = readonly { id?: string; roundFindings?: RoundFindings; reviewEnd?: ReviewEnd }[];

/** Snapshots can fill in an earlier round after a later one arrived live. For a given
 * reviewer the highest round wins, and its ending outranks the findings it refers to. */
export function latestReviewCards<T extends Messages[number]>(messages: readonly T[]): Map<string, T> {
  const latest = new Map<string, T>();
  const rank = (m: T) => m.reviewEnd ? 2 * m.reviewEnd.rounds + 1 : 2 * m.roundFindings!.round;
  for (const m of messages) {
    const reviewer = m.reviewEnd?.reviewerId ?? m.roundFindings?.reviewerId;
    if (!reviewer || !m.id || (!m.reviewEnd && !m.roundFindings?.final)) continue;
    const before = latest.get(reviewer);
    if (!before || rank(m) >= rank(before)) latest.set(reviewer, m);
  }
  return latest;
}

/** The findings a review-end card is about: its last round's kept ones, highest priority first, with their numbers. */
export function openFindings(messages: Messages, end: Pick<ReviewEnd, 'card'>): { findings: Finding[]; numberOf: Map<string, number>; earlier?: EarlierFinding[] } {
  const round = end.card ? messages.find((m) => m.id === end.card)?.roundFindings : undefined;
  const { shown, numberOf } = roundNumbered(round?.findings ?? []);
  return { findings: shown.filter((f) => !f.dismissed), numberOf, earlier: round?.earlier };
}

/** Choices on a card's findings that are not saved yet (a click the server has not answered), counted as made. */
export interface PendingChoices {
  asked?: readonly string[];
  dismissed?: readonly string[];
}

/** The findings of a review-end card the user has not decided on yet: open (not dismissed), and no fix asked for. */
export function undecidedFindings(messages: Messages, end: Pick<ReviewEnd, 'card'>, pending: PendingChoices = {}): Finding[] {
  const asked = new Set(pending.asked ?? []);
  const dismissed = new Set(pending.dismissed ?? []);
  return openFindings(messages, end).findings.filter((f) => !f.fixAsked && !asked.has(f.id) && !dismissed.has(f.id));
}

/**
 * Whether a review-end card leaves by itself after a finding changed on its round's card (Matt, 2026-11-28): it was
 * about findings, and every one is now dismissed or has had a fix asked for, so the author is fixing them and the next
 * round brings its own card. A fix asked for from the review-end card itself always closes it, chosen or not (Matt,
 * 2026-11-30, issue 138; review-end.ts `fix`): this rule is for its round's card only. A card that never had findings
 * (its review ended early) is left for Carry on.
 */
export function reviewEndDecided(messages: Messages, end: Pick<ReviewEnd, 'card'>, pending: PendingChoices = {}): boolean {
  const round = end.card ? messages.find((m) => m.id === end.card)?.roundFindings : undefined;
  if (!round || round.findings.length === 0) return false;
  return undecidedFindings(messages, end, pending).length === 0;
}

/** The open review-end cards about the round card `roundCard`, by message id: the ones a change to its findings may decide. */
export function reviewEndsOf(messages: Messages, roundCard: string): { id: string; end: ReviewEnd }[] {
  return messages.flatMap((m) => (m.id && m.reviewEnd?.state === 'open' && m.reviewEnd.card === roundCard ? [{ id: m.id, end: m.reviewEnd }] : []));
}

/**
 * The mark a window puts on a review-end card it put away before the server answered: the card's id and which ending
 * it is (its round card, the reviewer's last message, and how many times the user brought it back). A later review by the same reviewer gets a card with the
 * same id (`reviewEndId`) but another ending, so a mark left over from the one before never hides it.
 */
export const reviewEndMark = (id: string, end: Pick<ReviewEnd, 'card' | 'at' | 'restores'>): string => `${id}|${end.card ?? ''}|${end.at ?? ''}${end.restores ? `|${end.restores}` : ''}`;

/**
 * The open review-end card of a conversation, the newest: what sits above the message box. The one rule for whether
 * it shows, for the window and a phone; `putAway` is a window's marks (`reviewEndMark`) for cards it put away at a click.
 */
export function shownReviewEnd(messages: Messages | undefined, putAway?: ReadonlySet<string>, includesReviewer?: (id: string) => boolean): { id: string; end: ReviewEnd } | null {
  if (!messages) return null;
  const latest = latestReviewCards(messages);
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]!;
    if (!m.reviewEnd || !m.id || (includesReviewer && !includesReviewer(m.reviewEnd.reviewerId))) continue;
    if (latest.get(m.reviewEnd.reviewerId) !== m) continue;
    return m.reviewEnd.state === 'open' && !putAway?.has(reviewEndMark(m.id, m.reviewEnd)) ? { id: m.id, end: m.reviewEnd } : null;
  }
  return null;
}

/** The toast after a fix asked for from the review-end card, when it left findings undecided on the round's card; null when none. */
export function fixLeftText(left: number): string | null {
  if (left === 0) return null;
  return `Fix asked for. ${left === 1 ? 'The finding not chosen stays' : `The ${left} findings not chosen stay`} on the round card.`;
}

/** The line the conversation keeps where the review ended with findings. */
export function reviewEndLine(end: Pick<ReviewEnd, 'reviewer' | 'rounds' | 'state' | 'problem' | 'early'>, open: number): string {
  const rounds = end.rounds === 1 ? '1 round' : `${end.rounds} rounds`;
  if (end.early && end.problem) {
    const cut = `The review by ${end.reviewer} ${earlyEndText({ early: end.early, why: end.problem }, end.rounds)}`;
    return open === 0 ? `${cut} Nothing was concluded.` : `${cut} ${open} finding${open === 1 ? '' : 's'} from the last round it finished ${open === 1 ? 'is' : 'are'} still open.`;
  }
  const left = open === 0 ? 'no finding is left open' : `${open} finding${open === 1 ? ' is' : 's are'} still open`;
  return `${end.reviewer} reviewed this work (${rounds}): ${left}.${end.problem ? ` ${end.problem}` : ''}`;
}

/** What the session's row says while the card waits. */
export const REVIEW_END_NOTE = 'Needs you · Review findings';

/** The same for a review that ended early and left no finding to decide on: "Needs you · Review interrupted". */
export const reviewEndNote = (early: EarlyEnd | undefined, undecided: number): string => (early && undecided === 0 ? `Needs you · Review ${early}` : REVIEW_END_NOTE);

/** Whether a row's note is a review-end card's own, and nothing else the session waits on. */
export const isReviewEndNote = (note: string | undefined): boolean => note === REVIEW_END_NOTE || EARLY_ENDS.some((early) => note === reviewEndNote(early, 0));

/** What the user does with the review-end card (review-end.ts): the window's buttons and a phone's `reviewEnd.act`. */
export const REVIEW_END_ACTIONS = ['fix', 'close', 'cancel', 'reopen'] as const;
export type ReviewEndAction = (typeof REVIEW_END_ACTIONS)[number];
