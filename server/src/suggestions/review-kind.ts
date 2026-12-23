// The review offer as an optional action (shared/worktree-guests.ts): raised by Kestrel when a session's agent opened a
// pull request itself, where the Create pull request form's question was never asked. Start review (with Always start
// reviews in the menu under its caret), Not now, or Don't ask again. An agent may also suggest it; what the buttons do
// is Kestrel's. About a session's open request, Start review also carries the Autopilot choice
// (docs/designs/pr-autopilot.md, "Autopilot and a review of the session's own work"; Matt, 2026-11-29): Then hand it
// to Autopilot, with Merge it when it is green and Watch the target branch's pipeline after merging under it. Ticked,
// Autopilot is turned on at once and holds until the review is over; answered any other way, Autopilot is offered on
// its own card as before. The ticks begin as they were last answered on this card (Matt, 2026-11-30).
import { offersReview, startsReviewAlone, type ModelPreset, type WhoDoesWhat } from '@kestrel/agent-contract';
import { REVIEW_CARD, REVIEW_OFFER_KIND } from '@kestrel/factories';
import { isHostKind } from '@kestrel/agent-contract/core';
import { watchLabel, type AutopilotChoice, type AutopilotPrefs } from '@kestrel/agent-contract/reviews';
import type { Pressed, Proposal, SuggestionKind } from './registry.ts';
import type { ChatMessage } from '@kestrel/agent-contract/core';

export interface ReviewKindDeps {
  who(): Promise<WhoDoesWhat>;
  /** Who would review this session's work; null when every reviewer wrote some of it or none can run. */
  reviewerFor(sessionId: string): Promise<ModelPreset | null>;
  /** A preset in words, its model by name (`SessionRuntime.presetWords`). */
  presetWords(preset: ModelPreset): string;
  /**
   * Whether the question is settled for this session: `ever`, a review of it has been started at
   * some time (a request seen again is not offered twice); otherwise only one under way or waiting
   * to start (an agent may ask for another once the last has ended).
   */
  reviewed(sessionId: string, ever: boolean): boolean;
  /**
   * Starts the review, to be posted to the pull request when it ends; while the session is still on
   * a turn, it starts when that turn ends (`waiting`). Throws a reason when it cannot.
   */
  lastAskBeforeFixing?(): Promise<boolean>;
  start(sessionId: string, mergeAfterReview?: boolean, askBeforeFixing?: boolean): Promise<{ reviewer: string; waiting: boolean }>;
  /** "Don't ask again": the offer is switched off, for the form and the card alike. */
  stopOffering(): Promise<void>;
  /** "Always start reviews": from now on a review starts without the question. */
  startAlone(): Promise<void>;
  /**
   * Autopilot's settings when this card should ask about Autopilot too (the session's own request, Autopilot
   * offered and not on Always, not already on for it); null when it should not.
   */
  autopilotOnCard?(sessionId: string): Promise<AutopilotPrefs | null>;
  /** The request's target branch, when known: the watch's choice names it. */
  requestBase?(sessionId: string, number: number): Promise<string | undefined>;
  /** Turn Autopilot on for the session's request with the card's ticks: it holds while the review goes on. */
  turnOnAutopilot?(sessionId: string, choice: AutopilotChoice, number: number): Promise<unknown>;
  /**
   * The ticks the card was answered with, so the next card begins with them: whether Then hand it to Autopilot was
   * ticked, and, only when it was, Merge and Watch (`AutopilotPrefs.afterReview`, `merge`, `watch`).
   */
  rememberTicks?(ticks: { afterReview: boolean } & Partial<AutopilotChoice>): Promise<unknown>;
  /**
   * The card asked about Autopilot and was answered without a choice about it (declined, or from a client that
   * draws no ticks): Autopilot is offered on its own card, as when there is no review. Never awaited by a press.
   */
  offerAutopilot?(sessionId: string, number: number): void;
}

/** The ids of Start review's Autopilot choices. */
export const REVIEW_AUTOPILOT = { on: 'autopilot', merge: 'merge', watch: 'watch' } as const;
export const REVIEW_AUTOPILOT_LABEL = 'Then hand it to Autopilot';

/** What the ticks chose about Autopilot: null when Then hand it to Autopilot is not ticked. */
function autopilotChoiceOf(toggles: readonly string[]): AutopilotChoice | null {
  if (!toggles.includes(REVIEW_AUTOPILOT.on)) return null;
  return { merge: toggles.includes(REVIEW_AUTOPILOT.merge), watch: toggles.includes(REVIEW_AUTOPILOT.watch) };
}

/** What Autopilot will do besides its rounds, as a line's tail: ", and merges it when it is green and watches the main pipeline after merging". */
function doesToo(choice: AutopilotChoice, base: string | undefined): string {
  const parts = [choice.merge ? 'merges it when it is green' : '', choice.watch ? `watches ${base ? `the ${base}` : 'the target branch’s'} pipeline after merging` : ''].filter(Boolean);
  return parts.length ? `, and ${parts.join(' and ')}` : '';
}

export const REVIEW_KIND = REVIEW_OFFER_KIND;

/**
 * Why a review offer is not raised again after the user cancelled one (Cancel review, its × or Not now; design/card-cancel/,
 * 2026-12-18: a cancelled card must not come back for the same work): never again for the same pull request, and, for
 * work with no request (an agent asking), not until the user has written in the session since. Null when it may be.
 */
export function declinedOffer(messages: readonly Pick<ChatMessage, 'author' | 'suggestion'>[], request: { host: string; number: number } | null): string | null {
  const at = messages.findLastIndex((m) => m.suggestion?.kind === REVIEW_KIND && m.suggestion.state === 'dismissed');
  if (at < 0) return null;
  const was = messages[at]!.suggestion!.payload;
  if (request) {
    return was.number === request.number && was.host === request.host
      ? 'The user cancelled the review of this pull request. Do not offer it again; carry on.'
      : null;
  }
  return messages.slice(at + 1).some((m) => m.author === 'you') ? null : 'The user cancelled the last review offer and has not asked for one since. Do not offer it again unless they ask; carry on.';
}
const WHERE = 'Settings → Models & roles → Who does what';

export function reviewKind(deps: ReviewKindDeps): SuggestionKind {
  const started = async (sessionId: string, mergeAfterReview = false, askBeforeFixing?: boolean): Promise<string> => {
    const review = await deps.start(sessionId, mergeAfterReview, askBeforeFixing);
    return review.waiting ? `Review by ${review.reviewer} starts when this turn ends` : `Review started: ${review.reviewer}`;
  };
  return {
    kind: REVIEW_KIND,
    dismiss: 'skip',
    /**
     * `asked`: the session's agent asked for the review (its `delegate` with the Review role), so one that has
     * ended does not stand in the way. `host` and `number`: the session's open request, when it has one.
     */
    async propose(ctx, payload): Promise<Proposal> {
      const who = await deps.who();
      const alone = startsReviewAlone(who);
      if (!alone && !offersReview(who)) return { type: 'skip', text: 'The user has not asked to be offered reviews. Carry on.' };
      const preset = await deps.reviewerFor(ctx.sessionId);
      if (!preset) return { type: 'skip', text: 'Nobody the user set to review can review this work. Carry on.' };
      if (deps.reviewed(ctx.sessionId, payload.asked !== true)) return { type: 'skip', text: 'This work has already been reviewed, or is being reviewed. Carry on.' };
      if (ctx.messages.some((m) => m.suggestion?.kind === REVIEW_KIND && m.suggestion.state === 'open')) return { type: 'skip', text: 'The user has already been asked about a review. Carry on.' };
      const request = typeof payload.number === 'number' && isHostKind(payload.host) ? { host: payload.host, number: payload.number } : null;
      const declined = declinedOffer(ctx.messages, request);
      if (declined) return { type: 'skip', text: declined };
      const reviewer = `${preset.name} (${deps.presetWords(preset)})`;
      // Asked here, Autopilot is one decision with the review; nothing is asked when the review starts by itself.
      const autopilot = request && !alone ? await deps.autopilotOnCard?.(ctx.sessionId) : null;
      const base = autopilot && request ? await deps.requestBase?.(ctx.sessionId, request.number) : undefined;
      return {
        type: 'show',
        draft: {
          title: `Have ${reviewer} review this ${payload.asked === true ? 'work' : 'pull request'}?`,
          reason: `It reads the work in this worktree without changing it, the session answers its findings, and the result is posted to the pull request. ${autopilot ? 'With automatic merging on, you decide what to do with any findings. The reviewer checks requested fixes before the merge.' : 'You decide what to do with any remaining findings.'}`,
          // The request it is about, where there is one: the card goes once that is merged or closed (shared/request-cards.ts).
          payload: { reviewer, ...(request ?? {}), ...(autopilot ? { autopilot: true } : {}), ...(base ? { base: base.slice(0, 200) } : {}) },
          buttons: [
            {
              id: 'start',
              label: REVIEW_CARD.start,
              primary: true,
              toggles: [
                { id: 'ask-before-fixing', label: 'Ask me before fixing findings', checked: await deps.lastAskBeforeFixing?.() ?? false },
                ...(autopilot ? [
                      { id: REVIEW_AUTOPILOT.on, label: REVIEW_AUTOPILOT_LABEL, checked: autopilot.afterReview },
                      { id: REVIEW_AUTOPILOT.merge, label: 'Merge it when it is green', checked: autopilot.merge, under: REVIEW_AUTOPILOT.on },
                      { id: REVIEW_AUTOPILOT.watch, label: watchLabel(base), checked: autopilot.watch, under: REVIEW_AUTOPILOT.on },
                ] : []),
              ],
            },
            // In Start review's menu, answering with its ticks; a client that draws no menu shows it as a button.
            { id: 'always', label: REVIEW_CARD.always, menuOf: 'start', choicesOf: 'start' },
            { id: 'skip', label: REVIEW_CARD.skip },
            { id: 'never', label: REVIEW_CARD.never },
          ],
        },
        // The user's standing "start reviews on their own": nothing is asked.
        ...(alone ? { apply: 'start' } : {}),
      };
    },
    async press(ctx, suggestion, button, _picks, toggles): Promise<Pressed> {
      // The card asked about Autopilot: answered without a choice about it, Autopilot is offered on its own card.
      const number = suggestion.payload.autopilot === true && typeof suggestion.payload.number === 'number' ? suggestion.payload.number : null;
      const base = typeof suggestion.payload.base === 'string' ? suggestion.payload.base : undefined;
      const offerLater = () => {
        if (number !== null) deps.offerAutopilot?.(ctx.sessionId, number);
      };
      /** Start review with the ticks sent: Autopilot turned on as ticked, held through the review, and the ticks kept for the next card. */
      const startWith = async (): Promise<string> => {
        const choice = toggles && number !== null ? autopilotChoiceOf(toggles) : null;
        const offered = suggestion.buttons.some(b => b.toggles?.some(t => t.id === 'ask-before-fixing'));
        const ask = offered && toggles ? toggles.includes('ask-before-fixing') : undefined;
        const line = await started(ctx.sessionId, choice?.merge, ask);
        if (number === null) return line;
        if (!toggles) {
          offerLater();
          return line;
        }
        // The next card begins as this one was answered; Merge and Watch only when they were part of the answer. Never in the way of the review.
        await deps.rememberTicks?.(choice ? { afterReview: true, ...choice } : { afterReview: false }).catch((error: unknown) => console.error('[kestrel] could not keep the review card’s choices', error));
        if (!choice || !deps.turnOnAutopilot) return line;
        // The review has started whatever becomes of Autopilot: a refusal is said on the line, not thrown.
        const failed = await deps.turnOnAutopilot(ctx.sessionId, choice, number).then(
          () => null,
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        );
        if (failed !== null) return `${line}. Autopilot was not turned on: ${failed}`;
        return `${line}. Autopilot takes over when it is done${doesToo(choice, base)}`;
      };
      if (button === 'start') return { state: 'answered', line: await startWith() };
      if (button === 'always') {
        // Started first, exactly as Start review: a review that cannot start leaves the setting as it was.
        const line = await startWith();
        await deps.startAlone();
        return { state: 'answered', line: `${line}. Reviews now start on their own; change that in ${WHERE}.` };
      }
      if (button === 'never') {
        await deps.stopOffering();
        offerLater();
        return { state: 'answered', line: `Reviews will not be offered again. Turn the offer back on in ${WHERE}.` };
      }
      if (button === 'skip') {
        offerLater();
        return { state: 'dismissed', line: 'Review skipped' };
      }
      throw new Error(`A review offer has no button "${button}".`);
    },
  };
}
