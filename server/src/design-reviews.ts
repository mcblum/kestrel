// A Design part's result, seen before it is built on (issue 145, parts 3 to 6; docs/designs/kestrel.md, "Design work").
// When a Design part's turn ends, what it handed over is gathered (shared/design-review.ts) and shown on ONE card on the
// top of its tree (`requestCardHome`, the request cards' rule), about the designer's session; across computers it rides
// up with the report instead and the computer that holds the top raises it. The answers are carried out here: "Looks
// right" wakes the starter to build on it; "Send back with a note" sends the note to the designer as the user's own
// message, to be redrawn. The final pass offers approval and a conversation with the designer. The
// gate and the stop read the cards themselves (shared/design-gate.ts). Storage is the cards, in their conversations,
// through the facade like every message; nothing here is pushed in the workspace state.
import type { Session, WorkspaceState } from '@kestrel/agent-contract/model';
import { AGENT_LABEL } from '@kestrel/agent-contract/model';
import type { Suggestions } from './suggestions/service.ts';
import type { Pressed } from './suggestions/registry.ts';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import { allApproved, approvalCommentsText, RENEWED_LINE, nextDraftId, DESIGN_HOMES_MAX, DESIGN_ANSWER, DESIGN_KIND, DESIGN_SHOTS_MAX, decisionsOfPayload, drawingCount, drawingsOfPayload, isImageName, isNewPass, passDrawings, passOfPayload, sanitizeDesignResult, shotsWithin, spendOf, tokensOf, type DesignDrawing, type DesignLive, type DesignResult, type DesignShot, type DrawingCount, type PreviousPass } from '@kestrel/agent-contract/shared/design-review';
import { designFacts, designHold, designHoldAmong, passesStopped, sendBacks, unsignedDesigns, type DesignCardFact } from './shared/design-gate.ts';
import { buildWaitsRefusal, designAnsweredText, designApprovedForStageText, passesStoppedRefusal, unsignedLine } from '@kestrel/agent-host/shared/design-work';
import { requestCardHome } from './shared/request-cards.ts';
import { typedByUser } from '@kestrel/agent-contract/shared/user-said';
import { childLinkOf, rootOf } from '@kestrel/agent-contract/tree';
import { checksDesigns, presetForRole, presetSummary, type Role, type WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import { partKind, type RoleKind } from '@kestrel/agent-contract/shared/roles';
import type { DelegationLimits } from './shared/delegation-limits.ts';
import type { Live } from './runtime/record.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { AttachmentStore } from './attachments/store.ts';

/** A screenshot's bytes on this computer, read as they are (never re-encoded); null when it is gone. */
export function designShotBytes(shot: DesignShot, attachments: Pick<AttachmentStore, 'file'>): Buffer | null {
  try {
    if (shot.kind === 'attachment') {
      const stored = attachments.file(shot.sessionId, shot.ref);
      return stored ? readFileSync(stored.path) : null;
    }
    return existsSync(shot.ref) && statSync(shot.ref).isFile() ? readFileSync(shot.ref) : null;
  } catch {
    return null;
  }
}

/** What the design reviews need from the runtime. */
export interface DesignReviewsHost {
  state(): Promise<WorkspaceState>;
  /** The session's live record (a stored one is loaded); null when it has none. */
  record(session: Session): Promise<Live | null>;
  /**
   * The attachments, to keep each pass's screenshots as the card's own copies: a designer that writes every pass to the
   * same file would otherwise leave an earlier version showing nothing.
   */
  attachments?: Pick<AttachmentStore, 'file' | 'saveDraft' | 'claimPictures'>;
  /** Store a session's record now (its `designPass`, so a pass's boundary outlives a restart). */
  saveRecord?(sessionId: string): Promise<void> | void;
  /** Keeps a session's `designHomes`, whether or not its record is loaded. */
  saveDesignHomes?(sessionId: string, homes: Record<string, string>): Promise<void>;
  suggestions: Suggestions;
  /** Tell a session here, as a child's report is told (`Delegation.deliver`). */
  deliver(toId: string, text: string, fromId: string): Promise<void>;
  /** Wake the starter to act on the approval, here or on another computer. */
  wakeForApproval(starterId: string, designer: ApprovedDesign): Promise<string | undefined>;
  /** The user's note, as their own message, to a designer here; its turn is a pass that reports up (`relay`). */
  relayNote(designerId: string, note: string): Promise<void>;
  /** The same, to a designer on another computer (`session.reply` with `relay`): null when sent, else why not. */
  relayElsewhere(designerId: string, note: string): Promise<string | null>;
  /** The address the designer's browser pane has on this computer, or null. */
  browserAddress(sessionId: string): string | null;
  /** Why this computer can take no screenshot (it has no screen, `needsWindow`), or null. */
  noScreen: string | null;
  who(): Promise<WhoDoesWhat>;
  limits(): Promise<DelegationLimits>;
  /**
   * A workflow's stages (workflows/runner.ts): whether a designer is one, so the answer goes to the designer and its
   * run rather than to its starter (the run's lead); and the card put away, which pauses its run.
   */
  stage?: {
    is(sessionId: string): boolean;
    declined(sessionId: string, reason: string): Promise<void>;
    /** The comments the user approved the design with, kept on the run for the stage that runs next; never the designer's. */
    approved(sessionId: string, comments: string): Promise<void>;
    turn(sessionId: string, text: string): Promise<void>;
  };
}

/**
 * The design approved, as the session that builds on it hears of it: `comments` are what the user wrote on the screens
 * they approved (`approvalCommentsText`), absent when there are none. They go to the builder, never to the designer.
 */
export interface ApprovedDesign {
  id: string;
  title: string;
  finalPass: boolean;
  comments?: string;
}

/** Where a pass began: the designer's conversation length and its tokens then. */
interface PassStart {
  index: number;
  tokens: number;
}

const isDesign = (rec: Pick<Live, 'guest' | 'roleRun'> | null | undefined): boolean => (rec?.guest ? partKind(rec.guest) === 'design' : false) || (rec?.roleRun ? partKind(rec.roleRun) === 'design' : false);

export class DesignReviews {
  /** Results waiting to ride up with their starter's next report to a session on another computer, by starter. */
  private readonly passingUp = new Map<string, DesignResult[]>();
  constructor(private readonly host: DesignReviewsHost) {}

  /** Whether a session is a Design part (a guest or a child started for the Design role). */
  async isDesignPart(session: Session): Promise<boolean> {
    return isDesign(await this.host.record(session));
  }

  /** The session that started a Design part: a guest's host, a delegate's parent, a spawner. */
  private starterOf(session: Session, rec: Live, state: WorkspaceState): string | null {
    // A run's first stage that nobody started (an input's, or one started by hand) is its own starter: its card is shown in it.
    return rec.guest?.hostId ?? childLinkOf(session.id, state.links)?.parentId ?? rec.spawnedBy ?? (rec.roleRun ? session.id : null);
  }

  /** Where a card about this designer is shown: the top of its starter's tree, by the request cards' one rule. */
  private homeOf(designerId: string, starterId: string, state: WorkspaceState): string {
    const present = (id: string) => state.sessions.some((s) => s.id === id);
    return requestCardHome(designerId, state.links, state.workstreams, present, starterId);
  }

  /** Whether the top of `starterId`'s tree is on this computer (else the result goes up with the starter's report). */
  private topIsHere(starterId: string, state: WorkspaceState): boolean {
    return state.sessions.some((s) => s.id === rootOf(starterId, state.links));
  }

  /** What the designer handed over in this pass, and what it used. */
  private async resultOf(session: Session, rec: Live, starterId: string, own: boolean): Promise<DesignResult> {
    const start = await this.passStartOf(session.id, rec, starterId);
    const messages = rec.messages.slice(Math.min(start.index, rec.messages.length));
    const shots: DesignShot[] = shotsWithin(messages.flatMap((m) => (m.author === 'agent' && m.file && isImageName(m.file.name) ? [{ name: m.file.name, ...(m.file.caption ? { caption: m.file.caption } : {}), sessionId: session.id, kind: 'raw' as const, ref: m.file.path, ...(m.file.reply ? { reply: m.file.reply } : {}), ...(m.id ? { handed: m.id } : {}) }] : [])));
    // Within the card's one cap, the oldest drawings dropped whole, never half a light and dark pair.
    const address = this.host.browserAddress(session.id);
    const widget = messages.findLast((m) => m.widget)?.widget;
    const live: DesignLive | null = address ? { kind: 'browser', url: address } : widget ? { kind: 'widget', title: widget.title } : null;
    const preset = presetForRole(await this.host.who(), 'design');
    const ours = preset && preset.agent === session.agent ? preset : null;
    const model = rec.settings.model || ours?.model || '';
    const total = tokensOf(rec.usage);
    return {
      designerId: session.id,
      starterId,
      title: session.title,
      agent: session.agent,
      designer: ours?.name ?? AGENT_LABEL[session.agent],
      model: ours ? presetSummary({ ...ours, model }) : [AGENT_LABEL[session.agent], model].filter(Boolean).join(' · '),
      shots,
      live,
      ...(shots.length === 0 && this.host.noScreen ? { noScreen: this.host.noScreen } : {}),
      spend: spendOf(total, start.tokens),
      ...(own ? { own: true as const } : {}),
      ...(rec.messages.findLast((m) => m.id)?.id ? { through: rec.messages.findLast((m) => m.id)!.id! } : {}),
    };
  }

  /**
   * Where this designer's pass began: just after the last message of its last pass, kept with its own record
   * (`designPass`, stored, so it holds across a restart and wherever its card was raised, on another computer too).
   * For a part from before that was kept: the last message its newest card here says it showed (`through`); with no
   * such card, this turn, from the last message sent to it. Never the whole conversation, which would bring every
   * earlier pass's drawings back as new.
   */
  private async passStartOf(designerId: string, rec: Live, starterId: string): Promise<PassStart> {
    const kept = rec.designPass ? rec.messages.findIndex((m) => m.id === rec.designPass!.through) : -1;
    if (kept >= 0) return { index: kept + 1, tokens: rec.designPass!.tokens };
    const state = await this.host.state();
    const cards = (await this.cardsAt([...new Set([this.homeOf(designerId, starterId, state), ...this.homesFor(starterId, state)])]))
      .filter((c) => c.kind === DESIGN_KIND && c.payload.designerId === designerId)
      .sort((a, b) => a.createdAt - b.createdAt);
    for (const card of cards.reverse()) {
      const through = typeof card.payload.through === 'string' ? rec.messages.findIndex((m) => m.id === card.payload.through) : -1;
      if (through >= 0) return { index: through + 1, tokens: sanitizeDesignResult(card.payload)?.spend?.total ?? 0 };
    }
    const sent = rec.messages.findLastIndex((m) => m.author === 'you');
    return { index: Math.max(0, sent), tokens: 0 };
  }

  /**
   * A Design part's turn ended. `own`: the user started it by typing in the designer's session, so it is no relay: the
   * card is renewed with all three answers and the send-backs count again, and nobody up the tree is told. The result,
   * and whether its card was raised here or goes up with the report; null for a session that is no Design part.
   */
  async turnEnded(session: Session, own: boolean): Promise<{ result: DesignResult; home: { id: string; title: string } | null; drawings?: DrawingCount } | null> {
    const rec = await this.host.record(session);
    if (!rec || !isDesign(rec)) return null;
    const state = await this.host.state();
    const starterId = this.starterOf(session, rec, state);
    if (!starterId) return null;
    const result = await this.resultOf(session, rec, starterId, own);
    // The pass ends here only once its screenshots are somewhere: on its card, or riding up with a report. A card that
    // could not be raised leaves the boundary where it was, so the next turn's card carries these screenshots again.
    const markPass = async () => {
      const last = rec.messages.findLast((m) => m.id)?.id;
      if (!last) return;
      rec.designPass = { through: last, tokens: result.spend?.total ?? 0 };
      await this.host.saveRecord?.(session.id);
    };
    // A turn after "Looks right" that handed over nothing new is no pass: no card, nobody told to look (isNewPass).
    if (!isNewPass(result, await this.signedOff(session))) {
      await markPass();
      return null;
    }
    if (!this.topIsHere(starterId, state)) {
      // The top of the tree is on another computer: the result rides up with the next report there. A starter on this
      // computer (a guest's host) carries it with its own report; a starter elsewhere hears it with this part's report.
      if (!own && state.sessions.some((s) => s.id === starterId)) this.passingUp.set(starterId, [...(this.passingUp.get(starterId) ?? []), result]);
      await markPass();
      return { result, home: null };
    }
    const { home, drawings, raised } = await this.raiseCounted(result, state);
    if (raised) await markPass();
    return { result, home, drawings };
  }

  /** A result carried here with a report from another computer: its card is raised here, or it goes on up. */
  // Each with the conversation its card was raised in, or null when it went on up.
  async received(results: readonly DesignResult[], toId: string): Promise<{ result: DesignResult; home: { id: string; title: string } | null }[]> {
    const state = await this.host.state();
    const out: { result: DesignResult; home: { id: string; title: string } | null }[] = [];
    for (const result of results) {
      if (this.topIsHere(result.starterId, state) || this.topIsHere(toId, state)) {
        // The same pass carried again (its report was asked for again after its card was kept): that card stands.
        const homeId = this.homeOf(result.designerId, toId, state);
        // Signed off here, where its cards are, and this pass handed over nothing new: no card, nobody told (isNewPass).
        if (!isNewPass(result, await this.signedOffIn(this.designerHomes(result.designerId, result.starterId, homeId, state), result.designerId))) continue;
        const kept = result.through ? (await this.cardsAt(this.designerHomes(result.designerId, result.starterId, homeId, state))).some((c) => c.kind === DESIGN_KIND && c.payload.designerId === result.designerId && c.payload.through === result.through) : false;
        out.push({ result, home: kept ? { id: homeId, title: state.sessions.find((s) => s.id === homeId)?.title ?? 'the session the work started in' } : (await this.raiseCounted(result, state, toId)).home });
      }
      else {
        this.passingUp.set(toId, [...(this.passingUp.get(toId) ?? []), result]);
        out.push({ result, home: null });
      }
    }
    return out;
  }

  /** The results that go up with `starterId`'s report to its parent on another computer; taken, so each goes once. */
  takePassingUp(starterId: string): DesignResult[] {
    const results = this.passingUp.get(starterId) ?? [];
    this.passingUp.delete(starterId);
    return results;
  }

  /**
   * The card raised on the top of the tree, the designer's earlier open card there withdrawn first. Its drawings follow
   * the designer's card before it (`passDrawings`): approved ones carried as they were, redrawn ones marked revised.
   * The home, and the drawings counted.
   */
  private async raiseCounted(result: DesignResult, state: WorkspaceState, startedBy: string = result.starterId): Promise<{ home: { id: string; title: string }; drawings?: DrawingCount; raised: boolean }> {
    const homeId = this.homeOf(result.designerId, startedBy, state);
    let drawn: DesignDrawing[] = [];
    // Every conversation an earlier card of this designer can be in: the home now, the starter's, and any holding one
    // open (the home moves when the tree does, a fold say), so a renewal follows the design wherever its card was.
    // And where its last card was raised, kept by the session that started it, so a card no longer open (put away) is
    // found after the tree moved too.
    const last = await this.lastHome(startedBy, result.designerId, state);
    const homes = [...new Set([...this.designerHomes(result.designerId, result.starterId, homeId, state), ...(last ? [last] : [])])];
    result = { ...result, shots: this.keptCopies(result.shots, homeId) };
    const card = await this.host.suggestions.raise(homeId, result.designerId, async () => {
      const finalPass = !result.own && await this.atLimit(result.starterId, state);
      const previous = await this.previousPass(homes, result.designerId);
      // The draft the window keeps the person's work under: the designer's newest card's, wherever that was (a tree that
      // moved), when the person's work on it goes on (open, put away, renewed); a new one after an answer.
      const earlier = (await this.cardsAt(homes)).filter((c) => c.kind === DESIGN_KIND && c.payload.designerId === result.designerId);
      const draft = nextDraftId(earlier, homeId, result.designerId, randomUUID().slice(0, 8));
      const { drawings, shots, pass } = passDrawings(result.shots, previous);
      drawn = drawings;
      return { kind: DESIGN_KIND, ...result, shots, pass, ...(drawings.length ? { drawings } : {}), ...(finalPass ? { finalPass: true } : {}), draft };
    }, (shown) => this.withdrawOpen(homes, result.designerId, shown.id));
    if (card) await this.rememberHome(startedBy, result.designerId, homeId, state);
    return { home: { id: homeId, title: state.sessions.find((s) => s.id === homeId)?.title ?? 'the session the work started in' }, ...(drawn.length ? { drawings: drawingCount(drawn) } : {}), raised: card !== null };
  }

  /** The conversation `startedBy` last saw this designer's card raised in (`designHomes` on its stored record). */
  private async lastHome(startedBy: string, designerId: string, state: WorkspaceState): Promise<string | null> {
    const session = state.sessions.find((s) => s.id === startedBy);
    const home = session ? (await this.host.record(session))?.designHomes?.[designerId] : undefined;
    return home && state.sessions.some((s) => s.id === home) ? home : null;
  }

  /** Keeps where this designer's card was raised on `startedBy`'s stored record, the newest last, within `DESIGN_HOMES_MAX`. */
  private async rememberHome(startedBy: string, designerId: string, homeId: string, state: WorkspaceState): Promise<void> {
    const session = state.sessions.find((s) => s.id === startedBy);
    const rec = session ? await this.host.record(session) : null;
    if (!rec || rec.designHomes?.[designerId] === homeId) return;
    const others = Object.entries(rec.designHomes ?? {}).filter(([id]) => id !== designerId);
    const homes = Object.fromEntries([...others, [designerId, homeId]].slice(-DESIGN_HOMES_MAX));
    rec.designHomes = homes;
    await this.host.saveDesignHomes?.(startedBy, homes);
  }

  private designerHomes(designerId: string, starterId: string, homeId: string, state: WorkspaceState): string[] {
    const holding = state.sessions.filter((s) => s.openCards?.suggestions?.some((r) => r.about === designerId)).map((s) => s.id);
    return [...new Set([homeId, ...this.homesFor(starterId, state), ...holding])];
  }

  /**
   * A pass's screenshots still in the designer's folder, copied byte for byte into the home's attachments, each keeping
   * the file card it was handed over on: the version keeps its own picture whatever the designer writes over later.
   * Left as they are (by reference) when there is no store or a copy cannot be made; carried ones are copies already.
   */
  private keptCopies(shots: readonly DesignShot[], homeId: string): DesignShot[] {
    const store = this.host.attachments;
    if (!store || !shots.some((s) => s.kind === 'raw')) return [...shots];
    try {
      const draftId = randomUUID();
      const copies = shots.map((shot) => {
        if (shot.kind !== 'raw') return null;
        const bytes = designShotBytes(shot, store);
        return bytes ? store.saveDraft(draftId, { name: shot.name }, bytes).id : null;
      });
      const ids = copies.filter((id): id is string => id !== null);
      if (ids.length) store.claimPictures(homeId, { draftId, ids }, DESIGN_SHOTS_MAX);
      return shots.map((shot, i) => (copies[i] ? { ...shot, sessionId: homeId, kind: 'attachment' as const, ref: copies[i]! } : shot));
    } catch (error) {
      console.error('[kestrel] could not keep copies of a design pass’s screenshots; they are shown from the designer’s folder', error);
      return [...shots];
    }
  }

  /** The designer's newest card in `homes` that showed drawings, with what was decided on it; null when there is none. */
  private async previousPass(homes: readonly string[], designerId: string): Promise<PreviousPass | null> {
    const cards = (await this.cardsAt(homes)).filter((c) => c.kind === DESIGN_KIND && c.payload.designerId === designerId && c.payload.withdrawn !== true && drawingsOfPayload(c.payload.drawings).length > 0);
    const last = cards.sort((a, b) => a.createdAt - b.createdAt).at(-1);
    if (!last) return null;
    const drawings = drawingsOfPayload(last.payload.drawings);
    const sentBack = last.state === 'answered' && last.answer === DESIGN_ANSWER.sendBack;
    // An approval still being delivered (`working`) settled nothing yet: if it fails, nothing was approved.
    const approved = last.state === 'answered' && last.answer === DESIGN_ANSWER.approve && last.working !== true;
    const decisions = sentBack ? decisionsOfPayload(last.payload.decisions) : approved ? allApproved(drawings) : {};
    const wholeNote = sentBack && Object.keys(decisions).length === 0 && typeof last.payload.note === 'string' ? last.payload.note.trim() : '';
    const whole = sentBack && typeof last.payload.whole === 'string' ? last.payload.whole.trim() : '';
    return { drawings, decisions, shots: sanitizeDesignResult(last.payload)?.shots ?? [], pass: passOfPayload(last.payload), ...(wholeNote ? { wholeNote } : {}), ...(whole ? { whole } : {}), ...(!sentBack && !approved ? { unanswered: true } : {}) };
  }

  /** Open cards of this designer shown in `homes`. */
  private async openCards(homes: readonly string[], designerId: string): Promise<Suggestion[]> {
    return (await this.cardsAt(homes)).filter((card) => card.kind === DESIGN_KIND && card.state === 'open' && card.payload.designerId === designerId);
  }

  /** Open cards of this designer shown in `homes`, but the one that replaces them (`keep`), withdrawn. */
  private async withdrawOpen(homes: readonly string[], designerId: string, keep: string): Promise<void> {
    for (const card of await this.openCards(homes, designerId)) {
      if (card.id !== keep) this.host.suggestions.replace({ ...card, state: 'expired', answeredAt: Date.now(), line: RENEWED_LINE, opens: designerId });
    }
  }

  // ---- the answers ---------------------------------------------------------------------------------------------------

  approve(card: Suggestion): Pressed {
    const result = sanitizeDesignResult(card.payload);
    if (!result) throw new Refused('That design card no longer names its designer.');
    const finalPass = card.payload.finalPass === true;
    const line = finalPass ? 'Looks good' : 'Looks right';
    // Read from the card as answered (every screen's approval and its comments, a phone's Approve all included).
    // A designer on another computer may be a workflow stage there, whose next stage reads each comment beside its
    // screen's name: those go named even for one screen.
    const comments = approvalCommentsText(drawingsOfPayload(card.payload.drawings), !!result.machine);
    return {
      state: 'answered', line,
      after: {
        // The card must release Build before the starter can act on the approval.
        run: async () => {
          // A workflow's design stage: the designer is told and its run moves; its lead hears how the run ends. The
          // comments go to the run first, for the stage after it, and never to the designer.
          if (!result.machine && this.host.stage?.is(result.designerId)) {
            const named = approvalCommentsText(drawingsOfPayload(card.payload.drawings), true);
            if (named) await this.host.stage.approved(result.designerId, named);
            await this.host.stage.turn(result.designerId, designApprovedForStageText);
            return line;
          }
          const deferred = await this.host.wakeForApproval(result.starterId, { title: result.title, id: result.designerId, finalPass, ...(comments ? { comments } : {}) });
          return deferred ? `${line}. ${deferred}` : line;
        },
        // Nothing reached the session that would build on it: the card is open again, so the approval is given again
        // once it can be, never recorded as given while nobody heard it.
        // A newer pass replaced the card meanwhile: that one stays the one to answer, and this one only says what happened.
        failed: async (reason) => (await this.newerPass(card, result)
          ? `Your “${line}” did not reach the session that started the design: ${reason} A newer pass of this design is below: answer there.`
          : { reopen: `Your “${line}” did not reach the session that started the design, so nothing was approved: ${reason} Answer again when it can be reached.` }),
      },
    };
  }

  /** Whether a newer card of this designer than `card` is shown anywhere its cards can be. */
  private async newerPass(card: Suggestion, result: DesignResult): Promise<boolean> {
    const state = await this.host.state();
    const homes = this.designerHomes(result.designerId, result.starterId, card.sessionId, state);
    return (await this.cardsAt(homes)).some((c) => c.kind === DESIGN_KIND && c.payload.designerId === result.designerId && c.id !== card.id && c.createdAt > card.createdAt);
  }

  /** Carry out a send-back, a dismissal or a cancelled review, and return the card's line. */
  async answered(card: Suggestion, answer: 'return' | 'later' | 'cancel', note: string | null): Promise<string> {
    const result = sanitizeDesignResult(card.payload);
    if (!result) throw new Refused('That design card no longer names its designer.');
    const state = await this.host.state();
    const finalPass = card.payload.finalPass === true;
    // A workflow's design stage: the designer is told and its run moves, its lead hears how the run ends.
    const stage = !result.machine && this.host.stage?.is(result.designerId) ? this.host.stage : null;
    if (answer === 'later') {
      if (stage) {
        await stage.declined(result.designerId, finalPass ? 'The design used up its redraws and you put it away unanswered: the run is paused at this stage. Resume it, or write to the designer, to carry on.' : 'You put the design away unanswered: the run is paused at this stage. Resume it, or write to the designer, to carry on.');
        return 'Put away unanswered: the run is paused at this stage';
      }
      return `Put away unanswered: nothing is built on it until you answer, or write in “${state.sessions.find((s) => s.id === result.starterId)?.title ?? 'the session that asked for it'}”`;
    }
    if (answer === 'cancel') {
      if (stage) {
        await stage.declined(result.designerId, 'You cancelled the design review: the run is paused at this stage. Resume it, or write to the designer, to carry on.');
        return 'Design review cancelled: the run is paused at this stage';
      }
      await this.host.deliver(result.starterId, designAnsweredText('cancelled', { title: result.title, id: result.designerId }), result.designerId);
      return 'Design review cancelled: nothing waits on it';
    }
    const text = (note ?? '').trim();
    if (await this.atLimit(result.starterId, state)) {
      throw new Refused('The design has reached its redraw limit. Open the designer’s conversation to discuss changes.');
    }
    // A designer on another computer (`machine`, set when its result was carried here) gets it there.
    const failed = result.machine ? await this.host.relayElsewhere(result.designerId, text) : (await this.host.relayNote(result.designerId, text), null);
    if (failed) throw new Refused(`The note could not reach the designer: ${failed}`);
    // A stage's lead hears how the run ends, not of each pass.
    if (!stage) await this.host.deliver(result.starterId, designAnsweredText('returned', { title: result.title, id: result.designerId }), result.designerId);
    return 'Sent back with your note: the designer is redrawing it';
  }

  /**
   * A workflow's design stage ended a turn (workflows/runner.ts): its card raised as any Design part's is, and the
   * card's title. Nothing (null) for a session that is no Design part, or whose turn only reported its stage after its
   * design was signed off ("Looks right" told it to).
   */
  async stageTurnEnded(session: Session, own: boolean, reported: boolean): Promise<{ line: string; drawings?: DrawingCount } | null> {
    if (reported && (await this.signedOff(session))) return null;
    const raised = await this.turnEnded(session, own);
    return raised ? { line: `Look at the design: ${raised.result.title}`, ...(raised.drawings ? { drawings: raised.drawings } : {}) } : null;
  }

  /** Whether the designer's newest card was answered "Looks right". */
  private async signedOff(session: Session): Promise<boolean> {
    const rec = await this.host.record(session);
    const state = await this.host.state();
    const starterId = rec ? this.starterOf(session, rec, state) : null;
    if (!starterId) return false;
    return this.signedOffIn([...new Set([this.homeOf(session.id, starterId, state), ...this.homesFor(starterId, state)])], session.id);
  }

  /** Whether the designer's newest card in `homes` was answered "Looks right" (on the computer that holds its cards). */
  private async signedOffIn(homes: readonly string[], designerId: string): Promise<boolean> {
    const facts = designFacts(await this.cardsAt(homes)).filter((f) => f.designerId === designerId);
    return facts.at(-1)?.state === 'approved';
  }

  private async atLimit(starterId: string, state: WorkspaceState): Promise<boolean> {
    const facts = await this.factsFor(starterId, state);
    const typedAt = this.typedAt(starterId, await this.messagesOf(starterId, state));
    return passesStopped(facts, starterId, { typedAt, maxPasses: (await this.host.limits()).maxDesignPasses });
  }

  // ---- the gate and the stop -----------------------------------------------------------------------------------------

  /** Why a `delegate` or `spawn` of a role of this kind from `starterId` is refused now (parts 4 and 5), or null. */
  async refusal(starterId: string, role: RoleKind | null | undefined): Promise<string | null> {
    if (role !== 'build' && role !== 'design') return null;
    const state = await this.host.state();
    const facts = await this.factsFor(starterId, state);
    if (facts.length === 0) return null;
    const typedAt = this.typedAt(starterId, await this.messagesOf(starterId, state));
    if (role === 'design') {
      const max = (await this.host.limits()).maxDesignPasses;
      return passesStopped(facts, starterId, { typedAt, maxPasses: max }) ? passesStoppedRefusal(sendBacks(facts, starterId, typedAt)) : null;
    }
    const hold = designHold(facts, starterId, { typedAt, checkDesigns: checksDesigns(await this.host.who()) });
    return hold ? buildWaitsRefusal(hold, state.sessions.find((s) => s.id === hold.home)?.title ?? 'the session the work started in') : null;
  }

  /**
   * The design that holds `starterId`'s Build back now (`designHold`), with the refusal `refusal` gives for it, or null.
   * A part for the caller's own project is queued behind it in the Scope of Work instead of refused.
   */
  async buildHold(starterId: string): Promise<{ title: string; refusal: string } | null> {
    const state = await this.host.state();
    const facts = await this.factsFor(starterId, state);
    if (facts.length === 0) return null;
    const typedAt = this.typedAt(starterId, await this.messagesOf(starterId, state));
    const hold = designHold(facts, starterId, { typedAt, checkDesigns: checksDesigns(await this.host.who()) });
    return hold ? { title: hold.title, refusal: buildWaitsRefusal(hold, state.sessions.find((s) => s.id === hold.home)?.title ?? 'the session the work started in') } : null;
  }

  /** The design card of one of `designers`, the Design parts `starterId` started for one piece of work, that holds that work back (`designHoldAmong`), or null. */
  async holdAmong(starterId: string, designers: ReadonlyMap<string, number>): Promise<DesignCardFact | null> {
    if (designers.size === 0) return null;
    const state = await this.host.state();
    const facts = await this.factsFor(starterId, state);
    if (facts.length === 0) return null;
    const typedAt = this.typedAt(starterId, await this.messagesOf(starterId, state));
    return designHoldAmong(facts, starterId, { typedAt, checkDesigns: checksDesigns(await this.host.who()) }, designers);
  }

  /**
   * The one line a session's report to its own starter carries while a design in its subtree is not signed off, so no
   * level reports "done" on a design the user has not seen and answered; '' when there is none.
   */
  async unsignedFor(sessionId: string): Promise<string> {
    const state = await this.host.state();
    const under = new Set([sessionId]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const l of state.links) if (l.kind === 'delegate' && under.has(l.parentId) && !under.has(l.childId)) grew = Boolean(under.add(l.childId));
    }
    const facts = designFacts(await this.cardsAt(this.homesFor(sessionId, state)));
    return unsignedLine(unsignedDesigns(facts, under).map((f) => f.title));
  }

  /** The designers' cards are withdrawn: their sessions were archived or deleted. Each releases its hold. */
  // An open card goes with a line; an answered one (sent back, say) keeps its look and is marked withdrawn in its payload,
  // which the gate reads (shared/design-gate.ts), so a design whose designer is gone holds nothing back.
  async withdraw(designerIds: readonly string[]): Promise<void> {
    const state = await this.host.state();
    for (const id of designerIds) {
      // Archived by now, it is among the archived sessions.
      const session = [...state.sessions, ...state.archived.sessions].find((s) => s.id === id);
      const rec = session ? await this.host.record(session) : null;
      const starter = session && rec ? this.starterOf(session, rec, state) : null;
      if (!session || !starter) continue;
      const homes = new Set([this.homeOf(id, starter, state), ...this.homesFor(starter, state)]);
      for (const card of await this.cardsAt([...homes])) {
        if (card.kind !== DESIGN_KIND || card.payload.designerId !== id || card.payload.withdrawn === true) continue;
        if (card.state === 'open') this.host.suggestions.replace({ ...card, state: 'expired', answeredAt: Date.now(), line: 'Withdrawn: the designer’s session is no longer here' });
        else this.host.suggestions.replace({ ...card, payload: { ...card.payload, withdrawn: true } });
      }
    }
  }

  /** The conversations a starter's design cards can be in: the top of its tree (by the one rule), and itself. */
  private homesFor(starterId: string, state: WorkspaceState): string[] {
    return [...new Set([this.homeOf(starterId, starterId, state), starterId])];
  }

  private async cardsAt(homes: readonly string[]): Promise<Suggestion[]> {
    return (await Promise.all(homes.map((h) => this.host.suggestions.cardsIn(h)))).flat();
  }

  /**
   * The note the user last sent this designer's work back with, as they wrote it (the card's own record of it), or null
   * when none was sent back here: what a lesson learned from it keeps verbatim (Factories, design section 4).
   */
  async sentBackNote(designerId: string): Promise<string | null> {
    const state = await this.host.state();
    const session = state.sessions.find((s) => s.id === designerId);
    const rec = session ? await this.host.record(session) : null;
    const starterId = session && rec ? this.starterOf(session, rec, state) : null;
    if (!starterId) return null;
    const cards = await this.cardsAt([...new Set([this.homeOf(designerId, starterId, state), ...this.homesFor(starterId, state)])]);
    const sent = cards.filter((c) => c.kind === DESIGN_KIND && c.payload.designerId === designerId && c.answer === DESIGN_ANSWER.sendBack && typeof c.payload.note === 'string' && c.payload.note.trim());
    return sent.sort((a, b) => (a.answeredAt ?? a.createdAt) - (b.answeredAt ?? b.createdAt)).at(-1)?.payload.note as string | undefined ?? null;
  }

  private async factsFor(starterId: string, state: WorkspaceState): Promise<DesignCardFact[]> {
    return designFacts(await this.cardsAt(this.homesFor(starterId, state))).filter((f) => f.starterId === starterId);
  }

  private async messagesOf(sessionId: string, state: WorkspaceState) {
    const session = state.sessions.find((s) => s.id === sessionId);
    return session ? ((await this.host.record(session))?.messages ?? []) : [];
  }

  /** When the user last typed in the session: what releases the gate and the stop for cards raised before it. */
  private typedAt(_sessionId: string, messages: readonly Live['messages'][number][]): number | null {
    const typed = messages.findLast((m) => typedByUser(m) && typeof m.sentAt === 'number');
    return typed?.sentAt ?? null;
  }
}

