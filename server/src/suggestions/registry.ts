// The kinds of optional action Kestrel knows. The model only names a kind and gives a payload; the
// kind validates the payload, decides the buttons, decides whether the user is asked at all (its
// policy), and does the work when a button is pressed. The model never defines what a button does.
//
// Adding a kind: write a SuggestionKind (see tag-kind.ts, or note-kind.ts for the smallest one) and
// list it in `suggestionKinds`. The UI needs nothing more: the card draws any kind's title, reason
// and buttons, and the line left in the conversation is the kind's `line`.
import type { ChatMessage, WorkspaceState } from '@kestrel/agent-contract/core';
import type { Suggestion, SuggestionButton, SuggestionPicks } from '@kestrel/agent-contract/core';
import type { SuggestionPrefs } from './prefs.ts';

/**
 * What an answer carries besides its button: the card revision it was made on, whether a phone gave it, and a Factory
 * Card's form answers, sent apart from its note (`text`) so each keeps its own bound.
 */
export interface PressMeta {
  revision?: string;
  phone?: boolean;
  answers?: Record<string, unknown>;
}

/** What a kind may read and change while it decides or handles a button. */
export interface KindContext {
  sessionId: string;
  /** The session's conversation now (its earlier suggestions are in it). */
  messages: readonly ChatMessage[];
  workspace: {
    state(): Promise<WorkspaceState>;
    tagSession(id: string, tag: string): Promise<readonly string[]>;
    untagSession(id: string, tag: string): Promise<readonly string[]>;
    /** Tags the sessions under `id`, on any computer; the ones that did not have the tag yet (tag-actions.ts). */
    tagSessionsUnder(id: string, tag: string): Promise<string[]>;
    untagSessions(ids: readonly string[], tag: string): Promise<void>;
  };
  prefs: SuggestionPrefs;
}

/** What a kind would show: everything of a Suggestion the kind owns. */
export interface Draft {
  title: string;
  reason?: string;
  /** The text the action would send, whole (`Suggestion.detail`). */
  detail?: string;
  /** Names the user may choose before answering (`Suggestion.picks`). */
  picks?: SuggestionPicks;
  payload: Record<string, unknown>;
  buttons: SuggestionButton[];
}

/**
 * The kind's decision about a proposal.
 * - refuse: the payload is wrong or not allowed; the model gets a tool error saying why.
 * - skip: nothing is shown; the model is told why, so it stops trying.
 * - show: the card is shown; with `apply`, that button is pressed at once instead (a standing "Always").
 */
export type Proposal = { type: 'refuse'; reason: string } | { type: 'skip'; text: string } | { type: 'show'; draft: Draft; apply?: string; replace?: string };

/** What pressing a button did. `undo` (kept on the suggestion) offers Undo on its line. */
export interface Pressed {
  /**
   * `expired`: the answer could not be carried out, and the card can no longer be (a knowledge proposal whose entry
   * already has a pull request open, whose text would go stale): it closes with `line` saying why, never left open as
   * if nothing happened, and is not counted as the user's answer.
   */
  state: 'answered' | 'dismissed' | 'expired';
  line: string;
  undo?: Record<string, unknown>;
  /** A session the line names, drawn as a link to it. */
  opens?: string;
  /** A web address the line names (`Suggestion.link`). */
  link?: string;
  /**
   * The answer leaves the card open as it was (a design card's Talk to the designer, which opens the designer's session
   * and answers nothing): nothing is shown, and the card returned carries `opens` for whoever pressed to open.
   */
  keepOpen?: true;
  /** What the answer adds to the card's payload, kept as the record (a design card's note, sent back with it). */
  payload?: Record<string, unknown>;
  /**
   * Work that carries on after the answer (a move, which fetches, makes a worktree and copies files): the card
   * settles at once with `line` as its in-progress line (`Suggestion.working`), the press returns, and this runs
   * behind it (Matt, 2026-11-28: optimistic UI). What `run` resolves with becomes the card's line; when it throws,
   * Refused or not, `failed` gets the reason and gives the line, and may leave the reason in the conversation.
   */
  after?: PressedAfter;
}

/** What a kind reads of the session to say what became of work that was cut off (`SuggestionKind.interrupted`). */
export interface InterruptedSession {
  startedIn: string | null;
  branch: string | null;
}

/** What a failed `PressedAfter.run` leaves: the card's line, or the card open again; with what to add to its payload. */
export type AfterFailed = string | { line: string; payload: Record<string, unknown> } | { reopen: string; payload?: Record<string, unknown>; card?: ReopenedCard };

/**
 * A card that opens again as something other than it was (a design review some of whose designs a newer pass
 * superseded): its whole payload and the text and answers worked out from it, replacing the card's own, never merged
 * over them, so nothing it no longer holds comes back from before.
 */
export interface ReopenedCard {
  payload: Record<string, unknown>;
  title: string;
  reason: string;
  buttons: SuggestionButton[];
}

/** What the work came to when that is more than a line: a link, a card that could not be carried out, or work that still carries on. */
export type AfterDone = Pick<Pressed, 'line' | 'link' | 'after'> & { state?: 'expired' };

/** The part of a press that carries on after the answer (`Pressed.after`). */
export interface PressedAfter {
  run(): Promise<string | AfterDone>;
  /**
   * The line when `run` failed. `{ reopen }` puts the card back as it was before the answer, open with that line, when
   * the answer did nothing at all and must be given again (a design approval that never reached the session to build on
   * it): an answer is never recorded for work that did not happen. Either may add to the card's payload what part of the
   * work did happen (`payload`: a review of several designs whose approval reached only some of their starters).
   */
  failed(reason: string): AfterFailed | Promise<AfterFailed>;
}

export interface SuggestionKind {
  readonly kind: string;
  /** The button the card's small x stands for (the kind's "not now"). */
  readonly dismiss: string;
  /** Raised by Kestrel only: the `suggest` tool refuses it. */
  readonly kestrelOnly?: boolean;
  /** Nothing waits on it: never shown in a session that works for a followup's run, which works without the user. */
  readonly optional?: boolean;
  propose(ctx: KindContext, payload: Record<string, unknown>): Promise<Proposal>;
  /**
   * The line of a card whose work (`Pressed.after`) was cut off because Kestrel stopped: what became of it, read from
   * the session as it is now. Without one the card says only that it was interrupted. `{ reopen }` opens the card again
   * with that line, when the answer may have done nothing and giving it again is safe.
   */
  interrupted?(suggestion: Suggestion, session: InterruptedSession): string | { reopen: string };
  /**
   * `picks`: what the user chose on a card that has `picks`; absent when the answer sent none. `toggles`: the
   * ids of the pressed button's `toggles` that were ticked; absent when the answer sent none (an older client).
   * `text`: what the user typed with the answer (a design card's note), absent when the answer carries none.
   */
  press(ctx: KindContext, suggestion: Suggestion, button: string, picks?: readonly string[], toggles?: readonly string[], text?: string, meta?: PressMeta): Promise<Pressed>;
  /**
   * A kind whose answers are not its buttons (a Factory Card's decisions live in its payload, so a phone that draws any
   * kind's buttons draws none): whether this answer is one it takes. Absent: only its buttons.
   */
  acceptsButton?(suggestion: Suggestion, button: string): boolean;
  /**
   * Why this answer cannot be given on this card, before anything else is checked (a design card that could show
   * nothing has no "Looks right", and says so rather than "no such button"); null when it can. Absent: none of its own.
   */
  refuse?(suggestion: Suggestion, button: string, text?: string, meta?: PressMeta): string | null;
  /** Reverses what a press did; returns the new line. Absent: the kind has no Undo. */
  undo?(ctx: KindContext, suggestion: Suggestion): Promise<string>;
}

const KIND_NAME = /^[a-z][a-z0-9-]{0,39}$/;

export class SuggestionRegistry {
  private readonly kinds: ReadonlyMap<string, SuggestionKind>;

  constructor(kinds: readonly SuggestionKind[]) {
    const bad = kinds.find((k) => !KIND_NAME.test(k.kind));
    if (bad) throw new Error(`Suggestion kind "${bad.kind}" is not a valid name.`);
    this.kinds = new Map(kinds.map((k) => [k.kind, k]));
  }

  /** The kinds the model may use, by name. */
  names(): string[] {
    return [...this.kinds.keys()];
  }

  /** The kind, or why there is none. */
  get(kind: unknown): SuggestionKind | { reason: string } {
    const found = typeof kind === 'string' ? this.kinds.get(kind) : undefined;
    return found ?? { reason: `Unknown suggestion kind${typeof kind === 'string' ? ` "${kind.slice(0, 40)}"` : ''}. Kinds: ${this.names().join(', ')}.` };
  }
}
