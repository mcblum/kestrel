// The user's own words, carried by Kestrel to a Design part (issue 145, part 2; design doc, "Design work"). Matt was
// three relays from the designer and each hop paraphrased; the same model asked directly drew it well at once. So what
// the user TYPED in the task goes to the designer verbatim, under "The user said", before the delegating agent's brief,
// which cannot replace or edit it.
//
// Every session started by another session records, at its start, the user's words its starter had then
// (`userSaidOf`: what the starter was itself given, then the starter's own typed messages up to that moment). A
// snapshot, never recomputed, so an orchestrator's later messages about other work do not leak in. Only a Design part
// is shown it; any other child carries it for a designer further down. Bounded, newest kept. Pure and browser-safe.
import type { Attachment } from './attachments.ts';
import type { ChatMessage } from '../core/model.ts';
import { fromElsewhere } from './message-preview.ts';
import { keyShapeIn } from '../connect/setup-record.ts';

/** The most of the user's messages carried: the most recent. */
export const USER_SAID_MESSAGES = 6;
/** The most characters of the user's words carried, all messages together. */
export const USER_SAID_CHARS = 8000;
/** The most images the user attached that are carried, the most recent. */
export const USER_SAID_IMAGES = 6;

/** One message the user typed, as carried. */
export interface SaidMessage {
  /** What they typed, verbatim; only its end is ever cut (`cut`). */
  text: string;
  /** Characters cut off its end to stay within `USER_SAID_CHARS`. */
  cut?: number;
  /** The images they attached to it that are carried, stored with the session holding this (attachments/store.ts). */
  images?: Attachment[];
  /** Images they attached that were left out past `USER_SAID_IMAGES`. */
  dropped?: number;
  /** Images that could not come along to this computer: how many, and the computer they are on. */
  away?: { machine: string; count: number }[];
  /** Other files they attached, by name: not carried. */
  files?: string[];
}

/** The user's words a session holds: what it was given at its start. */
export interface UserSaid {
  /** Oldest first. */
  messages: SaidMessage[];
  /** Earlier messages of the user's that were not carried. */
  left: number;
}

/** A conversation's message, as far as this rule reads it. */
export type SaidSource = Pick<ChatMessage, 'author' | 'text' | 'attachments' | 'byAgent' | 'composed' | 'from' | 'notice'>;

/**
 * Whether the user typed this message: in the user's place, and not a child's brief, work another session sent, a note,
 * a report (`fromElsewhere`, the one rule for what the user did not type), nor Kestrel's own words in their place: a start
 * Kestrel composed, an Autopilot round, a review card's fix (`composed`, which nothing else reads, so they are drawn as before).
 */
export const typedByUser = (m: SaidSource): boolean => m.author === 'you' && !m.notice && !m.composed && !fromElsewhere(m) && (m.text.trim() !== '' || (m.attachments?.length ?? 0) > 0);

/** A typed message as carried, before the bounds. */
function saidOf(m: SaidSource): SaidMessage {
  const all = m.attachments ?? [];
  const images = all.filter((a) => a.kind === 'image');
  const files = all.filter((a) => a.kind !== 'image').map((a) => a.name);
  return { text: m.text, ...(images.length ? { images } : {}), ...(files.length ? { files } : {}) };
}

/** A message cut to `room` characters, its cut counted with any earlier one. */
const cutTo = (m: SaidMessage, room: number): SaidMessage => ({ ...m, text: m.text.slice(0, room), cut: (m.cut ?? 0) + (m.text.length - room) });

/** Its images kept to `room`, the rest counted as dropped. */
function imagesTo(m: SaidMessage, room: number): SaidMessage {
  const images = m.images ?? [];
  if (images.length <= room) return m;
  const { images: _all, ...rest } = m;
  const kept = images.slice(0, room);
  return { ...rest, ...(kept.length ? { images: kept } : {}), dropped: (m.dropped ?? 0) + images.length - room };
}

/** Keeps the newest within the bounds, shown oldest first; what is left out is counted. */
export function boundSaid(messages: readonly SaidMessage[], earlierLeft = 0): UserSaid {
  const kept: SaidMessage[] = [];
  let chars = USER_SAID_CHARS;
  let images = USER_SAID_IMAGES;
  for (let i = messages.length - 1; i >= 0 && kept.length < USER_SAID_MESSAGES && chars > 0; i--) {
    const whole = messages[i]!;
    const m = imagesTo(whole.text.length > chars ? cutTo(whole, chars) : whole, images);
    chars -= m.text.length;
    images -= m.images?.length ?? 0;
    kept.unshift(m);
  }
  return { messages: kept, left: earlierLeft + messages.length - kept.length };
}

/**
 * The user's words a session started now is given: what the starting session was itself given, then what the user
 * typed in its own conversation up to now, within the bounds, newest kept. Deterministic.
 */
export function userSaidOf(given: UserSaid | null | undefined, conversation: readonly SaidSource[]): UserSaid {
  const own = conversation.filter(typedByUser).map(saidOf);
  return boundSaid([...(given?.messages ?? []), ...own], given?.left ?? 0);
}

/** Every image the words carry, in order: what is attached to a Design part's first message. */
export const saidImages = (said: UserSaid | null | undefined): Attachment[] => (said?.messages ?? []).flatMap((m) => m.images ?? []);

/** The same words keeping only these of their images (those copied to the session that holds them); one gone is counted as not carried. */
export function keepingImages(said: UserSaid, kept: readonly Attachment[]): UserSaid {
  const ids = new Set(kept.map((a) => a.id));
  return {
    ...said,
    messages: said.messages.map((m) => {
      if (!m.images?.length) return m;
      const still = m.images.filter((a) => ids.has(a.id));
      const missing = m.images.length - still.length;
      const { images: _old, ...rest } = m;
      return { ...rest, ...(still.length ? { images: still } : {}), ...(missing > 0 ? { dropped: (m.dropped ?? 0) + missing } : {}) };
    }),
  };
}

/** The same words with their images marked as left on `machine`: they did not come along to the next computer. */
export function imagesLeftOn(said: UserSaid, machine: string): UserSaid {
  return {
    ...said,
    messages: said.messages.map((m) => {
      if (!m.images?.length) return m;
      const { images, ...rest } = m;
      return { ...rest, away: [...(m.away ?? []), { machine, count: images.length }] };
    }),
  };
}

// ---- across computers --------------------------------------------------------------------------

/** What stands in a line that looked like a key, which was left out before the words went to another computer. */
export const KEY_LINE_LEFT_OUT = '[Kestrel left out a line here that looked like a key.]';

/** The words as they may leave this computer: each line with a key shape (`KEY_SHAPES`) replaced by a line saying so. */
export function withoutKeyLines(said: UserSaid): UserSaid {
  return {
    ...said,
    messages: said.messages.map((m) => {
      const lines = m.text.split('\n');
      if (!lines.some((line) => keyShapeIn(line) !== null)) return m;
      return { ...m, text: lines.map((line) => (keyShapeIn(line) !== null ? KEY_LINE_LEFT_OUT : line)).join('\n') };
    }),
  };
}

/** The words as `session.start` carries them: the images are sent ahead as pictures, in order, so only their count goes. */
export interface WireSaidMessage {
  text: string;
  cut?: number;
  images?: number;
  dropped?: number;
  away?: { machine: string; count: number }[];
  files?: string[];
}
export interface WireUserSaid {
  messages: WireSaidMessage[];
  left: number;
}

export function toWire(said: UserSaid): WireUserSaid {
  return { left: said.left, messages: said.messages.map(({ images, ...m }) => ({ ...m, ...(images?.length ? { images: images.length } : {}) })) };
}

/** The words a start from another computer carried, with the pictures that arrived for them, in order. */
export function fromWire(wire: WireUserSaid, pictures: readonly Attachment[]): UserSaid {
  let at = 0;
  const messages = wire.messages.map(({ images = 0, ...m }): SaidMessage => {
    const mine = pictures.slice(at, at + images);
    at += images;
    const missing = images - mine.length;
    return { ...m, ...(mine.length ? { images: [...mine] } : {}), ...(missing > 0 ? { dropped: (m.dropped ?? 0) + missing } : {}) };
  });
  // Bounded again: what arrives from another computer is held to the same bounds as what is made here.
  return boundSaid(messages, wire.left);
}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1_000_000;
const isName = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 300;

/** The words a request or a stored record says, checked, or null when they are not in the shape Kestrel sends. */
export function checkWireSaid(raw: unknown): WireUserSaid | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!isCount(r.left) || !Array.isArray(r.messages) || r.messages.length > USER_SAID_MESSAGES) return null;
  let chars = 0;
  const messages: WireSaidMessage[] = [];
  for (const m of r.messages as unknown[]) {
    if (!m || typeof m !== 'object') return null;
    const x = m as Record<string, unknown>;
    // A line marked as left out may make a message a little longer than what was typed.
    if (typeof x.text !== 'string') return null;
    chars += x.text.length;
    if (chars > USER_SAID_CHARS * 2) return null;
    if (x.cut !== undefined && !isCount(x.cut)) return null;
    if (x.images !== undefined && (!isCount(x.images) || x.images > USER_SAID_IMAGES)) return null;
    if (x.dropped !== undefined && !isCount(x.dropped)) return null;
    const away = x.away === undefined ? undefined : Array.isArray(x.away) && x.away.length <= 10 && x.away.every((a) => a && typeof a === 'object' && isName((a as Record<string, unknown>).machine) && isCount((a as Record<string, unknown>).count)) ? (x.away as { machine: string; count: number }[]).map((a) => ({ machine: a.machine, count: a.count })) : null;
    const files = x.files === undefined ? undefined : Array.isArray(x.files) && x.files.length <= 20 && x.files.every(isName) ? [...(x.files as string[])] : null;
    if (away === null || files === null) return null;
    messages.push({ text: x.text, ...(x.cut ? { cut: x.cut as number } : {}), ...(x.images ? { images: x.images as number } : {}), ...(x.dropped ? { dropped: x.dropped as number } : {}), ...(away?.length ? { away } : {}), ...(files?.length ? { files } : {}) });
  }
  return { left: r.left, messages };
}

const isAttachment = (v: unknown): v is Attachment => {
  if (!v || typeof v !== 'object') return false;
  const a = v as Record<string, unknown>;
  return typeof a.id === 'string' && typeof a.name === 'string' && typeof a.mediaType === 'string' && typeof a.size === 'number' && (a.kind === 'image' || a.kind === 'file');
};

/** The words as stored with a session, checked; null when there are none or they are not in the shape Kestrel stores. */
export function sanitizeUserSaid(raw: unknown): UserSaid | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.messages)) return null;
  const images = r.messages.map((m) => (m && typeof m === 'object' && Array.isArray((m as Record<string, unknown>).images) ? ((m as Record<string, unknown>).images as unknown[]).filter(isAttachment) : []));
  const wire = checkWireSaid({ left: r.left, messages: r.messages.map((m, i) => (m && typeof m === 'object' ? { ...(m as object), images: images[i]!.length || undefined } : m)) });
  return wire ? fromWire(wire, images.flat()) : null;
}

// ---- in words ----------------------------------------------------------------------------------

/** The heading the user's words go under in a Design part's first message. */
export const USER_SAID_HEADING = 'The user said';
/** What the heading's block says it is. */
export const USER_SAID_ABOUT = 'What the user typed in this task, word for word, oldest first. Kestrel carries it here itself: nobody has summarized or changed it.';
/** Where the user's words end and the delegating agent's brief begins. */
export const USER_SAID_END = 'That is the end of the user\'s own words. What follows is the brief from the session that delegated this part, in its words.';
/** Where the user's words end when they are the whole of the part (the user sent it from the message box): no brief follows. */
export const USER_SAID_ONLY = 'That is the end of the user\'s own words. The last of them is the part the user sent you; there is no other brief.';
/** When nobody up the chain typed anything (a session started from a ticket, a review or an import). */
export const NOTHING_TYPED = 'The user typed nothing in this task. What follows is the brief from the session that delegated this part, in its words alone.';

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many.replace('#', String(n)));

/** The line saying how many earlier messages were not carried. */
export const leftLine = (n: number): string => plural(n, 'One earlier message from the user is not carried here.', '# earlier messages from the user are not carried here.');
/** The mark at the end of a message that was cut. */
export const cutMark = (n: number): string => `[Cut here by Kestrel: the rest of this message, ${n} ${n === 1 ? 'character' : 'characters'}, is not carried.]`;
/** An image that could not come along: where it is. */
export const awayLine = (count: number, machine: string): string => (count === 1 ? `An image the user attached is on ${machine}.` : `${count} images the user attached are on ${machine}.`);

function messageText(m: SaidMessage, i: number): string {
  const notes: string[] = [];
  const shown = m.images?.length ?? 0;
  if (shown) notes.push(plural(shown, '(The user attached an image to this message; it is attached to this one.)', '(The user attached # images to this message; they are attached to this one, in order.)'));
  for (const a of m.away ?? []) notes.push(`(${awayLine(a.count, a.machine)})`);
  if (m.dropped) notes.push(plural(m.dropped, `(One more image the user attached to it is not carried: at most ${USER_SAID_IMAGES} are.)`, `(# more images the user attached to it are not carried: at most ${USER_SAID_IMAGES} are.)`));
  if (m.files?.length) notes.push(`(The user also attached ${m.files.join(', ')}, not carried here.)`);
  const body = m.cut ? `${m.text}\n${cutMark(m.cut)}` : m.text;
  return [`--- The user's message ${i + 1} ---`, body, ...notes].join('\n');
}

/** The block a Design part's first message carries: the heading, the words, then where they end and the brief begins (`briefFollows`). */
export function userSaidText(said: UserSaid, briefFollows = true): string {
  if (said.messages.length === 0) return `${USER_SAID_HEADING}\n${NOTHING_TYPED}`;
  const parts = [`${USER_SAID_HEADING}\n${USER_SAID_ABOUT}`, ...(said.left ? [leftLine(said.left)] : []), ...said.messages.map(messageText), briefFollows ? USER_SAID_END : USER_SAID_ONLY];
  return parts.join('\n\n');
}
