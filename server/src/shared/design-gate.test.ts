// The one place a card gates work (issue 145, parts 4 and 5): Build waits for "Looks right", the passes stop after the
// send-backs allowed, and what releases each, read from the design cards alone.
import { describe, expect, it } from 'vitest';
import { designFacts, designHold, designHoldAmong, passesStopped, sendBacks, unsignedDesigns } from './design-gate.ts';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';

let at = 0;
const card = (over: Partial<Suggestion> & { designer?: string; starter?: string; payload?: Record<string, unknown> } = {}): Suggestion => {
  const { designer = 'd1', starter = 's1', payload = {}, ...rest } = over;
  at += 10;
  return { id: `c${at}`, sessionId: 'top', kind: 'design', title: 'Look at the design', buttons: [], state: 'open', createdAt: at, ...rest, payload: { designerId: designer, starterId: starter, title: 'Checkout', ...payload } };
};
const answered = (answer: string, over: Parameters<typeof card>[0] = {}) => card({ ...over, state: 'answered', answer });
const on = { typedAt: null, checkDesigns: true };

describe('Build waits for “Looks right”', () => {
  it('holds while the newest card of a Design part is open, sent back, paused or put away, and not once it is answered Looks right', () => {
    expect(designHold(designFacts([card()]), 's1', on)).toMatchObject({ designerId: 'd1', home: 'top', title: 'Checkout' });
    expect(designHold(designFacts([answered('return')]), 's1', on)).not.toBeNull();
    expect(designHold(designFacts([card({ payload: { paused: true } })]), 's1', on)).not.toBeNull();
    expect(designHold(designFacts([card({ state: 'dismissed' })]), 's1', on)).not.toBeNull();
    expect(designHold(designFacts([answered('return'), answered('approve')]), 's1', on)).toBeNull();
    // Another starter's design holds nothing here.
    expect(designHold(designFacts([card({ starter: 's2' })]), 's1', on)).toBeNull();
  });

  it('holds on any Design part still waiting, the others signed off', () => {
    expect(designHold(designFacts([answered('approve'), card({ designer: 'd2' })]), 's1', on)).toMatchObject({ designerId: 'd2' });
  });

  it('is released by a message the user typed in the session after the card, by its designer being gone, and by the switch', () => {
    const facts = designFacts([card()]);
    expect(designHold(facts, 's1', { typedAt: facts[0]!.at + 1, checkDesigns: true })).toBeNull();
    expect(designHold(facts, 's1', { typedAt: facts[0]!.at - 1, checkDesigns: true })).not.toBeNull();
    expect(designHold(designFacts([card({ state: 'expired' })]), 's1', on)).toBeNull();
    expect(designHold(designFacts([answered('return', { payload: { withdrawn: true } })]), 's1', on)).toBeNull();
    expect(designHold(facts, 's1', { typedAt: null, checkDesigns: false })).toBeNull();
  });
});

describe('the passes stop', () => {
  it('after as many send-backs as the limit since the last Looks right', () => {
    const twice = designFacts([answered('return'), answered('return'), card()]);
    expect(sendBacks(twice, 's1', null)).toBe(2);
    expect(passesStopped(twice, 's1', { typedAt: null, maxPasses: 2 })).toBe(true);
    expect(passesStopped(twice, 's1', { typedAt: null, maxPasses: 3 })).toBe(false);
    expect(sendBacks(designFacts([answered('return'), answered('approve'), answered('return')]), 's1', null)).toBe(1);
  });

  it('start counting again on a card renewed by the user’s own turn with the designer, or a message typed in the session', () => {
    expect(sendBacks(designFacts([answered('return'), answered('return'), answered('return', { payload: { own: true } })]), 's1', null)).toBe(1);
    const facts = designFacts([answered('return'), answered('return')]);
    expect(sendBacks(facts, 's1', facts[1]!.at + 1)).toBe(0);
  });
});

describe('what a report carries while a design below is not signed off', () => {
  it('names each Design part under the reporting sessions whose newest card is not Looks right', () => {
    const facts = designFacts([answered('approve'), card({ designer: 'd2', starter: 's2', payload: { title: 'Cart' } }), card({ designer: 'd3', starter: 'elsewhere' })]);
    expect(unsignedDesigns(facts, new Set(['s1', 's2'])).map((f) => f.title)).toEqual(['Cart']);
  });
});

describe('one piece of work is held only by the designs drawn for it', () => {
  const g = { typedAt: null, checkDesigns: true };

  it('leaves any other design out, whenever its card was raised, and holds for one of its own parts', () => {
    const other = card({ designer: 'd-other' });
    expect(designHold(designFacts([other]), 's1', g)?.id).toBe(other.id);
    expect(designHoldAmong(designFacts([other]), 's1', g, new Map())).toBeNull();
    expect(designHoldAmong(designFacts([other]), 's1', g, new Map([['d-fix', 0]]))).toBeNull();
    const own = card({ designer: 'd-fix' });
    // A card of another part raised after the work's own still holds nothing.
    const late = card({ designer: 'd-other' });
    expect(designHoldAmong(designFacts([other, own, late]), 's1', g, new Map([['d-fix', 0]]))?.id).toBe(own.id);
    expect(designHoldAmong(designFacts([own]), 's1', { ...g, checkDesigns: false }, new Map([['d-fix', 0]]))).toBeNull();
  });

  it('counts an existing part only from when it was asked: its older card stays out, its next one holds', () => {
    const older = card({ designer: 'd1' });
    const asked = older.createdAt + 5;
    expect(designHoldAmong(designFacts([older]), 's1', g, new Map([['d1', asked]]))).toBeNull();
    const result = card({ designer: 'd1' });
    expect(designHoldAmong(designFacts([older, result]), 's1', g, new Map([['d1', asked]]))?.id).toBe(result.id);
  });
});
