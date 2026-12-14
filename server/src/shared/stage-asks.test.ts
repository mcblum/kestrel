import { describe, expect, it } from 'vitest';
import { asksInNextStep, stageAsk } from './stage-asks.ts';

const base = { state: 'done' as const, note: 'Finished · waiting for your next message', ownCard: null, messages: [] };

describe('stageAsk: whether a stage waits on the user, from the rules that already say so', () => {
  it('nothing waits: null', () => {
    expect(stageAsk(base)).toBeNull();
  });

  it('one of Kestrel\'s own cards still open after the turn', () => {
    expect(stageAsk({ ...base, ownCard: 'Start a session in Shop?' })).toBe('Start a session in Shop?');
  });

  it('the session needs the user by the status rule, but a failure is not an ask', () => {
    expect(stageAsk({ ...base, state: 'attention', note: 'Needs you · Allow git push?' })).toBe('Allow git push?');
    expect(stageAsk({ ...base, state: 'attention', note: 'Failed · the agent crashed' })).toBeNull();
  });

  it('a next step the user has not answered: its ask, else its recap', () => {
    expect(stageAsk({ ...base, messages: [{ next: { recap: 'Two ways to fix it.', replies: ['The form', 'The API'] } }] })).toBe('Two ways to fix it.');
    expect(stageAsk({ ...base, messages: [{ next: { recap: 'It looks real.', ask: 'Which browser?', replies: [] } }] })).toBe('Which browser?');
    expect(stageAsk({ ...base, messages: [{ next: { recap: 'Done.', replies: [] } }] })).toBeNull();
    expect(stageAsk({ ...base, messages: [{ next: { recap: 'x', ask: 'Which?', replies: ['a'], done: true } }] })).toBeNull();
  });

  it('a next step with only a recap is not a question', () => {
    expect(asksInNextStep({ next: { recap: 'All done.', replies: [] } })).toBe(false);
  });
});
