// A Design part's result, seen before it is built on (issue 145, parts 3 to 6; docs/designs/kestrel.md, "Design work").
// When a Design part's turn ends, what it handed over is gathered (shared/design-review.ts) and shown on ONE card on the
// top of its tree (`requestCardHome`, the request cards' rule), about the designer's session; across computers it rides
// up with the report instead and the computer that holds the top raises it. The answers are carried out here: "Looks
// right" wakes the starter to build on it; "Send back with a note" sends the note to the designer as the user's own
// message, to be redrawn. The final pass offers approval and a conversation with the designer. The
// gate and the stop read the cards themselves (shared/design-gate.ts). Storage is the cards, in their conversations,
// through the facade like every message; nothing here is pushed in the workspace state.
import type { Session, WorkspaceState } from './model.ts';
import { AGENT_LABEL } from './model.ts';
import type { Suggestions } from './suggestions/service.ts';
import type { Pressed } from './suggestions/registry.ts';
import type { Suggestion } from './shared/suggestions.ts';
import { DESIGN_ANSWER, DESIGN_KIND, DESIGN_SHOTS_MAX, decisionsOfPayload, drawingCount, drawingsOfPayload, isImageName, passDrawings, sanitizeDesignResult, spendOf, tokensOf, type DesignDrawing, type DesignLive, type DesignResult, type DesignShot, type DrawingCount, type PreviousPass } from './shared/design-review.ts';
import { designFacts, designHold, designHoldAmong, passesStopped, sendBacks, unsignedDesigns, type DesignCardFact } from './shared/design-gate.ts';
import { buildWaitsRefusal, designAnsweredText, designApprovedForStageText, passesStoppedRefusal, unsignedLine } from './shared/design-work.ts';
import { requestCardHome } from './shared/request-cards.ts';
import { typedByUser } from './shared/user-said.ts';
import { childLinkOf, rootOf } from './tree.ts';
import { checksDesigns, presetForRole, presetSummary, type Role, type WhoDoesWhat } from './shared/who-does-what.ts';
import { partKind, type RoleKind } from './shared/roles.ts';
import type { DelegationLimits } from './shared/delegation-limits.ts';
import type { Live } from './runtime/record.ts';
import { Refused } from './refused.ts';
import { existsSync, readFileSync, statSync } from 'node:fs';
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
  suggestions: Suggestions;
  /** Tell a session here, as a child's report is told (`Delegation.deliver`). */
  deliver(toId: string, text: string, fromId: string): Promise<void>;
  /** Wake the starter to act on the approval, here or on another computer. */
  wakeForApproval(starterId: string, designer: { id: string; title: string; finalPass: boolean }): Promise<string | undefined>;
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
  stage?: { is(sessionId: string): boolean; declined(sessionId: string, reason: string): Promise<void>; turn(sessionId: string, text: string): Promise<void> };
}

/** Where a pass began: the designer's conversation length and its tokens then. */
interface PassStart {
  index: number;
  tokens: number;
}

const isDesign = (rec: Pick<Live, 'guest' | 'roleRun'> | null | undefined): boolean => (rec?.guest ? partKind(rec.guest) === 'design' : false) || (rec?.roleRun ? partKind(rec.roleRun) === 'design' : false);

export class DesignReviews {
  private readonly passStart = new Map<string, PassStart>();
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
    const start = this.passStart.get(session.id) ?? { index: 0, tokens: 0 };
    const messages = rec.messages.slice(Math.min(start.index, rec.messages.length));
    const shots: DesignShot[] = messages.flatMap((m) => (m.author === 'agent' && m.file && isImageName(m.file.name) ? [{ name: m.file.name, ...(m.file.caption ? { caption: m.file.caption } : {}), sessionId: session.id, kind: 'raw' as const, ref: m.file.path }] : [])).slice(-DESIGN_SHOTS_MAX);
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
    };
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
    this.passStart.set(session.id, { index: rec.messages.length, tokens: result.spend?.total ?? 0 });
    if (!this.topIsHere(starterId, state)) {
      // The top of the tree is on another computer: the result rides up with the next report there. A starter on this
      // computer (a guest's host) carries it with its own report; a starter elsewhere hears it with this part's report.
      if (!own && state.sessions.some((s) => s.id === starterId)) this.passingUp.set(starterId, [...(this.passingUp.get(starterId) ?? []), result]);
      return { result, home: null };
    }
    const { home, drawings } = await this.raiseCounted(result, state);
    return { result, home, drawings };
  }

  /** A result carried here with a report from another computer: its card is raised here, or it goes on up. */
  // Each with the conversation its card was raised in, or null when it went on up.
  async received(results: readonly DesignResult[], toId: string): Promise<{ result: DesignResult; home: { id: string; title: string } | null }[]> {
    const state = await this.host.state();
    const out: { result: DesignResult; home: { id: string; title: string } | null }[] = [];
    for (const result of results) {
      if (this.topIsHere(result.starterId, state) || this.topIsHere(toId, state)) out.push({ result, home: (await this.raiseCounted(result, state, toId)).home });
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
  private async raiseCounted(result: DesignResult, state: WorkspaceState, startedBy: string = result.starterId): Promise<{ home: { id: string; title: string }; drawings?: DrawingCount }> {
    const homeId = this.homeOf(result.designerId, startedBy, state);
    let drawn: DesignDrawing[] = [];
    await this.host.suggestions.raise(homeId, result.designerId, async () => {
      const finalPass = !result.own && await this.atLimit(result.starterId, state);
      const previous = await this.previousPass(homeId, result.designerId);
      await this.withdrawOpen(homeId, result.designerId);
      const { drawings, shots } = passDrawings(result.shots, previous);
      drawn = drawings;
      return { kind: DESIGN_KIND, ...result, shots, ...(drawings.length ? { drawings } : {}), ...(finalPass ? { finalPass: true } : {}) };
    });
    return { home: { id: homeId, title: state.sessions.find((s) => s.id === homeId)?.title ?? 'the session the work started in' }, ...(drawn.length ? { drawings: drawingCount(drawn) } : {}) };
  }

  /** The designer's newest card in `homeId` that showed drawings, with what was decided on it; null when there is none. */
  private async previousPass(homeId: string, designerId: string): Promise<PreviousPass | null> {
    const cards = (await this.host.suggestions.cardsIn(homeId)).filter((c) => c.kind === DESIGN_KIND && c.payload.designerId === designerId && c.payload.withdrawn !== true && drawingsOfPayload(c.payload.drawings).length > 0);
    const last = cards.sort((a, b) => a.createdAt - b.createdAt).at(-1);
    if (!last) return null;
    const sentBack = last.answer === DESIGN_ANSWER.sendBack;
    const decisions = sentBack ? decisionsOfPayload(last.payload.decisions) : {};
    const wholeNote = sentBack && Object.keys(decisions).length === 0 && typeof last.payload.note === 'string' ? last.payload.note.trim() : '';
    return { drawings: drawingsOfPayload(last.payload.drawings), decisions, shots: sanitizeDesignResult(last.payload)?.shots ?? [], ...(wholeNote ? { wholeNote } : {}) };
  }

  /** Open cards of this designer shown in `homeId`, withdrawn: a newer pass replaces them. */
  private async withdrawOpen(homeId: string, designerId: string): Promise<void> {
    for (const card of await this.host.suggestions.cardsIn(homeId)) {
      if (card.kind === DESIGN_KIND && card.state === 'open' && card.payload.designerId === designerId) this.host.suggestions.replace({ ...card, state: 'expired', answeredAt: Date.now(), line: 'Renewed: a newer pass of this design is below', opens: designerId });
    }
  }

  // ---- the answers ---------------------------------------------------------------------------------------------------

  approve(card: Suggestion): Pressed {
    const result = sanitizeDesignResult(card.payload);
    if (!result) throw new Refused('That design card no longer names its designer.');
    const finalPass = card.payload.finalPass === true;
    const line = finalPass ? 'Looks good' : 'Looks right';
    return {
      state: 'answered', line,
      after: {
        // The card must release Build before the starter can act on the approval.
        run: async () => {
          // A workflow's design stage: the designer is told and its run moves; its lead hears how the run ends.
          if (!result.machine && this.host.stage?.is(result.designerId)) {
            await this.host.stage.turn(result.designerId, designApprovedForStageText);
            return line;
          }
          const deferred = await this.host.wakeForApproval(result.starterId, { title: result.title, id: result.designerId, finalPass });
          return deferred ? `${line}. ${deferred}` : line;
        },
        failed: (reason) => `${line}. The session that started the design could not be resumed. ${reason}`,
      },
    };
  }

  /** Carry out a send-back or dismissal and return the card's line. */
  async answered(card: Suggestion, answer: 'return' | 'later', note: string | null): Promise<string> {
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
    const facts = designFacts(await this.cardsAt([...new Set([this.homeOf(session.id, starterId, state), ...this.homesFor(starterId, state)])])).filter((f) => f.designerId === session.id);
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
