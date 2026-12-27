// A design card in the conversation it was raised in (issue 145): the designer's card (DesignReviewCard.tsx) given what
// the suggestion says (designCard.ts), its screenshots fetched by reference, its answers sent as a suggestion's are. It
// stays where it is once answered, as the record; put away, cancelled or withdrawn, it is the quiet line any card leaves.
// Talk to the designer opens the designer's session, with the cursor in its message box, and answers nothing.
//
// A send-back whose comments are each about one screen goes as a decision per drawing (design-review.ts, `readDecisions`):
// the screens commented on are to revise, each with its comments, and the rest are approved and must not change. With a
// comment on the whole design, or on a card from before drawings were items, it goes as the one note.
import { memo, useLayoutEffect, useMemo } from 'react';
import { readCardSetting, saveCardSetting } from '../cardMinimized.ts';
import { cardKey, DRAFT_PARTS, draftToKeys, reviewIdOf, draftAction, hasOwnDraft, openDesignKey, type DraftCard, type DraftPart } from '../designDraft.ts';
import { DESIGN_KIND, designDraftId, draftDesignerOf } from '@kestrel/agent-contract/reviews';
import { suggestionMark, type Suggestion } from '@kestrel/agent-contract/core';
import { DESIGN_ANSWER, screenDecisionText } from '@kestrel/agent-contract/reviews';
import { decisionsText, designCardView, PICTURE_GONE, type DesignCardView } from '../designCard.ts';
import { stampKept } from '../designRounds.ts';
import { excerpt } from '../waitingAsk.ts';
import { openSession } from '../route.ts';
import { focusSessionComposer } from '../focusSessionComposer.ts';
import { useApp, useCardSubmission } from '../store.ts';
import { DialogRefusal } from './DialogRefusal.tsx';
import { suggestionActions } from '../suggestionsApi.ts';
import { DesignReviewCard, type CardDrawing, type DesignAnswer } from './DesignReviewCard.tsx';
import { SuggestionLine } from './SuggestionCard.tsx';
import { useBlobUrls, type PictureRef } from './useBlobUrl.ts';
import { useCompletionPrefs } from '../completionPrefs.ts';

const NO_PICTURES: PictureRef[] = [];
const NO_SCREENS: readonly { key: string; id: string; name: string; owner: string }[] = [];

/** A screen approved or reopened, by the drawing key the card view gives, with the comments it keeps when they change. */
export function screenDecision(key: string, decision: 'approve' | 'reopen', comments?: readonly string[]): string {
  const kept = comments ? { comments: [...comments] } : {};
  return screenDecisionText(decision === 'approve' ? { approve: key, ...kept } : { reopen: key, ...kept });
}

/** What a cancelled review came to, and its one cancel: the card's own, and the menu's of a post about it. */
export const DESIGN_CANCELLED = 'Design review cancelled';
export const cancelDesign = (sessionId: string, id: string) => suggestionActions.answer(sessionId, id, DESIGN_ANSWER.cancel);

/** The review drawn alone, full screen over a page that is not the conversation (feed/PostReview.tsx). */
export interface DesignOverlay {
  close: () => void;
  /** An answer that ends the review, or its cancel: what it was, in words, and the work, which gives nothing back when refused. */
  settle: (text: string, work: () => Promise<unknown>, cancelled?: boolean) => void;
  /** The designer's session is about to open in place of the page. */
  leave: () => void;
  refusal?: string | null;
}

/** A screen's identity in the window: a card from before drawings were items goes by name. */
const screenName = (view: DesignCardView, screen: DesignCardView['screens'][number]): string => (view.legacy ? screen.name : screen.id);

/** Shows this screen, in this appearance, wherever the open card is drawn next. */
export function pickDesignScreen(suggestion: Suggestion, view: DesignCardView, screen: DesignCardView['screens'][number], appearance: string): void {
  const key = openDesignKey(designDraftId(suggestion));
  saveCardSetting(`${key}.screen`, stampKept(reviewIdOf(suggestion), screenName(view, screen)));
  saveCardSetting(`${key}.appearance`, appearance);
  saveCardSetting(`${key}.version`, '');
}

/** What a send-back came to, for the post it was answered from: the screens, else the note. */
const returnedText = (a: Extract<DesignAnswer, { kind: 'returned' }>): string => {
  const names = [...new Set((a.comments ?? []).flatMap((c) => (c.screen === null ? [] : [c.label ?? c.screen])))];
  return `Sent back for revision · ${names.length > 0 && names.length < 4 ? names.join(', ') : names.length > 0 ? `${names.length} screens` : excerpt(a.note, 120)}`;
};

export const DesignReview = memo(function DesignReview({ sessionId, suggestion, overlay }: { sessionId: string; suggestion: Suggestion; docked?: boolean; overlay?: DesignOverlay }) {
  const submission = useCardSubmission(sessionId, 'suggestion', suggestion.id);
  const view = useMemo(() => designCardView(suggestion), [suggestion]);
  const urls = useBlobUrls(view?.pictures ?? NO_PICTURES, suggestion.id);
  // The x puts it away at once, before the server answers (the store's `putAway`).
  const prefs = useCompletionPrefs();
  const closed = useApp((s) => s.putAway.has(suggestionMark(suggestion)));
  useDesignDraft(sessionId, suggestion, view?.designerId ?? null, view && !view.legacy ? view.screens : NO_SCREENS);
  if (!view || (closed && suggestion.state === 'open')) return overlay ? null : <SuggestionLine sessionId={sessionId} suggestion={suggestion} />;
  // A screen's identity on the card is its drawing's key (two designs may share a name); its name is only shown
  // (`label`). A card from before drawings were items has no keys and goes by name.
  // Its identity is `id` (its own key and designer, whatever the card's order); the card's key is only for answers.
  const screens = view.screens.map((s) => ({ name: screenName(view, s), label: s.name, variants: s.variants.map((v) => ({ label: v.label, url: urls[v.picture] ?? '' })) }));
  // Each drawing's history, its older pictures fetched with the rest; one that could not be had ('') says so and stays readable.
  const drawings: CardDrawing[] = view.legacy ? [] : view.drawings.map((d) => ({
    key: d.id, name: d.id, label: d.name, state: d.state, ...(d.approved ? { approved: d.approved } : {}), ...(d.comments ? { comments: d.comments } : {}), ...(d.design ? { design: d.design } : {}),
    ...(view.answer?.kind === 'returned' && d.decision && d.decision !== 'approved' ? { sentBack: true } : {}),
    versions: d.versions.map((v) => {
      const gone = !v.unavailable && v.variants.length > 0 && v.variants.every((x) => urls[x.picture] === '');
      return { ...v, variants: gone ? [] : v.variants.map((x) => ({ label: x.label, url: urls[x.picture] ?? '' })), ...(gone ? { unavailable: PICTURE_GONE } : {}) };
    }),
  }));
  // While open, what the person is doing on the card (the screen, full screen, the comments and the one being written)
  // belongs to the design, not to this pass's card: a newer pass renews the card while they work and carries every
  // drawing over (server design-reviews.ts), and the work goes on on it. Answered, the card is the record of its own pass.
  // Cleared when the card that owns the draft is answered, wherever it was answered (designDraft.ts).
  const stateKey = suggestion.state === 'open' ? openDesignKey(designDraftId(suggestion)) : cardKey(suggestion.id);
  const settle = overlay?.settle ?? ((_text: string, work: () => Promise<unknown>) => void work());
  const answer = (a: DesignAnswer) => {
    if (a.kind === 'approved') settle(view.finalPass ? 'Looks good' : 'Looks right', () => suggestionActions.answer(sessionId, suggestion.id, DESIGN_ANSWER.approve));
    else if (a.kind === 'returned') settle(returnedText(a), () => suggestionActions.answer(sessionId, suggestion.id, DESIGN_ANSWER.sendBack, undefined, undefined, decisionsText(view, a.comments) ?? a.note));
  };
  return (
    <DesignReviewCard
      title={view.title}
      stateKey={stateKey}
      {...(overlay ? { overlay: { close: overlay.close } } : {})}
      refusal={<DialogRefusal {...(overlay?.refusal ? { given: overlay.refusal } : {})} />}
      // The screen and version on show are the person's place in this review: kept across renewals, new after an answer.
      reviewId={reviewIdOf(suggestion)}
      first={prefs.state === 'ready' ? prefs.value.designFirst : 'light'}
      designer={view.designer}
      model={view.model}
      tokens={view.tokens}
      spend={view.spend}
      {...(view.designs.length > 1 ? { designs: view.designs } : {})}
      screens={screens}
      {...(view.previewUrl ? { previewUrl: view.previewUrl } : {})}
      {...(view.unavailable ? { unavailable: view.unavailable } : {})}
      {...(view.notice ? { notice: view.notice } : {})}
      paused={view.paused}
      {...(view.passes ? { passes: view.passes } : {})}
      canApprove={view.canApprove}
      canLooksRight={view.looksRight}
      finalPass={view.finalPass}
      {...(view.answer ? { answer: view.answer } : {})}
      {...(submission ? { submissionStatus: submission.sent ? 'Sent' : 'Sending…' } : {})}
      onAnswer={answer}
      {...(drawings.length ? { drawings, onScreen: (id: string, decision: 'approve' | 'reopen', comments?: readonly string[]) => suggestionActions.answer(sessionId, suggestion.id, DESIGN_ANSWER.screen, undefined, undefined, screenDecision(view.drawings.find((d) => d.id === id)?.key ?? id, decision, comments)).then((r) => r !== undefined) } : {})}
      onClose={() => void suggestionActions.dismiss(sessionId, suggestion.id)}
      onCancel={() => settle(DESIGN_CANCELLED, () => cancelDesign(sessionId, suggestion.id), true)}
      // The card is drawn in the designer's own session too (MirroredCards.tsx): there opening it changes nothing, so the
      // cursor goes to its message box, which is where talking to the designer happens.
      // On a review of several designs, the designer of the screen on show.
      openDesigner={(id?: string) => { const to = id ?? view.designerId; overlay?.leave(); openSession(to); focusSessionComposer(to); }}
    />
  );
});


/** This draft's design cards in the conversation, oldest first, as one string so the selector keeps its identity. */
function designCardsOf(messages: readonly { suggestion?: Suggestion }[] | undefined, designerId: string | null, draft: string): string {
  if (!messages || !designerId) return '[]';
  const cards: DraftCard[] = messages.flatMap(({ suggestion: s }) => (s && s.kind === DESIGN_KIND && s.payload.designerId === designerId && designDraftId(s) === draft ? [draftCardOf(s)] : []));
  return JSON.stringify(cards);
}

/** What the draft rule reads of a card, `working` included: an approval still on its way has settled nothing. */
function draftCardOf(s: Suggestion): DraftCard {
  return { id: s.id, state: s.state, ...(s.answer ? { answer: s.answer } : {}), ...(s.line ? { line: s.line } : {}), ...(s.working ? { working: true } : {}) };
}

/** Keeps the design's draft with the card that owns it (designDraft.ts), before the card is drawn. */
function useDesignDraft(sessionId: string, suggestion: Suggestion, designerId: string | null, screens: readonly { key: string; id: string; name: string; owner: string }[]): void {
  const draft = designDraftId(suggestion);
  const labels = JSON.stringify(screens.map((s) => [s.id, s.name, s.owner]));
  const cards = useApp((s) => designCardsOf(s.live.get(sessionId)?.messages ?? s.details.get(sessionId)?.messages, designerId, draft));
  useLayoutEffect(() => {
    if (!designerId) return;
    const key = openDesignKey(draft);
    const ownerKey = `${key}.owner`;
    const owner = readCardSetting(ownerKey, '') || null;
    const own = (id: string) => hasOwnDraft(id, readCardSetting);
    const step = draftAction(draftCardOf(suggestion), owner, JSON.parse(cards) as DraftCard[], own);
    // A draft kept under screens' names before they were kept by key is moved to the keys, once it is this card's.
    const toKeys = () => {
      if (suggestion.state !== 'open') return;
      const named = (JSON.parse(labels) as [string, string, string][]).map(([id, label, owner]) => ({ key: id, label, owner }));
      // A legacy entry belongs to the designer the draft was made for, named by the draft's own id.
      for (const [part, value] of Object.entries(draftToKeys((part) => readCardSetting(`${key}.${part}`, DRAFT_PARTS[part]), named, draftDesignerOf(draft)))) saveCardSetting(`${key}.${part}`, value);
    };
    if (!step) { toKeys(); return; }
    const parts = Object.keys(DRAFT_PARTS) as DraftPart[];
    if (step.clear) for (const part of parts) saveCardSetting(`${key}.${part}`, DRAFT_PARTS[part]);
    if (step.migrateFrom) for (const part of parts) {
      const was = readCardSetting(`${cardKey(step.migrateFrom)}.${part}`, DRAFT_PARTS[part]);
      if (was !== DRAFT_PARTS[part]) saveCardSetting(`${key}.${part}`, was);
    }
    saveCardSetting(ownerKey, step.owner ?? '');
    toKeys();
  }, [sessionId, designerId, suggestion.id, suggestion.state, suggestion.answer, suggestion.line, suggestion.working, draft, cards, labels]);
}
