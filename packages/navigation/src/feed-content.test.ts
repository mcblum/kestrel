import { describe, expect, it } from 'vitest';
import type { ChatMessage, InputCard } from '@kestrel/agent-contract/core';
import { aboutLine } from '@kestrel/agent-contract/core';
import { CARD_WIRE_VERSION } from '@kestrel/agent-contract/factories';
import type { RoundFindings } from '@kestrel/agent-contract/reviews';
import type { FeedPost, FeedSource } from './feed.ts';
import { closingOf, headlineOf, leadOf, postContent, resultExcerpt } from './feed-content.ts';

/** Enough of Markdown to text for these texts; the window gives the real one. */
const plain = (text: string) => text.replace(/^#+\s*/gm, '').replace(/[*`]/g, '').trim();
const msg = (id: string, over: Partial<ChatMessage> = {}): ChatMessage => ({ id, author: 'agent', time: '', text: '', ...over });
const you = msg('u', { author: 'you', text: 'Go', sentAt: 1 });
const card = (over: Partial<InputCard> = {}): InputCard => ({ id: 'c', kind: 'approval', title: 'Run a command', detail: 'rm -rf build', tool: 'Bash', options: [], ...over });
const waiting = (source: FeedSource): FeedPost => ({ type: 'waiting', key: 'k', rev: 'r', sessionId: 's', at: 1, source });
const result: FeedPost = { type: 'result', key: 'k', rev: 'r', sessionId: 's', sessionIds: ['s'], at: 1 };
const session = { title: 'Cleanup', note: '', state: 'done' as const };

describe('cutting an agent’s words', () => {
  it('keeps whole blocks that fit and says nothing was cut', () => {
    expect(leadOf('One **two**.\n\nThree.', plain)).toEqual({ text: 'One **two**.\n\nThree.', whole: true });
  });
  it('cuts between sentences, never inside one, and drops markup it might have split', () => {
    const out = leadOf('First **one. Second** here. Third one. Fourth one.', plain, 400, 2);
    expect(out).toEqual({ text: 'First one. Second here.', whole: false });
  });
  it('stops before a table or code, and says so', () => {
    expect(leadOf('Intro.\n\n```\ncode\n\nmore\n```\n\nAfter.', plain)).toEqual({ text: 'Intro.', whole: false });
    expect(leadOf('```\ncode\n```', plain).text).toBe('');
  });
  it('breaks a single endless sentence at a word and marks the cut', () => {
    expect(leadOf('word '.repeat(400), plain, 50).text).toMatch(/^(word )+word…$/);
  });
  it('takes what was said last before a card', () => {
    expect(closingOf(`${'Long. '.repeat(20)}\n\nThis removes the build folder.`, plain)).toEqual({ text: 'This removes the build folder.', whole: false });
  });
  it('makes a headline only of a sentence that reads as one', () => {
    expect(headlineOf('All tests pass. Nothing else changed.', plain)).toEqual({ headline: 'All tests pass', rest: 'Nothing else changed.' });
    expect(headlineOf('- a\n- b', plain)).toBeNull();
    expect(headlineOf('Here is what changed:\n\n- a', plain)).toBeNull();
    expect(headlineOf(`${'x'.repeat(200)}.`, plain)).toBeNull();
  });
});

describe('what a waiting post says', () => {
  const input = waiting({ type: 'input', cardId: 'c' });
  it('gives a permission the words the agent said before it, and its card', () => {
    const out = postContent(input, [you, msg('a', { text: 'This drops the staging copy. I have not tested a restore.' }), msg('b', { input: card() })], session, plain);
    expect(out).toMatchObject({ kind: 'permission', headline: 'Run a command', context: 'This drops the staging copy. I have not tested a restore.', at: 'b', input: { id: 'c' } });
    expect(out.details).toBeUndefined();
  });
  it('says nothing it was not told: no words, no context', () => {
    const out = postContent(input, [msg('old', { text: 'From an earlier turn.' }), you, msg('b', { input: card() })], session, plain);
    expect(out.context).toBeUndefined();
    expect(out.details).toBeUndefined();
  });
  it('prefers what the agent wrote for the reader, its recap whole', () => {
    const recap = `${'It is risky. '.repeat(60)}End.`;
    const out = postContent(input, [you, msg('n', { next: { recap, headline: 'Drop the staging copy?', details: 'More', replies: [] } }), msg('b', { input: card() })], session, plain);
    expect(out).toMatchObject({ headline: 'Drop the staging copy?', context: recap, details: 'More' });
  });
  it('names a plan by its heading and a question by its words', () => {
    expect(postContent(input, [you, msg('b', { input: card({ markdown: true, title: 'Plan ready', detail: '# Move the lines\n\n1. a' }) })], session, plain)).toMatchObject({ kind: 'plan', headline: 'Move the lines' });
    const long = `Which one? ${'Because. '.repeat(40)}`;
    expect(postContent(input, [you, msg('b', { input: card({ kind: 'question', title: 'Asks', questions: [{ question: 'Where?', options: [] }] }) })], session, plain).headline).toBe('Where?');
    expect(postContent(input, [you, msg('b', { input: card({ kind: 'question', title: 'Asks', questions: [{ question: long, header: 'Place', options: [] }] }) })], session, plain)).toMatchObject({ headline: 'Place', context: long });
  });
  it('has the row’s reason while the conversation is still being read, or no longer has the card', () => {
    const waits = { ...session, note: 'Needs you · Run a command' };
    expect(postContent(input, undefined, waits, plain)).toMatchObject({ kind: 'waiting', headline: 'Run a command' });
    expect(postContent(waiting({ type: 'waiting' }), [], { ...session, note: 'Needs you' }, plain).headline).toBe('Needs you');
  });
  it('asks a next step’s question over its recap', () => {
    expect(postContent(waiting({ type: 'next', messageId: 'n' }), [you, msg('n', { next: { recap: 'Built.', ask: 'Ship it?', replies: ['Ship'] } })], session, plain)).toMatchObject({ kind: 'next-step', headline: 'Ship it?', context: 'Built.' });
  });
  it('gives a failure its reason, and the whole error behind it', () => {
    const out = postContent(waiting({ type: 'failed' }), [you, msg('a', { text: 'Retrying batch 12.' }), msg('e', { notice: 'error', text: 'Timed out\nat line 4' })], { ...session, note: 'Failed · Timed out' }, plain);
    expect(out).toMatchObject({ kind: 'failed', headline: 'Timed out', context: 'Retrying batch 12.', details: 'Timed out\nat line 4', at: 'e' });
  });
  it('gives the end of a review the reviewer’s summary, its findings and the message that ended it', () => {
    const round = { reviewer: 'R', reviewerId: 'r', at: 'v', round: 2, rounds: 2, verdict: 'findings', summary: 'The total can differ.', findings: [], earlier: [] } as unknown as RoundFindings;
    const end = (id: string, state: string, reviewerId = 'r') => msg(id, { reviewEnd: { reviewer: 'R', reviewerId, rounds: 2, state } as unknown as ChatMessage['reviewEnd'] });
    const messages = [you, msg('c', { roundFindings: round }), end('old', 'open'), end('e', 'open'), end('done', 'settled'), end('other', 'open', 'r2')];
    const out = postContent(waiting({ type: 'review', reviewerId: 'r', cardId: 'c' }), messages, session, plain);
    expect(out).toMatchObject({ kind: 'review', context: 'The total can differ.', at: 'c', round: { round: 2 }, ending: { id: 'e' } });
    const unread = postContent(waiting({ type: 'review', reviewerId: 'r', cardId: 'c' }), undefined, session, plain);
    expect(unread.round ?? unread.ending ?? unread.context).toBeUndefined();
  });
  it('drops a reason that only repeats the workflow and stage the card names, and keeps any other', () => {
    const of = (kind: string, payload: Record<string, unknown> = {}) => postContent(waiting({ type: 'suggestion', suggestionId: 'c', kind }), [you, msg('m', { suggestion: { id: 'c', kind, title: 'Publish?', reason: 'Notice · Approve', payload, buttons: [], state: 'open' } as unknown as ChatMessage['suggestion'] })], session, plain);
    expect(of('factory-gate').context).toBeUndefined();
    expect(of('verify').context).toBe('Notice · Approve');
    expect(of('factory-gate').kind).toBe('decision');
    const stage = (mode: string) => of('factory-card', { v: CARD_WIRE_VERSION, mode, runId: 'r', stage: 's', revision: '1', blocks: [], decisions: [] });
    expect([stage('decision').kind, stage('report').kind]).toEqual(['decision', 'report']);
  });
  it('leaves to a card what the card draws itself: a gate’s second paragraph, a report’s counts, a headline’s session', () => {
    const of = (over: Record<string, unknown>) => postContent(waiting({ type: 'suggestion', suggestionId: 'c', kind: String(over.kind) }), [you, msg('m', { suggestion: { id: 'c', payload: {}, buttons: [], state: 'open', ...over } as unknown as ChatMessage['suggestion'] })], session, plain);
    expect(of({ kind: 'factory-gate', title: 'Publish it?\n\nIt goes to every rider.' }).headline).toBe('Publish it?');
    const payload = { verifierId: 'v', authorId: 'a', starterId: 'a', rounds: [{ round: 1, claims: [{ claim: 'It opens', result: 'fails', note: '', shots: [] }], summary: 'It arrives on time.', tokens: 18400, at: 1 }] };
    expect(of({ kind: 'verify', title: 'One claim failed', reason: '0 work · 1 fail. Tried by QA, 18,400 tokens. It arrives on time.', payload }).context).toBe('It arrives on time.');
    const reason = `${aboutLine('Station page')} Showing 2 screenshots.`;
    expect(of({ kind: 'design', title: 'Look at the design: Station page', reason }).context).toBe('Showing 2 screenshots.');
    expect(of({ kind: 'design', title: 'Look at the design', reason }).context).toBe(reason);
  });
});

describe('what a result says', () => {
  it('reads the end of the last turn only', () => {
    expect(postContent(result, [msg('old', { text: 'Old.' }), you, msg('a', { text: 'All 46 stops have names. I replayed the route.' })], session, plain)).toMatchObject({ kind: 'result', headline: 'All 46 stops have names', context: 'I replayed the route.' });
    expect(postContent(result, [msg('old', { text: 'Old.' }), you], session, plain)).toMatchObject({ headline: 'Cleanup' });
  });
  it('keeps a long closing message whole behind More context', () => {
    const text = 'Done. One. Two. Three. Four. Five.';
    expect(postContent(result, [you, msg('a', { text })], session, plain)).toMatchObject({ headline: 'Done', context: 'One. Two. Three.', details: text });
  });
  it('says when it was interrupted or stopped', () => {
    expect(postContent(result, [], { ...session, state: 'interrupted' }, plain).kind).toBe('interrupted');
    expect(postContent(result, [], { ...session, stopped: true }, plain).kind).toBe('stopped');
  });
  it('shows the pictures sent in the turn, not files of another kind', () => {
    const files = [{ path: '/a/x.png', name: 'x.png' }, { path: '/a/y.csv', name: 'y.csv' }];
    expect(postContent(result, [you, ...files.map((file, i) => msg(`f${i}`, { file })), msg('a', { text: 'Done.' })], session, plain).pictures).toEqual([files[0]]);
  });
});

describe('the excerpt of a result under its title', () => {
  const said = (text: string) => resultExcerpt([you, msg('a', { text })], session, plain);
  it('is the opening words as one line', () => {
    expect(said('All **18** tests pass.\n\nThe map keeps\nits pins.')).toBe('All 18 tests pass. The map keeps its pins.');
    expect(said('Done')).toBe('Done.');
    expect(said('Is it right?')).toBe('Is it right?');
  });
  it('is the brief when the agent wrote one', () => {
    const next = { recap: 'Nothing else changed.', headline: 'Pins stay visible', replies: [] };
    expect(resultExcerpt([you, msg('a', { text: 'Words.' }), msg('b', { next })], session, plain)).toBe('Pins stay visible. Nothing else changed.');
  });
  it('is empty when the agent said nothing, and never repeats the title', () => {
    expect(resultExcerpt([], session, plain)).toBe('');
    expect(resultExcerpt([you], session, plain)).toBe('');
    expect(said('Cleanup')).toBe('');
  });
});
