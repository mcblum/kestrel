// The card a Design part's result is shown on (issue 145, part 3; Matt, 2026-11-30: "we should, wherever possible,
// show screenshots or live components or whatever to the end user before we ask them to sign off. That needs to
// propagate back to the human so that we can review."). What it shows, which answers it offers from what it has to
// show, how its screenshots pair into light and dark, and the tokens the part used: one place for the server, the
// window and a phone's answer. Pure and browser-safe.
//
// The answers (Matt, 2026-11-30, "Looks right, with your two changes": the user must not sign off on what they have
// not seen): with screenshots, Looks right first; with no screenshot but a live preview to open, Talk to the designer
// first and Looks right after it; with neither, Looks right is not offered at all and an answer of it is refused.
import type { Agent } from '../model.ts';
import type { SessionUsage } from './details.ts';
import type { Suggestion, SuggestionButton } from './suggestions.ts';
import { keyShapeIn } from './setup-record.ts';

export const DESIGN_KIND = 'design';

/** The answers a design card can have; `later` is its x (not a button). */
export const DESIGN_ANSWER = { approve: 'approve', sendBack: 'return', talk: 'talk', later: 'later' } as const;
export type DesignAnswerId = (typeof DESIGN_ANSWER)[keyof typeof DESIGN_ANSWER];

export const DESIGN_LABEL = { approve: 'Looks right', sendBack: 'Send back with a note', talk: 'Talk to the designer' } as const;

/** The longest note a send-back carries. */
export const DESIGN_NOTE_MAX = 4000;
/** As many screenshots as one card holds; the newest are kept. */
export const DESIGN_SHOTS_MAX = 12;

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
  return { name, ...(str(s.caption, 500) ? { caption: str(s.caption, 500) } : {}), sessionId: str(s.sessionId, 200), kind: s.kind, ref };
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
    shots: (Array.isArray(v.shots) ? v.shots : []).map(shotOf).filter((s): s is DesignShot => s !== null).slice(-DESIGN_SHOTS_MAX),
    live: liveOf(v.live),
    ...(str(v.noScreen, 500) ? { noScreen: str(v.noScreen, 500) } : {}),
    ...(str(v.machine, 120) ? { machine: str(v.machine, 120) } : {}),
    ...(count(v.shotsLeft) ? { shotsLeft: count(v.shotsLeft) } : {}),
    spend: v.spend ? { pass: count(spend.pass), total: count(spend.total) } : null,
    ...(v.own === true ? { own: true as const } : {}),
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
export function designAnswerRefusal(card: Pick<Suggestion, 'payload' | 'buttons'>, answer: string, note?: string): string | null {
  if (!card.buttons.some((b) => b.id === answer)) {
    if (answer === DESIGN_ANSWER.approve && card.payload.paused !== true) return 'Nothing of this design could be shown here, so it cannot be signed off from this card: open the designer’s session to see it, and answer there.';
    return 'That design card has no such answer.';
  }
  if (answer === DESIGN_ANSWER.sendBack && !(note ?? '').trim()) return 'Say what should change: a design is sent back with a note.';
  if (answer === DESIGN_ANSWER.sendBack && (note ?? '').length > DESIGN_NOTE_MAX) return `The note is longer than ${DESIGN_NOTE_MAX} characters.`;
  return null;
}

/** A screen of the card: one name, its light and dark variants (or the one picture it has). */
export interface DesignScreen {
  name: string;
  variants: { label: string; shot: DesignShot }[];
}

const SCHEME = /[-_ .]?(light|dark)(?=\.[a-z0-9]+$)/i;
const SCHEME_WORD = /\b(light|dark)\b/i;

/** Which appearance a screenshot is, by its name or caption; null when neither says. */
function schemeOf(shot: DesignShot): 'Light' | 'Dark' | null {
  const said = shot.name.match(SCHEME)?.[1] ?? shot.caption?.match(SCHEME_WORD)?.[1];
  return said ? (said.toLowerCase() === 'dark' ? 'Dark' : 'Light') : null;
}

const titled = (name: string) => name.replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ').trim() || name;

/** The screenshots as screens: a light and a dark one of the same name paired, in the order they were handed over. */
export function screensOf(shots: readonly DesignShot[]): DesignScreen[] {
  const screens: DesignScreen[] = [];
  const byName = new Map<string, DesignScreen>();
  for (const shot of shots) {
    const scheme = schemeOf(shot);
    const key = scheme ? shot.name.replace(SCHEME, '').toLowerCase() : `${shot.name}\u0000${screens.length}`;
    const found = scheme ? byName.get(key) : undefined;
    if (found && !found.variants.some((v) => v.label === scheme)) {
      found.variants = [...found.variants, { label: scheme!, shot }].sort((a, b) => (a.label === 'Light' ? -1 : b.label === 'Light' ? 1 : 0));
      continue;
    }
    const caption = shot.caption?.trim().replace(/\s*[·,|–—-]\s*(?:light|dark)\s*$/i, '').trim();
    const screen: DesignScreen = { name: caption || titled(scheme ? shot.name.replace(SCHEME, '') : shot.name), variants: [{ label: scheme ?? 'As drawn', shot }] };
    screens.push(screen);
    if (scheme) byName.set(key, screen);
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
    shots: shots.map((s) => ({ ...s, name: clean(s.name), ...(s.caption ? { caption: clean(s.caption) } : {}) })),
    live: r.live?.kind === 'widget' ? { kind: 'widget', title: clean(r.live.title) } : r.live?.kind === 'browser' ? (keyShapeIn(r.live.url) ? null : r.live) : null,
    machine: r.machine ?? here,
    ...(shotsLeft > 0 ? { shotsLeft: (r.shotsLeft ?? 0) + shotsLeft } : {}),
  };
}
