// What a post of the feed says, read from the session's conversation. Pure, and it writes nothing of its own: every
// word is the agent's or the card's. In order of preference: what the agent wrote for the reader (a next step's
// headline, recap and details), what the card says, the agent's latest words before the card or at the end of its turn.
// A text is cut only between sentences or blocks, and a cut one is always whole one click away (`details`).
import type { ChatMessage, FileCard, InputCard, NextStep, SessionView, Suggestion } from '@kestrel/agent-contract/core';
import { reasonBeside, statusOf } from '@kestrel/agent-contract/core';
import { latestRound, sanitizeVerifyReport, VERIFY_KIND, type ReviewEnd, type RoundFindings } from '@kestrel/agent-contract/reviews';
import { asCardPayload, CARD_KIND } from '@kestrel/agent-contract/factories';
import { attentionLine, GATE_KIND } from '@kestrel/agent-contract/sessions';
import type { FeedPost } from './feed.ts';

export type FeedKind = 'permission' | 'question' | 'plan' | 'design' | 'next-step' | 'decision' | 'report' | 'review' | 'failed' | 'request' | 'waiting' | 'result' | 'interrupted' | 'stopped';

export const FEED_KIND_LABEL: Record<FeedKind, string> = {
  permission: 'Permission', question: 'Question', plan: 'Plan', design: 'Design review', 'next-step': 'Next step', decision: 'Decision', report: 'Report', review: 'Review findings',
  failed: 'Failed', request: 'Pull request', waiting: 'Needs you', result: 'Result', interrupted: 'Interrupted', stopped: 'Stopped',
};

export interface PostContent {
  kind: FeedKind;
  headline: string;
  /** Markdown, always in view. */
  context?: string;
  /** Markdown behind More context. */
  details?: string;
  /** The message to open the session at. */
  at?: string;
  input?: InputCard;
  suggestion?: Suggestion;
  next?: NextStep;
  /** The findings a review of the session's work ended with. */
  round?: RoundFindings;
  /** The message saying that review ended, open for the user to decide. */
  ending?: { id: string; end: ReviewEnd };
  /** The pictures the agent sent in the turn, newest last. */
  pictures: FileCard[];
}

/** Markdown to plain text (`markdownToText`, given by the caller: this layer does not reach the conversation's). */
type Plain = (markdown: string) => string;

const HEADLINE_MAX = 140;
const CONTEXT_CHARS = 420;
const CONTEXT_SENTENCES = 3;
/** What an agent says just before it asks permission is short and matters whole: more of it stays in view. */
const ASKING_CHARS = 700;
const ASKING_SENTENCES = 6;

const segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });
const sentencesOf = (text: string): string[] => [...segmenter.segment(text)].map((s) => s.segment);
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The blocks of a Markdown text: paragraphs, lists and fences kept whole. */
function blocksOf(markdown: string): string[] {
  const out: string[] = [];
  let open: string[] = [];
  let fence = '';
  const close = () => {
    if (open.length > 0) out.push(open.join('\n'));
    open = [];
  };
  for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? '';
    if (fence) {
      open.push(line);
      if (mark.startsWith(fence) && line.trim() === mark) { fence = ''; close(); }
    } else if (mark) {
      close();
      fence = mark;
      open.push(line);
    } else if (!line.trim()) close();
    else open.push(line);
  }
  close();
  return out;
}

const isProse = (block: string): boolean => !/^ {0,3}(`{3,}|~{3,}|#{1,6}\s|\|)/.test(block);
const isHeading = (block: string): boolean => /^ {0,3}#{1,6}\s/.test(block);

/** The first sentences of one paragraph, as plain text: a cut may fall inside bold or a link, so none is kept. */
function cutParagraph(block: string, plain: Plain, chars: number, count: number): string {
  const out: string[] = [];
  let used = 0;
  for (const sentence of sentencesOf(oneLine(plain(block)))) {
    if (out.length === count || (out.length > 0 && used + sentence.length > chars)) break;
    out.push(sentence);
    used += sentence.length;
  }
  const text = out.join('').trim();
  if (text.length <= chars) return text;
  const words = text.slice(0, chars);
  return `${words.slice(0, Math.max(words.lastIndexOf(' '), 1)).trimEnd()}…`;
}

const countSentences = (text: string, plain: Plain): number => sentencesOf(oneLine(plain(text))).length;

/** The start of a text that fits: whole blocks, then whole sentences. `whole`: nothing was left out. */
export function leadOf(markdown: string, plain: Plain, chars = CONTEXT_CHARS, count = CONTEXT_SENTENCES): { text: string; whole: boolean } {
  const blocks = blocksOf(markdown);
  const from = blocks.findIndex(isProse);
  if (from < 0) return { text: '', whole: blocks.length === 0 };
  const out: string[] = [];
  let left = chars;
  let sentences = count;
  for (const block of blocks.slice(from)) {
    if (!isProse(block)) break;
    const size = plain(block).length;
    const said = countSentences(block, plain);
    if (size > left || said > sentences) {
      if (out.length === 0) out.push(cutParagraph(block, plain, left, sentences));
      return { text: out.join('\n\n'), whole: false };
    }
    out.push(block);
    left -= size;
    sentences -= said;
  }
  return { text: out.join('\n\n'), whole: out.length === blocks.length };
}

/** The end of a text that fits, block by block: what was said last is about the card that follows it. */
export function closingOf(markdown: string, plain: Plain, chars = ASKING_CHARS, count = ASKING_SENTENCES): { text: string; whole: boolean } {
  const blocks = blocksOf(markdown);
  const out: string[] = [];
  let left = chars;
  let sentences = count;
  for (const block of [...blocks].reverse()) {
    const size = plain(block).length;
    const said = countSentences(block, plain);
    if (!isProse(block) || size > left || said > sentences) break;
    out.unshift(block);
    left -= size;
    sentences -= said;
  }
  if (out.length > 0) return { text: out.join('\n\n'), whole: out.length === blocks.length };
  return { ...leadOf(markdown, plain, chars, count), whole: false };
}

/** The first sentence as a headline when it reads as one, and what follows it; null when it is too long to be one. */
export function headlineOf(markdown: string, plain: Plain): { headline: string; rest: string } | null {
  const blocks = blocksOf(markdown);
  const first = blocks[0];
  if (!first || (!isProse(first) && !isHeading(first))) return null;
  const text = oneLine(plain(first));
  const rest = blocks.slice(1).join('\n\n');
  if (isHeading(first)) return text && text.length <= HEADLINE_MAX ? { headline: text, rest } : null;
  // A list is not a sentence, and neither is a line that introduces one.
  if (/^\s*([-*+]|\d+[.)])\s/.test(first) || /[:,]$/.test(text)) return null;
  const [sentence = '', ...others] = sentencesOf(text);
  const headline = sentence.trim();
  if (!headline || headline.length > HEADLINE_MAX) return null;
  return { headline: headline.replace(/(?<!\.)\.$/, ''), rest: [others.join('').trim(), rest].filter(Boolean).join('\n\n') };
}

type Message = ChatMessage;
const startsTurn = (m: Message): boolean => !m.midTurn && (m.author === 'you' || m.sentAt !== undefined);
const isSaid = (m: Message): boolean => m.author === 'agent' && !m.notice && !m.streaming && m.text.trim() !== '';

/** The messages of the turn `end` is in, up to and with it. */
function turnUpTo(messages: readonly Message[], end: number): readonly Message[] {
  let start = end;
  while (start > 0 && !startsTurn(messages[start]!)) start--;
  return messages.slice(start, end + 1);
}

/** What the agent wrote for the reader in a turn: its next step there, when the user is asked nothing by it. */
const briefIn = (turn: readonly Message[]): NextStep | undefined => turn.findLast((m) => m.next && !m.next.cancelled && m.next.replies.length === 0 && !m.next.ask)?.next;

const PICTURE = /\.(png|jpe?g|gif|webp|svg)$/i;
const picturesIn = (turn: readonly Message[]): FileCard[] => turn.flatMap((m) => (m.file && PICTURE.test(m.file.name) ? [m.file] : []));

interface Told { headline?: string; context?: string; details?: string }

const joined = (...parts: (string | undefined)[]): string | undefined => parts.filter((p) => p?.trim()).join('\n\n') || undefined;

/** A brief as written: its recap is never cut, since what the agent says is risky or untested stands there. */
function toldByBrief(brief: NextStep, plain: Plain): Told {
  if (brief.headline) return { headline: brief.headline, context: brief.recap, ...(brief.details ? { details: brief.details } : {}) };
  const split = headlineOf(brief.recap, plain);
  return { ...(split ? { headline: split.headline, context: split.rest || undefined } : { context: brief.recap }), ...(brief.details ? { details: brief.details } : {}) };
}

/** The agent's own closing message as a headline and its first sentences, the whole of it behind More context when cut. */
function toldByWords(text: string, plain: Plain): Told {
  const split = headlineOf(text, plain);
  const body = split ? split.rest : text;
  const lead = leadOf(body, plain);
  return { ...(split ? { headline: split.headline } : {}), ...(lead.text ? { context: lead.text } : {}), ...(lead.whole ? {} : { details: text }) };
}

/** What the agent said just before a card. */
function toldBefore(turn: readonly Message[], plain: Plain): Told {
  const brief = briefIn(turn);
  if (brief) return { ...(brief.headline ? { headline: brief.headline } : {}), context: brief.recap, ...(brief.details ? { details: brief.details } : {}) };
  const words = turn.slice(0, -1).findLast(isSaid)?.text;
  if (!words) return {};
  const said = closingOf(words, plain);
  return { ...(said.text ? { context: said.text } : {}), ...(said.whole ? {} : { details: words }) };
}

const inputKind = (card: InputCard): FeedKind => (card.markdown ? 'plan' : card.kind === 'question' ? 'question' : 'permission');

/** A plan's own title: its first heading. */
const planTitle = (card: InputCard, plain: Plain): string | undefined => {
  const heading = blocksOf(card.detail).find(isHeading)?.split('\n')[0];
  return heading ? oneLine(plain(heading)) || undefined : undefined;
};

function inputHeadline(card: InputCard, plain: Plain): { headline: string; more?: string } {
  if (card.markdown) return { headline: planTitle(card, plain) ?? card.title };
  if (card.kind !== 'question') return { headline: card.title };
  const questions = card.questions ?? [];
  if (questions.length > 1) return { headline: `${questions.length} questions` };
  const asked = questions[0]?.question ?? card.detail;
  const line = oneLine(plain(asked));
  if (line.length <= HEADLINE_MAX) return { headline: line || card.title };
  return { headline: questions[0]?.header ?? card.title, more: asked };
}

/** The cards that name their workflow and stage themselves, which is all their reason says. */
const SAYS_ITS_FLOW: ReadonlySet<string> = new Set([GATE_KIND, CARD_KIND]);

/** What a card says that its own body, drawn in the post, does not: each fact is there once. */
function besideCard(card: Suggestion): Pick<PostContent, 'headline' | 'context'> {
  // A gate's title is its whole question; what follows the first line is in the card.
  const headline = card.kind === GATE_KIND ? card.title.trim().split('\n')[0]!.trim() : card.title;
  // A verify card draws its counts and who tried them, and not the verifier's summary.
  const report = card.kind === VERIFY_KIND ? sanitizeVerifyReport(card.payload) : null;
  const context = report ? latestRound(report)?.summary : SAYS_ITS_FLOW.has(card.kind) ? undefined : card.reason && reasonBeside(card.reason, headline);
  return { headline, ...(context ? { context } : {}) };
}

const NOTE_KIND = /^(Needs you|Failed)\s*·\s*/;

function waitingContent(post: Extract<FeedPost, { type: 'waiting' }>, messages: readonly Message[], session: Pick<SessionView, 'title' | 'note'>, plain: Plain): PostContent {
  const { source } = post;
  const none = { pictures: [] as FileCard[] };
  if (source.type === 'input' || source.type === 'waiting') {
    const index = source.type === 'input' ? messages.findIndex((m) => m.input?.id === source.cardId) : messages.findLastIndex((m) => m.input && !m.input.resolved);
    const message = messages[index];
    const card = message?.input;
    if (!message || !card) return { ...none, kind: 'waiting', headline: session.note.replace(NOTE_KIND, '') || session.title };
    const turn = turnUpTo(messages, index);
    const told = toldBefore(turn, plain);
    const own = inputHeadline(card, plain);
    return { kind: inputKind(card), headline: told.headline ?? own.headline, context: joined(told.context, own.more), details: told.details, at: message.id, input: card, pictures: picturesIn(turn) };
  }
  if (source.type === 'next') {
    const index = messages.findIndex((m) => m.id === source.messageId);
    const next = messages[index]?.next;
    if (!next) return { ...none, kind: 'next-step', headline: session.title, at: source.messageId };
    const told = next.headline ? { headline: next.headline, context: joined(next.recap, next.ask), details: next.details }
      : next.ask ? { headline: oneLine(plain(next.ask)), context: next.recap, details: next.details } : toldByBrief(next, plain);
    return { kind: 'next-step', headline: told.headline ?? session.title, context: told.context, details: told.details, at: source.messageId, next, pictures: picturesIn(turnUpTo(messages, index)) };
  }
  if (source.type === 'suggestion') {
    const message = messages.find((m) => m.suggestion?.id === source.suggestionId);
    const card = message?.suggestion;
    const kind = source.kind === 'design' ? 'design' : 'decision';
    if (!card) return { ...none, kind, headline: session.title };
    // A stage's report on a card asks for nothing: Done puts it away.
    const reported = card.kind === CARD_KIND && asCardPayload(card.payload)?.mode === 'report';
    return { ...none, kind: reported ? 'report' : kind, ...besideCard(card), at: message!.id, suggestion: card };
  }
  if (source.type === 'review') {
    const round = messages.find((m) => m.id === source.cardId)?.roundFindings;
    const ended = messages.findLast((m) => m.reviewEnd?.state === 'open' && m.reviewEnd.reviewerId === source.reviewerId);
    const said = round?.summary ? leadOf(round.summary, plain) : undefined;
    return { ...none, kind: 'review', headline: 'The review ended with findings open', ...(source.cardId ? { at: source.cardId } : {}), ...(round ? { round } : {}), ...(ended?.id && ended.reviewEnd ? { ending: { id: ended.id, end: ended.reviewEnd } } : {}),
      ...(said?.text ? { context: said.text } : {}), ...(said && !said.whole ? { details: round!.summary } : {}) };
  }
  if (source.type === 'request') return { ...none, kind: 'request', headline: attentionLine(source.attention), context: source.attention.title };
  const index = messages.length - 1;
  const turn = index >= 0 ? turnUpTo(messages, index) : [];
  const error = turn.findLast((m) => m.notice === 'error');
  const reason = session.note.replace(NOTE_KIND, '');
  const words = turn.findLast(isSaid)?.text;
  const said = words ? closingOf(words, plain) : undefined;
  // The row's reason is one line of the error: the whole of it is shown when it says more.
  const more = error && oneLine(error.text) !== oneLine(reason) ? error.text : undefined;
  return { kind: 'failed', headline: reason || session.title, context: joined(said?.text), details: joined(more, said && !said.whole ? words : undefined), at: error?.id, pictures: [] };
}

/** What a finished session says: its brief, else its closing message. */
export function resultContent(messages: readonly Message[], session: Pick<SessionView, 'title' | 'note' | 'state'> & Partial<Pick<SessionView, 'stopped'>>, plain: Plain): PostContent {
  const status = statusOf(session);
  const kind: FeedKind = status === 'interrupted' || status === 'stopped' ? status : 'result';
  const turn = messages.length > 0 ? turnUpTo(messages, messages.length - 1) : [];
  // A brief with replies that was answered or dismissed still says how the turn ended.
  const brief = briefIn(turn) ?? turn.findLast((m) => m.next)?.next;
  const words = turn.findLast(isSaid);
  const told = brief ? toldByBrief(brief, plain) : words ? toldByWords(words.text, plain) : {};
  return { kind, headline: told.headline ?? session.title, context: told.context, details: told.details, at: turn.findLast((m) => m.next)?.id ?? words?.id, pictures: picturesIn(turn) };
}

/**
 * What a finished session said, as one plain line for a preview that has its title already: the words its post in the
 * feed opens with. Empty when the agent said nothing.
 */
export function resultExcerpt(messages: readonly Message[], session: Pick<SessionView, 'title' | 'note' | 'state'> & Partial<Pick<SessionView, 'stopped'>>, plain: Plain): string {
  const { headline, context, at } = resultContent(messages, session, plain);
  const said = at && headline !== session.title ? headline.replace(/(?<![.!?…:])$/, '.') : '';
  return [said, oneLine(plain(context ?? ''))].filter(Boolean).join(' ');
}

/** What a post says, from its session's conversation (`undefined` while it is still being read). */
export function postContent(post: FeedPost, messages: readonly Message[] | undefined, session: Pick<SessionView, 'title' | 'note' | 'state'> & Partial<Pick<SessionView, 'stopped'>>, plain: Plain): PostContent {
  return post.type === 'result' ? resultContent(messages ?? [], session, plain) : waitingContent(post, messages ?? [], session, plain);
}
