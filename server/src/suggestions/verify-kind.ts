// The card a verify part's report is looked at on (Factories, design section 5; shared/verify-report.ts): raised by
// Kestrel only, on the top of the part's tree, about the verifier's session. Open QA session (which opens it and answers
// nothing), Accept (as is, while anything failed or was not tried) when there is something to show, and Send failure
// to builder while a claim failed and rounds are left; the red × declines. What each answer does is the verify reports'
// (verify-reports.ts): this kind only checks and words it. A phone answers it through `suggestion.answer`, as every card.
import { latestRound, sanitizeVerifyReport, verifyAnswerRefusal, verifyButtons, verifyReason, verifyTitle, VERIFY_ANSWER, VERIFY_KIND } from '@kestrel/agent-contract/shared/verify-report';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import type { Pressed, Proposal, SuggestionKind } from './registry.ts';

export interface VerifyKindDeps {
  /** The user answered: Kestrel does what it means. Resolves with the card's line; throws `Refused` with the reason. */
  answered(card: Suggestion, answer: 'accept' | 'send' | 'decline'): Promise<string>;
}

export function verifyKind(deps: VerifyKindDeps): SuggestionKind {
  return {
    kind: VERIFY_KIND,
    dismiss: VERIFY_ANSWER.decline,
    kestrelOnly: true,
    async propose(_ctx, payload): Promise<Proposal> {
      const report = sanitizeVerifyReport(payload);
      const round = report ? latestRound(report) : null;
      if (!report || !round) return { type: 'refuse', reason: 'A verify card names its verifier, the work it checked and a round of claims.' };
      return { type: 'show', draft: { title: verifyTitle(round), reason: verifyReason(report), payload: { ...report }, buttons: verifyButtons(round, report.limit) } };
    },
    refuse(card, button) {
      return verifyAnswerRefusal(card, button);
    },
    async press(_ctx, card, button): Promise<Pressed> {
      if (button === VERIFY_ANSWER.open) return { state: 'answered', line: '', keepOpen: true, opens: card.payload.verifierId as string };
      if (button === VERIFY_ANSWER.accept) return { state: 'answered', line: await deps.answered(card, 'accept') };
      if (button === VERIFY_ANSWER.send) return { state: 'answered', line: await deps.answered(card, 'send') };
      if (button === VERIFY_ANSWER.decline) return { state: 'dismissed', line: await deps.answered(card, 'decline') };
      throw new Error(`A verify card has no answer "${button}".`);
    },
  };
}
