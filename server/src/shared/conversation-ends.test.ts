import { describe, expect, it } from 'vitest';
import { drawnInPlace, isOpenDesignReview, isOpenNextStep, linksAtEnd, markedStarts, nextStepAtEnd } from '@kestrel/agent-contract/shared/conversation-ends';

const open = { next: { recap: 'Done.', ask: 'Post it?', replies: ['Post', 'Keep local'] } };
const spent = { next: { ...open.next, done: true } };
const recapOnly = { next: { recap: 'Done.', replies: [] } };
const text = {};

describe('a next step is drawn at the end of the turn', () => {
  it('the open one moves to the end once the turn has ended, however much was written after it', () => {
    expect(nextStepAtEnd([text, open, text, text], false)).toBe(1);
    expect(drawnInPlace(open)).toBe(false);
  });
  it('is not drawn at all while the agent is still working', () => {
    expect(nextStepAtEnd([text, open, text], true)).toBeNull();
    expect(drawnInPlace(open)).toBe(false);
  });
  it('keeps a displayed question through background activity but waits for a fresh one', () => {
    const question = { ...open, id: 'question' };
    const starter = { author: 'you' as const, sentAt: 1 };
    expect(nextStepAtEnd([starter, question], true)).toBeNull();
    expect(nextStepAtEnd([{ ...starter, turnEndedAt: 2 }, question], true)).toBe(1);
    expect(nextStepAtEnd([starter, question, { sentAt: 3 }], true)).toBe(1);
    expect(nextStepAtEnd([starter, question, text], true, 'question')).toBe(1);
    expect(nextStepAtEnd([starter, question, { sentAt: 3 }, { ...open, id: 'new' }], true, 'question')).toBeNull();
    expect(nextStepAtEnd([starter, question, starter], true, 'question')).toBeNull();
  });
  it('never raises a stale question across a typed or mid-turn reply when Thinking ends', () => {
    const reply = { author: 'you' as const, text: 'go for it' };
    for (const user of [reply, { ...reply, midTurn: 'sent' }]) {
      const messages = [open, text, user, text];
      expect(nextStepAtEnd(messages, true)).toBeNull();
      expect(nextStepAtEnd(messages, false)).toBeNull();
      expect(nextStepAtEnd([...messages, open], false)).toBe(4);
    }
    const cancelled = { next: { ...spent.next, cancelled: true } };
    expect(nextStepAtEnd([open, cancelled], false)).toBeNull();
    expect(drawnInPlace(cancelled)).toBe(false);
  });
  it('the latest open one wins', () => {
    expect(nextStepAtEnd([open, text, open], false)).toBe(2);
  });
  it('a spent one, or one with no replies, stays where it was sent', () => {
    expect(nextStepAtEnd([text, spent, recapOnly], false)).toBeNull();
    expect([spent, recapOnly, text].map(drawnInPlace)).toEqual([true, true, true]);
    expect(isOpenNextStep(recapOnly)).toBe(false);
  });
});

it('puts a new design review at the foot immediately, with the previous pass left in the transcript', () => {
  const suggestion = { id: 'design-1', sessionId: 'session', kind: 'design', title: 'Design', payload: {}, buttons: [], createdAt: 1 };
  const first = { suggestion: { ...suggestion, state: 'answered' as const } };
  const revision = { suggestion: { ...suggestion, id: 'design-2', state: 'open' as const } };
  const report = { next: undefined, suggestion: undefined };
  const messages = [first, revision, report];
  expect(messages.filter(isOpenDesignReview)).toEqual([revision]);
  expect(messages.filter(drawnInPlace)).toEqual([first, report]);
});

describe('sessions this one started', () => {
  const links = [
    { parentId: 'p', childId: 'marked' },
    { parentId: 'p', childId: 'old-running' },
    { parentId: 'p', childId: 'old-done' },
    { parentId: 'p', childId: 'old-waiting' },
    { parentId: 'p', childId: 'gone' },
    { parentId: 'other', childId: 'x' },
  ];
  const states: Record<string, 'running' | 'done' | 'attention'> = { marked: 'running', 'old-running': 'running', 'old-done': 'done', 'old-waiting': 'attention', x: 'running' };
  const marked = markedStarts([{}, { started: { sessionId: 'marked', kind: 'delegate' } }]);

  it('are marked where they were started', () => {
    expect([...marked]).toEqual(['marked']);
  });
  it('are listed at the end only when they have no mark and are not finished', () => {
    expect(linksAtEnd(links, 'p', marked, (id) => states[id]).map((l) => l.childId)).toEqual(['old-running', 'old-waiting']);
  });
  it('never lists a fork: the user made it, this session did not start it', () => {
    expect(linksAtEnd([{ parentId: 'p', childId: 'old-running', kind: 'fork' as const }], 'p', new Set(), (id) => states[id])).toEqual([]);
  });
});
