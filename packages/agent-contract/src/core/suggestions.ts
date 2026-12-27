// Optional actions (design doc: "Optional actions (suggestions)"). The session's model can drop
// one into the conversation with the `suggest` tool; it never blocks the turn and never makes the
// session need the user. Kestrel decides whether the user is asked (suggestions/registry.ts) and does
// the work when a button is pressed. Pure and shared with the UI.
//
// A suggestion lives in the conversation as a message of its own, at the point it was raised: open,
// it draws nothing there (the card sits at the foot, above the message box); once answered or
// dismissed it is one quiet line, with Undo where its kind supports it. Being part of the
// conversation, it is stored and restored with it, by every persistence backend.
import type { ChatMessage } from './model.ts';

export const JOB_CARD = 'job-action';

export function localJobCard(suggestion: Suggestion | undefined): boolean {
  return suggestion?.kind === JOB_CARD && suggestion.payload.privateJob === true;
}

export type SuggestionState = 'open' | 'answered' | 'dismissed' | 'expired';

export interface SuggestionButton {
  id: string;
  label: string;
  /** Drawn as the main choice; the others are quieter. */
  primary?: boolean;
  /**
   * A checkbox drawn beside this button (Autopilot's "Merge it when it is green"): ticked, pressing the
   * button sends `id`, another button of the same card, instead. A window draws it; a phone, which shows
   * every button, offers that one as it is.
   */
  toggle?: { id: string; label: string; checked: boolean };
  /**
   * Choices drawn with this button as one group of checkboxes (Autopilot's Merge it when it is green and Watch
   * the target branch's pipeline), each ticked or not to begin with. A client that knows them draws them instead
   * of `toggle` and sends the ticked ones' ids with the answer (`toggles`); one that does not uses `toggle`.
   */
  toggles?: SuggestionToggle[];
  /**
   * The id of another button of the card whose group of choices this one answers with too (the review card's Always
   * start reviews, with Start review's ticks): one group is drawn, and pressing either sends what is ticked.
   */
  choicesOf?: string;
  /**
   * The id of another button this one is an item of the menu of (the review card's Always start reviews, under Start
   * review's caret): a window draws that button with a caret that opens the menu. A client that does not know it
   * (a phone) draws it as a button of its own, which answers the same way.
   */
  menuOf?: string;
  /** Not drawn as a button of its own in the window: it is reached through another's `toggle`. */
  folded?: boolean;
  /**
   * A window draws it as an item of the card's Options menu, at the footer's left (the tag card's Always tag… and
   * Don't ask again; design/compact-card-source/). It answers as its button would; a client that does not know it draws
   * it as a button of its own.
   */
  options?: boolean;
}

/** A tag card's Always tag… and Don't ask again, by id: cards saved before `options` existed carry no flag. */
const TAG_OPTION_IDS: readonly string[] = ['always', 'never'];

/** Whether a window draws this button under the card's Options menu: its flag, or a tag card saved before the flag. */
export const inOptions = (suggestion: Pick<Suggestion, 'kind'>, button: Pick<SuggestionButton, 'id' | 'options'>): boolean =>
  button.options ?? (suggestion.kind === 'tag' && TAG_OPTION_IDS.includes(button.id));

/** The group of choices a button answers with: its own, or the one of the button its `choicesOf` names. */
export function choicesOfButton(buttons: readonly SuggestionButton[], button: SuggestionButton): SuggestionToggle[] | undefined {
  return button.toggles ?? (button.choicesOf ? buttons.find((b) => b.id === button.choicesOf)?.toggles : undefined);
}

/** One checkbox of a button's group of choices (`SuggestionButton.toggles`). */
export interface SuggestionToggle {
  id: string;
  label: string;
  checked: boolean;
  /**
   * The id of another choice of the same group this one belongs under (the review card's Merge it when it is green,
   * under Then hand it to Autopilot): drawn indented, and neither tickable nor sent while that one is not ticked.
   */
  under?: string;
}

/** The ids an answer sends from a group of choices: the ticked ones, less any whose `under` is not ticked. */
export function tickedChoices<T extends SuggestionToggle>(choices: readonly T[], on: (choice: T) => boolean): string[] {
  const ticked = new Set(choices.filter(on).map((c) => c.id));
  return choices.filter((c) => ticked.has(c.id) && (!c.under || ticked.has(c.under))).map((c) => c.id);
}

/**
 * Names the user may choose on the card before pressing a button (a tag card's tags): the ones
 * offered to click, the ones chosen to begin with, and the buttons that take the choice. The window
 * draws them as chips with a field to type more into, and sends what is chosen with the answer
 * (`picks`); an answer without any, as a phone sends, takes `chosen`.
 */
export interface SuggestionPicks {
  /** What the names are. */
  of: 'tag';
  /** Chosen when the card appears: what the model suggested. */
  chosen: string[];
  /** Others to choose with one click. */
  offered: string[];
  /** The ids of the buttons that act on the choice; the others ignore it. */
  buttons: string[];
}

export interface Suggestion {
  id: string;
  /** The session whose conversation it is in. */
  sessionId: string;
  /**
   * The session it is about and acts on, when that is another one: a delegate child's card about its pull
   * request, shown on the top of its tree (shared/request-cards.ts). Absent: the session it is in.
   */
  about?: string;
  /** Which entry of the registry owns it ("tag"). */
  kind: string;
  title: string;
  /** One line under the title, in quiet text. */
  reason?: string;
  /**
   * The text the action would send somewhere, whole (a ticket comment), as Markdown: drawn under the
   * title so the user reads what they are allowing before they allow it. Absent from older servers.
   */
  detail?: string;
  /** Names to choose from before answering; absent from most kinds and from older servers. */
  picks?: SuggestionPicks;
  /** What the model proposed, as the kind validated it. */
  payload: Record<string, unknown>;
  buttons: SuggestionButton[];
  /**
   * The button the card's one Cancel and its red × stand for (the kind's "not now"): drawn as that Cancel, never among
   * the buttons (design doc, "One Cancel, in the same place, on every card"). On older cards
   * `isCancelButton` recognizes the tag action by id or a button labelled Not now.
   */
  dismiss?: string;
  state: SuggestionState;
  /** The button pressed, when answered or dismissed. */
  answer?: string;
  createdAt: number;
  answeredAt?: number;
  /** The quiet line left in the conversation once it is answered, dismissed or expired. */
  line?: string;
  /** What Undo needs, owned by the kind. Present only while Undo is offered. */
  undo?: Record<string, unknown>;
  /** Applied by a standing rule ("Always"): never shown as a card. */
  auto?: boolean;
  /** A session the line names: drawn as a link that opens it. */
  opens?: string;
  /** A web address the line names (a pull request that was opened): drawn as a link beside the line, not in its text. */
  link?: string;
  /**
   * Answered, and its work still under way (a move): `line` says what is being done ("Moving to Docs…") and is drawn as
   * in progress. It goes once the work ends, and the line then says what happened. Absent from older servers.
   */
  working?: true;
  /**
   * When the card opened again because the work behind its answer failed: `line` then says why, on the open card. A
   * window that put the card away at the answer draws it again (`suggestionMark`). Absent from older servers.
   */
  reopened?: number;
}

/** The mark a window keeps for a card it put away: which opening of it, so one opened again after its work failed is drawn. */
export const suggestionMark = (s: Pick<Suggestion, 'id' | 'reopened'>): string => (s.reopened === undefined ? s.id : `${s.id}|${s.reopened}`);

/** A suggestion's message id in the conversation. */
export const suggestionMessageId = (id: string): string => `suggestion-${id}`;

/** Every suggestion in a conversation, oldest first. */
export function suggestionsIn(messages: readonly Pick<ChatMessage, 'suggestion'>[]): Suggestion[] {
  return messages.flatMap((m) => (m.suggestion ? [m.suggestion] : []));
}

/**
 * The suggestions still waiting for the user, oldest first: the first is the card, the rest wait behind it.
 * `applies`, when given, leaves out one that no longer applies though the server has not withdrawn it yet
 * (a card about a request the window already holds as merged; shared/request-cards.ts).
 */
export function openSuggestions(messages: readonly Pick<ChatMessage, 'suggestion'>[], applies?: (s: Suggestion) => boolean): Suggestion[] {
  return suggestionsIn(messages).filter((s) => s.state === 'open' && (!applies || applies(s)));
}

/** What the card at the foot shows: the oldest open suggestion, and how many more wait behind it. */
export function shownSuggestion(messages: readonly Pick<ChatMessage, 'suggestion'>[] | undefined, applies?: (s: Suggestion) => boolean): { suggestion: Suggestion; waiting: number } | null {
  const open = openSuggestions(messages ?? [], applies);
  return open.length ? { suggestion: open[0]!, waiting: open.length - 1 } : null;
}

/** The buttons in the order they are drawn: the primary one first, the rest as given. */
export function orderedButtons(buttons: readonly SuggestionButton[]): SuggestionButton[] {
  return [...buttons.filter((b) => b.primary), ...buttons.filter((b) => !b.primary)];
}

const ID = /^[\w-]{1,100}$/;
const MAX_PICKS = 20;
const PICK_MAX = 200;

/** The `picks` of an answer as a request may send them: a short list of short texts. What each may be is the kind's to say. */
export const isPicks = (value: unknown): value is string[] => Array.isArray(value) && value.length <= MAX_PICKS && value.every((v) => typeof v === 'string' && v.length <= PICK_MAX);

/** A suggestion or button id from a request: short, no separators. */
export const isSuggestionId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);

const MAX_TOGGLES = 10;
/** The `toggles` of an answer as a request may send them: a short list of ids. Which may be ticked is the button's to say. */
export const isToggles = (value: unknown): value is string[] => Array.isArray(value) && value.length <= MAX_TOGGLES && value.every(isSuggestionId);

/** Whether `button` is the card's Cancel (its kind's "not now", `Suggestion.dismiss`), which is drawn as the one Cancel. */
export function isCancelButton(suggestion: Pick<Suggestion, 'kind' | 'dismiss'>, button: Pick<SuggestionButton, 'id' | 'label'>): boolean {
  if (suggestion.dismiss !== undefined) return button.id === suggestion.dismiss;
  return (suggestion.kind === 'tag' && button.id === 'not-now') || button.label === 'Not now';
}

/** The sentence a card about another session starts its reason with. */
export const aboutLine = (title: string): string => `For “${title}”, a session this one started.`;

/** A card's reason without that sentence, where `headline` names the session already. */
export function reasonBeside(reason: string, headline: string): string {
  const title = /^For “(.+?)”, a session this one started\.(?:\s|$)/s.exec(reason)?.[1];
  return title !== undefined && headline.includes(title) ? reason.slice(aboutLine(title).length).trim() : reason;
}
