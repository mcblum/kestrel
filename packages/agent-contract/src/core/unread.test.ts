import { describe, expect, it } from 'vitest';
import { isUnread, markSeen, rowDot, sanitizeSeen, seenAll, sessionDot, summaryDot, type Seen } from './unread.ts';
import { REQUEST_CLOSED_LINE } from './held-cards.ts';
import { DEFAULT_PR_WORKFLOW } from '../reviews/pr-workflow.ts';

describe('the dot beside a session', () => {
  it('is yellow while the agent waits for an answer, looked at or not', () => {
    expect(rowDot('attention', 10, undefined)).toBe('needs-you');
    expect(rowDot('attention', 10, 10)).toBe('needs-you');
  });
  it('is green when it finished since the user last looked, and gone once looked at', () => {
    expect(rowDot('done', 10, 5)).toBe('unread');
    expect(rowDot('done', 10, undefined)).toBe('unread');
    expect(rowDot('done', 10, 10)).toBe('none');
    expect(rowDot('interrupted', 12, 10)).toBe('unread');
  });
  it('reads a session against the record, with nothing unread before the first run', () => {
    expect(sessionDot({ id: 'a', state: 'done', updatedAt: 10 }, { a: 5 })).toBe('unread');
    expect(sessionDot({ id: 'a', state: 'done', updatedAt: 10 }, { a: 10 })).toBe('none');
    expect(sessionDot({ id: 'a', state: 'done', updatedAt: 10 }, {})).toBe('unread');
    expect(sessionDot({ id: 'a', state: 'done', updatedAt: 10 }, null)).toBe('none');
  });
  it('goes by activity, so a move, rename or tag does not make a looked-at session green', () => {
    // Moved into a group after it was looked at: updatedAt moved on, activity did not.
    expect(sessionDot({ id: 'a', state: 'done', updatedAt: 20, lastActivityAt: 10 }, { a: 10 })).toBe('none');
    // A turn ended after the look.
    expect(sessionDot({ id: 'a', state: 'done', updatedAt: 30, lastActivityAt: 30 }, { a: 10 })).toBe('unread');
    // Looked at before this rule, when the record held updatedAt: still not green.
    expect(sessionDot({ id: 'a', state: 'done', updatedAt: 20, lastActivityAt: 10 }, { a: 20 })).toBe('none');
  });
  it('is yellow while a finished session holds a card for the user, looked at or not, until it is settled', () => {
    const flow = { choices: DEFAULT_PR_WORKFLOW, index: 0, status: 'working' as const, line: '' };
    const done = { id: 'a', state: 'done' as const, updatedAt: 10 };
    const holding = [
      { prWorkflows: [{ ...flow, awaitingStart: true }] },
      { prWorkflow: { ...flow, awaitingStart: true } },
      { prWorkflows: [{ ...flow, status: 'needs your input' as const, line: 'Resolve the review findings to continue.' }, flow] },
      { prWorkflows: [{ ...flow, status: 'failed' as const, line: 'The checks failed.' }] },
      { openCards: { reviews: [{ reviewerId: 'r', cardId: 'c' }] } },
      { openCards: { suggestions: [{ id: 's', kind: 'factory-gate' }] } },
    ];
    for (const cards of holding) {
      for (const seen of [{}, { a: 10 }, null] as (Seen | null)[]) expect(sessionDot({ ...done, ...cards }, seen)).toBe('needs-you');
      expect(sessionDot({ ...done, ...cards, state: 'running' }, {})).toBe('working');
      expect(sessionDot({ ...done, ...cards, markedComplete: true }, { a: 10 })).toBe('none');
      // Reading it is remembered all the same, for when the card is settled.
      expect(isUnread({ ...done, ...cards }, {})).toBe(true);
      expect(isUnread({ ...done, ...cards }, { a: 10 })).toBe(false);
    }
  });
  it('is not yellow for what only offers something or is over', () => {
    const flow = { choices: DEFAULT_PR_WORKFLOW, index: 1, status: 'working' as const, line: '' };
    for (const cards of [
      { prWorkflows: [flow] },
      { prWorkflows: [{ ...flow, status: 'failed' as const, line: REQUEST_CLOSED_LINE }] },
      { prWorkflows: [{ ...flow, status: 'failed' as const, line: 'The pipeline failed.', mergedAt: 5 }] },
      { openCards: { suggestions: [{ id: 's', kind: 'tag' }, { id: 'old' }], next: 'm', todos: 't' } },
    ]) expect(sessionDot({ id: 'a', state: 'done', updatedAt: 10, ...cards }, { a: 10 })).toBe('none');
  });
  it('shows working while the agent is busy', () => {
    expect(rowDot('running', 10, 3)).toBe('working');
  });
  it('rolls up to a project or group: yellow wins over green', () => {
    expect(summaryDot(['none', 'unread', 'needs-you'])).toBe('needs-you');
    expect(summaryDot(['working', 'unread'])).toBe('unread');
    expect(summaryDot(['working', 'none'])).toBe('none');
  });
});

describe('remembering what was looked at', () => {
  it('records a look and leaves the object alone when nothing changed', () => {
    const seen = markSeen({}, { id: 'a', updatedAt: 9, lastActivityAt: 4 });
    expect(seen).toEqual({ a: 4 });
    expect(markSeen(seen, { id: 'a', updatedAt: 12, lastActivityAt: 4 })).toBe(seen);
  });
  it('treats everything present on first run as looked at', () => {
    expect(seenAll([{ id: 'a', updatedAt: 1 }, { id: 'b', updatedAt: 5, lastActivityAt: 2 }])).toEqual({ a: 1, b: 2 });
  });
  it('keeps only well-formed stored entries, and only for sessions that still exist', () => {
    expect(sanitizeSeen({ a: 1, b: 'x', c: 3 }, new Set(['a']))).toEqual({ a: 1 });
    expect(sanitizeSeen([1, 2])).toEqual({});
    expect(sanitizeSeen(null)).toEqual({});
  });
});
