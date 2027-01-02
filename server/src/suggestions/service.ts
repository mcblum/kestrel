// Optional actions end to end: the `suggest` tool, the title call's tag candidates, and the user's
// answer, dismissal or undo. The kind decides (registry.ts); this file only runs the steps in order,
// one at a time per session, and puts the result in the conversation. It never changes a session's
// state, so a suggestion never makes it need the user, never turns its dot yellow and never counts
// under Needs you, and the turn never waits on it.
// A card about a session's pull request (shared/request-cards.ts) is shown where that rule says: a delegate
// child's on the top of its tree, naming the child (`about`), and its kind acts on the child as it would
// there. Such a card goes by itself once its request is merged or closed (`withdrawGone`), and one found
// gone when a button is pressed leaves its line instead of acting.
import { RENEWED_LINE, RENEWED_REFUSAL } from '@kestrel/agent-contract/reviews';
import { randomUUID } from 'node:crypto';
import type { KestrelToolHost, ToolResult } from '@kestrel/agent-contract';
import type { ChatMessage } from '@kestrel/agent-contract/core';
import { cardSession, isPlacedCard, isRequestCard } from '@kestrel/code-review';
import { aboutLine, choicesOfButton, openSuggestions, suggestionsIn, type Suggestion } from '@kestrel/agent-contract/core';
import { Refused } from '@kestrel/agent-contract/core';
import type { SuggestionPrefs } from './prefs.ts';
import type { AfterDone, Draft, InterruptedSession, KindContext, Pressed, PressedAfter, PressMeta, SuggestionKind, SuggestionRegistry } from './registry.ts';
import { declinedBefore } from './declined.ts';

/** What the model reads when its suggestion is shown. */
/** The line of a card whose work was cut off by Kestrel stopping, when its kind has nothing more exact to say. */
export const INTERRUPTED_LINE = 'Interrupted: Kestrel stopped before this finished';

export const SHOWN_TEXT = 'Shown to the user as an optional suggestion. It does not wait for them: carry on with the work, and do not ask about it in your reply.';

/** What a session of a followup's run is told instead of its optional card being shown. */
export const NOT_SHOWN_IN_RUN = 'Not shown: this session works for a followup’s run, without the user. Do not offer it again. If it is worth keeping, say it in your last message, which the orchestrator of the run reads. Carry on with the work.';

/** What the suggestions need from the runtime. */
export interface SuggestionHost {
  /** The session's conversation (a stored session is loaded); null when it has none (sample data, deleted). */
  messages(sessionId: string): Promise<readonly ChatMessage[] | null>;
  /** Put the suggestion's message into the conversation, or replace it where it already is. */
  show(sessionId: string, suggestion: Suggestion): void;
}

export interface SuggestionDeps {
  registry: SuggestionRegistry;
  workspace: KindContext['workspace'];
  prefs: SuggestionPrefs;
  /** Where a card about this session's pull request is shown (`requestCardHome`). The session itself when absent. */
  homeOf?: (sessionId: string) => Promise<string>;
  /** Whether this session works for a followup's run (@kestrel/factories `runPartOf`), where no optional card is shown. */
  inRun?: (sessionId: string) => Promise<boolean>;
  /** Why a card about a pull request no longer applies (`requestCardGone` over the PR store); null while it does. */
  gone?: (suggestion: Suggestion) => string | null;
  now?: () => number;
  newId?: () => string;
  log?: (line: string) => void;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class Suggestions {
  private readonly chains = new Map<string, Promise<unknown>>();
  /**
   * The cards a button or the x was pressed on in this run, so the other does not press as well. An id leaves only
   * when the press was refused (the card is still open and may be pressed again).
   */
  private readonly pressed = new Set<string>();
  /** Work that carries on after an answer (`Pressed.after`), until it ends. */
  private readonly working = new Set<Promise<void>>();
  /** The cards whose work this server run is carrying on (`carryOn`). */
  private readonly carrying = new Map<string, Promise<void>>();
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly log: (line: string) => void;

  constructor(
    private readonly host: SuggestionHost,
    private readonly deps: SuggestionDeps,
  ) {
    this.now = deps.now ?? Date.now;
    this.newId = deps.newId ?? randomUUID;
    this.log = deps.log ?? ((line) => console.log(`[kestrel] ${line}`));
  }

  get prefs(): SuggestionPrefs {
    return this.deps.prefs;
  }

  hostFor(sessionId: string): Pick<KestrelToolHost, 'suggest'> {
    return {
      suggest: (args) => {
        const kind = this.deps.registry.get(args.kind);
        if (!('reason' in kind) && kind.kestrelOnly) return Promise.resolve({ isError: true, text: `Kestrel raises "${kind.kind}" suggestions itself; an agent cannot.` });
        return this.suggest(sessionId, args, true);
      },
    };
  }

  /**
   * The `suggest` tool: shown, applied by a standing rule, not shown (and why), or refused. Never throws. `byAgent`: an
   * agent's own call, which a card the user cancelled for the same thing holds back (declined.ts); Kestrel's own
   * proposals keep their kinds' rules.
   */
  suggest(sessionId: string, args: Record<string, unknown>, byAgent = false): Promise<ToolResult> {
    return this.homeFor(args.kind, sessionId)
      .then((home) => this.serial(home, () => this.propose(home, sessionId, args, byAgent)))
      .catch((error) => ({ isError: true, text: `Kestrel could not take the suggestion: ${message(error)}` }));
  }

  /**
   * Something Kestrel does at once and records as a line with Undo (a kind whose proposal presses a
   * button straight away): the settled suggestion. Unlike `suggest`, a refusal is thrown as it is and
   * nothing is shown, so the caller can say why in its own words.
   */
  async act(sessionId: string, args: Record<string, unknown>): Promise<Suggestion> {
    const home = await this.homeFor(args.kind, sessionId);
    return this.serial(home, async () => {
      const kind = this.deps.registry.get(args.kind);
      if ('reason' in kind) throw new Refused(kind.reason);
      const ctx = await this.context(home, sessionId);
      if (!ctx) throw new Refused('This session cannot take suggestions.');
      const payload = Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'kind'));
      const proposal = await kind.propose(ctx, payload);
      if (proposal.type === 'refuse') throw new Refused(proposal.reason);
      if (proposal.type === 'skip') throw new Refused(proposal.text);
      if (!proposal.apply) throw new Error(`Suggestion kind "${kind.kind}" does not act at once.`);
      return this.pressAndShow(ctx, kind, await this.newSuggestion(home, ctx, kind, proposal.draft), proposal.apply, true);
    });
  }

  /** Tag candidates the title call proposed: the same path as the tool. What is refused is only logged. */
  async fromTitle(sessionId: string, candidates: readonly Record<string, unknown>[]): Promise<void> {
    for (const candidate of candidates) {
      const result = await this.suggest(sessionId, { ...candidate, kind: 'tag' });
      // The reason only says the candidate was refused; its words come from the conversation, so they stay out of the log.
      if (result.isError || result.text !== SHOWN_TEXT) this.log(`a tag candidate from the title of session ${sessionId} was not shown`);
    }
  }

  /** The user pressed one of the card's buttons. */
  answer(sessionId: string, suggestionId: string, button: string, picks?: readonly string[], toggles?: readonly string[], text?: string, meta?: PressMeta): Promise<Suggestion> {
    return this.serial(sessionId, async () => {
      const { ctx, suggestion, kind } = await this.open(sessionId, suggestionId);
      const own = kind.refuse?.(suggestion, button, text, meta) ?? null;
      if (own !== null) throw new Refused(own);
      if (text !== undefined && !kind.refuse) throw new Refused('That suggestion takes no text.');
      const pressed = suggestion.buttons.find((b) => b.id === button) ?? (kind.acceptsButton?.(suggestion, button) ? { id: button, label: button } : undefined);
      if (!pressed) throw new Refused('That suggestion has no such button.');
      const group = choicesOfButton(suggestion.buttons, pressed);
      if (toggles && !group) throw new Refused('That button has nothing to tick.');
      if (toggles && !toggles.every((t) => group!.some((o) => o.id === t))) throw new Refused('That button has no such choice to tick.');
      // Its request was merged or closed since it was raised (and the withdrawal was missed, across a restart say): it goes, and nothing is done.
      const gone = this.deps.gone?.(suggestion) ?? null;
      if (gone !== null) return this.expire(suggestion, gone);
      if (picks && !suggestion.picks) throw new Refused('That suggestion has nothing to choose from.');
      if (picks && !suggestion.picks!.buttons.includes(button)) throw new Refused('That button does not take a choice.');
      // The x was pressed on it meanwhile (it does not wait in line): that answer stands.
      if (this.pressed.has(suggestion.id)) throw new Refused('That suggestion has already been answered.');
      return this.pressing(suggestion.id, () => this.pressAndShow(ctx, kind, suggestion, button, false, undefined, picks, toggles, text, meta));
    });
  }

  /**
   * A card Kestrel raises itself in `home`'s conversation about `about` (a Design part's result, shown on the top of its
   * tree: shared/request-cards.ts), where the caller already worked out the home by the one rule. The card shown, or
   * null when its kind did not show it (and why is logged). A refusal is thrown as it is. A draft callback
   * can read the conversation after earlier answers in the same session have settled. `shown` runs once the card is
   * shown, still in line: what it replaces is retired only then, so a card that could not be raised leaves the old one.
   */
  async raise(home: string, about: string, draft: Record<string, unknown> | (() => Promise<Record<string, unknown>>), shown?: (card: Suggestion) => Promise<void>): Promise<Suggestion | null> {
    return this.serial(home, async () => {
      const args = typeof draft === 'function' ? await draft() : draft;
      const kind = this.deps.registry.get(args.kind);
      if ('reason' in kind) throw new Refused(kind.reason);
      const ctx = await this.context(home, about);
      if (!ctx) throw new Refused('That session cannot take suggestions.');
      const payload = Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'kind'));
      const proposal = await kind.propose(ctx, payload);
      if (proposal.type === 'refuse') throw new Refused(proposal.reason);
      if (proposal.type === 'skip') {
        this.log(`a "${kind.kind}" card about session ${about} was not raised: ${proposal.text}`);
        return null;
      }
      const suggestion = await this.newSuggestion(home, ctx, kind, proposal.draft);
      this.host.show(home, suggestion);
      await shown?.(suggestion);
      return suggestion;
    });
  }

  /**
   * Like `raise`, for a card a workflow's step waits on (a ticket step: shared/workflow-steps.ts): the user's standing
   * answer is kept, so "Allow always" presses at once (`done`) and "Don't ask again" raises nothing (`skipped`, with
   * the kind's words); otherwise the card is shown (`card`). A refusal is thrown as it is.
   */
  async raiseForStep(home: string, about: string, args: Record<string, unknown>): Promise<{ card: Suggestion } | { done: Suggestion } | { skipped: string }> {
    return this.serial(home, async () => {
      const kind = this.deps.registry.get(args.kind);
      if ('reason' in kind) throw new Refused(kind.reason);
      const ctx = await this.context(home, about);
      if (!ctx) throw new Refused('That session cannot take suggestions.');
      const payload = Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'kind'));
      const proposal = await kind.propose(ctx, payload);
      if (proposal.type === 'refuse') throw new Refused(proposal.reason);
      if (proposal.type === 'skip') return { skipped: proposal.text };
      const suggestion = await this.newSuggestion(home, ctx, kind, proposal.draft);
      if (proposal.apply) return { done: await this.pressAndShow(ctx, kind, suggestion, proposal.apply, true) };
      this.host.show(home, suggestion);
      return { card: suggestion };
    });
  }

  /** The cards in a session's conversation (a stored session is loaded). Empty when it has none. */
  async cardsIn(sessionId: string): Promise<Suggestion[]> {
    return suggestionsIn((await this.host.messages(sessionId).catch(() => null)) ?? []);
  }

  /** Put a card back in its conversation as `next` (a design card paused or renewed in place). */
  replace(next: Suggestion): void {
    this.host.show(next.sessionId, next);
  }

  /**
   * The card's small x (Matt, 2026-11-28: "x should always work on any card"). On an open card it is the kind's
   * "not now"; on one already answered, withdrawn or with its work under way it does nothing and is not refused,
   * so the window just stops showing it. It does not wait behind a button pressed in the same session, and a kind
   * that cannot take its "not now" still has its card put away. What the card was about is never undone here.
   */
  async dismiss(sessionId: string, suggestionId: string): Promise<Suggestion> {
    const { ctx, suggestion } = await this.find(sessionId, suggestionId);
    if (suggestion.state !== 'open' || this.pressed.has(suggestion.id)) return suggestion;
    const kind = this.deps.registry.get(suggestion.kind);
    if ('reason' in kind) return this.putAway(suggestion, undefined);
    try {
      return await this.pressing(suggestion.id, () => this.pressAndShow(ctx, kind, suggestion, kind.dismiss, false, 'dismissed'));
    } catch (error) {
      this.log(`the x of a "${kind.kind}" suggestion in session ${sessionId} put it away without its "not now": ${message(error)}`);
      this.pressed.add(suggestion.id);
      return this.putAway(suggestion, kind.dismiss);
    }
  }

  /** Resolves when the work carried on after answers (`Pressed.after`) has ended. For tests. */
  async idle(): Promise<void> {
    while (this.working.size > 0) await Promise.all([...this.working]);
  }

  /** Undo on the line an answered suggestion left. */
  undo(sessionId: string, suggestionId: string): Promise<Suggestion> {
    return this.serial(sessionId, async () => {
      const { ctx, suggestion } = await this.find(sessionId, suggestionId);
      const kind = this.deps.registry.get(suggestion.kind);
      if ('reason' in kind || !kind.undo || !suggestion.undo) throw new Refused('There is nothing to undo there.');
      const line = await kind.undo(ctx, suggestion);
      const undone: Suggestion = { ...suggestion, line, undo: undefined };
      this.host.show(sessionId, undone);
      return undone;
    });
  }

  /**
   * Open cards of a kind that something else has since settled (Kestrel added the tag itself, say): each
   * leaves `line` instead of asking. `line` may be worked out per card from its payload. How many.
   */
  settle(sessionId: string, kind: string, settled: (payload: Record<string, unknown>) => boolean, line: string | ((payload: Record<string, unknown>) => string)): Promise<number> {
    return this.expireWhere(sessionId, isPlacedCard(kind), (s) => (s.kind === kind && settled(s.payload) ? (typeof line === 'string' ? line : line(s.payload)) : null));
  }

  /**
   * The open cards about this session's pull request whose request was merged or closed (`gone`): each is
   * withdrawn with a line saying so, wherever it is shown. Never an answer: nothing is pressed. How many.
   */
  withdrawGone(sessionId: string): Promise<number> {
    const gone = this.deps.gone;
    return gone ? this.expireWhere(sessionId, true, (s) => (isRequestCard(s.kind) ? gone(s) : null)) : Promise.resolve(0);
  }

  // ---- internals ---------------------------------------------------------------------------

  /** Where a card of this kind about `sessionId` is shown: a request card by the rule, any other in the session itself. */
  private async homeFor(kind: unknown, sessionId: string): Promise<string> {
    return typeof kind === 'string' && isPlacedCard(kind) && this.deps.homeOf ? this.deps.homeOf(sessionId) : sessionId;
  }

  /** A new open card in `home`'s conversation; one about another session names it first. */
  private async newSuggestion(home: string, ctx: KindContext, kind: SuggestionKind, draft: Draft): Promise<Suggestion> {
    const suggestion: Suggestion = { id: this.newId(), sessionId: home, kind: kind.kind, ...draft, dismiss: kind.dismiss, state: 'open', createdAt: this.now() };
    if (ctx.sessionId === home) return suggestion;
    const title = (await ctx.workspace.state()).sessions.find((s) => s.id === ctx.sessionId)?.title ?? 'another session';
    const about = aboutLine(title);
    return { ...suggestion, about: ctx.sessionId, reason: draft.reason ? `${about} ${draft.reason}` : about };
  }

  private async propose(home: string, sessionId: string, args: Record<string, unknown>, byAgent: boolean): Promise<ToolResult> {
    const kind = this.deps.registry.get(args.kind);
    if ('reason' in kind) return { isError: true, text: kind.reason };
    const ctx = await this.context(home, sessionId);
    if (!ctx) return { isError: true, text: 'This session cannot take suggestions.' };
    const payload = Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'kind'));
    const proposal = await kind.propose(ctx, payload);
    if (proposal.type === 'refuse') return { isError: true, text: proposal.reason };
    if (proposal.type === 'skip') return { text: proposal.text };
    // What the user's standing rule applies asks them nothing, so it still is.
    if (kind.optional && !proposal.apply && (await this.deps.inRun?.(sessionId))) return { text: NOT_SHOWN_IN_RUN };
    // Cancelled before, for the same thing, and the user has not written since: it stays cancelled (declined.ts).
    const declined = byAgent && !proposal.apply && !proposal.replace ? declinedBefore(ctx.messages, kind.kind, proposal.draft) : null;
    if (declined !== null) return { text: declined };
    if (proposal.replace) {
      const previous = ctx.messages.find((m) => m.suggestion?.id === proposal.replace)?.suggestion;
      if (!previous || previous.state !== 'open' || this.pressed.has(previous.id)) {
        return { isError: true, text: 'That ticket card was answered while it changed. Propose the remaining ticket again.' };
      }
      this.host.show(home, { ...previous, ...proposal.draft });
      return { text: SHOWN_TEXT };
    }
    const suggestion = await this.newSuggestion(home, ctx, kind, proposal.draft);
    if (!proposal.apply) {
      this.host.show(home, suggestion);
      return { text: SHOWN_TEXT };
    }
    const done = await this.pressAndShow(ctx, kind, suggestion, proposal.apply, true);
    return { text: `Done without asking, by the user's standing rule: ${done.line}. Carry on with the work.` };
  }

  private async pressAndShow(ctx: KindContext, kind: SuggestionKind, suggestion: Suggestion, button: string, auto: boolean, force?: 'dismissed', picks?: readonly string[], toggles?: readonly string[], text?: string, meta?: PressMeta): Promise<Suggestion> {
    let pressed: Pressed;
    try {
      pressed = await kind.press(ctx, suggestion, button, picks, toggles, text, meta);
    } catch (error) {
      if (error instanceof Refused) throw error;
      // The kind can no longer do it (the session was archived, say): the card goes, and its line says why, so the
      // reason is not lost when whoever pressed has stopped waiting (another computer's call times out).
      const reason = `That suggestion no longer applies: ${message(error)}`;
      this.log(`a "${kind.kind}" suggestion in session ${suggestion.sessionId} could not be answered: ${message(error)}`);
      this.host.show(suggestion.sessionId, { ...suggestion, state: 'expired', answeredAt: this.now(), line: reason });
      throw new Refused(reason);
    }
    // A card about another session links to it from its line, unless the kind named one of its own.
    const opens = pressed.opens ?? suggestion.about;
    if (pressed.keepOpen) {
      if (!pressed.payload) return { ...suggestion, ...(opens ? { opens } : {}) };
      // A decision kept on the open card (a design screen approved on its own): shown to everyone, the card still open.
      const kept: Suggestion = { ...suggestion, payload: { ...suggestion.payload, ...pressed.payload } };
      this.host.show(suggestion.sessionId, kept);
      return kept;
    }
    const settled: Suggestion = { ...suggestion, ...(pressed.payload ? { payload: { ...suggestion.payload, ...pressed.payload } } : {}), state: force ?? pressed.state, answer: button, answeredAt: this.now(), line: pressed.line, ...(pressed.undo && kind.undo ? { undo: pressed.undo } : {}), ...(opens ? { opens } : {}), ...(pressed.link ? { link: pressed.link } : {}), ...(auto ? { auto: true } : {}), ...(pressed.after ? { working: true as const } : {}) };
    this.host.show(suggestion.sessionId, settled);
    if (pressed.after) this.carryOn(kind, settled, pressed.after, suggestion);
    return settled;
  }

  /**
   * The part of a press that carries on after the answer, behind it: whatever happens, the card's in-progress line
   * becomes what was done or why not. Never thrown to anyone: the press has already answered.
   */
  private carryOn(kind: SuggestionKind, settled: Suggestion, after: PressedAfter, before: Suggestion): void {
    const work = (async () => {
      let line: string;
      let added: Record<string, unknown> | undefined;
      let done: AfterDone | undefined;
      try {
        const came = await after.run();
        done = typeof came === 'string' ? undefined : came;
        line = typeof came === 'string' ? came : came.line;
      } catch (error) {
        const reason = message(error);
        if (!(error instanceof Refused)) this.log(`the work of a "${kind.kind}" suggestion in session ${settled.sessionId} failed: ${reason}`);
        // In the conversation's one line with raising and answering, so what the failure decides (a design card open
        // again, or not because a newer pass replaced it meanwhile) cannot cross a card being raised there.
        const reopened = await this.serial(settled.sessionId, async () => {
          const said = await Promise.resolve(after.failed(reason)).catch((again: unknown) => {
            this.log(`a "${kind.kind}" suggestion in session ${settled.sessionId} could not say why its work failed: ${message(again)}`);
            return reason;
          });
          if (typeof said === 'string') return { line: said };
          if ('line' in said) return said;
          // The answer did nothing: the card is open again as it was, saying why, to be answered again.
          this.pressed.delete(settled.id);
          // A card that opens again as something else replaces its payload, text and answers whole: nothing it no longer
          // holds is merged back from before.
          const reopened = said.card ? { ...before, ...said.card } : { ...before, ...(said.payload ? { payload: { ...before.payload, ...said.payload } } : {}) };
          this.host.show(settled.sessionId, { ...reopened, state: 'open', line: said.reopen, reopened: this.now() });
          return null;
        });
        if (reopened === null) return;
        line = reopened.line;
        added = 'payload' in reopened ? reopened.payload : undefined;
      }
      // As the card is now (a later step may have changed it), without its in-progress mark.
      const now = suggestionsIn((await this.host.messages(settled.sessionId).catch(() => null)) ?? []).find((s) => s.id === settled.id) ?? settled;
      const { working: _working, ...rest } = now;
      const next: Suggestion = { ...rest, ...(added ? { payload: { ...rest.payload, ...added } } : {}), ...(done?.state ? { state: done.state } : {}), ...(done?.link ? { link: done.link } : {}), ...(done?.after ? { working: true as const } : {}), line, answeredAt: this.now() };
      this.host.show(settled.sessionId, next);
      if (done?.after) this.carryOn(kind, next, done.after, before);
    })().catch((error: unknown) => this.log(`a "${kind.kind}" suggestion in session ${settled.sessionId} could not be settled: ${message(error)}`));
    this.working.add(work);
    this.carrying.set(settled.id, work);
    const over = () => {
      this.working.delete(work);
      // Its next step, when it had one, is under way already and keeps the card.
      if (this.carrying.get(settled.id) === work) this.carrying.delete(settled.id);
    };
    void work.finally(over);
  }

  /**
   * A stored conversation was loaded (the session predates this server run): a card still marked as working has
   * nothing working on it any more, since that work ended with the process that carried it. Each is settled, with
   * what its kind says became of it, so no card is left saying "Moving…" for good.
   */
  interrupted(session: InterruptedSession, messages: readonly ChatMessage[]): void {
    for (const s of suggestionsIn(messages)) {
      if (!s.working || this.carrying.has(s.id)) continue;
      const kind = this.deps.registry.get(s.kind);
      const line = ('reason' in kind ? undefined : kind.interrupted?.(s, session)) ?? INTERRUPTED_LINE;
      if (typeof line !== 'string') {
        // Open as it was before the answer, which is to be given again.
        const { working: _w, answer: _a, answeredAt: _at, auto: _auto, undo: _undo, opens: _opens, ...asked } = s;
        this.host.show(s.sessionId, { ...asked, state: 'open', line: line.reopen, reopened: this.now() });
        continue;
      }
      const { working: _working, ...done } = s;
      this.host.show(s.sessionId, { ...done, line, answeredAt: this.now() });
    }
  }

  /** A press on this card, marked so the x and a button never both press: the mark goes again when the press is refused. */
  private async pressing(id: string, press: () => Promise<Suggestion>): Promise<Suggestion> {
    this.pressed.add(id);
    try {
      const done = await press();
      // Answered nothing (`Pressed.keepOpen`): it may be pressed again.
      if (done.state === 'open') this.pressed.delete(id);
      return done;
    } catch (error) {
      if (error instanceof Refused) this.pressed.delete(id);
      throw error;
    }
  }

  /** The x on a card whose kind could not take it: the card is put away, with no line. */
  private putAway(suggestion: Suggestion, button: string | undefined): Suggestion {
    const away: Suggestion = { ...suggestion, state: 'dismissed', answeredAt: this.now(), ...(button ? { answer: button } : {}) };
    this.host.show(suggestion.sessionId, away);
    return away;
  }

  /** A card withdrawn: it leaves `line`, with a link to the session it was about when that is another. */
  private expire(suggestion: Suggestion, line: string): Suggestion {
    const expired: Suggestion = { ...suggestion, state: 'expired', answeredAt: this.now(), line, ...(suggestion.about ? { opens: suggestion.about } : {}) };
    this.host.show(suggestion.sessionId, expired);
    return expired;
  }

  /** Withdraw the open cards about `sessionId` that `why` gives a line for, in its own conversation and, for request cards, where they are shown. */
  private async expireWhere(sessionId: string, placed: boolean, why: (s: Suggestion) => string | null): Promise<number> {
    const home = placed && this.deps.homeOf ? await this.deps.homeOf(sessionId) : sessionId;
    let count = 0;
    for (const where of new Set([sessionId, home])) {
      count += await this.serial(where, async () => {
        const messages = await this.host.messages(where);
        let n = 0;
        for (const s of openSuggestions(messages ?? [])) {
          const line = cardSession(s) === sessionId ? why(s) : null;
          if (line === null) continue;
          this.expire(s, line);
          n++;
        }
        return n;
      });
    }
    return count;
  }

  private async open(sessionId: string, suggestionId: string) {
    const found = await this.find(sessionId, suggestionId);
    if (found.suggestion.state !== 'open') throw new Refused(found.suggestion.state === 'expired' && found.suggestion.line?.startsWith(RENEWED_LINE) ? RENEWED_REFUSAL : 'That suggestion has already been answered.');
    const kind = this.deps.registry.get(found.suggestion.kind);
    if ('reason' in kind) throw new Refused(kind.reason);
    return { ...found, kind };
  }

  private async find(sessionId: string, suggestionId: string): Promise<{ ctx: KindContext; suggestion: Suggestion }> {
    const messages = await this.host.messages(sessionId);
    const suggestion = messages && suggestionsIn(messages).find((s) => s.id === suggestionId);
    if (!messages || !suggestion) throw new Refused('No such suggestion in this session.');
    return { ctx: this.contextOf(messages, cardSession(suggestion)), suggestion };
  }

  /** What a kind sees: the conversation the card is in (`home`), and the session it is about (`about`), which it acts on. */
  private async context(home: string, about = home): Promise<KindContext | null> {
    const messages = await this.host.messages(home);
    return messages ? this.contextOf(messages, about) : null;
  }

  /**
   * The conversation as a kind reads it for one session: the cards about other sessions shown there (a
   * child's, on its root) are left out, so "already offered" and "one open at a time" count per session.
   */
  private contextOf(messages: readonly ChatMessage[], about: string): KindContext {
    const own = messages.some((m) => m.suggestion?.about !== undefined) ? messages.filter((m) => !m.suggestion || cardSession(m.suggestion) === about) : messages;
    return { sessionId: about, messages: own, workspace: this.deps.workspace, prefs: this.deps.prefs };
  }

  /** One step at a time per session, so two suggestions never both pass "one open at a time". */
  private serial<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    const next = (this.chains.get(sessionId) ?? Promise.resolve()).then(work);
    const tail = next.catch(() => undefined);
    this.chains.set(sessionId, tail);
    void tail.then(() => {
      if (this.chains.get(sessionId) === tail) this.chains.delete(sessionId);
    });
    return next;
  }
}
