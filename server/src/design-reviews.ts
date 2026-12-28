// A Design part's result, seen before it is built on (issue 145, parts 3 to 6; docs/designs/kestrel.md, "Design work").
// When a Design part's turn ends, what it handed over is gathered (shared/design-review.ts) and shown on ONE card on the
// top of its tree (`requestCardHome`, the request cards' rule), about the designer's session; across computers it rides
// up with the report instead and the computer that holds the top raises it. The answers are carried out here: "Looks
// right" wakes the starter to build on it; "Send back with a note" sends the note to the designer as the user's own
// message, to be redrawn. The final pass offers approval and a conversation with the designer. The
// gate and the stop read the cards themselves (shared/design-gate.ts). Storage is the cards, in their conversations,
// through the facade like every message; nothing here is pushed in the workspace state.
//
// One review per conversation (Matt, 2026-12-21: "It should just be one design review. If new things are added, they
// just go into the existing review as pending reviewable items."): a pass whose card would be raised where a design card
// is still unanswered joins that card, every other designer's work carried as it stood (shared/design-review-parts.ts),
// and the answers fan out to each designer and its starter.
import type { Agent, Session, WorkspaceState } from '@kestrel/agent-contract/core';
import { AGENT_LABEL } from '@kestrel/agent-contract/core';
import { activityAt } from '@kestrel/agent-contract/sidebar';
import type { Suggestions } from './suggestions/service.ts';
import type { Pressed } from './suggestions/registry.ts';
import type { Suggestion } from '@kestrel/agent-contract/core';
import { joinedPasses, allApproved, approvalCommentsText, RENEWED_LINE, nextDraftId, designDraftId, DESIGN_HOMES_MAX, DESIGN_ANSWER, DESIGN_KIND, DESIGN_SHOTS_MAX, drawingCount, drawingsOfPayload, isImageName, isNewPass, passDrawings, readDecisions, sanitizeDesignResult, sendBackText, shotsWithin, spendOf, tokensOf, type DesignDrawing, type DesignLive, type DesignResult, type DesignShot, type DrawingCount, type DrawingDecision, type PreviousPass } from '@kestrel/agent-contract/reviews';
import { designerIdsOf, hasDesigner, supersededPayload, idsOfPayload, shows, isMultiDesign, localKey, mergedPayload, notesOfPayload, ownerOf, partsOfPayload, sliceOf, withoutDesigner, withParts, type DesignPart, type DesignSlice } from '@kestrel/agent-contract/reviews';
import { designCardText } from './suggestions/design-kind.ts';
import { designFacts, designHold, designHoldAmong, passesStopped, sendBacks, unsignedDesigns, type DesignCardFact } from './shared/design-gate.ts';
import { buildWaitsRefusal, designAnsweredText, designApprovedForStageText, passesStoppedRefusal, unsignedLine } from '@kestrel/factories';
import { requestCardHome } from '@kestrel/code-review';
import { typedByUser } from '@kestrel/agent-contract/sessions';
import { childLinkOf, rootOf } from '@kestrel/agent-contract/core';
import { checksDesigns, presetForRole, type ModelPreset, type Role, UNREAD_MODEL, type WhoDoesWhat } from '@kestrel/agent-contract';
import { partKind, type RoleKind } from '@kestrel/agent-contract/core';
import type { DelegationLimits } from '@kestrel/settings';
import type { Live } from './runtime/record.ts';
import { Refused } from '@kestrel/agent-contract/core';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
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

/**
 * The id a note sent back to a designer on another computer goes under. The same card, pass and note give the same id,
 * so sending it again after no answer came is the same note there; a changed note, or a later pass, is another.
 */
const relayIdOf = (card: Pick<Suggestion, 'id'>, design: Pick<DesignResult, 'designerId' | 'through'>, note: string): string =>
  createHash('sha256').update(JSON.stringify([card.id, design.designerId, design.through ?? '', note])).digest('hex').slice(0, 40);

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
  /** A line in a session's own conversation. */
  notice?(sessionId: string, text: string): void;
  /** Keeps a session's `designHomes`, whether or not its record is loaded. */
  saveDesignHomes?(sessionId: string, homes: Record<string, string>): Promise<void>;
  suggestions: Suggestions;
  /** Tell the session that started a designer how the user answered, on whichever computer it runs; why it could not be told, else null. `cardIn`: where the card is, which says so if its computer refuses it later. */
  tellStarter(starterId: string, designerId: string, text: string, cardIn: string): Promise<string | null>;
  /** Wake the starter to act on the approval, here or on another computer. */
  wakeForApproval(starterId: string, designer: ApprovedDesign): Promise<string | undefined>;
  /** The user's note, as their own message, to a designer here; its turn is a pass that reports up (`relay`). */
  relayNote(designerId: string, note: string): Promise<void>;
  /** The same, to a designer on another computer (`session.reply` with `relay`): null when sent, else why not. `relayId`: `relayIdOf`. */
  relayElsewhere(designerId: string, note: string, relayId: string): Promise<string | null>;
  /** The address the designer's browser pane has on this computer, or null. */
  browserAddress(sessionId: string): string | null;
  /** Why this computer can take no screenshot (it has no screen, `needsWindow`), or null. */
  noScreen: string | null;
  who(): Promise<WhoDoesWhat>;
  /** A preset, and a model, by the names their agent gives them (`SessionRuntime.presetWords`, `modelName`). */
  presetWords(preset: ModelPreset): string;
  modelName(agent: Agent, id: string): string;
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
  /** The waiting results (`Live.designsUp`) a report that is being held now carries: no other report takes them. */
  private readonly going = new Set<DesignResult>();
  /** The last change to each session's waiting results: one at a time, stored before the next, so undoing one undoes no other. */
  private readonly upLines = new Map<string, Promise<unknown>>();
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
      model: ours ? this.host.presetWords({ ...ours, model }) : [AGENT_LABEL[session.agent], model && this.host.modelName(session.agent, model)].filter((word) => word && word !== UNREAD_MODEL).join(' · '),
      shots,
      live,
      ...(shots.length === 0 && this.host.noScreen ? { noScreen: this.host.noScreen } : {}),
      spend: spendOf(total, start.tokens),
      ...(own ? { own: true as const } : {}),
      ...(rec.messages.findLast((m) => m.id)?.id ? { through: rec.messages.findLast((m) => m.id)!.id! } : {}),
      endedAt: activityAt(session),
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
      .filter((c) => c.kind === DESIGN_KIND && hasDesigner(c.payload, designerId))
      .sort((a, b) => a.createdAt - b.createdAt);
    for (const card of cards.reverse()) {
      const part = partsOfPayload(card.payload).find((p) => p.designerId === designerId);
      const through = part?.through ? rec.messages.findIndex((m) => m.id === part.through) : -1;
      if (through >= 0) return { index: through + 1, tokens: part?.spend?.total ?? 0 };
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
    // The pass ends here only once its screenshots are somewhere: on its card, or stored to go up with a report. A card that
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
      // computer (a guest's host) carries it with its own report; a starter elsewhere gets it with this part's report.
      await this.keepUp(state.sessions.some((s) => s.id === starterId) ? starterId : session.id, [result]);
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
        // On a review of several designs too: its part there says which pass of it the review shows.
        const kept = result.through ? (await this.cardsAt(this.designerHomes(result.designerId, result.starterId, homeId, state))).some((c) => c.kind === DESIGN_KIND && partsOfPayload(c.payload).some((p) => p.designerId === result.designerId && p.through === result.through)) : false;
        if (kept) {
          out.push({ result, home: { id: homeId, title: state.sessions.find((s) => s.id === homeId)?.title ?? 'the session the work started in' } });
          continue;
        }
        out.push({ result, home: (await this.raiseCounted(result, state, toId)).home });
      }
      else {
        await this.keepUp(toId, [result]);
        out.push({ result, home: null });
      }
    }
    return out;
  }

  // ---- what waits to go up to the computer that shows it --------------------------------------------------------------

  private async recordOf(sessionId: string): Promise<Live | null> {
    const session = (await this.host.state()).sessions.find((s) => s.id === sessionId);
    return session ? this.host.record(session) : null;
  }

  /** Runs `change` to `sessionId`'s waiting results after every earlier one is done, failed or not. */
  private inUpLine<T>(sessionId: string, change: () => Promise<T>): Promise<T> {
    const next = (this.upLines.get(sessionId) ?? Promise.resolve()).then(change, change);
    this.upLines.set(sessionId, next);
    const over = () => { if (this.upLines.get(sessionId) === next) this.upLines.delete(sessionId); };
    next.then(over, over);
    return next;
  }

  /**
   * Keeps results on `sessionId`'s stored record, to go up with its next report: a restart, or a turn nobody up the tree
   * hears of, loses none. A pass of a designer whose earlier one still waits joins it. `back`: given back after going, so
   * older than one of the same designer that waits by now. Its pictures are copied into that session's
   * attachments first: a designer that deletes a file, or draws over it, changes nothing that waits.
   */
  private keepUp(sessionId: string, results: readonly DesignResult[], back = false): Promise<void> {
    return this.inUpLine(sessionId, () => this.keepUpNow(sessionId, results, back));
  }

  private async keepUpNow(sessionId: string, results: readonly DesignResult[], back: boolean): Promise<void> {
    const rec = await this.recordOf(sessionId);
    if (!rec) throw new Refused('The session that was to carry this design up is no longer here.');
    const before = rec.designsUp;
    for (const drawn of results) {
      const result = { ...drawn, shots: this.keptCopies(drawn.shots, sessionId, true) };
      const waiting = rec.designsUp.find((d) => d.designerId === result.designerId && !this.going.has(d));
      rec.designsUp = waiting ? rec.designsUp.map((d) => (d === waiting ? (back ? joinedPasses(result, d) : joinedPasses(d, result)) : d)) : [...rec.designsUp, result];
    }
    try {
      await this.host.saveRecord?.(sessionId);
    } catch (error) {
      rec.designsUp = before;
      throw error;
    }
  }

  /** The results waiting on `sessionId` that no report is taking now. */
  async waitingUp(sessionId: string): Promise<DesignResult[]> {
    return ((await this.recordOf(sessionId))?.designsUp ?? []).filter((d) => !this.going.has(d));
  }

  /**
   * Gives what waits on `sessionId` to `carry`, at most `max` of it, the oldest first. Each leaves the record only once `carry`
   * resolved (the report that has it is held), so one that could not be held leaves it for the next report.
   */
  async sendUp(sessionId: string, carry: (results: DesignResult[]) => Promise<unknown>, max = Infinity): Promise<void> {
    const rec = await this.recordOf(sessionId);
    const results = (rec?.designsUp ?? []).filter((d) => !this.going.has(d)).slice(0, max);
    for (const d of results) this.going.add(d);
    try {
      await carry(results);
      if (!rec || results.length === 0) return;
      // Carried already: one not taken off the stored record goes again after a restart, where its card stands (`received`).
      await this.inUpLine(sessionId, async () => {
        rec.designsUp = rec.designsUp.filter((d) => !results.includes(d));
        await this.host.saveRecord?.(sessionId);
      }).catch((error: unknown) => console.error('[kestrel] could not store that a design went up with a report', sessionId, error));
    } finally {
      for (const d of results) this.going.delete(d);
    }
  }

  /** Results whose report the other computer did not take, since it expected none: they go with `sessionId`'s next one. */
  async giveBack(sessionId: string, results: readonly DesignResult[]): Promise<void> {
    await this.keepUp(sessionId, results, true);
    await this.sayWaiting(sessionId);
  }

  /** Says, in `sessionId`'s conversation and the log, that screenshots wait there with no report that took them. */
  async sayWaiting(sessionId: string): Promise<void> {
    const count = (await this.waitingUp(sessionId)).reduce((n, d) => n + d.shots.length, 0);
    if (count === 0) return;
    console.error('[kestrel] design screenshots are on no review yet: no report took them', sessionId, count);
    this.host.notice?.(sessionId, `${count === 1 ? 'A design screenshot is' : `${count} design screenshots are`} not on a design review yet: no report from this session took ${count === 1 ? 'it' : 'them'} to the session that started the work. Kestrel sends ${count === 1 ? 'it' : 'them'} with this session’s next report there.`);
  }

  /**
   * The card raised on the top of the tree. Its drawings follow the designer's card before it (`passDrawings`): approved
   * ones carried as they were, redrawn ones marked revised. It joins the review still unanswered there (`reviewIn`):
   * every other designer's work on it is carried as it stood, so the conversation keeps one review. What it replaces is
   * withdrawn once it is shown. The home, and this designer's drawings counted.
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
    // The card is about the review's first designer, read here for `raise`; what it carries is read again in line.
    const about = (await this.reviewIn(homeId)).order[0] ?? result.designerId;
    const card = await this.host.suggestions.raise(homeId, about, async () => {
      const finalPass = !result.own && await this.atLimit(result.starterId, state);
      const previous = await this.previousPass(homes, result.designerId);
      const review = await this.reviewIn(homeId);
      // The draft the window keeps the person's work under: the review's, when one is unanswered here; else the designer's
      // newest card's, wherever that was (a tree that moved), when the person's work on it goes on; a new one after an answer.
      const earlier = (await this.cardsAt(homes)).filter((c) => c.kind === DESIGN_KIND && hasDesigner(c.payload, result.designerId));
      const draft = review.draft ?? nextDraftId(earlier, homeId, result.designerId, randomUUID().slice(0, 8));
      const { drawings, shots, pass } = passDrawings(result.shots, previous);
      drawn = drawings;
      const { shots: _shots, ...facts } = result;
      const mine: DesignSlice = { part: { ...facts, pass, raisedAt: Date.now(), ...(finalPass ? { finalPass: true as const } : {}) }, drawings, shots, decisions: {} };
      const order = review.order.includes(result.designerId) ? review.order : [...review.order, result.designerId];
      // Every pass joins, however many designs the review shows: work still to decide is never left off (Matt, 2026-12-21).
      const slices = order.flatMap((id) => (id === result.designerId ? [mine] : review.slices.get(id) ?? []));
      return { kind: DESIGN_KIND, ...mergedPayload(slices), draft };
    }, (shown) => this.retireReplaced(homes, homeId, result.designerId, shown));
    if (card) await this.rememberHome(startedBy, result.designerId, homeId, state);
    return { home: { id: homeId, title: state.sessions.find((s) => s.id === homeId)?.title ?? 'the session the work started in' }, ...(drawn.length && card ? { drawings: drawingCount(drawn) } : {}), raised: card !== null };
  }

  /**
   * The review still unanswered in `homeId`: for each designer with a card there, its newest card there when that is open
   * or put away (not answered, cancelled or withdrawn), and its work on it. `order`: the designers, those of the newest such
   * card first (whose draft the review keeps), then the others as their cards came.
   */
  private async reviewIn(homeId: string): Promise<{ order: string[]; slices: Map<string, DesignSlice>; draft: string | null }> {
    const cards = (await this.host.suggestions.cardsIn(homeId)).filter((c) => c.kind === DESIGN_KIND).sort((a, b) => a.createdAt - b.createdAt);
    const newest = new Map<string, Suggestion>();
    for (const card of cards) for (const id of designerIdsOf(card.payload)) newest.set(id, card);
    const slices = new Map<string, DesignSlice>();
    const joined = new Set<Suggestion>();
    for (const [id, card] of newest) {
      // A design a send-back neither sent back nor approved (`pending`) is still to decide: it stays on the review.
      const pending = card.state === 'answered' && card.answer === DESIGN_ANSWER.sendBack && idsOfPayload(card.payload.pending).includes(id);
      const unanswered = card.payload.withdrawn !== true && (pending || card.state === 'open' || (card.state === 'dismissed' && card.payload.cancelled !== true));
      const slice = unanswered ? sliceOf(card.payload, id) : null;
      if (!slice || slice.part.withdrawn) continue;
      // Each design keeps when its own pass was raised, whatever card it is carried onto (the gate weighs it).
      slices.set(id, { ...slice, part: { ...slice.part, raisedAt: slice.part.raisedAt ?? (typeof card.payload.raisedAt === 'number' ? card.payload.raisedAt : card.createdAt) } });
      joined.add(card);
    }
    const byAge = [...joined].sort((a, b) => b.createdAt - a.createdAt);
    const first = byAge[0];
    const order = [...new Set([first, ...byAge.slice(1).reverse()].flatMap((c) => (c ? designerIdsOf(c.payload) : [])))].filter((id) => slices.has(id));
    // An answered card's draft was sent with its answer: what is carried from it starts a new one.
    return { order, slices, draft: first && first.state !== 'answered' ? designDraftId(first) : null };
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
  // `carried`: those kept with another session too, so they outlive it.
  private keptCopies(shots: readonly DesignShot[], homeId: string, carried = false): DesignShot[] {
    const stays = (s: DesignShot) => s.kind !== 'raw' && (!carried || s.sessionId === homeId);
    const store = this.host.attachments;
    if (!store || shots.every(stays)) return [...shots];
    try {
      const draftId = randomUUID();
      const copies = shots.map((shot) => {
        if (stays(shot)) return null;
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

  /**
   * The designer's newest card in `homes` that showed its drawings, with what was decided on them; null when there is none.
   * On a review of several designs, its own part: sent back only when notes went to it, approved when every screen of it
   * was approved in a send-back that reached its starter.
   */
  private async previousPass(homes: readonly string[], designerId: string): Promise<PreviousPass | null> {
    const found = (await this.cardsAt(homes)).flatMap((card) => {
      const slice = card.kind === DESIGN_KIND && card.payload.withdrawn !== true ? sliceOf(card.payload, designerId) : null;
      return slice && !slice.part.withdrawn && slice.drawings.length > 0 ? [{ card, slice }] : [];
    });
    const newest = found.sort((a, b) => a.card.createdAt - b.card.createdAt).at(-1);
    if (!newest) return null;
    const { card: last, slice } = newest;
    const multi = isMultiDesign(last.payload);
    const notes = notesOfPayload(last.payload.notes);
    const returned = last.state === 'answered' && last.answer === DESIGN_ANSWER.sendBack;
    const sentBack = returned && (!multi || notes[designerId] !== undefined);
    const heard = !idsOfPayload(last.payload.unheard).includes(designerId) && !idsOfPayload(last.payload.pending).includes(designerId);
    // An approval still being delivered (`working`) settled nothing yet: if it fails, nothing was approved.
    const approved = (last.state === 'answered' && last.answer === DESIGN_ANSWER.approve && last.working !== true) || (multi && returned && !sentBack && heard);
    const decisions = sentBack ? slice.decisions : approved ? allApproved(slice.drawings) : {};
    const noteText = multi ? notes[designerId] : typeof last.payload.note === 'string' ? last.payload.note : undefined;
    const wholeNote = sentBack && Object.keys(decisions).length === 0 && noteText ? noteText.trim() : '';
    const whole = sentBack && typeof last.payload.whole === 'string' ? last.payload.whole.trim() : '';
    return { drawings: slice.drawings, decisions, shots: slice.shots, pass: slice.part.pass, ...(wholeNote ? { wholeNote } : {}), ...(whole ? { whole } : {}), ...(!sentBack && !approved ? { unanswered: true } : {}) };
  }

  /**
   * Once the new card is shown (`keep`): every other open design card in its home is withdrawn, its work carried onto the
   * new card; elsewhere, this designer's open cards are withdrawn, and on a review there of other designs too only its
   * own work is taken off. What it supersedes is kept as a stub (`supersededPayload`): the newer card carries its
   * drawings and screenshots, so a review renewed many times never grows its conversation by a whole review each time.
   * A card put away in the home whose every design the new card carries is superseded too, and kept the same way.
   */
  private async retireReplaced(homes: readonly string[], homeId: string, designerId: string, keep: Suggestion): Promise<void> {
    const cards = await this.cardsAt([...new Set([homeId, ...homes])]);
    const carried = new Set(designerIdsOf(keep.payload));
    for (const card of cards) {
      if (card.kind !== DESIGN_KIND || card.id === keep.id) continue;
      if (card.state === 'dismissed' && card.sessionId === homeId && card.payload.cancelled !== true && card.payload.withdrawn !== true && Array.isArray(card.payload.shots) && card.payload.shots.length > 0 && designerIdsOf(card.payload).every((id) => carried.has(id))) {
        this.host.suggestions.replace({ ...card, payload: supersededPayload(card.payload) });
        continue;
      }
      if (card.state !== 'open') continue;
      if (card.sessionId !== homeId && !hasDesigner(card.payload, designerId)) continue;
      if (card.sessionId !== homeId && isMultiDesign(card.payload)) {
        this.takeOff(card, designerId, RENEWED_LINE);
        continue;
      }
      this.host.suggestions.replace({ ...card, payload: supersededPayload(card.payload), state: 'expired', answeredAt: Date.now(), line: RENEWED_LINE, opens: designerId });
    }
  }

  /** One designer's work taken off an open review, the rest left to answer; the card withdrawn with `line` when none is left. */
  private takeOff(card: Suggestion, designerId: string, line: string): void {
    const payload = withoutDesigner(card.payload, designerId);
    const text = payload ? designCardText(payload) : null;
    if (!payload || !text) {
      this.host.suggestions.replace({ ...card, state: 'expired', answeredAt: Date.now(), line });
      return;
    }
    // Every design left was already approved and its starter told (`signed`): the review is settled as approved, with
    // nobody woken again, rather than left open to be answered twice.
    const left = partsOfPayload(payload).filter((p) => !p.withdrawn);
    if (left.length > 0 && left.every((p) => p.signed)) {
      this.host.suggestions.replace({ ...card, ...text, payload, state: 'answered', answer: DESIGN_ANSWER.approve, answeredAt: Date.now(), line: `Looks right: ${left.map((p) => `“${p.title}”`).join(', ')} already approved` });
      return;
    }
    this.host.suggestions.replace({ ...card, ...text, payload });
  }

  // ---- the answers ---------------------------------------------------------------------------------------------------

  approve(card: Suggestion): Pressed {
    if (isMultiDesign(card.payload)) return this.approveReview(card);
    const result = sanitizeDesignResult(card.payload);
    if (!result) throw new Refused('That design card no longer names its designer.');
    // Its approval was already delivered on the review it came from (`signed`): recorded, nobody woken twice.
    if (card.payload.signed === true) return { state: 'answered', line: card.payload.finalPass === true ? 'Looks good' : 'Looks right' };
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
        // Any other review open here (a newer pass, or one raised while this approval was on its way, however close in
        // time) is the conversation's one open review: the design goes onto it, never this card opening again beside it.
        failed: async (reason) => {
          // A newer pass of this design was raised (and maybe answered) while this approval was on its way: that pass is
          // the one that counts, so this superseded work goes nowhere, onto an open review or open again.
          if ((await this.newerPassesOf(card, [result.designerId])).length) return `Your “${line}” did not reach the session that started the design, so nothing was approved: ${reason} A newer pass of this design has come since: that is the one to answer.`;
          // Any other review open here (raised while this approval was on its way, however close in time) is the
          // conversation's one open review: the design goes onto it, never this card opening again beside it.
          if (await this.joinOpenReview(card, () => true)) return `Your “${line}” did not reach the session that started the design, so nothing was approved: ${reason} It is on the review below: answer there.`;
          // None open and none newer: this card opens again, the conversation's only open review.
          return { reopen: `Your “${line}” did not reach the session that started the design, so nothing was approved: ${reason} Answer again when it can be reached.` };
        },
      },
    };
  }

  /**
   * "Looks right" on a review of several designs: each design is approved at its own starter (or its run, for a stage),
   * with the comments on its own screens. A design whose starter already heard it is not told again. When it reaches
   * only some, the card is open again with those marked heard (`signed`), so the next answer tells only the rest: an
   * approval is never recorded where nobody heard it.
   */
  private approveReview(card: Suggestion): Pressed {
    const finalPass = card.payload.finalPass === true;
    const line = finalPass ? 'Looks good' : 'Looks right';
    const parts = partsOfPayload(card.payload).filter((p) => !p.withdrawn && !p.signed);
    const heard: string[] = [];
    return {
      state: 'answered', line,
      after: {
        run: async () => {
          const deferred = new Set<string>();
          const failures: string[] = [];
          for (const part of parts) {
            try {
              const said = await this.deliverApproval(card.payload, part);
              heard.push(part.designerId);
              if (said) deferred.add(said);
            } catch (error) {
              failures.push(`“${part.title}”: ${error instanceof Error ? error.message : String(error)}`);
            }
          }
          if (failures.length) throw new Refused(failures.join(' '));
          return deferred.size ? `${line}. ${[...deferred].join(' ')}` : line;
        },
        failed: async (reason) => {
          const signed = heard.length ? { designers: partsOfPayload(card.payload).map((p) => (heard.includes(p.designerId) ? { ...p, signed: true as const } : p)) } : null;
          const reached = parts.filter((p) => heard.includes(p.designerId)).map((p) => `“${p.title}”`).join(', ');
          const said = reached ? `Your “${line}” reached ${reached}, but not every session that started a design: ${reason}` : `Your “${line}” did not reach the sessions that started the designs: ${reason}`;
          // Designs a newer pass superseded while this approval was on its way go nowhere, first of all: that pass counts.
          const unheard = parts.filter((p) => !heard.includes(p.designerId)).map((p) => p.designerId);
          const newer = await this.newerPassesOf(card, unheard);
          if (newer.length === unheard.length) return { line: `${said} ${reached ? 'The rest has' : 'Each design has'} a newer pass since: answer that one.`, payload: signed ?? {} };
          // Any other review open here is the conversation's one open review, however close in time it was raised: what
          // was not approved and not superseded goes onto it (what was delivered marked there too), never a second open card.
          if (await this.joinOpenReview(card, (p) => !heard.includes(p.designerId) && !newer.includes(p.designerId), heard)) return { line: `${said} ${reached ? 'The rest is' : 'It is'} on the review below: answer there.`, payload: signed ?? {} };
          const reopen = `${said} ${reached ? 'The rest is not approved.' : 'Nothing was approved.'} Answer again when it can be reached.`;
          if (!newer.length) return { reopen, ...(signed ? { payload: signed } : {}) };
          // Some designs were superseded: the card opens again as the review of the rest, its payload, title and answers
          // worked out from what is left and replacing the card's own whole, so none of the superseded design's screens
          // (or its place in the list of designs) comes back from before.
          const base = { ...card.payload, ...(signed ?? {}) };
          const left = newer.reduce<Record<string, unknown> | null>((payload, id) => (payload ? withoutDesigner(payload, id) : null), base);
          const text = left ? designCardText(left) : null;
          return left && text ? { reopen, card: { payload: left, ...text } } : { reopen, ...(signed ? { payload: signed } : {}) };
        },
      },
    };
  }

  /**
   * Which of `ids` on `card` already have a newer pass on another design card of its conversation (open, answered or kept
   * as a stub): a failed approval of the older pass reopens none of those. A newer pass is the same designer's work
   * through another message (`through`, distinct on every pass, whatever it handed over: a preview-only pass keeps pass
   * number 1, so the number cannot order them), raised after this one. Time only orders passes already known to differ,
   * of one designer, which a whole turn separates.
   */
  private async newerPassesOf(card: Suggestion, ids: readonly string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const mine = new Map(this.slicesWithTime(card).map((s) => [s.part.designerId, s.part]));
    const others = (await this.host.suggestions.cardsIn(card.sessionId)).filter((c) => c.kind === DESIGN_KIND && c.id !== card.id);
    const later = (id: string, part: DesignPart): boolean => {
      const old = mine.get(id);
      if (!old) return false;
      if (part.pass > old.pass) return true;
      const differs = !!part.through && !!old.through && part.through !== old.through;
      return differs && (part.raisedAt ?? 0) > (old.raisedAt ?? 0);
    };
    return ids.filter((id) => others.some((c) => this.slicesWithTime(c).some((s) => s.part.designerId === id && later(id, s.part))));
  }

  /** Every design's work on a card, each keeping when its own pass was raised (the card's time for a card of one design). */
  private slicesWithTime(card: Suggestion): DesignSlice[] {
    const own = typeof card.payload.raisedAt === 'number' ? card.payload.raisedAt : card.createdAt;
    return partsOfPayload(card.payload).flatMap((p) => {
      const slice = sliceOf(card.payload, p.designerId);
      return slice ? [{ ...slice, part: { ...slice.part, raisedAt: slice.part.raisedAt ?? own } }] : [];
    });
  }

  /**
   * After an approval of `card` failed (in the conversation's one line with raising, `PressedAfter.failed`): when any
   * other design card is open there, whenever it was raised, the recovery is its. The designs of `card` that `carry`
   * picks and it does not show yet go onto it as they stood; one it shows already at the same pass (the same `through`)
   * takes only what was delivered, `signed` for each in `heard`. True whenever one is open, so the card is never opened
   * again beside it; false when none is (the card opens again, the only open review).
   */
  private async joinOpenReview(card: Suggestion, carry: (part: DesignPart) => boolean, heard: readonly string[] = []): Promise<boolean> {
    const open = (await this.host.suggestions.cardsIn(card.sessionId)).filter((c) => c.kind === DESIGN_KIND && c.state === 'open' && c.id !== card.id).sort((a, b) => a.createdAt - b.createdAt).at(-1);
    if (!open) return false;
    const old = this.slicesWithTime(card);
    const throughOf = new Map(old.map((s) => [s.part.designerId, s.part.through]));
    const onIt = this.slicesWithTime(open).map((s) => (heard.includes(s.part.designerId) && s.part.through && s.part.through === throughOf.get(s.part.designerId) ? { ...s, part: { ...s.part, signed: true as const } } : s));
    const shown = new Set(onIt.map((s) => s.part.designerId));
    const moving = old.filter((s) => !s.part.withdrawn && carry(s.part) && !shown.has(s.part.designerId));
    const merged = mergedPayload([...onIt, ...moving]);
    if (!merged) return true;
    const { designers: _designers, drawings: _drawings, finalPass: _finalPass, signed: _signed, ...kept } = open.payload;
    const payload = { ...kept, ...merged };
    const text = designCardText(payload);
    if (text) this.host.suggestions.replace({ ...open, ...text, payload });
    return true;
  }


  /**
   * The designs a send-back left still to decide (`pending`), shown again on the conversation's one open review: with any
   * review open there, in one new card, the cards it replaces withdrawn once it is shown.
   */
  private async carryPending(homeId: string): Promise<void> {
    const about = (await this.reviewIn(homeId)).order[0];
    if (!about) return;
    await this.host.suggestions.raise(homeId, about, async () => {
      const review = await this.reviewIn(homeId);
      const slices = review.order.flatMap((id) => review.slices.get(id) ?? []);
      const merged = mergedPayload(slices);
      if (!merged) throw new Refused('Nothing is left to decide on this design review.');
      return { kind: DESIGN_KIND, ...merged, draft: review.draft ?? `${homeId}.${review.order[0]}.${randomUUID().slice(0, 8)}` };
    }, (shown) => this.retireReplaced([homeId], homeId, about, shown));
  }

  /** One design of a review approved: its run moves (a stage), or its starter is woken to build on it. */
  private async deliverApproval(payload: Record<string, unknown>, part: DesignPart): Promise<string | undefined> {
    const drawings = sliceOf(payload, part.designerId)?.drawings ?? [];
    if (!part.machine && this.host.stage?.is(part.designerId)) {
      const named = approvalCommentsText(drawings, true);
      if (named) await this.host.stage.approved(part.designerId, named);
      await this.host.stage.turn(part.designerId, designApprovedForStageText);
      return undefined;
    }
    const comments = approvalCommentsText(drawings, !!part.machine);
    return this.host.wakeForApproval(part.starterId, { title: part.title, id: part.designerId, finalPass: part.finalPass === true, ...(comments ? { comments } : {}) });
  }

  /** Carry out a send-back, a dismissal or a cancelled review, and return the card's line. */
  async answered(card: Suggestion, answer: 'return' | 'later' | 'cancel', note: string | null): Promise<string> {
    if (isMultiDesign(card.payload) && answer !== 'return') return this.answeredReview(card, answer);
    const result = sanitizeDesignResult(card.payload);
    if (!result) throw new Refused('That design card no longer names its designer.');
    const state = await this.host.state();
    const finalPass = card.payload.finalPass === true;
    // A workflow's design stage: the designer is told and its run moves, its lead hears how the run ends.
    const stage = !result.machine && this.host.stage?.is(result.designerId) ? this.host.stage : null;
    // Its approval was already delivered on the review it came from (`signed`): nothing is paused or told again.
    if (card.payload.signed === true && answer !== 'return') return `${answer === 'cancel' ? 'Design review cancelled' : 'Put away'}: “${result.title}” was already approved`;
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
      const untold = await this.tell(card, result, 'cancelled');
      return `Design review cancelled: nothing waits on it${untold}`;
    }
    const text = (note ?? '').trim();
    if (await this.atLimit(result.starterId, state)) {
      throw new Refused('The design has reached its redraw limit. Open the designer’s conversation to discuss changes.');
    }
    // A designer on another computer (`machine`, set when its result was carried here) gets it there.
    const failed = result.machine ? await this.host.relayElsewhere(result.designerId, text, relayIdOf(card, result, text)) : (await this.host.relayNote(result.designerId, text), null);
    if (failed) throw new Refused(`The note could not reach the designer: ${failed}`);
    return `Sent back with your note: the designer is redrawing it${await this.tell(card, result, 'returned', text)}`;
  }

  /**
   * The session that started a design told how the user answered it, with their note. A stage's lead is told as well, to
   * know, without a turn (Delegation.tellFeedback). The answer itself already went where it had to, so a starter that
   * could not be told fails nothing: the returned words, '' when it was told, end the card's line.
   */
  private async tell(card: Pick<Suggestion, 'sessionId'>, design: Pick<DesignResult, 'starterId' | 'designerId' | 'title'>, answer: 'returned' | 'cancelled', note?: string): Promise<string> {
    if (design.starterId === design.designerId) return '';
    const why = await this.host.tellStarter(design.starterId, design.designerId, designAnsweredText(answer, { title: design.title, id: design.designerId, ...(note ? { note } : {}) }), card.sessionId)
      .catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
    return why ? `. The session that started “${design.title}” could not be told: ${why}` : '';
  }

  /** A review of several designs put away (each design's run paused, for a stage) or cancelled (every starter told). */
  private async answeredReview(card: Suggestion, answer: 'later' | 'cancel'): Promise<string> {
    const state = await this.host.state();
    // A design whose approval already reached its starter (`signed`) is settled: putting the rest away or cancelling it
    // neither pauses its run nor tells its starter anything.
    const parts = partsOfPayload(card.payload).filter((p) => !p.withdrawn && !p.signed);
    let untold = '';
    const stage = this.host.stage;
    const isStage = (p: DesignPart) => !p.machine && !!stage?.is(p.designerId);
    for (const part of parts) {
      if (isStage(part)) await stage!.declined(part.designerId, answer === 'cancel' ? 'You cancelled the design review: the run is paused at this stage. Resume it, or write to the designer, to carry on.' : 'You put the design away unanswered: the run is paused at this stage. Resume it, or write to the designer, to carry on.');
      else if (answer === 'cancel') untold += await this.tell(card, part, 'cancelled');
    }
    if (answer === 'cancel') return `Design review cancelled: nothing waits on it${parts.some(isStage) ? ', and a run waiting on it is paused' : ''}${untold}`;
    if (parts.length > 0 && parts.every(isStage)) return 'Put away unanswered: the run is paused at this stage';
    const starter = parts.find((p) => !isStage(p))?.starterId;
    return `Put away unanswered: nothing is built on it until you answer, or write in “${state.sessions.find((s) => s.id === starter)?.title ?? 'the session that asked for it'}”`;
  }

  /**
   * A review of several designs sent back (`text`: decisions per screen, as the window sends them, or one note). Each
   * design with notes gets its own, as the user's words, and its starter is told it is being redrawn; a design every
   * screen of which was approved is approved, as "Looks right" would (behind the answer). Notes that cannot reach a
   * designer on another computer leave nothing sent when none was yet, else that design is marked `unheard` (it holds,
   * as put away) and the line says so. An approval that does not reach its starter is marked the same, never recorded.
   */
  async sendBackReview(card: Suggestion, text: string | undefined): Promise<Pressed> {
    const all = drawingsOfPayload(card.payload.drawings);
    const read = readDecisions(text, all);
    if (read && 'problem' in read) throw new Refused(read.problem);
    const state = await this.host.state();
    const plain = read ? null : (text ?? '').trim();
    const per = new Map<string, Record<string, DrawingDecision>>();
    for (const d of all) {
      const decision = read?.decisions[d.key];
      if (!decision) continue;
      const owner = ownerOf(d, card.payload);
      per.set(owner, { ...per.get(owner), [localKey(d)]: decision });
    }
    const revising = (id: string) => Object.values(per.get(id) ?? {}).some((d) => d !== 'approved');
    const anyRevise = [...per.keys()].some(revising);
    const slices = partsOfPayload(card.payload).filter((p) => !p.withdrawn).flatMap((p) => sliceOf(card.payload, p.designerId) ?? []);
    const sends = slices.flatMap((slice) => {
      const id = slice.part.designerId;
      if (plain !== null) return slice.part.signed ? [] : [{ slice, note: plain }];
      return revising(id) || (read?.whole && !anyRevise) ? [{ slice, note: sendBackText(slice.drawings, per.get(id) ?? {}, read?.whole) }] : [];
    });
    if (sends.length === 0) throw new Refused('Mark at least one drawing to revise, or answer Looks right.');
    for (const { slice } of sends) {
      if (await this.atLimit(slice.part.starterId, state)) throw new Refused(`“${slice.part.title}” has reached its redraw limit. Open its designer’s conversation to discuss changes.`);
    }
    // A designer on another computer first: if its note cannot go, nothing has been sent yet.
    const ordered = [...sends.filter((x) => x.slice.part.machine), ...sends.filter((x) => !x.slice.part.machine)];
    const delivered: typeof sends = [];
    const undelivered: { title: string; id: string; why: string }[] = [];
    for (const send of ordered) {
      const { designerId, machine, title } = send.slice.part;
      const failed = machine ? await this.host.relayElsewhere(designerId, send.note, relayIdOf(card, send.slice.part, send.note)) : await this.host.relayNote(designerId, send.note).then(() => null, (error: unknown) => (error instanceof Error ? error.message : String(error)));
      if (!failed) delivered.push(send);
      else if (delivered.length === 0) throw new Refused(`The note could not reach the designer of “${title}”: ${failed}`);
      else undelivered.push({ title, id: designerId, why: failed });
    }
    let untold = '';
    for (const { slice: { part }, note } of delivered) untold += await this.tell(card, part, 'returned', note);
    const names = (list: readonly { title: string }[]) => list.map((x) => `“${x.title}”`).join(', ');
    // A design with no notes is approved only when it could be seen here and every screen of it was approved: one with
    // nothing to show, or a screen left undecided, was not looked at, and stays on the review to decide (`pending`).
    const decided = (s: DesignSlice) => shows(s) && s.drawings.length > 0 && s.drawings.every((d) => per.get(s.part.designerId)?.[d.key] === 'approved');
    const rest = slices.filter((s) => !sends.some((x) => x.slice === s) && !s.part.signed);
    const approved = rest.filter(decided).map((s) => s.part);
    const pending = rest.filter((s) => !decided(s)).map((s) => s.part);
    const redrawing = delivered.map((x) => x.slice.part);
    const line = [
      `Sent back with your notes: ${names(redrawing)} ${redrawing.length === 1 ? 'is' : 'are'} being redrawn`,
      approved.length ? `; ${names(approved)} approved` : '',
      pending.length ? `; ${names(pending)} still to decide, on the review below` : '',
      undelivered.length ? `. Your notes did not reach ${undelivered.map((u) => `“${u.title}” (${u.why})`).join(', ')}: open its session to send them again` : '',
      untold,
    ].join('');
    const notes = Object.fromEntries(delivered.map((x) => [x.slice.part.designerId, x.note]));
    const note = delivered.length === 1 ? delivered[0]!.note : delivered.map((x) => `On “${x.slice.part.title}”:\n${x.note}`).join('\n\n');
    const unheard = undelivered.map((u) => u.id);
    const heard: string[] = [];
    return {
      state: 'answered',
      line: `${line}.`,
      payload: { note, notes, ...(read ? { decisions: read.decisions, ...(read.whole ? { whole: read.whole } : {}) } : {}), ...(unheard.length ? { unheard } : {}), ...(pending.length ? { pending: pending.map((p) => p.designerId) } : {}) },
      ...(approved.length || pending.length ? {
        after: {
          run: async () => {
            // What is still to decide is shown again at once, on the conversation's one open review.
            const failures: string[] = [];
            if (pending.length) await this.carryPending(card.sessionId).catch((error: unknown) => failures.push(`${names(pending)} could not be shown again: ${error instanceof Error ? error.message : String(error)}`));
            for (const part of approved) {
              try {
                await this.deliverApproval(card.payload, part);
                heard.push(part.designerId);
              } catch (error) {
                failures.push(`“${part.title}”: ${error instanceof Error ? error.message : String(error)}`);
              }
            }
            if (failures.length) throw new Refused(failures.join(' '));
            return `${line}.`;
          },
          failed: (reason: string) => {
            const lost = approved.filter((p) => !heard.includes(p.designerId));
            return {
              line: lost.length ? `${line}. The approval of ${names(lost)} did not reach the session that started it, so it is not approved: ${reason}` : `${line}. ${reason}`,
              payload: { unheard: [...unheard, ...lost.map((p) => p.designerId)] },
            };
          },
        },
      } : {}),
    };
  }

  /**
   * A workflow's design stage ended a turn (workflows/runner.ts): its card raised as any Design part's is, and the
   * card's title. Nothing (null) for a session that is no Design part, or whose turn only reported its stage after its
   * design was signed off ("Looks right" told it to).
   */
  async stageTurnEnded(session: Session, own: boolean, reported: boolean): Promise<{ line: string; drawings?: DrawingCount } | null> {
    if (reported && (await this.signedOff(session))) return null;
    const raised = await this.turnEnded(session, own);
    // No report is made of a stage's turn: what waits on the stage itself for one is said.
    if (raised && !raised.home) await this.sayWaiting(session.id);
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
        if (card.kind !== DESIGN_KIND || !hasDesigner(card.payload, id)) continue;
        // A cancelled card is marked withdrawn too, yet a design on it whose approval was delivered still counts
        // (shared/design-gate.ts): its designer going is recorded on it all the same (`designerGone`, or its part).
        if (card.payload.withdrawn === true && (card.payload.cancelled !== true || card.payload.designerGone === true)) continue;
        // On a review of several designs only this design goes: off the card while it is open, marked withdrawn after.
        if (isMultiDesign(card.payload)) {
          if (partsOfPayload(card.payload).find((p) => p.designerId === id)?.withdrawn) continue;
          if (card.state === 'open') this.takeOff(card, id, 'Withdrawn: the designers’ sessions are no longer here');
          else this.host.suggestions.replace({ ...card, payload: withParts(card.payload, (p) => (p.designerId === id ? { ...p, withdrawn: true as const } : p)) });
          continue;
        }
        if (card.state === 'open') this.host.suggestions.replace({ ...card, state: 'expired', answeredAt: Date.now(), line: 'Withdrawn: the designer’s session is no longer here' });
        else this.host.suggestions.replace({ ...card, payload: { ...card.payload, withdrawn: true, ...(card.payload.cancelled === true ? { designerGone: true } : {}) } });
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
    // On a review of several designs, the notes that went to this design.
    const noteOf = (c: Suggestion): string | undefined => (isMultiDesign(c.payload) ? notesOfPayload(c.payload.notes)[designerId] : typeof c.payload.note === 'string' ? c.payload.note : undefined);
    const sent = cards.filter((c) => c.kind === DESIGN_KIND && hasDesigner(c.payload, designerId) && c.answer === DESIGN_ANSWER.sendBack && noteOf(c)?.trim());
    const last = sent.sort((a, b) => (a.answeredAt ?? a.createdAt) - (b.answeredAt ?? b.createdAt)).at(-1);
    return last ? noteOf(last) ?? null : null;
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

