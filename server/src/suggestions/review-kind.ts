// The review offer as an optional action (shared/worktree-guests.ts): raised by Kestrel when a
// session's agent opened a pull request itself, where the Create pull request form's question was
// never asked. Start review, Not now, or Don't ask again. An agent may also suggest it; what the
// buttons do is Kestrel's. About a session's open request, Start review also carries the Autopilot choice
// (docs/designs/pr-autopilot.md, "Autopilot and a review of the session's own work"; Matt, 2026-11-29): Then
// hand it to Autopilot, with Merge it when it is green under it. Ticked, Autopilot is turned on at once and
// holds until the review is over; answered any other way, Autopilot is offered on its own card as before.
import { offersReview, presetSummary, startsReviewAlone, type ModelPreset, type WhoDoesWhat } from '../shared/who-does-what.ts';
import { REVIEW_CARD } from '../shared/worktree-guests.ts';
import { isHostKind } from '../shared/host-terms.ts';
import type { AutopilotPrefs } from '../shared/autopilot.ts';
import type { Pressed, Proposal, SuggestionKind } from './registry.ts';

export interface ReviewKindDeps {
  who(): Promise<WhoDoesWhat>;
  /** Who would review this session's work; null when every reviewer wrote some of it or none can run. */
  reviewerFor(sessionId: string): Promise<ModelPreset | null>;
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
  start(sessionId: string): Promise<{ reviewer: string; waiting: boolean }>;
  /** "Don't ask again": the offer is switched off, for the form and the card alike. */
  stopOffering(): Promise<void>;
  /** "Always start reviews": from now on a review starts without the question. */
  startAlone(): Promise<void>;
  /**
   * Autopilot's settings when this card should ask about Autopilot too (the session's own request, Autopilot
   * offered and not on Always, not already on for it); null when it should not.
   */
  autopilotOnCard?(sessionId: string): Promise<AutopilotPrefs | null>;
  /** Turn Autopilot on for the session's request, the watch as Settings says: it holds while the review goes on. */
  turnOnAutopilot?(sessionId: string, merge: boolean, number: number): Promise<unknown>;
  /**
   * The card asked about Autopilot and was answered without a choice about it (declined, or from a client that
   * draws no ticks): Autopilot is offered on its own card, as when there is no review. Never awaited by a press.
   */
  offerAutopilot?(sessionId: string, number: number): void;
}

/** The ids of Start review's Autopilot choices. */
export const REVIEW_AUTOPILOT = { on: 'autopilot', merge: 'merge' } as const;
export const REVIEW_AUTOPILOT_LABEL = 'Then hand it to Autopilot';

export const REVIEW_KIND = 'review';
const WHERE = 'Settings → Models & roles → Who does what';

export function reviewKind(deps: ReviewKindDeps): SuggestionKind {
  const started = async (sessionId: string): Promise<string> => {
    const review = await deps.start(sessionId);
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
      const reviewer = `${preset.name} (${presetSummary(preset)})`;
      const request = typeof payload.number === 'number' && isHostKind(payload.host) ? { host: payload.host, number: payload.number } : null;
      // Asked here, Autopilot is one decision with the review; nothing is asked when the review starts by itself.
      const autopilot = request && !alone ? await deps.autopilotOnCard?.(ctx.sessionId) : null;
      return {
        type: 'show',
        draft: {
          title: `Have ${reviewer} review this ${payload.asked === true ? 'work' : 'pull request'}?`,
          reason: `It reads the work in this worktree without changing it, the session answers its findings, and the result is posted to the pull request. Findings warn; they never block.${autopilot ? ' Autopilot, if ticked, takes over once the review is done.' : ''}`,
          // The request it is about, where there is one: the card goes once that is merged or closed (shared/request-cards.ts).
          payload: { reviewer, ...(request ?? {}), ...(autopilot ? { autopilot: true } : {}) },
          buttons: [
            {
              id: 'start',
              label: REVIEW_CARD.start,
              primary: true,
              ...(autopilot
                ? {
                    toggles: [
                      { id: REVIEW_AUTOPILOT.on, label: REVIEW_AUTOPILOT_LABEL, checked: false },
                      { id: REVIEW_AUTOPILOT.merge, label: 'Merge it when it is green', checked: autopilot.merge, under: REVIEW_AUTOPILOT.on },
                    ],
                  }
                : {}),
            },
            { id: 'always', label: REVIEW_CARD.always },
            { id: 'skip', label: REVIEW_CARD.skip },
            { id: 'never', label: REVIEW_CARD.never },
          ],
        },
        // The user's standing "Always start reviews": nothing is asked.
        ...(alone ? { apply: 'start' } : {}),
      };
    },
    async press(ctx, suggestion, button, _picks, toggles): Promise<Pressed> {
      // The card asked about Autopilot: answered without a choice about it, Autopilot is offered on its own card.
      const number = suggestion.payload.autopilot === true && typeof suggestion.payload.number === 'number' ? suggestion.payload.number : null;
      const offerLater = () => {
        if (number !== null) deps.offerAutopilot?.(ctx.sessionId, number);
      };
      if (button === 'start') {
        const line = await started(ctx.sessionId);
        if (number === null) return { state: 'answered', line };
        if (!toggles) {
          offerLater();
          return { state: 'answered', line };
        }
        if (!toggles.includes(REVIEW_AUTOPILOT.on) || !deps.turnOnAutopilot) return { state: 'answered', line };
        const merge = toggles.includes(REVIEW_AUTOPILOT.merge);
        // The review has started whatever becomes of Autopilot: a refusal is said on the line, not thrown.
        const failed = await deps.turnOnAutopilot(ctx.sessionId, merge, number).then(
          () => null,
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        );
        if (failed !== null) return { state: 'answered', line: `${line}. Autopilot was not turned on: ${failed}` };
        return { state: 'answered', line: `${line}. Autopilot takes over when it is done${merge ? ', and merges it when it is green' : ''}` };
      }
      if (button === 'always') {
        // Started first: a review that cannot start leaves the setting as it was.
        const line = await started(ctx.sessionId);
        await deps.startAlone();
        offerLater();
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
