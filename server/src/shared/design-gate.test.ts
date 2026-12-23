// The one place a card gates work (issue 145, parts 4 and 5): Build waits for "Looks right", the passes stop after the
// send-backs allowed, and what releases each, read from the design cards alone.
import { describe, expect, it } from 'vitest';
import { designKind } from '../suggestions/design-kind.ts';
import { designFacts, designHold, designHoldAmong, passesStopped, sendBacks, unsignedDesigns } from './design-gate.ts';
import type { Suggestion } from '@kestrel/agent-contract/core';
import { DESIGN_ANSWER, mergedPayload, passDrawings, withParts, type DesignDrawing, type DesignShot } from '@kestrel/agent-contract/reviews';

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

describe('one review of several designs (Matt, 2026-12-21)', () => {
  const shot = (name: string, caption: string): DesignShot => ({ name, caption, sessionId: 'd1', kind: 'raw', ref: `/w/${name}` });
  const sliceFor = (id: string, names: string[], over: Partial<DesignDrawing> = {}) => {
    const shots = names.flatMap((n) => ['light', 'dark'].map((s) => ({ ...shot(`${n.toLowerCase()}-${s}.png`, `${n} · ${s}`), sessionId: 'home', kind: 'attachment' as const, ref: `${id}-${n}-${s}` })));
    const { drawings } = passDrawings(shots, null);
    const part = { designerId: id, starterId: 's1', title: `Design ${id}`, agent: 'codex' as const, designer: 'Astra', model: 'gpt-6.2-astra', live: null, spend: { pass: 1234, total: 1234 }, through: `${id}-m1`, pass: 1 };
    return { part, drawings: drawings.map((d) => ({ ...d, ...over })), shots, decisions: {} };
  };


  it('the gate reads one fact per designer: approved, sent back or held, each on its own', () => {
    const merged = mergedPayload([sliceFor('a', ['Cart']), sliceFor('b', ['Cart']), { ...sliceFor('c', ['Cart']), part: { ...sliceFor('c', ['Cart']).part, starterId: 's2' } }])!;
    const base = { id: 'k1', kind: 'design', sessionId: 'home', createdAt: 5, title: '', reason: '', buttons: [] } as unknown as Suggestion;
    const sentBack = { ...base, state: 'answered', answer: DESIGN_ANSWER.sendBack, payload: { ...merged, notes: { b: 'Wider.' }, unheard: ['c'] } } as Suggestion;
    const facts = designFacts([sentBack]);
    // Within the card, a design approved comes first, so it does not undo the send-back's count.
    expect(facts.map((f) => [f.designerId, f.starterId, f.state])).toEqual([['a', 's1', 'approved'], ['b', 's1', 'returned'], ['c', 's2', 'dismissed']]);
    expect(sendBacks(facts, 's1', null)).toBe(1);
    expect(designHold(facts, 's1', { typedAt: null, checkDesigns: true })?.designerId).toBe('b');
    expect(designHold(facts, 's2', { typedAt: null, checkDesigns: true })?.designerId).toBe('c');
    const open = { ...base, state: 'open', payload: withParts(merged, (p) => (p.designerId === 'a' ? { ...p, signed: true } : p.designerId === 'c' ? { ...p, withdrawn: true } : p)) } as Suggestion;
    expect(designFacts([open]).map((f) => [f.designerId, f.state])).toEqual([['a', 'approved'], ['b', 'open'], ['c', 'withdrawn']]);
    expect(unsignedDesigns(designFacts([open]), new Set(['s1', 's2'])).map((f) => f.designerId)).toEqual(['b']);
    // A card of one design reads as it always did.
    const one = { ...base, state: 'answered', answer: DESIGN_ANSWER.sendBack, payload: mergedPayload([sliceFor('a', ['Cart'])])! } as Suggestion;
    expect(designFacts([one]).map((f) => [f.designerId, f.state])).toEqual([['a', 'returned']]);
  });

  it('weighs each design against its own pass: a design joining later does not bring back a hold released before it', () => {
    // A's card was raised at 10; the user typed in the starter at 15; B joined at 20, A carried onto that card.
    const single = { id: 'k1', kind: 'design', sessionId: 'home', createdAt: 10, title: '', reason: '', buttons: [], state: 'expired', payload: mergedPayload([sliceFor('a', ['Cart'])])! } as unknown as Suggestion;
    const a = sliceFor('a', ['Cart']);
    const b = sliceFor('b', ['Tip']);
    const joined = { ...single, id: 'k2', createdAt: 20, state: 'open', payload: mergedPayload([{ ...a, part: { ...a.part, raisedAt: 10 } }, { ...b, part: { ...b.part, raisedAt: 19 } }])! } as unknown as Suggestion;
    const facts = designFacts([single, joined]);
    expect(facts.map((f) => [f.id, f.designerId, f.at])).toEqual([['k1', 'a', 10], ['k2', 'a', 10], ['k2', 'b', 19]]);
    // A is released by the message typed at 15; B, raised after it, still holds.
    expect(designHold(facts, 's1', { typedAt: 15, checkDesigns: true })?.designerId).toBe('b');
    expect(designHold(facts.filter((f) => f.designerId === 'a'), 's1', { typedAt: 15, checkDesigns: true })).toBeNull();
    // A part given the work at 12 is held only by passes raised since: A's is older.
    expect(designHoldAmong(facts, 's1', { typedAt: null, checkDesigns: true }, new Map([['a', 12]]))).toBeNull();
  });

  it('reads every design of a review, however many: 1,001 pending designs each yield a fact that holds', () => {
    const slices = Array.from({ length: 1001 }, (_, i) => sliceFor(`d${i}`, ['Cart']));
    const payload = JSON.parse(JSON.stringify(mergedPayload(slices))) as Record<string, unknown>;
    const card = { id: 'k1', kind: 'design', sessionId: 'home', createdAt: 5, title: '', reason: '', buttons: [], state: 'open', payload } as unknown as Suggestion;
    const facts = designFacts([card]);
    expect(facts).toHaveLength(1001);
    expect(facts.at(-1)).toMatchObject({ designerId: 'd1000', state: 'open' });
    expect(designHoldAmong(facts, 's1', { typedAt: null, checkDesigns: true }, new Map([['d1000', 0]]))?.designerId).toBe('d1000');
  });

  it('the card’s kind shows every design it is given: none is cut from the stored review', async () => {
    const slices = Array.from({ length: 1001 }, (_, i) => sliceFor(`d${i}`, ['Cart']));
    const kind = designKind({ approve: () => ({ state: 'answered', line: '' }), answered: async () => '' });
    const shown = await kind.propose({} as never, mergedPayload(slices)!);
    expect(shown.type).toBe('show');
    expect(((shown as { draft: { payload: Record<string, unknown> } }).draft.payload.designers as unknown[]).length).toBe(1001);
  });

  it('a review put away after an approval reached one starter keeps that design approved, and holds only the rest', () => {
    const merged = mergedPayload([sliceFor('a', ['Cart']), sliceFor('b', ['Receipt'])])!;
    const payload = withParts(merged, (p) => (p.designerId === 'a' ? { ...p, signed: true } : p));
    const putAway = { id: 'k1', kind: 'design', sessionId: 'home', createdAt: 5, title: '', reason: '', buttons: [], state: 'dismissed', answer: DESIGN_ANSWER.later, payload } as unknown as Suggestion;
    const facts = designFacts([putAway]);
    expect(facts.map((f) => [f.designerId, f.state])).toEqual([['a', 'approved'], ['b', 'dismissed']]);
    expect(designHoldAmong(facts, 's1', on, new Map([['a', 0]]))).toBeNull();
    expect(designHoldAmong(facts, 's1', on, new Map([['b', 0]]))?.designerId).toBe('b');
    // A card of one design whose approval was delivered, put away: approved, as it was on the review.
    const a = sliceFor('a', ['Cart']);
    const one = { ...putAway, payload: mergedPayload([{ ...a, part: { ...a.part, signed: true } }])! } as Suggestion;
    expect(designFacts([one]).map((f) => f.state)).toEqual(['approved']);
    // Cancelled (the whole card marked withdrawn): the delivered design stays approved, the rest is withdrawn.
    const cancelled = { ...putAway, answer: DESIGN_ANSWER.cancel, payload: { ...payload, withdrawn: true, cancelled: true } } as Suggestion;
    expect(designFacts([cancelled]).map((f) => [f.designerId, f.state])).toEqual([['a', 'approved'], ['b', 'withdrawn']]);
    expect(designFacts([{ ...one, answer: DESIGN_ANSWER.cancel, payload: { ...one.payload, withdrawn: true, cancelled: true } } as Suggestion]).map((f) => f.state)).toEqual(['approved']);
    // Cancelled, then its designer gone: withdrawn.
    expect(designFacts([{ ...one, answer: DESIGN_ANSWER.cancel, payload: { ...one.payload, withdrawn: true, cancelled: true, designerGone: true } } as Suggestion]).map((f) => f.state)).toEqual(['withdrawn']);
    expect(designFacts([{ ...cancelled, payload: withParts(cancelled.payload, (p) => (p.designerId === 'a' ? { ...p, withdrawn: true } : p)) } as Suggestion]).map((f) => f.state)).toEqual(['withdrawn', 'withdrawn']);
    // Withdrawn because its designer is gone (not cancelled): withdrawn, signed or not.
    expect(designFacts([{ ...putAway, payload: { ...payload, withdrawn: true } } as Suggestion]).map((f) => f.state)).toEqual(['withdrawn', 'withdrawn']);
    // Unsigned, put away still holds.
    expect(designFacts([{ ...putAway, payload: merged } as Suggestion]).map((f) => f.state)).toEqual(['dismissed', 'dismissed']);
  });

  it('a card come down to one design whose approval was delivered reads approved, and holds nothing', () => {
    const a = sliceFor('a', ['Cart']);
    const payload = mergedPayload([{ ...a, part: { ...a.part, signed: true } }])!;
    expect(payload.signed).toBe(true);
    const card = { id: 'k1', kind: 'design', sessionId: 'home', createdAt: 5, title: '', reason: '', buttons: [], state: 'open', payload } as unknown as Suggestion;
    expect(designFacts([card]).map((f) => f.state)).toEqual(['approved']);
    expect(designHold(designFacts([card]), 's1', { typedAt: null, checkDesigns: true })).toBeNull();
  });
});
