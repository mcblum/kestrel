import { ResultRow } from './InlineCard.tsx';
import { CardSourceContext, InteractionCard } from './InteractionCard.tsx';
import { opener, openSession, wantsNewTab } from '../route.ts';
// Optional actions the agent dropped in (shared/suggestions.ts). The open one is a small card at the
// foot of the conversation, just above the message box, in the same stack as queued messages: its
// title, the reason in quiet text, and its buttons (the primary last). The small x is the kind's
// "not now". Newer ones wait behind it ("+1"). Nothing here takes focus: the message box keeps it.
// Once answered or dismissed, the card goes and one quiet line stays where it was raised, with Undo
// where the kind offers it. Any kind is drawn the same way: the server owns titles, buttons and lines.
// A card with `picks` (a tag card) also draws the names to choose (SuggestionPicks.tsx) and sends what
// is chosen with the buttons that take it. A button with `toggles` (Autopilot's Turn on) draws its choices as one
// group of checkboxes and sends the ticked ones with the answer; a choice `under` another is indented and goes with it.
// A button `menuOf` another (the review card's Always start reviews) is an item of that button's menu, opened by a caret
// beside it (the app's one menu, ContextMenu), and one `choicesOf` another answers with that one's ticks. A card about a pull request the store already holds as merged
// or closed is not drawn (shared/request-cards.ts); the server withdraws it. The x puts the card away at once
// (the store's `putAway`), before the server answers. A card whose work carries on after
// the answer (a move) leaves its line drawn as in progress until the work ends.
import { memo, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, Lightbulb, LoaderCircle } from 'lucide-react';
import type { ChatMessage } from '@kestrel/agent-contract/core';
import { inOptions, isCancelButton, JOB_CARD, shownSuggestion, suggestionMark, tickedChoices, type Suggestion, type SuggestionButton } from '@kestrel/agent-contract/core';
import { cardSession, requestCardGone } from '@kestrel/code-review';
import { DESIGN_KIND } from '@kestrel/agent-contract/reviews';
import { REVIEW_OFFER_KIND } from '@kestrel/factories';
import { VERIFY_KIND } from '@kestrel/agent-contract/reviews';
import { WorkflowProposalCard, LessonCard, ProposalCard, ForemanQuestionCard, WorkflowGateCard } from './FactoryCards.tsx';
import { GATE_KIND } from '@kestrel/factories';
import { CARD_KIND } from '@kestrel/agent-contract/factories';
import { FactoryCardView } from './FactoryCardView.tsx';
import { VerifyReport } from './VerifyReport.tsx';
import { FOREMAN_KIND } from '@kestrel/factories';
import { WORKFLOW_PROPOSAL_KIND } from '@kestrel/factories';
import { ARTIFACT_PROPOSAL_KIND } from '@kestrel/artifacts';
import { ArtifactProposalCard } from './ArtifactProposalCard.tsx';
import { RUN_CHANGE_KIND } from '@kestrel/factories';
import { runChangeOf } from '../followups/plan/run-change-card.ts';
import { RunChangeCard } from './RunChangeCard.tsx';

/** A lesson an agent recorded (server agent-book/lesson-kind.ts). */
const LESSON_KIND = 'lesson';
import { AGENT_PROPOSAL_KIND } from '@kestrel/agent-contract/factories';
import { useApp, useCardSubmission } from '../store.ts';
import { withTyped } from '@kestrel/navigation';
import { useKnownTags } from './SessionTags.tsx';
import { FollowupItems, FollowupProgress } from '../followups/FollowupCard.tsx';
import { parseFollowupItems } from '@kestrel/factories';
import { SuggestionPicks } from './SuggestionPicks.tsx';
import { Markdown } from './Markdown.tsx';
import { suggestionActions } from '../suggestionsApi.ts';
import { menuOpenFrom } from './controls/anchor.ts';
import { contextMenu } from '../menuState.ts';
import { opensUpward } from './usePopupPlacement.ts';
import { suggestionCancel } from '../cardCancels.ts';

type Choice = NonNullable<SuggestionButton['toggles']>[number] & { key: string; on: boolean };

/** The caret beside a button with a menu (the review card's Start review): the app's one menu, with the buttons that are its items. */
function SplitCaret({ button, items, disabled, onPick }: { button: SuggestionButton; items: readonly SuggestionButton[]; disabled: boolean; onPick: (id: string) => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  // The menu closes on any press outside it, this caret's own included: that click must not open it again.
  const wasOpen = useRef(false);
  return (
    <button
      ref={ref}
      type="button"
      className={`suggestion-caret ${button.primary ? 'primary-button' : 'secondary-button'}`}
      aria-label={`More ways to ${button.label.toLowerCase()}`}
      title={items.map((i) => i.label).join(', ')}
      aria-haspopup="menu"
      disabled={disabled}
      onPointerDown={() => void (wasOpen.current = menuOpenFrom(ref.current))}
      onClick={(e) => {
        e.stopPropagation();
        if (wasOpen.current) wasOpen.current = false;
        // Hung from the whole split button, so it lines up under the button's label; focus comes back to the caret.
        else if (ref.current) contextMenu.openFrom(ref.current.parentElement ?? ref.current, items.map((i) => ({ id: i.id, label: i.label })), { onPick: (item) => onPick(item.id), above: opensUpward(ref.current), returnFocus: ref.current });
      }}
    >
      <ChevronDown aria-hidden />
    </button>
  );
}

/** The buttons a window draws under the card's Options menu (`SuggestionButton.options`), each answering as its button would. */
export function optionButtons(suggestion: Pick<Suggestion, 'buttons' | 'kind'>): SuggestionButton[] {
  return suggestion.buttons.filter((b) => inOptions(suggestion, b) && !b.folded);
}

/**
 * Options, beside the tag action: the answers a card keeps out of its row of buttons (the
 * tag card's Always tag… and Don't ask again), as items of the app's one menu.
 */
function OptionsMenu({ items, disabled, onPick }: { items: readonly (SuggestionButton & { disabledWhy?: string })[]; disabled: boolean; onPick: (id: string) => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  return (
    <button ref={ref} type="button" className="secondary-button suggestion-options" aria-haspopup="menu" disabled={disabled}
      onPointerDown={() => void (wasOpen.current = menuOpenFrom(ref.current))}
      onClick={(e) => {
        e.stopPropagation();
        if (wasOpen.current) wasOpen.current = false;
        else if (ref.current) contextMenu.openFrom(ref.current, items.map((i) => ({ id: i.id, label: i.label, disabled: !!i.disabledWhy, hint: i.disabledWhy })), { onPick: (item) => onPick(item.id), above: opensUpward(ref.current), returnFocus: ref.current });
      }}>
      Options <ChevronDown aria-hidden />
    </button>
  );
}

function SuggestedFollowup({ suggestion }: { suggestion: Suggestion }) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const followup = { title: suggestion.title, description: typeof suggestion.payload.description === 'string' ? suggestion.payload.description : undefined, items: parseFollowupItems(suggestion.payload.items) };
  const previewLimit = 10;
  const visible = expanded ? followup : { ...followup, items: followup.items.slice(0, previewLimit) };
  return <div className="suggested-followup" role="group" aria-label="Suggested checklist">
    <FollowupProgress followup={followup} />
    <div id={listId} className="suggested-followup-items"><FollowupItems followup={visible} where={null} /></div>
    {followup.items.length > previewLimit && <button type="button" className="fu-source fu-more"
      aria-expanded={expanded} aria-controls={listId} onClick={() => setExpanded(!expanded)}>
      {expanded ? 'Show less' : 'Show more'}
    </button>}
  </div>;
}

/** One open suggestion, answered at `sessionId`: the conversation that holds it, whichever view draws it. */
export function SuggestionCard({ sessionId, suggestion, waiting }: { sessionId: string; suggestion: Suggestion; waiting: number }) {
  const submission = useCardSubmission(sessionId, 'suggestion', suggestion.id);
  const busy = !!submission;
  // Each button's checkbox, by button id (and a choice of its group, by "button:choice"): as the server set it until the user changes it.
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  // What is chosen on a card with names to choose, and the text not yet made a chip: a draft, sent with the answer.
  const picks = suggestion.picks;
  const known = useKnownTags();
  const [chosen, setChosen] = useState<readonly string[]>(picks?.chosen ?? []);
  const [typing, setTyping] = useState('');
  /** What a button that takes the choice sends: the chips, and what was typed without Enter. */
  const picked = (button: string): readonly string[] | undefined => (picks?.buttons.includes(button) ? withTyped(chosen, typing, known) : undefined);
  /** Drawn in another button's menu rather than as a button of its own (when that button is on the card). */
  const inMenu = (b: SuggestionButton) => !!b.menuOf && suggestion.buttons.some((o) => o.id === b.menuOf);
  /** The group of choices a button answers with, each as ticked now: its own, or the one of the button its `choicesOf` names. */
  const choicesOf = (b: SuggestionButton): Choice[] | undefined => {
    const owner = b.toggles ? b : suggestion.buttons.find((o) => o.id === b.choicesOf);
    return owner?.toggles?.map((t) => ({ ...t, key: `${owner.id}:${t.id}`, on: ticked[`${owner.id}:${t.id}`] ?? t.checked }));
  };
  /** Answers with `id`, and the ticked choices of its group (a choice under another, such as Merge it when it is green, only with it). */
  const press = (id: string, choices: Choice[] | undefined) => void suggestionActions.answer(sessionId, suggestion.id, id, picked(id), choices && tickedChoices(choices, (c) => c.on));
  const options = optionButtons(suggestion);
  // Its kind's "not now" is the one Cancel at the footer's bottom left (design/card-cancel/), never a button of the row.
  const reviewOffer = suggestion.kind === REVIEW_OFFER_KIND;
  const cancelButton = suggestion.buttons.find((b) => isCancelButton(suggestion, b));
  const footerButtons = suggestion.buttons.filter((b) => !b.folded && !inOptions(suggestion, b) && !inMenu(b) && b !== cancelButton).sort((a, b) => Number(!!a.primary) - Number(!!b.primary));
  const optionsMenu = options.length > 0 && <OptionsMenu disabled={busy} onPick={(id) => press(id, choicesOf(options.find((o) => o.id === id)!))}
    items={options.map((o) => (picked(o.id)?.length === 0 ? { ...o, disabledWhy: 'Choose a tag first' } : o))} />;
  const answers = footerButtons.length + options.length;
  /** A button's choices (or its one toggle), ticked as now; `extra` places them (a review offer's box in the body). */
  const choicesFor = (b: SuggestionButton, extra = '') => {
    const choices = choicesOf(b);
    const offUnder = (under: string | undefined) => !!under && choices?.find((x) => x.id === under)?.on !== true;
    if (choices?.length) return (
      <span key={b.id} className={`suggestion-choices${extra}`} role="group" aria-label={`${b.label}: choices`}>
        {choices.map((c) => (
          <label key={c.key} className={`suggestion-choice${c.under ? ' under' : ''}`}>
            <input type="checkbox" checked={c.on && !offUnder(c.under)} disabled={busy || offUnder(c.under)} onChange={(e) => setTicked((t) => ({ ...t, [c.key]: e.target.checked }))} />
            <span className="suggestion-choice-label">{c.label}</span>
          </label>
        ))}
      </span>
    );
    if (!b.toggle) return null;
    return (
      <label key={b.id} className={`suggestion-toggle${extra}`}>
        <input type="checkbox" checked={ticked[b.id] ?? b.toggle.checked} disabled={busy} onChange={(e) => setTicked((t) => ({ ...t, [b.id]: e.target.checked }))} />
        <span className="suggestion-choice-label">{b.toggle.label}</span>
      </label>
    );
  };
  return (
    <InteractionCard compact="wrap" icon={<Lightbulb />} acknowledge={answers === 0} title={suggestion.title} foldKey={suggestion.id} exitLabel="Not now"
      cancel={cancelButton && answers > 0 ? suggestionCancel(suggestion.kind) : undefined}
      label={<span className="interaction-card-label-icon"><Lightbulb aria-hidden /> Suggestion</span>}
      status={answers > 0 ? { text: 'Awaiting answer', waiting: !busy } : undefined} busy={busy} onExit={() => void suggestionActions.dismiss(sessionId, suggestion.id)}
      footer={answers > 0 && <div className="suggestion-footer">
        {suggestion.kind !== 'tag' && optionsMenu}
        <div className="suggestion-buttons interaction-card-actions">
        {suggestion.kind === 'tag' && optionsMenu}
        {footerButtons
          .map((b) => {
            const on = b.toggle ? (ticked[b.id] ?? b.toggle.checked) : false;
            const choices = choicesOf(b);
            // A group of choices answers with the button itself and the ticked choices; else the single toggle picks the button.
            const sends = !choices && b.toggle && on ? b.toggle.id : b.id;
            const pressed = busy && submission.optionId === sends;
            const picksSent = picked(sends);
            const menu = suggestion.buttons.filter((m) => m.menuOf === b.id && !m.folded);
            const main = (
              <button type="button" className={b.primary ? 'primary-button' : 'secondary-button'} disabled={busy || picksSent?.length === 0} aria-busy={pressed || undefined} title={picksSent?.length === 0 ? 'Choose a tag first' : undefined} onClick={() => press(sends, choices)}>
                {pressed && <LoaderCircle className="is-running" aria-hidden />}
                {suggestion.kind === 'followup' && b.id === 'save' && b.label === 'Save to Bearings' ? 'Create followup' : b.label}
              </button>
            );
            // A review offer draws its choices above the footer, in the body (design/card-cancel/): the row keeps its buttons.
            const lifted = reviewOffer && !!(choices?.length ?? b.toggle);
            const own = !lifted && (choices?.length ?? b.toggle);
            return (
              <span key={b.id} className={`suggestion-button-group${own ? ' has-choices' : ''}`}>
                {!lifted && choicesFor(b)}
                {menu.length ? (
                  <span className="suggestion-split">
                    <SplitCaret button={b} items={menu} disabled={busy} onPick={(id) => press(id, choicesOf(menu.find((m) => m.id === id)!))} />
                    {main}
                  </span>
                ) : (
                  main
                )}
              </span>
            );
          })}
        </div>
      </div>}>
    <div className="suggestion-card" role="group" aria-label={`Suggestion: ${suggestion.title}`}>
        {waiting > 0 && (
          <span className="suggestion-more" title={`${waiting} more ${waiting === 1 ? 'suggestion waits' : 'suggestions wait'} behind this one`}>
            +{waiting}
          </span>
        )}
      {/* Open again because the work behind its answer failed: why. */}
      {suggestion.line && <p className="suggestion-failed" role="alert">{suggestion.line}</p>}
      {suggestion.kind === 'followup' && Array.isArray(suggestion.payload.items) && (
        <SuggestedFollowup suggestion={suggestion} />
      )}
      {suggestion.reason && <p className="suggestion-reason">{suggestion.reason}</p>}
      {/* What would be sent, whole (a ticket comment): read before it is allowed. */}
      {suggestion.detail && (
        <div className="suggestion-detail prose" role="group" aria-label="What would be sent" tabIndex={0}>
          {suggestion.kind === JOB_CARD
            ? <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{suggestion.detail}</div>
            : <Markdown text={suggestion.detail} sessionId={sessionId} />}
        </div>
      )}
      {picks && <SuggestionPicks picks={picks} known={known} chosen={chosen} typing={typing} disabled={busy} onChosen={setChosen} onTyping={setTyping} />}
      {reviewOffer && footerButtons.map((b) => choicesFor(b, ' suggestion-options-body'))}
    </div>
    </InteractionCard>
  );
}

/** One open suggestion as its kind is drawn: the Factories cards as Design drew them, a verify card its report. */
export function KindCard({ sessionId, suggestion, waiting }: { sessionId: string; suggestion: Suggestion; waiting: number }) {
  const props = { sessionId, suggestion };
  switch (suggestion.kind) {
    case LESSON_KIND: return <LessonCard {...props} />;
    case AGENT_PROPOSAL_KIND: return <ProposalCard {...props} />;
    case FOREMAN_KIND: return <ForemanQuestionCard {...props} />;
    case GATE_KIND: return <WorkflowGateCard {...props} />;
    case CARD_KIND: return <FactoryCardView {...props} />;
    case WORKFLOW_PROPOSAL_KIND: return <WorkflowProposalCard {...props} />;
    case ARTIFACT_PROPOSAL_KIND: return <ArtifactProposalCard {...props} />;
    case VERIFY_KIND: return <VerifyReport {...props} />;
    case RUN_CHANGE_KIND: {
      const change = runChangeOf(suggestion.payload);
      return change ? <RunChangeCard {...props} change={change} /> : <SuggestionCard {...props} waiting={waiting} />;
    }
    default: return <SuggestionCard {...props} waiting={waiting} />;
  }
}

/** The open suggestion of a session, above the message box; nothing when there is none (or the server is older). */
export const SuggestionDock = memo(function SuggestionDock({ sessionId, messages }: { sessionId: string; messages: readonly ChatMessage[] | undefined }) {
  const pullRequests = useApp((s) => s.pullRequests);
  const putAway = useApp((s) => s.putAway);
  // A design card is drawn in the conversation itself (DesignReview.tsx), not here; so is a verify card (VerifyReport.tsx).
  const shown = useMemo(() => shownSuggestion(messages, (s) => s.kind !== DESIGN_KIND && s.kind !== VERIFY_KIND && !putAway.has(suggestionMark(s)) && requestCardGone(s, pullRequests.get(cardSession(s))) === null), [messages, pullRequests, putAway]);
  const about = shown?.suggestion.about;
  const aboutTitle = useApp((s) => (about && about !== sessionId ? s.sessionsById.get(about)?.title : undefined));
  if (!shown) return null;
  const card = <KindCard key={shown.suggestion.id} sessionId={sessionId} suggestion={shown.suggestion} waiting={shown.waiting} />;
  // A card placed here about a session under this one names that session, as a mirrored card does.
  return about && aboutTitle
    ? <CardSourceContext.Provider value={{ title: aboutTitle, open: (e) => openSession(about, wantsNewTab(e)) }}>{card}</CardSourceContext.Provider>
    : card;
});

/** What an answered suggestion leaves in the conversation: one quiet line, with Undo when offered. */
export const SuggestionLine = memo(function SuggestionLine({ sessionId, suggestion }: { sessionId: string; suggestion: Suggestion }) {
  const [busy, setBusy] = useState(false);
  if (suggestion.state === 'open' || !suggestion.line) return null;
  const undo = async () => {
    setBusy(true);
    await suggestionActions.undo(sessionId, suggestion.id);
    setBusy(false);
  };
  return (
    <ResultRow className={`suggestion-result${suggestion.working ? ' working' : ''}`} busy={suggestion.working}>
      {suggestion.working ? <span className="working-pulse" aria-hidden /> : <Lightbulb aria-hidden />}
      <span className="card-row-summary">{suggestion.line}</span>
      <span className="card-row-actions">
      {suggestion.opens && (
        <button type="button" className="suggestion-undo" {...opener(newTab => openSession(suggestion.opens!, newTab))}>
          Open it
        </button>
      )}
      {suggestion.link && /^https?:\/\//.test(suggestion.link) && (
        <a className="suggestion-undo" href={suggestion.link} target="_blank" rel="noreferrer">
          Open it
        </a>
      )}
      {suggestion.undo && (
        <button type="button" className="suggestion-undo" disabled={busy} onClick={() => void undo()}>
          Undo
        </button>
      )}
      </span>
    </ResultRow>
  );
});
