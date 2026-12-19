// Working is shown, not said (Factories, docs/designs/factories.md section 5): a part whose role is of kind verify hands
// over what it tried with `verify_report` (shared/verify-report.ts), and when its turn ends the report is shown on ONE
// card on the top of its tree (`requestCardHome`, the rule the design card uses), with every round so far. The answers
// are carried out here: Send failure to builder hands the failed claims to the author through the review loop's own
// words (`findingsText`, the round limit from Settings → Workflow → Review rounds), and when the author's turn ends the
// same verify session tries again and the next round's card replaces the last; Accept ends it, as is or not; the red ×
// declines and stops the rounds. Storage is the cards, in their conversations, and two fields of the sessions' records
// (`verifies`, `verifyWaits`), all through the facade; nothing is pushed in the workspace state.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, sep } from 'node:path';
import type { Session, WorkspaceState } from '@kestrel/agent-contract/model';
import type { Suggestions } from './suggestions/service.ts';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import type { ToolResult } from '@kestrel/agent-contract';
import { isImageName, tokensOf, type DesignShot } from '@kestrel/agent-contract/shared/design-review';
import { canSendBack, countsText, draftVerify, failedClaimsText, HAND_OVER_REPORT, latestRound, retryText, sanitizeVerifyReport, verifyAnsweredText, verifyCounts, VERIFY_ANSWER, VERIFY_KIND, type VerifyClaim, type VerifyReport, type VerifyRound } from '@kestrel/agent-contract/shared/verify-report';
import type { VerifyEnd } from '@kestrel/agent-contract/shared/verify-report';
import { findingsText } from './shared/worktree-guests.ts';
import { requestCardHome } from './shared/request-cards.ts';
import { partKind } from '@kestrel/agent-contract/shared/roles';
import { childLinkOf } from '@kestrel/agent-contract/tree';
import type { Live } from './runtime/record.ts';
import { Refused } from '@kestrel/agent-contract/refused';

/** What the verify reports need from the runtime. */
export interface VerifyReportsHost {
  state(): Promise<WorkspaceState>;
  /** The session's live record (a stored one is loaded); null when it has none. */
  record(session: Session): Promise<Live | null>;
  saveRecord(sessionId: string): Promise<void>;
  suggestions: Suggestions;
  /** Tell a session here, as a child's report is told (`Delegation.deliver`). */
  deliver(toId: string, text: string, fromId: string): Promise<void>;
  /** A turn Kestrel starts in a session here (the author's fix, the verifier's next round), from no agent. */
  turn(sessionId: string, text: string): Promise<void>;
  /** The session's last words, clipped as a report carries them. */
  lastSaid(sessionId: string): string;
  /** A file the session names, confined as `send_file`'s is (display.ts `fileFor`). */
  fileFor(sessionId: string, path: string): Promise<{ path: string; size: number }>;
  directoryOf(sessionId: string): Promise<string | null>;
  /** A picture outside the session's folder kept with its attachments, so the card can show it; its attachment id, or null. */
  keepPicture(sessionId: string, name: string, bytes: Buffer): string | null;
  /** The rounds a new report may take (Settings → Workflow → Review rounds). */
  rounds(): Promise<number>;
  /** The name of who verified: the agent of the book that ran it, or its coding agent's. */
  verifierName(session: Session): Promise<string>;
  /** This computer's name, when it is a worker node (said on the card); null otherwise. */
  machine: string | null;
  /** The sentence that tells a corrected session it may learn from it ('' when no agent of the book runs it). */
  learnText(session: Session | undefined): Promise<string>;
  /** A round's claims counted on the author's part and the verifier's own (agent-book/parts.ts). */
  countClaims(verifierId: string, authorId: string, round: VerifyRound): Promise<void>;
  /** How a verify part ended, for whoever waits on it (`afterBuild`, delegation.ts). */
  ended?(report: VerifyReport, how: VerifyEnd): Promise<void>;
  /**
   * A workflow's stages (workflows/runner.ts): whether the verifier is one, so its starter (the run's lead) is not
   * told of each answer; and the answers that move its run (accepted: the stage passes; declined: paused there).
   */
  stage?: { is(sessionId: string): boolean; accepted(sessionId: string, summary: string): Promise<void>; declined(sessionId: string, reason: string): Promise<void> };
}

export type { VerifyEnd } from '@kestrel/agent-contract/shared/verify-report';

/** Whether a record is a verify part's: a guest or a child started for a role of kind verify. */
export const isVerifyPart = (rec: Pick<Live, 'guest' | 'roleRun'> | null | undefined): boolean =>
  (rec?.guest ? partKind(rec.guest) === 'verify' : false) || (rec?.roleRun ? partKind(rec.roleRun) === 'verify' : false);

const inside = (dir: string, path: string): boolean => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

export class VerifyReports {
  /** What a verifier handed over in the turn under way, taken when the turn ends. */
  private readonly handed = new Map<string, { claims: VerifyClaim[]; summary: string }>();
  /** Verifiers asked once, in this turn chain, to hand over with the tool. */
  private readonly asked = new Set<string>();
  /** The verifier's tokens when its round began. */
  private readonly roundStart = new Map<string, number>();
  constructor(private readonly host: VerifyReportsHost) {}

  // ---- the tool -----------------------------------------------------------------------------------------------------

  /** `verify_report`: a refusal goes back to the agent with its reason, as Kestrel's other tools do. */
  async tool(sessionId: string, args: { claims?: unknown; summary?: unknown }): Promise<ToolResult> {
    try {
      const session = (await this.host.state()).sessions.find((s) => s.id === sessionId);
      const rec = session ? await this.host.record(session) : null;
      if (!session || !isVerifyPart(rec)) throw new Refused('verify_report is only for a part whose role is of kind verify (QA), which this session is not. Say what you tried in your reply instead.');
      const draft = draftVerify(args);
      if ('problem' in draft) throw new Refused(draft.problem);
      const directory = await this.host.directoryOf(sessionId);
      const claims: VerifyClaim[] = [];
      for (const c of draft.claims) {
        const shots: DesignShot[] = [];
        for (const file of c.files) shots.push(await this.shotOf(sessionId, directory, file));
        claims.push({ claim: c.claim, result: c.result, note: c.note, shots });
      }
      this.handed.set(sessionId, { claims, summary: draft.summary });
      return { text: `Handed over ${claims.length} claim${claims.length === 1 ? '' : 's'} (${countsText(verifyCounts(claims))}). The user is shown them on a card. End your turn now.` };
    } catch (error) {
      if (error instanceof Refused) return { isError: true, text: error.message };
      throw error;
    }
  }

  /** A screenshot by reference: a path in the session's folder as it is, anything else (the scratch folder) kept with its attachments. */
  private async shotOf(sessionId: string, directory: string | null, file: string): Promise<DesignShot> {
    const { path } = await this.host.fileFor(sessionId, file);
    const name = basename(path);
    if (!isImageName(name)) throw new Refused(`${file} is not a picture: name screenshots (png, jpg, gif, webp) in shots, and say anything else in the note.`);
    if (directory && inside(directory, path)) return { name, sessionId, kind: 'raw', ref: path };
    const id = this.host.keepPicture(sessionId, name, readFileSync(path));
    if (!id) throw new Refused(`${file} could not be kept for the card. Take the screenshot again.`);
    return { name, sessionId, kind: 'attachment', ref: id };
  }

  /**
   * What a verifier handed over this turn, taken: a workflow's verify stage reads it as its report (workflows/runner.ts),
   * and no card is raised for it.
   */
  take(sessionId: string): { claims: VerifyClaim[]; summary: string } | null {
    const handed = this.handed.get(sessionId) ?? null;
    this.handed.delete(sessionId);
    return handed;
  }

  /** A failed round's note for the verifier's own row, when its handed report has a failure (`notificationsOf`). */
  pendingFailures(sessionId: string): VerifyClaim[] | null {
    return this.handed.get(sessionId)?.claims ?? null;
  }

  // ---- a verifier's turn ended --------------------------------------------------------------------------------------

  /** Who started the part: a guest's host, a delegate's parent, a spawner. */
  private starterOf(session: Session, rec: Live, state: WorkspaceState): string | null {
    return rec.guest?.hostId ?? childLinkOf(session.id, state.links)?.parentId ?? rec.spawnedBy ?? null;
  }

  private homeOf(verifierId: string, starterId: string, state: WorkspaceState): string {
    const present = (id: string) => state.sessions.some((s) => s.id === id);
    return requestCardHome(verifierId, state.links, state.workstreams, present, starterId);
  }

  /** This verifier's cards in `homeId`, oldest first. */
  private async cardsOf(homeId: string, verifierId: string): Promise<Suggestion[]> {
    return (await this.host.suggestions.cardsIn(homeId)).filter((c) => c.kind === VERIFY_KIND && c.payload.verifierId === verifierId);
  }

  /**
   * A verify part's turn ended. With a report handed over, its card is raised (the next round's, when the last card's
   * failures were sent to the author) and returned with where it is. With none, it is asked once to hand one over
   * (`asked`), and nobody hears of this turn. Null for a session that is no verify part, or that handed nothing again.
   */
  async turnEnded(session: Session): Promise<{ report: VerifyReport; round: VerifyRound; home: { id: string; title: string } } | 'asked' | null> {
    const rec = await this.host.record(session);
    if (!rec || !isVerifyPart(rec)) return null;
    const state = await this.host.state();
    const starterId = this.starterOf(session, rec, state);
    if (!starterId) return null;
    const handed = this.handed.get(session.id);
    this.handed.delete(session.id);
    const tokens = tokensOf(rec.usage);
    if (!handed) {
      if (this.asked.has(session.id)) return null;
      this.asked.add(session.id);
      await this.host.turn(session.id, HAND_OVER_REPORT);
      return 'asked';
    }
    this.asked.delete(session.id);
    return this.raiseRound(session, rec, starterId, handed, rec.verifies ?? starterId, null, state);
  }

  /**
   * A workflow's verify stage (workflows/runner.ts): the claims it handed over, which the runner took, shown on its card
   * as a part's are, with the builder its failures go to. `went`: the run did not wait on it, so the card is
   * settled at once with that line. The card's title, or null when it could not be raised.
   */
  async showStage(session: Session, handed: { claims: VerifyClaim[]; summary: string }, authorId: string | null, went: string | null): Promise<string | null> {
    const rec = await this.host.record(session);
    if (!rec) return null;
    const state = await this.host.state();
    const starterId = this.starterOf(session, rec, state) ?? session.id;
    const raised = await this.raiseRound(session, rec, starterId, handed, authorId ?? starterId, went, state);
    return raised.card?.title ?? null;
  }

  /** A round's card raised on the top of the tree, the verifier's earlier open card there renewed. */
  private async raiseRound(session: Session, rec: Live, starterId: string, handed: { claims: VerifyClaim[]; summary: string }, authorId: string, went: string | null, state: WorkspaceState): Promise<{ report: VerifyReport; round: VerifyRound; home: { id: string; title: string }; card: Suggestion | null }> {
    const tokens = tokensOf(rec.usage);
    const homeId = this.homeOf(session.id, starterId, state);
    const before = (await this.cardsOf(homeId, session.id)).at(-1);
    const carried = before && before.answer === VERIFY_ANSWER.send ? sanitizeVerifyReport(before.payload) : null;
    const round: VerifyRound = { round: (carried ? latestRound(carried)!.round : 0) + 1, claims: handed.claims, summary: handed.summary, tokens: Math.max(0, tokens - (this.roundStart.get(session.id) ?? 0)), at: Date.now() };
    this.roundStart.set(session.id, tokens);
    const report: VerifyReport = {
      verifierId: session.id,
      title: session.title,
      agent: session.agent,
      verifier: await this.host.verifierName(session),
      ...(this.host.machine ? { machine: this.host.machine } : {}),
      authorId,
      authorTitle: state.sessions.find((s) => s.id === authorId)?.title ?? 'the session whose work it is',
      starterId,
      rounds: [...(carried?.rounds ?? []), round],
      limit: carried?.limit ?? (await this.host.rounds()),
    };
    await this.host.countClaims(session.id, authorId, round);
    const card = await this.host.suggestions.raise(homeId, session.id, async () => {
      for (const card of await this.cardsOf(homeId, session.id)) {
        if (card.state === 'open') this.host.suggestions.replace({ ...card, state: 'expired', answeredAt: Date.now(), line: 'Renewed: a newer round of this report is below', opens: session.id });
      }
      return { kind: VERIFY_KIND, ...report };
    });
    if (card && went) this.host.suggestions.replace({ ...card, state: 'answered', answeredAt: Date.now(), line: went });
    return { report, round, home: { id: homeId, title: state.sessions.find((s) => s.id === homeId)?.title ?? 'the session the work started in' }, card };
  }

  // ---- the answers --------------------------------------------------------------------------------------------------

  /** The user answered a verify card (suggestions/verify-kind.ts): what it means is done here. The card's line. */
  async answered(card: Suggestion, answer: 'accept' | 'send' | 'decline'): Promise<string> {
    const report = sanitizeVerifyReport(card.payload);
    const round = report ? latestRound(report) : null;
    if (!report || !round) throw new Refused('That verify card no longer names its report.');
    const state = await this.host.state();
    // A part Kestrel started to try a Build part's work (`verifies`): that part's own report says how it ended, so the
    // starter is not told of each answer as well.
    const verifier = state.sessions.find((s) => s.id === report.verifierId);
    const trying = !!(verifier && (await this.host.record(verifier))?.verifies);
    // A workflow's verify stage: its run is what moves on, and its lead hears how the run ends, not each answer.
    const stage = this.host.stage?.is(report.verifierId) ? this.host.stage : null;
    const tell = (text: string) => (!trying && !stage && state.sessions.some((s) => s.id === report.starterId) ? this.host.deliver(report.starterId, text, report.verifierId) : Promise.resolve());
    const n = verifyCounts(round.claims);
    if (answer === 'send') {
      if (!canSendBack(round, report.limit)) throw new Refused('There is no failed claim to send back, or the rounds are used up.');
      const author = state.sessions.find((s) => s.id === report.authorId);
      const rec = author ? await this.host.record(author) : null;
      if (!author || !rec) throw new Refused(`“${report.authorTitle}” is no longer here, so the failed claims cannot go to it.`);
      rec.verifyWaits = report.verifierId;
      await this.host.saveRecord(author.id);
      const findings = findingsText({ reviewer: report.verifier || 'The verifier', round: round.round, rounds: report.limit }, failedClaimsText(round));
      const message = [findings, await this.host.learnText(author)].filter(Boolean).join(' ');
      await this.host.turn(author.id, message);
      // The starter hears it was sent, unless it is the author, which is told the claims themselves.
      if (report.starterId !== author.id) await tell(verifyAnsweredText('send', report, round));
      return `Sent ${n.fails === 1 ? 'the failed claim' : `${n.fails} failed claims`} to “${report.authorTitle}”: tried again when it is fixed`;
    }
    await this.stopWaiting(report);
    await tell(verifyAnsweredText(answer, report, round));
    const how: VerifyEnd = answer === 'decline' ? 'declined' : n.fails || n.untried ? 'accepted-as-is' : 'accepted';
    await this.host.ended?.(report, how);
    if (stage && how === 'declined') await stage.declined(report.verifierId, 'You declined the QA report: the run is paused at this stage. Resume it, or write in the QA session, to carry on.');
    else if (stage) await stage.accepted(report.verifierId, `${countsText(n)}. ${how === 'accepted' ? 'The user accepted it.' : 'The user accepted it as is.'}`);
    if (how === 'declined') return 'Declined: the rounds stop here';
    if (how === 'accepted') return 'Accepted';
    return `Accepted as is, with ${[n.fails ? `${n.fails} failed` : '', n.untried ? `${n.untried} not tried` : ''].filter(Boolean).join(' and ')}`;
  }

  /** The author no longer owes the verifier a turn: the report ended. */
  private async stopWaiting(report: VerifyReport): Promise<void> {
    const author = (await this.host.state()).sessions.find((s) => s.id === report.authorId);
    const rec = author ? await this.host.record(author) : null;
    if (!author || !rec || rec.verifyWaits !== report.verifierId) return;
    rec.verifyWaits = null;
    await this.host.saveRecord(author.id);
  }

  /**
   * A session's turn ended: when a verifier waits on it (its failed claims were sent to it), the verifier tries again.
   * True when it did, so the turn is a step of the verification and nobody else hears of it.
   */
  async authorEnded(session: Session): Promise<boolean> {
    const rec = await this.host.record(session);
    const verifierId = rec?.verifyWaits;
    if (!rec || !verifierId) return false;
    rec.verifyWaits = null;
    await this.host.saveRecord(session.id);
    const state = await this.host.state();
    const verifier = state.sessions.find((s) => s.id === verifierId);
    const vrec = verifier ? await this.host.record(verifier) : null;
    const starterId = verifier && vrec ? this.starterOf(verifier, vrec, state) : null;
    if (!verifier || !starterId) return false;
    const last = (await this.cardsOf(this.homeOf(verifierId, starterId, state), verifierId)).at(-1);
    const report = last ? sanitizeVerifyReport(last.payload) : null;
    const round = report ? latestRound(report) : null;
    if (!report || !round) return false;
    this.asked.delete(verifierId);
    await this.host.turn(verifierId, retryText(round.round + 1, report.limit, this.host.lastSaid(session.id)));
    return true;
  }

  /** The verifier's cards are withdrawn: its session was archived or deleted. */
  async withdraw(verifierIds: readonly string[]): Promise<void> {
    const state = await this.host.state();
    for (const id of verifierIds) {
      const session = [...state.sessions, ...state.archived.sessions].find((s) => s.id === id);
      const rec = session ? await this.host.record(session) : null;
      const starter = session && rec ? this.starterOf(session, rec, state) : null;
      if (!session || !starter || !isVerifyPart(rec)) continue;
      for (const card of await this.cardsOf(this.homeOf(id, starter, state), id)) {
        if (card.state === 'open') this.host.suggestions.replace({ ...card, state: 'expired', answeredAt: Date.now(), line: 'Withdrawn: the QA session is no longer here' });
      }
    }
  }
}

/** A fresh id for a picture kept with a session's attachments. */
export const pictureDraftId = (): string => randomUUID();
