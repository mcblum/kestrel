// The card a Design part's result is shown on (issue 145, part 3; Matt, 2026-11-30: "we should, wherever possible,
// show screenshots or live components or whatever to the end user before we ask them to sign off. That needs to
// propagate back to the human so that we can review."). What it shows, which answers it offers from what it has to
// show, how its screenshots pair into light and dark, and the tokens the part used: one place for the server, the
// window and a phone's answer. Pure and browser-safe.
//
// The answers (Matt, 2026-11-30, "Looks right, with your two changes": the user must not sign off on what they have
// not seen): with screenshots, Looks right first; with no screenshot but a live preview to open, Talk to the designer
// first and Looks right after it; with neither, Looks right is not offered at all and an answer of it is refused.
import type { Agent } from '../core/model.ts';
import type { SessionUsage } from '../core/details.ts';
import type { Suggestion, SuggestionButton } from '../core/suggestions.ts';
import { keyShapeIn } from '../connect/setup-record.ts';

export const DESIGN_KIND = 'design';

/** The answers a design card can have; `later` is its x (not a button). */
export const DESIGN_ANSWER = { approve: 'approve', sendBack: 'return', talk: 'talk', later: 'later', screen: 'screen', cancel: 'cancel' } as const;
export type DesignAnswerId = (typeof DESIGN_ANSWER)[keyof typeof DESIGN_ANSWER];

export const DESIGN_LABEL = { approve: 'Looks right', sendBack: 'Send back with a note', talk: 'Talk to the designer', cancel: 'Cancel design review' } as const;

/** The line an open design card is left with when a newer pass of the same design replaces it. */
export const RENEWED_LINE = 'Renewed: a newer pass of this design is below';
/** Said to an answer that reached a card a newer pass had just replaced: nothing was lost, it goes on below. */
export const RENEWED_REFUSAL = 'A newer pass of this design arrived as you answered. Every drawing and your comments are on the new card below: answer there.';

/** The longest note a send-back carries. */
export const DESIGN_NOTE_MAX = 4000;
/** The longest reply a designer gives with a drawing it hands over again (`send_file`'s `reply`). */
export const DESIGN_REPLY_MAX = 1000;
/** As many comments as one screen's approval carries to the session that builds on the design. */
export const DESIGN_COMMENTS_MAX = 20;
/**
 * The most text the approval comments of one card carry together (`approvalCommentsText`): what goes with "Looks right"
 * to the session that builds on it, here or across computers.
 */
export const DESIGN_APPROVAL_COMMENTS_MAX = 12_000;
/** As many versions of one drawing as a card keeps in its history: the newest. */
export const DESIGN_VERSIONS_MAX = 6;
/** As many pictures as one version keeps (its appearances). */
const VERSION_SHOTS_MAX = 4;
/**
 * As many screenshots as one card holds. A card carries every drawing of the pass before it that was not settled, so this
 * is room for a large review (two dozen screens in light and dark), not a pass's worth; past it the oldest drawings go
 * whole, never a drawing without its pictures.
 */
export const DESIGN_SHOTS_MAX = 48;
/**
 * A review is read whole: no count bounds its designs, drawings or screenshots (Matt, 2026-12-21: a pass always joins the
 * review, and nothing in Kestrel bounds how many Design parts one conversation's tree starts over time). Each design keeps
 * `DESIGN_SHOTS_MAX` screenshots of its own; a malformed entry is dropped, never a valid one. What arrives from another
 * computer is bounded by its size instead (`DESIGN_RESULTS_BYTES_MAX`), and refused whole past it.
 */
/** The most a report's design results may take, as JSON, arriving from another computer: past it the report is refused. */
// Room for `DESIGN_RESULTS_MAX` results of `DESIGN_SHOTS_MAX` screenshots each at their longest fields (about 1.2 MB).
export const DESIGN_RESULTS_BYTES_MAX = 1_500_000;
/**
 * Past this many screenshots on one review, the designs whose approval was already delivered (`signed`) give up their
 * pictures, then their drawings, oldest first; their part (approved, `signed`) stays, so the gate still reads them as
 * approved. A design still to decide never gives up anything.
 */
export const DESIGN_REVIEW_SHOTS_BUDGET = DESIGN_SHOTS_MAX * 12;

/** A screenshot the designer handed over with `send_file`: by reference to where it is, never re-encoded. */
export interface DesignShot {
  /** The file's name, as handed over ("checkout-dark.png"). */
  name: string;
  caption?: string;
  /** Whose files it is among: the designer's session (`raw`, a path in its folder) or a session it was carried to (`attachment`, by id). */
  sessionId: string;
  kind: 'raw' | 'attachment';
  /** The path (`raw`) or the attachment id. */
  ref: string;
  /** What the designer said about this drawing as it handed it over (`send_file`'s `reply`): what it changed. */
  reply?: string;
  /**
   * The file card it was handed over on (its message id): what tells one hand-over from another when a designer writes
   * each pass to the same path, and the same hand-over carried twice from a different one.
   */
  handed?: string;
  /** On a review of several designs (one card per conversation, Matt 2026-12-21): the designer whose screenshot it is. */
  designer?: string;
}

/** The live thing, when there is one: the address its browser pane had on this computer, or a widget it drew in its conversation. */
export type DesignLive = { kind: 'browser'; url: string } | { kind: 'widget'; title: string };

/** Tokens the Design part used: this pass, and the part in all. Tokens only, never money. */
export interface DesignSpend {
  pass: number;
  total: number;
}

/** What a Design part's turn left to be looked at. The card's payload, and what travels up with a report. */
export interface DesignResult {
  designerId: string;
  /** The designer's session title: what the part is. */
  title: string;
  agent: Agent;
  /** "Astra", the preset's name, or the agent's. */
  designer: string;
  /** "Codex · gpt-6.2-astra". */
  model: string;
  /** The session that started the Design part: the one a Build part would wait. */
  starterId: string;
  shots: DesignShot[];
  live: DesignLive | null;
  /** Why no screenshot could be taken where it ran ("Worker node 1 has no screen. …", `needsWindow`). */
  noScreen?: string;
  /** The computer the designer ran on, when it is another than the card's. */
  machine?: string;
  /** Its screenshots stayed on that computer (they could not be carried). */
  shotsLeft?: number;
  spend: DesignSpend | null;
  /** Renewed after a turn the user started in the designer's session: not a relay, so the send-backs count again. */
  own?: true;
  /**
   * The id of the designer's last message in this pass: where its next pass begins, read back from the card after a
   * restart so a pass never takes in what earlier passes handed over.
   */
  through?: string;
  /** When that turn ended by the designer's own computer (its activity time): a later one is work this does not show. */
  endedAt?: number;
}

const AGENTS: readonly Agent[] = ['claude', 'codex', 'opencode'];
const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg)$/i;
export const isImageName = (name: string): boolean => IMAGE.test(name);

const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {});
const str = (v: unknown, max = 300): string => (typeof v === 'string' ? v.slice(0, max) : '');
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

function shotOf(v: unknown): DesignShot | null {
  const s = obj(v);
  const name = str(s.name, 200);
  const ref = str(s.ref, 4096);
  if (!name || !ref || !str(s.sessionId, 200) || (s.kind !== 'raw' && s.kind !== 'attachment')) return null;
  const reply = str(s.reply, DESIGN_REPLY_MAX).trim();
  const handed = str(s.handed, 200);
  const designer = str(s.designer, 200);
  return { name, ...(str(s.caption, 500) ? { caption: str(s.caption, 500) } : {}), sessionId: str(s.sessionId, 200), kind: s.kind, ref, ...(reply ? { reply } : {}), ...(handed ? { handed } : {}), ...(designer ? { designer } : {}) };
}

function liveOf(v: unknown): DesignLive | null {
  const l = obj(v);
  if (l.kind === 'browser' && /^https?:\/\//i.test(str(l.url, 2000))) return { kind: 'browser', url: str(l.url, 2000) };
  if (l.kind === 'widget') return { kind: 'widget', title: str(l.title, 200) || 'Widget' };
  return null;
}

/** A stored or carried result made safe; null when it names no designer or starter. */
export function sanitizeDesignResult(value: unknown): DesignResult | null {
  const v = obj(value);
  const designerId = str(v.designerId, 200);
  const starterId = str(v.starterId, 200);
  if (!designerId || !starterId) return null;
  const spend = obj(v.spend);
  return {
    designerId,
    starterId,
    title: str(v.title, 200) || 'Design',
    agent: AGENTS.includes(v.agent as Agent) ? (v.agent as Agent) : 'claude',
    designer: str(v.designer, 120),
    model: str(v.model, 200),
    shots: shotsByDesign((Array.isArray(v.shots) ? v.shots : []).map(shotOf).filter((s): s is DesignShot => s !== null)),
    live: liveOf(v.live),
    ...(str(v.noScreen, 500) ? { noScreen: str(v.noScreen, 500) } : {}),
    ...(str(v.machine, 120) ? { machine: str(v.machine, 120) } : {}),
    ...(count(v.shotsLeft) ? { shotsLeft: count(v.shotsLeft) } : {}),
    spend: v.spend ? { pass: count(spend.pass), total: count(spend.total) } : null,
    ...(v.own === true ? { own: true as const } : {}),
    ...(str(v.through, 200) ? { through: str(v.through, 200) } : {}),
    ...(count(v.endedAt) ? { endedAt: count(v.endedAt) } : {}),
  };
}

/** The tokens a session's usage counts, input and output together; 0 when it reported none. */
export const tokensOf = (usage: SessionUsage | null | undefined): number => (usage?.tokens ? usage.tokens.input + usage.tokens.output : 0);

/** This pass's spend: what the part has used in all now, less what it had used when the pass began (all of it, when the count is lower than then). */
export const spendOf = (total: number, before: number): DesignSpend => ({ pass: before > total ? total : total - before, total });

const n = (x: number) => x.toLocaleString('en-US');

/** The spend in words: "18,420 tokens", or for a later pass "6,100 tokens this pass, 18,420 in all". */
export function spendText(spend: DesignSpend | null | undefined): string {
  if (!spend) return 'no token count reported';
  return spend.pass === spend.total ? `${n(spend.total)} tokens` : `${n(spend.pass)} tokens this pass, ${n(spend.total)} in all`;
}

/** Why the card shows no screenshot, in the user's words; null when it has one. */
export function noShotReason(r: Pick<DesignResult, 'shots' | 'noScreen' | 'machine' | 'shotsLeft' | 'live'>): string | null {
  if (r.shots.length > 0) return null;
  if (r.shotsLeft && r.machine) return `Its ${r.shotsLeft === 1 ? 'screenshot is' : `${r.shotsLeft} screenshots are`} on ${r.machine}: they could not be brought here.`;
  if (r.noScreen) return r.noScreen;
  const live = r.live?.kind === 'widget' ? ` It drew “${r.live.title}” in its conversation.` : '';
  return `The designer handed over no screenshot.${live}`;
}

/** What the card says it is showing: screenshots, the live thing, both, or neither and why. */
export function showingText(r: Pick<DesignResult, 'shots' | 'live' | 'noScreen' | 'machine' | 'shotsLeft'>): string {
  const shots = r.shots.length ? `${r.shots.length === 1 ? 'the screenshot' : `${r.shots.length} screenshots`} the designer handed over` : '';
  const live = r.live?.kind === 'browser' ? `its live preview (${r.live.url})` : r.live?.kind === 'widget' ? `“${r.live.title}”, which it drew in its conversation` : '';
  if (shots) return `Showing ${shots}${live ? `, and ${live}` : ''}.`;
  if (live) return `${noShotReason(r)} Open ${live}.`;
  return `${noShotReason(r)} Open the designer’s session to see it.`;
}

/** What a card has to show: the answers it offers follow from this alone. */
export type DesignShows = 'screenshots' | 'live' | 'nothing';

export const designShows = (r: Pick<DesignResult, 'shots' | 'live'>): DesignShows => (r.shots.length > 0 ? 'screenshots' : r.live ? 'live' : 'nothing');

/**
 * Whether a Design part's turn ends a pass that gets a card. Until its design is signed off, every turn does. After
 * "Looks right", only something handed over anew (a screenshot, or a drawing in its conversation) is a pass: a turn that
 * only talks, commits or pushes raises no card, so the approved drawings never come back as a new pass to approve
 * again. A browser preview still open from before is nothing handed over anew.
 */
export const isNewPass = (r: Pick<DesignResult, 'shots' | 'live'>, signedOff: boolean): boolean => !signedOff || r.shots.length > 0 || r.live?.kind === 'widget';

/**
 * The answers depend on what the card can show. Once the redraw allowance is used, the card offers chat
 * and approval when there is a design to see. Older paused cards still offer chat.
 */
export function designButtons(shows: DesignShows, paused = false, finalPass = false): SuggestionButton[] {
  const approve = (primary: boolean): SuggestionButton => ({ id: DESIGN_ANSWER.approve, label: DESIGN_LABEL.approve, ...(primary ? { primary: true } : {}) });
  const sendBack: SuggestionButton = { id: DESIGN_ANSWER.sendBack, label: DESIGN_LABEL.sendBack };
  const talk = (primary: boolean): SuggestionButton => ({ id: DESIGN_ANSWER.talk, label: DESIGN_LABEL.talk, ...(primary ? { primary: true } : {}) });
  if (paused) return [talk(true)];
  if (finalPass) {
    const chat = { ...talk(shows === 'nothing'), label: 'Chat with designer' };
    return shows === 'nothing' ? [chat] : [{ ...approve(true), label: 'Looks good' }, chat];
  }
  if (shows === 'screenshots') return [approve(true), sendBack, talk(false)];
  if (shows === 'live') return [talk(true), approve(false), sendBack];
  return [talk(true), sendBack];
}

/** Why an answer cannot be given on this card, or null when it can: the one check for the window, a phone and the server. */
export function designAnswerRefusal(card: Pick<Suggestion, 'payload' | 'buttons'>, answer: string, note?: string, from: { phone?: boolean } = {}): string | null {
  if (!card.buttons.some((b) => b.id === answer)) {
    if (answer === DESIGN_ANSWER.approve && card.payload.paused !== true) return 'Nothing of this design could be shown here, so it cannot be signed off from this card: open the designer’s session to see it, and answer there.';
    return 'That design card has no such answer.';
  }
  // A phone draws the card whole and has no per-screen answer yet (Kestrel iOS): its Looks right signs off every screen
  // it showed, as every card did before screens were decided one by one.
  if (answer === DESIGN_ANSWER.approve) return from.phone ? null : approvalRefusal(card);
  if (answer !== DESIGN_ANSWER.sendBack) return null;
  const read = readDecisions(note, drawingsOfPayload(card.payload.drawings));
  if (read && 'problem' in read) return read.problem;
  if (read) return decisionCounts(read.decisions).revise === 0 && !read.whole ? 'Mark at least one drawing to revise, or answer Looks right.' : null;
  if (!(note ?? '').trim()) return 'Say what should change: a design is sent back with a note.';
  if ((note ?? '').length > DESIGN_NOTE_MAX) return `The note is longer than ${DESIGN_NOTE_MAX} characters.`;
  return null;
}

/**
 * Why "Looks right" waits: with more than one screen, each is approved on its own first (design/design-review-rounds,
 * Matt's "Looks right", 2026-12-16), so nobody signs off a screen they did not decide. A card of one screen is that
 * screen's decision. The final pass's "Looks good", and a paused card, keep their one click.
 */
function approvalRefusal(card: Pick<Suggestion, 'payload'>): string | null {
  if (card.payload.finalPass === true || card.payload.paused === true) return null;
  const drawings = drawingsOfPayload(card.payload.drawings);
  if (drawings.length < 2) return null;
  const open = openDrawings(drawings);
  return open.length ? `Approve each screen first: ${quotedNames(open)} ${open.length === 1 ? 'is' : 'are'} still open.` : null;
}

/** A screen of the card: one name, its light and dark variants (or the one picture it has). */
export interface DesignScreen {
  name: string;
  variants: { label: string; shot: DesignShot }[];
}

// The appearance in a file's name: a word of its own before the extension ("cart-dark.png") or anywhere else between
// separators ("light-field.png", "cluster_dark_wide.png"); never inside a word ("highlight.png").
const SCHEME_END = /(?:^|[-_ .])(light|dark)(?=\.[a-z0-9]+$)/i;
const SCHEME_TOKEN = /(^|[-_ .])(light|dark)(?=[-_ .]|$)/i;
const SCHEME_WORD = /\b(light|dark)\b/i;
const EXTENSION = /\.[a-z0-9]+$/i;

/** Which appearance a screenshot is, by its name or caption; null when neither says. */
function schemeOf(shot: DesignShot): 'Light' | 'Dark' | null {
  const stem = shot.name.replace(EXTENSION, '');
  const said = shot.name.match(SCHEME_END)?.[1] ?? stem.match(SCHEME_TOKEN)?.[2] ?? shot.caption?.match(SCHEME_WORD)?.[1];
  return said ? (said.toLowerCase() === 'dark' ? 'Dark' : 'Light') : null;
}

/**
 * A file's name with its appearance taken out, as a light and dark pair shares it: "cart.png" for cart-dark.png and
 * cart_light.png, "field.png" for light-field.png and dark-field.png, ".png" for light.png and dark.png.
 */
function pairFileOf(name: string): string {
  const extension = name.match(EXTENSION)?.[0]?.toLowerCase() ?? '';
  const stem = name.replace(EXTENSION, '');
  const bare = SCHEME_END.test(name) ? name.replace(SCHEME_END, '').replace(EXTENSION, '') : stem.replace(SCHEME_TOKEN, '$1');
  return bare.toLowerCase().replace(/[-_ .]+/g, ' ').trim() + extension;
}

/**
 * A caption or name with what says its appearance taken out, so both pictures of a pair carry one name: a phrase
 * anywhere ("Cluster in light mode · Six computers", "Cluster, dark theme"), or a bare label at the start or end set off
 * by a separator ("Dark · Failed run", "Failed run (light)", "Checkout, dark"). A bare word inside the text stays, so
 * "Dark · Light settings" keeps "Light settings".
 */
const APPEARANCE_PHRASE = /\s*\b(?:in\s+)?(?:light|dark)\s+(?:mode|theme|appearance)\b/gi;
const APPEARANCE_LABEL = /^\s*(?:light|dark)\s*[·:|–—,-]\s*|\s*(?:[·:|–—,-]\s*(?:light|dark)|\((?:light|dark)\))\s*$/gi;
const SEPARATOR = '[·:|–—,-]';
const tidied = (text: string): string =>
  text
    .replace(new RegExp(`\\s*(${SEPARATOR})(?:\\s*${SEPARATOR})+\\s*`, 'g'), ' $1 ')
    .replace(new RegExp(`^[\\s·:|–—,-]+|[\\s·:|–—,-]+$`, 'g'), '')
    .trim();
export function withoutAppearance(text: string): string {
  return tidied(text.replace(APPEARANCE_PHRASE, '').replace(APPEARANCE_LABEL, ''));
}

/**
 * A screen's name from its caption: an appearance phrase and a trailing label taken out ("Cluster in light mode · Six
 * computers" is "Cluster · Six computers", "Cart · dark" is "Cart"). A leading label stays, as screens were named before
 * (their drawings are keyed by it on cards already raised).
 */
const TRAILING_LABEL = /\s*[·,|–—-]\s*(?:light|dark)\s*$/i;
const screenNameOf = (caption: string): string => tidied(caption.replace(APPEARANCE_PHRASE, '').replace(TRAILING_LABEL, ''));

const titled = (name: string) => name.replace(EXTENSION, '').replace(/[-_]+/g, ' ').trim() || name;

/**
 * The screenshots as screens, in the order they were handed over: a light and a dark one paired when their files are
 * one name but for the appearance, or, failing that, when their captions are one name but for it (a designer that names
 * files "light-field.png" and "dark-field.png", or captions "Cluster · light mode" and "Cluster · dark mode").
 */
export function screensOf(shots: readonly DesignShot[]): DesignScreen[] {
  const screens: DesignScreen[] = [];
  const byFile = new Map<string, DesignScreen>();
  const byCaption = new Map<string, DesignScreen>();
  for (const shot of shots) {
    const scheme = schemeOf(shot);
    const caption = shot.caption ? screenNameOf(shot.caption.trim()) : '';
    const fileKey = scheme ? pairFileOf(shot.name) : '';
    const captionKey = scheme && shot.caption ? drawingKey(withoutAppearance(shot.caption)) : '';
    const open = (screen: DesignScreen | undefined) => (screen && !screen.variants.some((v) => v.label === scheme) ? screen : undefined);
    const found = scheme ? (open(byFile.get(fileKey)) ?? (captionKey ? open(byCaption.get(captionKey)) : undefined)) : undefined;
    if (found) {
      found.variants = [...found.variants, { label: scheme!, shot }].sort((a, b) => (a.label === 'Light' ? -1 : b.label === 'Light' ? 1 : 0));
      continue;
    }
    const screen: DesignScreen = { name: caption || titled(scheme ? pairFileOf(shot.name) : shot.name), variants: [{ label: scheme ?? 'As drawn', shot }] };
    screens.push(screen);
    if (scheme) {
      byFile.set(fileKey, screen);
      if (captionKey && !byCaption.has(captionKey)) byCaption.set(captionKey, screen);
    }
  }
  return screens;
}

/**
 * The variant of a screen to show: the appearance the user picked on the card, else the one Settings → Workflow →
 * Design review shows first, else the screen's first. By label, so the choice holds from one screen to the next.
 */
export function variantShown<V extends { label: string }>(variants: readonly V[], chosen: string | null, first: 'light' | 'dark'): V | undefined {
  const wanted = (label: string) => variants.find((v) => v.label.toLowerCase() === label.toLowerCase());
  return (chosen ? wanted(chosen) : undefined) ?? wanted(first) ?? variants[0];
}

/**
 * The live preview's address with the appearance on show said as `theme=light|dark`, replacing one already there, so a
 * preview that reads it opens as the screenshot looked. Left as it is for a screenshot that is neither, or an address
 * that cannot be read.
 */
export function previewWithTheme(url: string, label: string | undefined): string {
  const theme = label?.toLowerCase();
  if (theme !== 'light' && theme !== 'dark') return url;
  const relative = !/^[a-z][a-z0-9+.-]*:/i.test(url);
  try {
    const parsed = new URL(url, 'http://relative.invalid');
    parsed.searchParams.set('theme', theme);
    return relative ? parsed.pathname + parsed.search + parsed.hash : parsed.toString();
  } catch {
    return url;
  }
}

// ---- across computers ---------------------------------------------------------------------------------------------

/** As many design results as one report carries up. */
export const DESIGN_RESULTS_MAX = 4;

/** What stands in a field that looked like a key, left out before it went to another computer. */
export const KEY_LEFT_OUT = '[left out: it looked like a key]';

const clean = (text: string): string => (keyShapeIn(text) !== null ? KEY_LEFT_OUT : text);

/**
 * A result as it leaves this computer with a report (`session.report`): each text with a key shape left out, as the
 * user's words are, and the computer it ran on named. Its screenshots are sent ahead as pictures and named by `shots`.
 */
export function designOut(r: DesignResult, here: string, shots: DesignShot[], shotsLeft: number): DesignResult {
  return {
    ...r,
    title: clean(r.title),
    designer: clean(r.designer),
    model: clean(r.model),
    shots: shots.map((s) => ({ ...s, name: clean(s.name), ...(s.caption ? { caption: clean(s.caption) } : {}), ...(s.reply ? { reply: clean(s.reply) } : {}) })),
    live: r.live?.kind === 'widget' ? { kind: 'widget', title: clean(r.live.title) } : r.live?.kind === 'browser' ? (keyShapeIn(r.live.url) ? null : r.live) : null,
    machine: r.machine ?? here,
    ...(shotsLeft > 0 ? { shotsLeft: (r.shotsLeft ?? 0) + shotsLeft } : {}),
  };
}

// ---- one decision per drawing (design/workflow-inputs, "Design · select drawings"; Matt signed off 2026-12-11) ----------
//
// Each screen a designer hands over (a light and dark pair of one name, `screensOf`) is a drawing of the card, by a key
// from its name. The person approves each or marks it to revise with a note of its own. A send-back carries those notes
// to the designer as the person's words, each beside its drawing, and names the drawings approved, which must not
// change. The next pass's card keeps the approved drawings as they were (their screenshots carried over) and shows the
// redrawn ones as revised, to be looked at again. The design is signed off ("Looks right", the gate's approved) only
// when every drawing is approved; approving all at once stays one click.

/** Where a drawing of a card stands: to be looked at, approved (on this card or an earlier pass), or redrawn after a note. */
export type DrawingState = 'waiting' | 'approved' | 'revised';

/**
 * One version of a drawing in its history (design/design-review-rounds, approved 2026-12-16): the pass that handed it
 * over, its pictures by reference (kept apart from the card's bounded current set, so an old one may be gone), the
 * comments sent back on it as the person wrote them, and what the designer said when it handed the next one over.
 */
export interface DesignVersion {
  pass: number;
  shots: DesignShot[];
  /** The note this version was sent back with, as sent: the person's words, never composed again. */
  sent?: string;
  /** A note on the whole design sent back with this version's round. */
  whole?: string;
  /** What the designer said about this version as it handed it over (`send_file`'s `reply`). */
  reply?: string;
}

export interface DesignDrawing {
  key: string;
  name: string;
  state: DrawingState;
  /** The note it was last sent back with, on a card after it was sent back (and on a revised one, what was asked). */
  note?: string;
  /** How many times it was sent back, across passes. */
  revisions?: number;
  /** Its versions, oldest first, at most `DESIGN_VERSIONS_MAX`. */
  versions?: DesignVersion[];
  /** The pass of the version approved, once approved. */
  approved?: number;
  /** Where it stood on the card before it was approved there, so Reopen screen puts it back. */
  arrived?: DrawingState;
  /**
   * The person's comments given with its approval ("Approve with comments"): they go with "Looks right" to the session
   * that builds on the design (`approvalCommentsText`), never to the designer, and stay with it when it is reopened.
   */
  comments?: string[];
  /** On a review of several designs: the designer whose drawing it is (the card's `designerId` when absent). */
  designer?: string;
}

/** What the person decided for a drawing: approved, or to revise with this note. */
export type DrawingDecision = 'approved' | { note: string };

export const drawingKey = (name: string): string => name.trim().toLowerCase().replace(/\s+/g, ' ');

const STATES: readonly DrawingState[] = ['waiting', 'approved', 'revised'];
const stateOf = (v: unknown): DrawingState | null => (STATES.includes(v as DrawingState) ? (v as DrawingState) : null);
const passNo = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 1 ? Math.min(10_000, Math.floor(v)) : 0);

function versionOfPayload(v: unknown): DesignVersion | null {
  const o = obj(v);
  const pass = passNo(o.pass);
  if (!pass) return null;
  const shots = (Array.isArray(o.shots) ? o.shots : []).slice(0, VERSION_SHOTS_MAX).map(shotOf).filter((x): x is DesignShot => x !== null).map(({ reply: _reply, ...shot }) => shot);
  const sent = str(o.sent, DESIGN_NOTE_MAX).trim();
  const whole = str(o.whole, DESIGN_NOTE_MAX).trim();
  const reply = str(o.reply, DESIGN_REPLY_MAX).trim();
  return { pass, shots, ...(sent ? { sent } : {}), ...(whole ? { whole } : {}), ...(reply ? { reply } : {}) };
}

/** A card's drawings as stored, made safe; [] when it has none (a card from before, or one with nothing to show). */
/**
 * The draft a design card's comments and choices are kept under in the window (Matt, 2026-12-16: comments lost when a
 * newer pass replaced the card). A renewal inherits the draft of the card it replaces wherever it is raised (`draft` on
 * the payload, set by the server), so a tree that moved, however many renewals since, keeps the same draft; a card raised
 * after an answer starts a new one. A card from before it was kept by conversation and designer, and is read that way.
 */
export function designDraftId(card: { sessionId: string; payload: Record<string, unknown> }): string {
  return draftOfPayload(card.payload.draft) ?? `${card.sessionId}.${String(card.payload.designerId ?? '')}`;
}

/**
 * The designer a draft id names: a draft is made as `<home>.<designer>.<fresh>` (`nextDraftId`), and a card from before
 * drafts were kept by id is read as `<home>.<designer>`. Null when it names none.
 */
export function draftDesignerOf(draftId: string): string | null {
  const parts = draftId.split('.');
  return parts.length >= 2 && parts[1] ? parts[1] : null;
}

/** A card's own draft id when it carries a well-formed one. */
export const draftOfPayload = (raw: unknown): string | null => (typeof raw === 'string' && DRAFT_ID.test(raw) ? raw : null);
const DRAFT_ID = /^[\w.-]{1,200}$/;

/** How many designers' last card homes a session keeps (`designHomes`), the oldest dropped first. */
export const DESIGN_HOMES_MAX = 32;

/** What the draft rule reads of a design card. */
export interface DraftSource {
  sessionId: string;
  createdAt: number;
  state: string;
  answer?: string;
  line?: string;
  working?: boolean;
  payload: Record<string, unknown>;
}

/**
 * Whether the person's draft on this card is still theirs to go on with on the next card: it is, unless the card was
 * answered for good (Looks right or sent back, not an approval still on its way) or withdrawn for good (its designer
 * gone). Open, put away, renewed: the draft goes on. The window clears a draft by the same rule (ui designDraft.ts).
 */
export function draftGoesOn(card: Pick<DraftSource, 'state' | 'answer' | 'line' | 'working'>): boolean {
  if (card.state === 'answered') return card.working === true || (card.answer !== DESIGN_ANSWER.approve && card.answer !== DESIGN_ANSWER.sendBack);
  if (card.state === 'expired') return (card.line ?? '').startsWith(RENEWED_LINE);
  return true;
}

/**
 * The draft a new card keeps: the designer's newest card's (`earlier`, in every conversation its card can be in) when
 * its draft goes on (open, put away, renewed), else a new one in its home.
 */
export function nextDraftId(earlier: readonly DraftSource[], homeId: string, designerId: string, fresh: string): string {
  const newest = [...earlier].sort((a, b) => b.createdAt - a.createdAt)[0];
  return newest && draftGoesOn(newest) ? designDraftId(newest) : `${homeId}.${designerId}.${fresh}`;
}


export function drawingsOfPayload(raw: unknown): DesignDrawing[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((d): DesignDrawing[] => {
    const v = obj(d);
    const name = str(v.name, 200);
    if (!name) return [];
    const note = str(v.note, DESIGN_NOTE_MAX);
    const revisions = typeof v.revisions === 'number' && v.revisions > 0 ? Math.min(1_000, Math.floor(v.revisions)) : 0;
    const versions = (Array.isArray(v.versions) ? v.versions : []).slice(-DESIGN_VERSIONS_MAX).map(versionOfPayload).filter((x): x is DesignVersion => x !== null);
    const state = stateOf(v.state) ?? 'waiting';
    const approved = state === 'approved' ? passNo(v.approved) : 0;
    const arrived = state === 'approved' ? stateOf(v.arrived) : null;
    const comments = commentsOf(v.comments);
    const designer = str(v.designer, 200);
    return [{ key: str(v.key, 400) || drawingKey(name), name, state, ...(note ? { note } : {}), ...(revisions ? { revisions } : {}), ...(versions.length ? { versions } : {}), ...(approved ? { approved } : {}), ...(arrived ? { arrived } : {}), ...(comments.length ? { comments } : {}), ...(designer ? { designer } : {}) }];
  });
}

/** Comments as stored or sent, made safe: words only, each within one note, as many as one approval carries. */
function commentsOf(raw: unknown): string[] {
  return (Array.isArray(raw) ? raw : []).flatMap((c) => (typeof c === 'string' && c.trim() ? [c.trim().slice(0, DESIGN_NOTE_MAX)] : [])).slice(0, DESIGN_COMMENTS_MAX);
}

/** Which pass a card is (1 for the first, and for a card from before passes were counted). */
export const passOfPayload = (payload: Record<string, unknown>): number => passNo(payload.pass) || 1;

/** A card's decisions as stored, by drawing key. */
export function decisionsOfPayload(raw: unknown): Record<string, DrawingDecision> {
  const out: Record<string, DrawingDecision> = {};
  for (const [key, d] of Object.entries(obj(raw))) {
    if (d === 'approved') out[key] = 'approved';
    else if (str(obj(d).note, DESIGN_NOTE_MAX).trim()) out[key] = { note: str(obj(d).note, DESIGN_NOTE_MAX).trim() };
  }
  return out;
}

/** The card a pass follows: its drawings, the decisions it was sent back with, and its screenshots. */
export interface PreviousPass {
  drawings: readonly DesignDrawing[];
  decisions: Readonly<Record<string, DrawingDecision>>;
  shots: readonly DesignShot[];
  /** Which pass that card was. */
  pass?: number;
  /** The one note the whole design was sent back with, when no drawing was decided on its own. */
  wholeNote?: string;
  /** A note on the whole design sent beside decisions per drawing. */
  whole?: string;
  /**
   * The card was never answered (still open, put away, or renewed before an answer): nothing on it was settled, so every
   * drawing on it stays on the next card as it stood, beside what the new pass handed over. A designer whose turn ends
   * again before the person answered (a part under it reported, it was asked something) must never take the drawings
   * the person is still looking at off the card.
   */
  unanswered?: boolean;
}

/** A screen as a version of its drawing: its pictures without their replies, and the designer's reply once. */
function versionOf(pass: number, screen: DesignScreen): DesignVersion {
  const reply = screen.variants.map((v) => v.shot.reply).find(Boolean);
  return { pass, shots: screen.variants.slice(0, VERSION_SHOTS_MAX).map(({ shot: { reply: _reply, ...shot } }) => shot), ...(reply ? { reply } : {}) };
}

/** The same hand-over: by the file card it came on when both say, else by where the picture is. */
const sameShot = (a: DesignShot, b: DesignShot): boolean => (a.handed && b.handed ? a.handed === b.handed : a.ref === b.ref && a.sessionId === b.sessionId);
const sameShots = (a: readonly DesignShot[], b: readonly DesignShot[]): boolean => a.length === b.length && a.every((s, i) => sameShot(s, b[i]!));

/**
 * The drawing a screen of a card is: the one of its name's key, else the one whose newest version is exactly its
 * pictures, in any order. A pair's name comes from whichever of its pictures is first, so a card whose screenshots were
 * stored in another order than they were handed over ("Light · Failed run" first, where the pass named the drawing
 * "Dark · Failed run") still finds its drawing. The one rule for the window, a phone and the next pass.
 */
export function screenDrawing<D extends Pick<DesignDrawing, 'key' | 'versions'>>(screen: DesignScreen, drawings: readonly D[]): D | undefined {
  const key = drawingKey(screen.name);
  const shots = screen.variants.map((v) => v.shot);
  return drawings.find((d) => d.key === key) ?? drawings.find((d) => {
    const newest = d.versions?.at(-1)?.shots ?? [];
    return newest.length === shots.length && newest.every((s) => shots.some((x) => sameShot(s, x)));
  });
}

/** A screen's pictures in the order they were handed over (`screensOf` puts light first), so a card read back names it the same. */
const inHandedOrder = (screen: DesignScreen, source: readonly DesignShot[]): DesignShot[] => source.filter((s) => screen.variants.some((v) => v.shot === s));

/**
 * A light and dark pair's file, its appearance taken out ("failed.png" for failed.png and failed-light.png), as
 * `screensOf` pairs them: the same whichever picture came first, unlike the name, which is the first one's caption.
 * Null for a picture of no appearance.
 */
function pairFile(shots: readonly DesignShot[]): string | null {
  const shot = shots.find((s) => schemeOf(s));
  return shot ? pairFileOf(shot.name) : null;
}

/** A screen's name with its appearance taken out (`withoutAppearance`): two names of one pair are the same here. */
const pairName = (name: string): string => drawingKey(withoutAppearance(name));

/** A light and dark pair: the only kind of screen whose redraw is named from the other picture's caption. */
const isPair = (shots: readonly DesignShot[]): boolean => new Set(shots.map(schemeOf).filter(Boolean)).size === 2;

/**
 * A drawing's history with a version handed over in `pass` added. The same pictures handed over again (a report carried
 * twice, a card raised again) are the version already there, never a second one, and its reply is kept once.
 */
function withVersion(versions: readonly DesignVersion[], next: DesignVersion): DesignVersion[] {
  const last = versions.at(-1);
  if (last && sameShots(last.shots, next.shots)) return [...versions.slice(0, -1), { ...last, ...(next.reply && !last.reply ? { reply: next.reply } : {}) }];
  return [...versions, next].slice(-DESIGN_VERSIONS_MAX);
}

/** The history with what was sent back on its newest version written on it, as sent. */
function withSent(versions: readonly DesignVersion[], sent: string | undefined, whole: string | undefined): DesignVersion[] {
  const last = versions.at(-1);
  if (!last || (!sent && !whole) || last.sent || last.whole) return [...versions];
  return [...versions.slice(0, -1), { ...last, ...(sent ? { sent } : {}), ...(whole ? { whole } : {}) }];
}

/**
 * A pass's drawings and the screenshots its card shows. With a pass before it that was sent back: in that card's order,
 * an approved drawing not handed over again is carried as it was (approved, its screenshots kept); one asked to be
 * revised and handed over again is revised; one handed over again that was approved waits to be looked at again; one
 * neither approved nor redrawn is left out (the designer named its screens anew); then the drawings that are new.
 * After a card nobody answered (`unanswered`), every drawing on it is carried as it stood unless it was handed over again,
 * its approvals on that card included. A pass sent back whole, with one note and no drawing decided on its own
 * (`wholeNote`), asked for every drawing not already approved to be revised: those redrawn carry that note, and so do
 * drawings handed over under new names. Every drawing carries its history (`versions`): each version handed over, what
 * was sent back on it, and the designer's reply on the next.
 */
export function passDrawings(shots: readonly DesignShot[], previous: PreviousPass | null): { drawings: DesignDrawing[]; shots: DesignShot[]; pass: number } {
  const pass = (previous?.pass ?? (previous ? 1 : 0)) + 1;
  const screens = screensOf(shots);
  const fresh = new Map(screens.map((s) => [drawingKey(s.name), s]));
  if (!previous || previous.drawings.length === 0) return { ...withinShots(screens.map((s) => ({ key: drawingKey(s.name), name: s.name, state: 'waiting' as const, versions: [versionOf(pass, s)] })), [...shots]), pass };
  const oldScreens = screensOf(previous.shots);
  const drawings: DesignDrawing[] = [];
  const kept: DesignShot[] = [];
  const used = new Set<string>();
  // A screen named exactly for a previous drawing is that drawing's; no other drawing takes it by its file.
  const named = new Set(previous.drawings.map((p) => p.key).filter((key) => fresh.has(key)));
  const before = previous.pass ?? 1;
  for (const p of previous.drawings) {
    const d = previous.decisions[p.key] ?? (p.state === 'approved' ? 'approved' : undefined);
    // Sent back whole with one note: every drawing not already approved was asked to be revised, with that note.
    const note = d && d !== 'approved' ? d.note : !d && previous.wholeNote ? previous.wholeNote : undefined;
    const revisions = (p.revisions ?? 0) + (note ? 1 : 0);
    const counted = revisions ? { revisions } : {};
    const shown = oldScreens.find((screen) => screenDrawing(screen, [p]) === p);
    // A card from before versions: what it showed is its first version.
    const history = p.versions ?? (shown ? [versionOf(before, shown)] : []);
    const versions = previous.unanswered ? history : withSent(history, note, d !== 'approved' ? previous.whole : undefined);
    // By its name's key, else, for a light and dark pair, by its file and its name without the appearance label: a pair
    // redrawn in the other appearance order is named from the other caption, and is still this drawing. A file reused for
    // another screen, or for a lone picture, is not.
    const pair = pairFile(p.versions?.at(-1)?.shots ?? shown?.variants.map((v) => v.shot) ?? []);
    const byKey = used.has(p.key) ? undefined : fresh.get(p.key);
    const redrawn = byKey ?? (pair ? screens.find((s) => !used.has(drawingKey(s.name)) && !named.has(drawingKey(s.name)) && pairName(s.name) === pairName(p.name) && (isPair(s.variants.map((v) => v.shot)) || isPair(p.versions?.at(-1)?.shots ?? shown?.variants.map((v) => v.shot) ?? [])) && pairFile(s.variants.map((v) => v.shot)) === pair) : undefined);
    if (redrawn) {
      used.add(p.key);
      used.add(drawingKey(redrawn.name));
      const next = withVersion(versions, versionOf(pass, redrawn));
      // The same pictures again (a pass carried twice) are no redraw: the drawing stands as it was.
      if (previous.unanswered && next.length === versions.length && sameShots(next.at(-1)!.shots, versions.at(-1)?.shots ?? [])) {
        drawings.push({ ...p, versions: next });
      } else {
        drawings.push({ key: p.key, name: byKey ? redrawn.name : p.name, state: note ? 'revised' : 'waiting', ...(note ? { note } : {}), ...counted, versions: next });
      }
      kept.push(...inHandedOrder(redrawn, shots));
      continue;
    }
    if (!shown) continue;
    if (previous.unanswered) {
      // Nothing was decided: the drawing stays as it stood, with its note, its pictures and any approval given on it.
      drawings.push({ ...p, ...(versions.length ? { versions } : {}) });
      kept.push(...inHandedOrder(shown, previous.shots));
      continue;
    }
    if (d !== 'approved') continue;
    drawings.push({ key: p.key, name: p.name, state: 'approved', ...counted, ...(versions.length ? { versions } : {}), approved: p.approved ?? versions.at(-1)?.pass ?? before, ...(p.comments?.length ? { comments: p.comments } : {}) });
    kept.push(...inHandedOrder(shown, previous.shots));
  }
  for (const s of screens) {
    const key = drawingKey(s.name);
    if (used.has(key) || drawings.some((d) => d.key === key)) continue;
    // After the whole design was sent back with one note, what comes back is a revision whatever the designer named it.
    const versions = [versionOf(pass, s)];
    drawings.push(previous.wholeNote ? { key, name: s.name, state: 'revised', note: previous.wholeNote, revisions: 1, versions } : { key, name: s.name, state: 'waiting', versions });
    kept.push(...inHandedOrder(s, shots));
  }
  return { ...withinShots(drawings, kept), pass };
}

/**
 * One design's drawings and their pictures within `DESIGN_SHOTS_MAX`: drawings go whole, never one without its pictures,
 * those approved first, and only then, when approved ones are not enough, those still to decide. Of each, the ones whose
 * last version is oldest go first, wherever they stand on the card: a drawing just redrawn is never dropped as an old one.
 */
export function withinShots(drawings: DesignDrawing[], shots: DesignShot[]): { drawings: DesignDrawing[]; shots: DesignShot[] } {
  if (shots.length <= DESIGN_SHOTS_MAX) return { drawings, shots };
  const screens = screensOf(shots).map((screen) => ({ screen, drawing: screenDrawing(screen, drawings) }));
  const drawnIn = (s: (typeof screens)[number]) => s.drawing?.versions?.at(-1)?.pass ?? 0;
  const byAge = [...screens].sort((a, b) => drawnIn(a) - drawnIn(b));
  const order = [...byAge.filter((s) => s.drawing?.state === 'approved'), ...byAge.filter((s) => s.drawing?.state !== 'approved')];
  let total = shots.length;
  const gone = new Set<(typeof screens)[number]>();
  for (const s of order) {
    if (total <= DESIGN_SHOTS_MAX || gone.size === screens.length - 1) break;
    gone.add(s);
    total -= s.screen.variants.length;
  }
  const lost = new Set([...gone].flatMap((s) => s.screen.variants.map((v) => v.shot)));
  const dropped = new Set([...gone].flatMap((s) => (s.drawing ? [s.drawing] : [])));
  return { drawings: drawings.filter((d) => !dropped.has(d)), shots: shots.filter((s) => !lost.has(s)).slice(-DESIGN_SHOTS_MAX) };
}

/** A card's screenshots as read back, each design's within `DESIGN_SHOTS_MAX` (`shotsWithin`), in the order stored. */
function shotsByDesign(shots: readonly DesignShot[]): DesignShot[] {
  const groups = new Map<string, DesignShot[]>();
  for (const s of shots) groups.set(s.designer ?? '', [...(groups.get(s.designer ?? '') ?? []), s]);
  if (groups.size <= 1) return shotsWithin(shots);
  const kept = new Set([...groups.values()].flatMap(shotsWithin));
  return shots.filter((s) => kept.has(s));
}

/**
 * Screenshots within `DESIGN_SHOTS_MAX`, the oldest screens dropped whole (a light and dark pair together), so a cap
 * never leaves half a drawing. The one cap for a pass as it is gathered, as it is read back, and as a card is built.
 */
export function shotsWithin(shots: readonly DesignShot[]): DesignShot[] {
  if (shots.length <= DESIGN_SHOTS_MAX) return [...shots];
  const screens = screensOf(shots);
  let total = shots.length;
  let from = 0;
  while (total > DESIGN_SHOTS_MAX && from < screens.length - 1) total -= screens[from++]!.variants.length;
  const gone = new Set(screens.slice(0, from).flatMap((s) => s.variants.map((v) => v.shot)));
  // One screen with more variants than the cap (never two appearances, but a stored card could say anything) keeps its newest.
  return shots.filter((s) => !gone.has(s)).slice(-DESIGN_SHOTS_MAX);
}

/** Two handed-over screens that are one drawing: by name, or, for a light and dark pair, by file and name (`passDrawings`). */
function sameDrawing(a: DesignScreen, b: DesignScreen): boolean {
  if (drawingKey(a.name) === drawingKey(b.name)) return true;
  const [ours, theirs] = [a, b].map((s) => s.variants.map((v) => v.shot)) as [DesignShot[], DesignShot[]];
  const file = pairFile(ours);
  return !!file && file === pairFile(theirs) && pairName(a.name) === pairName(b.name) && (isPair(ours) || isPair(theirs));
}

/** A drawing handed over again: its newest pictures, beside the older one of an appearance the newer lacks. */
function redrawnShots(older: DesignScreen, newer: DesignScreen): DesignShot[] {
  const shots = newer.variants.map((v) => v.shot);
  const lacking = older.variants.filter((v) => !newer.variants.some((x) => x.label === v.label)).map((v) => v.shot);
  if (!lacking.length || ![...lacking, ...shots].every(schemeOf)) return shots;
  const both = [...lacking, ...shots];
  // Only where the two still read as one drawing: else the older picture would stand as a drawing of its own.
  return screensOf(both).length === 1 ? both : shots;
}

/**
 * Two passes of one designer that go to its card together, the older never having got there: one pass, with what both
 * handed over (the same hand-over once, by its file card) and the newer one's facts. A drawing handed over in both is
 * there once, as last drawn: a card reads one drawing per name, so an older picture beside it would hide the newer.
 * The shots are in the order each drawing was last handed over, a redrawn one moved to the end: that order is the only
 * record of their age, which the cap here, when the result is read back, and in every later join goes by.
 */
export function joinedPasses(older: DesignResult, newer: DesignResult): DesignResult {
  const known = new Set(older.shots.map((s) => s.handed).filter(Boolean));
  const joined: DesignScreen[] = [];
  for (const screen of [...screensOf(older.shots), ...screensOf(newer.shots.filter((s) => !s.handed || !known.has(s.handed)))]) {
    const at = joined.findIndex((s) => sameDrawing(s, screen));
    if (at < 0) joined.push(screen);
    else joined[at] = screensOf(redrawnShots(joined[at]!, screen))[0]!;
  }
  const place = [...older.shots, ...newer.shots];
  const latest = (s: DesignScreen) => Math.max(...s.variants.map((v) => place.indexOf(v.shot)));
  const byAge = joined.sort((a, b) => latest(a) - latest(b)).flatMap((s) => s.variants.map((v) => v.shot).sort((a, b) => place.indexOf(a) - place.indexOf(b)));
  return {
    ...newer,
    shots: shotsWithin(byAge),
    live: newer.live ?? older.live,
    ...(older.shotsLeft || newer.shotsLeft ? { shotsLeft: (older.shotsLeft ?? 0) + (newer.shotsLeft ?? 0) } : {}),
    spend: newer.spend && older.spend && newer.through !== older.through ? { ...newer.spend, pass: newer.spend.pass + older.spend.pass } : newer.spend ?? older.spend,
  };
}

const quotedNames = (list: readonly DesignDrawing[]): string => list.map((d) => `“${d.name}”`).join(', ');

/**
 * The answer's text read as decisions per drawing, or null for a plain note. The form: `{ "revise": { key: note },
 * "whole"?: note, "approve"?: [key] }`. Each drawing is approved (on the card, as it was pressed, or in `approve`) or
 * revised with its own note; one left undecided holds the send-back (design/design-review-rounds: every open screen
 * needs approval or its own change note).
 */
export function readDecisions(text: string | undefined, drawings: readonly DesignDrawing[]): { decisions: Record<string, DrawingDecision>; whole?: string } | { problem: string } | null {
  const t = (text ?? '').trim();
  if (!t.startsWith('{')) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(t);
  } catch {
    return { problem: 'The decisions did not arrive in a form Kestrel can read. Answer again.' };
  }
  const revise = obj(obj(raw).revise);
  const approve = new Set((Array.isArray(obj(raw).approve) ? (obj(raw).approve as unknown[]) : []).filter((k): k is string => typeof k === 'string'));
  const whole = typeof obj(raw).whole === 'string' ? (obj(raw).whole as string).trim() : '';
  if (whole.length > DESIGN_NOTE_MAX) return { problem: `The note on the whole design is longer than ${DESIGN_NOTE_MAX} characters.` };
  const decisions: Record<string, DrawingDecision> = {};
  for (const [key, note] of Object.entries(revise)) {
    const d = drawings.find((x) => x.key === key);
    if (!d) return { problem: `This card has no drawing "${key}".` };
    const words = typeof note === 'string' ? note.trim() : '';
    if (!words) return { problem: `Say what should change in “${d.name}”: each drawing to revise needs its own note.` };
    if (words.length > DESIGN_NOTE_MAX) return { problem: `The note on “${d.name}” is longer than ${DESIGN_NOTE_MAX} characters.` };
    decisions[key] = { note: words };
  }
  const open: DesignDrawing[] = [];
  for (const d of drawings) {
    if (decisions[d.key]) continue;
    if (d.state === 'approved' || approve.has(d.key)) decisions[d.key] = 'approved';
    else open.push(d);
  }
  // A card of one screen: a note on the whole design is that screen's note, since there is nothing else it can be about.
  const lone = drawings.length === 1 && open.length === 1 && whole ? open[0]! : null;
  if (lone) return { decisions: { ...decisions, [lone.key]: { note: whole } } };
  if (open.length) return { problem: `${quotedNames(open)} ${open.length === 1 ? 'is' : 'are'} still open: approve ${open.length === 1 ? 'it' : 'each'} or add a note on ${open.length === 1 ? 'it' : 'each'} before sending back.` };
  return { decisions, ...(whole ? { whole } : {}) };
}

/** Every drawing approved. */
export const allApproved = (drawings: readonly DesignDrawing[]): Record<string, DrawingDecision> => Object.fromEntries(drawings.map((d) => [d.key, 'approved' as const]));

/** The drawings not yet approved on a card. */
export const openDrawings = (drawings: readonly DesignDrawing[]): DesignDrawing[] => drawings.filter((d) => d.state !== 'approved');

/** How many drawings were decided which way. */
export function decisionCounts(decisions: Readonly<Record<string, DrawingDecision>>): { approved: number; revise: number } {
  const all = Object.values(decisions);
  return { approved: all.filter((d) => d === 'approved').length, revise: all.filter((d) => d !== 'approved').length };
}

/**
 * A per-screen answer (`DESIGN_ANSWER.screen`): approve the drawing's newest version, or reopen it. `comments`, when
 * given, are the comments the screen keeps from then on (approved with comments, or one removed): absent, they stay.
 */
export type ScreenDecision = { approve: string; comments?: string[] } | { reopen: string; comments?: string[] };

export function readScreenDecision(text: string | undefined): ScreenDecision | null {
  try {
    const raw = obj(JSON.parse((text ?? '').trim()));
    const comments = Array.isArray(raw.comments) ? { comments: commentsOf(raw.comments) } : {};
    if (typeof raw.approve === 'string' && raw.approve) return { approve: raw.approve, ...comments };
    if (typeof raw.reopen === 'string' && raw.reopen) return { reopen: raw.reopen, ...comments };
  } catch {
    // Not a decision.
  }
  return null;
}

/** Why these comments cannot be what a screen keeps, or null: each within a note, as many as one approval carries. */
function commentsRefusal(raw: unknown, drawings: readonly DesignDrawing[], key: string): string | null {
  if (raw === undefined) return null;
  if (!Array.isArray(raw) || raw.some((c) => typeof c !== 'string')) return 'The comments did not arrive in a form Kestrel can read. Answer again.';
  if (raw.length > DESIGN_COMMENTS_MAX) return `A screen keeps at most ${DESIGN_COMMENTS_MAX} comments.`;
  // One screen's comments together are one note, as a screen sent back carries them (and as one answer can carry them).
  if (commentsOf(raw).join('\n\n').length > DESIGN_NOTE_MAX) return `The comments on “${drawings.find((d) => d.key === key)?.name ?? key}” are longer together than ${DESIGN_NOTE_MAX} characters. Shorten one.`;
  const after = drawings.map((d) => (d.key === key ? { ...d, comments: commentsOf(raw) } : d));
  return approvalCommentsText(after).length > DESIGN_APPROVAL_COMMENTS_MAX ? `The comments on this design are longer together than the ${DESIGN_APPROVAL_COMMENTS_MAX.toLocaleString('en-US')} characters an approval carries. Shorten one.` : null;
}

/** The text of a per-screen answer, as the window and a phone send it. */
export const screenDecisionText = (d: ScreenDecision): string => JSON.stringify(d);

/** Why a per-screen answer cannot be given on this card, or null. */
export function screenDecisionRefusal(card: Pick<Suggestion, 'payload' | 'buttons'>, text: string | undefined): string | null {
  const drawings = drawingsOfPayload(card.payload.drawings);
  if (drawings.length === 0) return 'This design card has no screens to decide one by one.';
  if (card.payload.paused === true || !card.buttons.some((b) => b.id === DESIGN_ANSWER.approve)) return 'Screens cannot be approved on this card: open the designer’s session to see the design.';
  const decision = readScreenDecision(text);
  if (!decision) return 'The screen decision did not arrive in a form Kestrel can read. Answer again.';
  const key = 'approve' in decision ? decision.approve : decision.reopen;
  if (!drawings.some((d) => d.key === key)) return `This card has no drawing "${key}".`;
  try {
    return commentsRefusal(obj(JSON.parse((text ?? '').trim())).comments, drawings, key);
  } catch {
    return null;
  }
}

/**
 * The card's drawings once a screen is approved or reopened: approving records the newest version and where it stood
 * before, reopening puts it back there. Kept on the open card (Matt, design/design-review-rounds), so every device sees it.
 */
export function decideScreen(drawings: readonly DesignDrawing[], decision: ScreenDecision, pass: number): DesignDrawing[] {
  const key = 'approve' in decision ? decision.approve : decision.reopen;
  return drawings.map((d) => {
    if (d.key !== key) return d;
    const decided = 'approve' in decision ? approvedNow(d, pass) : reopened(d);
    return decision.comments ? withComments(decided, decision.comments) : decided;
  });
}

function approvedNow(d: DesignDrawing, pass: number): DesignDrawing {
  return d.state === 'approved' ? d : { ...d, state: 'approved', approved: d.versions?.at(-1)?.pass ?? pass, arrived: d.state };
}

/** Reopened, its comments kept: they are what the person wrote on it, to approve with again or send back. */
function reopened(d: DesignDrawing): DesignDrawing {
  if (d.state !== 'approved') return d;
  const { approved: _approved, arrived, ...rest } = d;
  return { ...rest, state: arrived && arrived !== 'approved' ? arrived : 'waiting' };
}

function withComments(d: DesignDrawing, comments: readonly string[]): DesignDrawing {
  const { comments: _was, ...rest } = d;
  return comments.length ? { ...rest, comments: [...comments] } : rest;
}

/**
 * What "Looks right" carries to the session that builds on the design: each screen's comments given with its approval,
 * beside its name, in the card's order; '' when there are none. Never sent to the designer. `named`: every comment
 * beside its screen's name even when the card shows one screen (for a workflow's next stage, which never saw the card).
 */
export function approvalCommentsText(drawings: readonly Pick<DesignDrawing, 'name' | 'comments'>[], named = false): string {
  const commented = drawings.filter((d) => d.comments?.length);
  const one = !named && drawings.length <= 1;
  return commented.flatMap((d) => d.comments!.map((c) => (one ? `- ${c}` : `- “${d.name}”: ${c}`))).join('\n');
}

/** How many approval comments a card's drawings carry. */
export const approvalCommentCount = (drawings: readonly Pick<DesignDrawing, 'comments'>[]): number => drawings.reduce((n, d) => n + (d.comments?.length ?? 0), 0);

/**
 * The message a send-back sends the designer, as the person's own words: each note beside the drawing it is about, then
 * the drawings approved, which must not change. With one drawing, or a note for the whole design, the note alone. Only
 * this round's notes: what was sent on an earlier version is never sent again.
 */
export function sendBackText(drawings: readonly DesignDrawing[], decisions: Readonly<Record<string, DrawingDecision>>, whole?: string): string {
  const revise = drawings.filter((d) => decisions[d.key] && decisions[d.key] !== 'approved');
  const approved = drawings.filter((d) => decisions[d.key] === 'approved');
  const noteOf = (d: DesignDrawing) => (decisions[d.key] as { note: string }).note;
  if (drawings.length <= 1 && revise.length === 1 && !whole) return noteOf(revise[0]!);
  return [
    ...(whole ? [`On the whole design: ${whole}`, ''] : []),
    ...(revise.length ? [`Please revise ${revise.length === 1 ? 'one drawing' : `${revise.length} drawings`}. My notes, beside each drawing:`, '', ...revise.map((d) => `- “${d.name}”: ${noteOf(d)}`), ''] : []),
    ...(approved.length ? [`Approved, and must not change: ${quotedNames(approved)}. Do not hand ${approved.length === 1 ? 'it' : 'them'} over again.`] : []),
    ...(revise.length ? [`Redraw only ${revise.length === 1 ? 'that drawing' : 'those drawings'}, and hand ${revise.length === 1 ? 'it' : 'each'} over again with send_file under the same name, with a short reply saying what you changed.`] : []),
  ].join('\n');
}

/** A card's drawings counted, as a run keeps them for later conditions: how many, and how many were ever sent back. */
export interface DrawingCount {
  total: number;
  revised: number;
}

export const drawingCount = (drawings: readonly DesignDrawing[]): DrawingCount => ({ total: drawings.length, revised: drawings.filter((d) => (d.revisions ?? 0) > 0).length });
