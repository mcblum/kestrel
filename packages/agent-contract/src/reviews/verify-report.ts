// Working is shown, not said (Factories, docs/designs/factories.md section 5; Matt, 2026-12-10: "once the feature is
// declared as 'working' something actually clicks the UI, tries it, and sees that it does, in fact, work"). A part whose
// role is of kind verify runs the thing, operates it and hands over with `verify_report`: one claim per thing it tried,
// each `works`, `fails` or `could not try`, with what it saw and the screenshots it took. What may be handed over, what
// the card says and offers, and how failed claims are put to the author: one place for the server, the window and a
// phone's answer. Pure and browser-safe.
//
// The rules: nothing is called working without something to show (a claim marked works with no screenshot is refused,
// naming it); `could not try` carries its reason and is never counted as working anywhere; nothing to show means
// nothing to sign (a report with no screenshot offers no Accept, as the design card offers no "Looks right").
import type { Agent } from '../core/model.ts';
import type { SuggestionButton } from '../core/suggestions.ts';
import type { DesignShot } from './design-review.ts';

export const VERIFY_KIND = 'verify';

/** As many claims as one report holds. */
export const VERIFY_CLAIMS_MAX = 40;
/** As many screenshots as one claim names. */
export const VERIFY_SHOTS_PER_CLAIM = 4;
/** The longest claim, a sentence. */
export const VERIFY_CLAIM_MAX = 300;
/** The longest note: what was done and seen, or why it could not be tried. */
export const VERIFY_NOTE_MAX = 1000;
/** The longest summary. */
export const VERIFY_SUMMARY_MAX = 2000;

export const VERIFY_RESULTS = ['works', 'fails', 'could not try'] as const;
export type VerifyResult = (typeof VERIFY_RESULTS)[number];

/** The words each result is drawn with. */
export const VERIFY_RESULT_LABEL: Record<VerifyResult, string> = { works: 'Works', fails: 'Fails', 'could not try': 'Could not try' };

/** One thing the verifier tried, as kept on the card. Its screenshots are by reference, as a design card's are. */
export interface VerifyClaim {
  claim: string;
  result: VerifyResult;
  note: string;
  shots: DesignShot[];
}

/** One round of the report: what the verifier handed over after its first look, or after a fix. */
export interface VerifyRound {
  /** 1 for the first look. */
  round: number;
  claims: VerifyClaim[];
  summary: string;
  /** Tokens the verifier used in this round; 0 when it reported none. */
  tokens: number;
  at: number;
}

/** What the card holds: who verified whose work, and every round so far, the newest last. */
export interface VerifyReport {
  verifierId: string;
  /** The verifier's session title: what was checked. */
  title: string;
  agent: Agent;
  /** "Coastal QA", the agent of the book that ran it, or the coding agent's name. */
  verifier: string;
  /** The computer it ran on, when known ("Browser worker"). */
  machine?: string;
  /** The session whose work it checks: where failed claims go. */
  authorId: string;
  authorTitle: string;
  /** The session that started the verify part: told how it ended. */
  starterId: string;
  rounds: VerifyRound[];
  /** As many rounds as the work may take (Settings → Workflow → Review rounds, when it started). */
  limit: number;
}

/** The answers a verify card can have; `decline` is its red × (not a button). */
export const VERIFY_ANSWER = { open: 'open', accept: 'accept', send: 'send', decline: 'decline' } as const;
export type VerifyAnswerId = (typeof VERIFY_ANSWER)[keyof typeof VERIFY_ANSWER];

export const VERIFY_LABEL = { open: 'Open QA session', acceptAsIs: 'Accept as is', accept: 'Accept report', send: 'Send failure to builder', decline: 'Decline report' } as const;

// ---- what an agent hands over ---------------------------------------------------------------------------------------

/** A claim as the tool takes it, before its screenshots are found: the file names it gave. */
export interface DraftClaim {
  claim: string;
  result: VerifyResult;
  note: string;
  files: string[];
}

const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const quoted = (claim: string): string => `“${claim.length > 80 ? `${claim.slice(0, 79)}…` : claim}”`;

/**
 * What `verify_report` was given, checked: the claims and the summary, or the problem with them in words an agent can
 * act on. The one check, so every provider is refused alike.
 */
export function draftVerify(args: { claims?: unknown; summary?: unknown }): { claims: DraftClaim[]; summary: string } | { problem: string } {
  if (!Array.isArray(args.claims) || args.claims.length === 0) return { problem: 'claims is empty. Hand over one claim for each thing you tried, with its result, what you saw, and its screenshots.' };
  if (args.claims.length > VERIFY_CLAIMS_MAX) return { problem: `There are ${args.claims.length} claims; a report holds at most ${VERIFY_CLAIMS_MAX}. Keep the ones that matter most.` };
  const summary = text(args.summary);
  if (summary.length > VERIFY_SUMMARY_MAX) return { problem: `The summary is longer than ${VERIFY_SUMMARY_MAX} characters.` };
  const claims: DraftClaim[] = [];
  for (const [i, raw] of args.claims.entries()) {
    const c = obj(raw);
    const claim = text(c.claim);
    if (!claim) return { problem: `Claim ${i + 1} says nothing: each claim is one sentence saying what was tried.` };
    if (claim.length > VERIFY_CLAIM_MAX) return { problem: `The claim ${quoted(claim)} is longer than ${VERIFY_CLAIM_MAX} characters: say it in one sentence.` };
    if (!(VERIFY_RESULTS as readonly unknown[]).includes(c.result)) return { problem: `The claim ${quoted(claim)} has no result: give one of ${VERIFY_RESULTS.map((r) => `"${r}"`).join(', ')}.` };
    const result = c.result as VerifyResult;
    const note = text(c.note);
    if (note.length > VERIFY_NOTE_MAX) return { problem: `The note of ${quoted(claim)} is longer than ${VERIFY_NOTE_MAX} characters.` };
    const files = Array.isArray(c.shots) ? c.shots.map(text).filter(Boolean) : [];
    if (c.shots !== undefined && !Array.isArray(c.shots)) return { problem: `The shots of ${quoted(claim)} must be a list of file paths.` };
    if (files.length > VERIFY_SHOTS_PER_CLAIM) return { problem: `The claim ${quoted(claim)} names ${files.length} screenshots; a claim holds at most ${VERIFY_SHOTS_PER_CLAIM}.` };
    if (result === 'works' && files.length === 0) return { problem: `The claim ${quoted(claim)} is marked works with no screenshot: nothing is called working without something to show. Take one of what you saw (browser_screenshot, sim_screenshot), name it in shots, or mark the claim "fails" or "could not try".` };
    if (result === 'could not try' && !note) return { problem: `The claim ${quoted(claim)} could not be tried: say why in its note.` };
    claims.push({ claim, result, note, files });
  }
  return { claims, summary };
}

// ---- what the card says and offers ----------------------------------------------------------------------------------

export interface VerifyCounts {
  works: number;
  fails: number;
  untried: number;
}

/** How many claims of each result. `could not try` is its own count and never part of `works`. */
export function verifyCounts(claims: readonly Pick<VerifyClaim, 'result'>[]): VerifyCounts {
  return {
    works: claims.filter((c) => c.result === 'works').length,
    fails: claims.filter((c) => c.result === 'fails').length,
    untried: claims.filter((c) => c.result === 'could not try').length,
  };
}

/** Whether a round has something to show: a screenshot of any claim. Without one there is nothing to accept. */
export const roundShows = (round: Pick<VerifyRound, 'claims'>): boolean => round.claims.some((c) => c.shots.length > 0);

/** The card's heading, as drawn: what the round came to. */
export function verifyTitle(round: Pick<VerifyRound, 'round' | 'claims'>): string {
  const n = verifyCounts(round.claims);
  if (n.works === 0 && n.fails === 0) return 'No claims could be tried';
  if (n.fails === 1) return 'One claim failed';
  if (n.fails > 1) return `${n.fails} claims failed`;
  if (n.untried > 0) return 'Some claims could not be tried';
  return round.round > 1 ? 'The fix works' : 'All claims work';
}

/** The counts in a line: "2 work · 1 fail · 0 could not try". */
export const countsText = (n: VerifyCounts): string => `${n.works} work · ${n.fails} fail · ${n.untried} could not try`;

/** Whether failed claims may still go back to the author: a failure, and rounds left. */
export const canSendBack = (round: Pick<VerifyRound, 'round' | 'claims'>, limit: number): boolean => verifyCounts(round.claims).fails > 0 && round.round < limit;

/**
 * The card's buttons, secondary first and the affirmative primary last, from what the round came to: Open QA session
 * always; Accept (as is, while anything failed or could not be tried) only when there is something to show; Send failure
 * to builder while a claim failed and rounds are left.
 */
export function verifyButtons(round: Pick<VerifyRound, 'round' | 'claims'>, limit: number): SuggestionButton[] {
  const n = verifyCounts(round.claims);
  const send = canSendBack(round, limit);
  const shows = roundShows(round);
  const buttons: SuggestionButton[] = [{ id: VERIFY_ANSWER.open, label: VERIFY_LABEL.open, ...(shows || send ? {} : { primary: true }) }];
  if (shows) buttons.push({ id: VERIFY_ANSWER.accept, label: n.fails || n.untried ? VERIFY_LABEL.acceptAsIs : VERIFY_LABEL.accept, ...(send ? {} : { primary: true }) });
  if (send) buttons.push({ id: VERIFY_ANSWER.send, label: VERIFY_LABEL.send, primary: true });
  return buttons;
}

/** Why an answer cannot be given on this card, or null when it can: the one check for the window, a phone and the server. */
export function verifyAnswerRefusal(card: { buttons: readonly Pick<SuggestionButton, 'id'>[] }, answer: string): string | null {
  if (answer === VERIFY_ANSWER.decline || card.buttons.some((b) => b.id === answer)) return null;
  if (answer === VERIFY_ANSWER.accept) return 'Nothing of this report could be shown, so it cannot be accepted from this card: open the QA session to see what it did.';
  if (answer === VERIFY_ANSWER.send) return 'There is no failed claim to send back, or the rounds are used up.';
  return 'That verify card has no such answer.';
}

/** The latest round: what the card is about now. */
export const latestRound = (report: Pick<VerifyReport, 'rounds'>): VerifyRound | null => report.rounds.at(-1) ?? null;

/** The claims of `round` that failed in the round before it, by their words: drawn "Failed in round N". */
export function failedBefore(report: Pick<VerifyReport, 'rounds'>, round: number): Set<string> {
  const before = report.rounds.find((r) => r.round === round - 1);
  return new Set(before?.claims.filter((c) => c.result === 'fails').map((c) => c.claim) ?? []);
}

/** The card's text: the round's heading, the counts, and the summary. */
export function verifyReason(report: VerifyReport): string {
  const round = latestRound(report);
  if (!round) return '';
  const who = [report.verifier, report.machine].filter(Boolean).join(' on ');
  return [`${countsText(verifyCounts(round.claims))}. Tried by ${who || 'the verifier'}${round.tokens ? `, ${round.tokens.toLocaleString('en-US')} tokens` : ''}.`, round.summary].filter(Boolean).join(' ');
}

// ---- what the author and the starter are told -----------------------------------------------------------------------

const where = (shot: DesignShot): string => (shot.kind === 'raw' ? shot.ref : shot.name);

/** The failed claims as findings: what `findingsText` carries to the author. Numbered, each with what was seen and where its screenshots are. */
export function failedClaimsText(round: Pick<VerifyRound, 'claims'>): string {
  const failed = round.claims.filter((c) => c.result === 'fails');
  return failed.map((c, i) => `\n${i + 1}. ${c.claim}${c.note ? ` What it saw: ${c.note}` : ''}${c.shots.length ? ` (screenshots: ${c.shots.map(where).join(', ')})` : ''}`).join('');
}

/** What the verifier is told when the author's fix is in: try every claim again, the failed ones first. */
export function retryText(round: number, limit: number, authorSaid: string): string {
  return `[Kestrel] The author acted on the claims that failed.${authorSaid ? ` It says: ${authorSaid}` : ''}\n\nTry again (round ${round} of ${limit}): run it afresh, try each claim that failed first, then the rest again, and look for anything the fix broke. Hand over with verify_report as before, one claim per thing you tried, with screenshots of what you saw; never say works for something you did not operate.`;
}

/** What the verifier is asked once when its turn ended without a report. */
export const HAND_OVER_REPORT = '[Kestrel] Your turn ended without verify_report, and the user is shown claims, not text. Hand over what you tried now with verify_report: one claim for each thing, its result, what you saw, and the screenshots you took. Do not try anything again; hand over what you found, and end your turn.';

/** What the session a verify part reports to is told about its report: where the user is shown it, and to wait. */
export function verifyLookText(round: Pick<VerifyRound, 'round' | 'claims'>, home: { title: string }): string {
  return `It handed over its report (round ${round.round}: ${countsText(verifyCounts(round.claims))}); the user is shown it on a card in “${home.title}”. Do not report this work as working until they answer: Kestrel tells you when they do.`;
}

/** What the starter is told when the user answered the card. */
export function verifyAnsweredText(answer: 'accept' | 'send' | 'decline', r: Pick<VerifyReport, 'title' | 'verifierId' | 'authorTitle'>, round: VerifyRound): string {
  const name = `“${r.title}” (${r.verifierId})`;
  const n = verifyCounts(round.claims);
  if (answer === 'send') return `[Kestrel] The user sent the ${n.fails === 1 ? 'claim that failed' : `${n.fails} claims that failed`} in ${name} to “${r.authorTitle}” to be fixed; it is tried again when that turn ends.`;
  if (answer === 'decline') return `[Kestrel] The user declined the report of ${name}: the rounds stop here. Do not report this work as tried.`;
  const left = [n.fails ? `${n.fails} failed` : '', n.untried ? `${n.untried} could not be tried` : ''].filter(Boolean).join(' and ');
  return left ? `[Kestrel] The user accepted the report of ${name} as it is, with ${left}: say so when you report this work.` : `[Kestrel] The user accepted the report of ${name}: every claim it tried works.`;
}

/** A session's done note when its report has a failure: what `notificationsOf` tells the user about (shared/notifications.ts). */
export const VERIFY_FAILED_NOTE = 'Verification:';
export function verifyFailedNote(round: Pick<VerifyRound, 'claims'>): string | null {
  const n = verifyCounts(round.claims);
  if (n.fails === 0) return null;
  return `${VERIFY_FAILED_NOTE} ${n.fails} of ${n.works + n.fails} claims tried failed`;
}

// ---- reading a card back --------------------------------------------------------------------------------------------

const AGENTS: readonly Agent[] = ['claude', 'codex', 'opencode'];
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const whole = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

function shotOf(v: unknown): DesignShot | null {
  const s = obj(v);
  const name = str(s.name, 200);
  const ref = str(s.ref, 4096);
  const sessionId = str(s.sessionId, 200);
  if (!name || !ref || !sessionId || (s.kind !== 'raw' && s.kind !== 'attachment')) return null;
  return { name, sessionId, kind: s.kind, ref, ...(str(s.caption, 500) ? { caption: str(s.caption, 500) } : {}) };
}

function claimOf(v: unknown): VerifyClaim | null {
  const c = obj(v);
  const claim = str(c.claim, VERIFY_CLAIM_MAX);
  if (!claim || !(VERIFY_RESULTS as readonly unknown[]).includes(c.result)) return null;
  return { claim, result: c.result as VerifyResult, note: str(c.note, VERIFY_NOTE_MAX), shots: (Array.isArray(c.shots) ? c.shots : []).map(shotOf).filter((s): s is DesignShot => s !== null).slice(0, VERIFY_SHOTS_PER_CLAIM) };
}

function roundOf(v: unknown): VerifyRound | null {
  const r = obj(v);
  const claims = (Array.isArray(r.claims) ? r.claims : []).map(claimOf).filter((c): c is VerifyClaim => c !== null).slice(0, VERIFY_CLAIMS_MAX);
  if (!Number.isInteger(r.round) || (r.round as number) < 1 || claims.length === 0) return null;
  return { round: r.round as number, claims, summary: str(r.summary, VERIFY_SUMMARY_MAX), tokens: whole(r.tokens), at: whole(r.at) };
}

/** The most rounds a card keeps (the review-round setting's top). */
export const VERIFY_ROUNDS_MAX = 5;

/** A stored or carried report made safe; null when it names no verifier, author or round. */
export function sanitizeVerifyReport(value: unknown): VerifyReport | null {
  const v = obj(value);
  const verifierId = str(v.verifierId, 200);
  const authorId = str(v.authorId, 200);
  const starterId = str(v.starterId, 200);
  const rounds = (Array.isArray(v.rounds) ? v.rounds : []).map(roundOf).filter((r): r is VerifyRound => r !== null).slice(-VERIFY_ROUNDS_MAX);
  if (!verifierId || !authorId || !starterId || rounds.length === 0) return null;
  return {
    verifierId,
    authorId,
    starterId,
    title: str(v.title, 200) || 'Verification',
    authorTitle: str(v.authorTitle, 200) || 'the session whose work it is',
    agent: AGENTS.includes(v.agent as Agent) ? (v.agent as Agent) : 'claude',
    verifier: str(v.verifier, 120),
    ...(str(v.machine, 120) ? { machine: str(v.machine, 120) } : {}),
    rounds,
    limit: Math.min(VERIFY_ROUNDS_MAX, Math.max(1, whole(v.limit) || 1)),
  };
}

/** How a report ended: accepted with every claim working, accepted as is, or declined. */
export type VerifyEnd = 'accepted' | 'accepted-as-is' | 'declined';

const ENDED_WORDS: Record<VerifyEnd, string> = {
  accepted: 'The user accepted it.',
  'accepted-as-is': 'The user accepted it as is, with what failed or could not be tried.',
  declined: 'The user declined the report.',
};

/**
 * What a Build part's report says about its work being tried first ("Try it before it is called done", design section
 * 5): who tried it, in how many rounds, how the last round came out, and how it ended.
 */
export function triedLine(report: Pick<VerifyReport, 'verifier' | 'rounds'>, how: VerifyEnd): string {
  const last = report.rounds.at(-1);
  const rounds = report.rounds.length === 1 ? '' : ` in ${report.rounds.length} rounds`;
  return `Tried by ${report.verifier}${rounds}: ${last ? countsText(verifyCounts(last.claims)) : 'no claims'}. ${ENDED_WORDS[how]}`;
}
