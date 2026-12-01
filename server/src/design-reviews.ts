// A Design part's result, seen before it is built on (issue 145, parts 3 to 6; docs/designs/kestrel.md, "Design work").
// When a Design part's turn ends, what it handed over is gathered (shared/design-review.ts) and shown on ONE card on the
// top of its tree (`requestCardHome`, the request cards' rule), about the designer's session; across computers it rides
// up with the report instead and the computer that holds the top raises it. The answers are carried out here: "Looks
// right" tells the starter to build on it; "Send back with a note" sends the note to the designer as the user's own
// message, to be redrawn, until the passes allowed are used up (then they pause); the x puts it away unanswered. The
// gate and the stop read the cards themselves (shared/design-gate.ts). Storage is the cards, in their conversations,
// through the facade like every message; nothing here is pushed in the workspace state.
import type { Session, WorkspaceState } from './model.ts';
import { AGENT_LABEL } from './model.ts';
import type { Suggestions } from './suggestions/service.ts';
import type { Suggestion } from './shared/suggestions.ts';
import { DESIGN_KIND, DESIGN_SHOTS_MAX, isImageName, sanitizeDesignResult, spendOf, tokensOf, type DesignLive, type DesignResult, type DesignShot } from './shared/design-review.ts';
import { designFacts, designHold, passesStopped, sendBacks, unsignedDesigns, type DesignCardFact } from './shared/design-gate.ts';
import { buildWaitsRefusal, designAnsweredText, heldNoteText, passesStoppedRefusal, REDRAW_TEXT, unsignedLine } from './shared/design-work.ts';
import { requestCardHome } from './shared/request-cards.ts';
import { typedByUser } from './shared/user-said.ts';
import { childLinkOf, rootOf } from './tree.ts';
import { checksDesigns, presetForRole, presetSummary, type Role, type WhoDoesWhat } from './shared/who-does-what.ts';
import type { DelegationLimits } from './shared/delegation-limits.ts';
import type { Live } from './runtime/record.ts';
import { Refused } from './refused.ts';
import type { Background } from './background/registry.ts';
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
  /** News for a session's next turn (`queueNews`). */
  queueNews(session: Session, text: string): Promise<void>;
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
  background?: Background | null;
}

/** Where a pass began: the designer's conversation length and its tokens then. */
interface PassStart {
  index: number;
  tokens: number;
}

const isDesign = (rec: Pick<Live, 'guest' | 'roleRun'> | null | undefined): boolean => rec?.guest?.role === 'design' || rec?.roleRun?.role === 'design';

export class DesignReviews {
  private readonly passStart = new Map<string, PassStart>();
  /** Results waiting to ride up with their starter's next report to a session on another computer, by starter. */
  private readonly passingUp = new Map<string, DesignResult[]>();
  /** Work started after an answer (a paused card raised behind it), until it ends. */
  private readonly working = new Set<Promise<unknown>>();

  constructor(private readonly host: DesignReviewsHost) {
    host.background?.register({
      name: 'design-reviews',
      busy: () => this.working.size > 0,
      settled: async () => {
        while (this.working.size > 0) await Promise.allSettled([...this.working]);
      },
      describe: () => `design-reviews (${this.working.size} under way)`,
    });
  }

  /** Whether a session is a Design part (a guest or a child started for the Design role). */
  async isDesignPart(session: Session): Promise<boolean> {
    return isDesign(await this.host.record(session));
  }

  /** The session that started a Design part: a guest's host, a delegate's parent, a spawner. */
  private starterOf(session: Session, rec: Live, state: WorkspaceState): string | null {
    return rec.guest?.hostId ?? childLinkOf(session.id, state.links)?.parentId ?? rec.spawnedBy ?? null;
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
  async turnEnded(session: Session, own: boolean): Promise<{ result: DesignResult; home: { id: string; title: string } | null } | null> {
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
    const home = await this.raise(result, state);
    return { result, home };
  }

  /** A result carried here with a report from another computer: its card is raised here, or it goes on up. */
  // Each with the conversation its card was raised in, or null when it went on up.
  async received(results: readonly DesignResult[], toId: string): Promise<{ result: DesignResult; home: { id: string; title: string } | null }[]> {
    const state = await this.host.state();
    const out: { result: DesignResult; home: { id: string; title: string } | null }[] = [];
    for (const result of results) {
      if (this.topIsHere(result.starterId, state) || this.topIsHere(toId, state)) out.push({ result, home: await this.raise(result, state, toId) });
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

  /** The card raised on the top of the tree, the designer's earlier open card there withdrawn first. The home. */
  private async raise(result: DesignResult, state: WorkspaceState, startedBy: string = result.starterId): Promise<{ id: string; title: string }> {
    const homeId = this.homeOf(result.designerId, startedBy, state);
    await this.withdrawOpen(homeId, result.designerId);
    await this.host.suggestions.raise(homeId, result.designerId, { kind: DESIGN_KIND, ...result });
    return { id: homeId, title: state.sessions.find((s) => s.id === homeId)?.title ?? 'the session the work started in' };
  }

  /** Open cards of this designer shown in `homeId`, withdrawn: a newer pass replaces them. */
  private async withdrawOpen(homeId: string, designerId: string): Promise<void> {
    for (const card of await this.host.suggestions.cardsIn(homeId)) {
      if (card.kind === DESIGN_KIND && card.state === 'open' && card.payload.designerId === designerId) this.host.suggestions.replace({ ...card, state: 'expired', answeredAt: Date.now(), line: 'Renewed: a newer pass of this design is below', opens: designerId });
    }
  }

  // ---- the answers ---------------------------------------------------------------------------------------------------

  /** The user answered a design card (suggestions/design-kind.ts): what it means is done here. The card's line. */
  async answered(card: Suggestion, answer: 'approve' | 'return' | 'later', note: string | null): Promise<string> {
    const result = sanitizeDesignResult(card.payload);
    if (!result) throw new Refused('That design card no longer names its designer.');
    const state = await this.host.state();
    const designer = { title: result.title, id: result.designerId };
    const starterHere = state.sessions.some((s) => s.id === result.starterId);
    const tell = (text: string) => (starterHere ? this.host.deliver(result.starterId, text, result.designerId) : Promise.resolve());
    if (answer === 'approve') {
      await tell(designAnsweredText('approved', designer));
      return 'Looks right';
    }
    if (answer === 'later') return `Put away unanswered: nothing is built on it until you answer, or write in “${state.sessions.find((s) => s.id === result.starterId)?.title ?? 'the session that asked for it'}”`;
    const text = (note ?? '').trim();
    const facts = await this.factsFor(result.starterId, state);
    const passes = sendBacks(facts, result.starterId, this.typedAt(result.starterId, await this.messagesOf(result.starterId, state))) + 1;
    const max = (await this.host.limits()).maxDesignPasses;
    if (passes >= max) {
      await this.holdNote(result.designerId, text, state);
      await tell(designAnsweredText('paused', designer, passes));
      // Behind this answer, in the same conversation: the card that offers only Talk to the designer.
      this.behind(this.host.suggestions.raise(card.sessionId, result.designerId, { kind: DESIGN_KIND, ...result, paused: true, passes, note: text }));
      return `Sent back with your note. That is ${passes} times, so no further pass was started`;
    }
    // A designer on another computer (`machine`, set when its result was carried here) gets it there.
    const failed = result.machine ? await this.host.relayElsewhere(result.designerId, text) : (await this.host.relayNote(result.designerId, text), null);
    if (failed) throw new Refused(`The note could not reach the designer: ${failed}`);
    await tell(designAnsweredText('returned', designer));
    return 'Sent back with your note: the designer is redrawing it';
  }

  /** The note kept for the designer's next turn, the one the user starts there (the passes paused). */
  private async holdNote(designerId: string, note: string, state: WorkspaceState): Promise<void> {
    const designer = state.sessions.find((s) => s.id === designerId);
    // On another computer the note stays on the card, the record of what was said.
    if (designer) await this.host.queueNews(designer, heldNoteText(note));
  }

  private behind(work: Promise<unknown>): void {
    const tracked = work.catch((error: unknown) => console.error('[kestrel] a design card could not be raised', error));
    this.working.add(tracked);
    void tracked.finally(() => this.working.delete(tracked));
  }

  // ---- the gate and the stop -----------------------------------------------------------------------------------------

  /** Why a `delegate` or `spawn` of `role` from `starterId` is refused now (parts 4 and 5), or null. */
  async refusal(starterId: string, role: Role | null | undefined): Promise<string | null> {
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
