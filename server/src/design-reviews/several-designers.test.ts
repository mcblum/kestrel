// One design review per conversation, with the screens of every designer in it (design-reviews.ts).
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { designCardText } from '../suggestions/design-kind.ts';
import { DESIGN_ANSWER, DESIGN_KIND, designDraftId, designerIdsOf, mergedPayload, partsOfPayload, sanitizeDesignResult, sliceOf } from '@kestrel/agent-contract/reviews';
import type { Suggestion } from '@kestrel/agent-contract/core';
import { Refused } from '@kestrel/agent-contract/core';
import { designFacts } from '../shared/design-gate.ts';
import { designSessions, world, type World, quiet } from './design-test-support.ts';

designSessions();

describe('one design review per conversation (Matt, 2026-12-21)', () => {
  type Drawing = { key: string; name: string; state: string; designer?: string; comments?: string[] };
  type Part = { designerId: string; title: string; through?: string };
  const SCREENS: Record<string, string[]> = { cart: ['Cart', 'Coupon'], receipt: ['Receipt', 'Refund'] };
  const drawingsOf = (card: Suggestion) => (card.payload.drawings as Drawing[]).map((d) => [d.name, d.state]);
  const partsOf = (card: Suggestion) => (card.payload.designers as Part[] | undefined) ?? [];

  /**
   * The host asks for two designs at once; each designer draws its two screens in light and dark, and after a send-back
   * only the screens its note names, or the screens a later message asks for (`- “Name”` or "Add the Name screen").
   */
  async function twoDesigners(w: World) {
    const which = new WeakMap<object, string>();
    w.codex.script = async (turn) => {
      if (turn.n === 1) which.set(turn.options, turn.text.includes('Draw the cart') ? 'cart' : 'receipt');
      const own = which.get(turn.options)!;
      const added = turn.text.match(/Add the (\w+) screen/)?.[1];
      const asked = turn.n === 1 ? SCREENS[own]! : added ? [added] : SCREENS[own]!.filter((name) => turn.text.includes(`- “${name}”:`));
      for (const name of asked) {
        for (const scheme of ['light', 'dark']) {
          const file = `${name.toLowerCase()}-${scheme}.png`;
          writeFileSync(join(turn.options.directory, file), Buffer.from([0x89, 0x50, 0x4e, 0x47, turn.n]));
          await turn.options.tools.sendFile({ path: file, caption: `${name} · ${scheme}` });
        }
      }
      turn.emit({ type: 'message', id: `${own}${turn.n}`, text: `Drew ${asked.join(', ')}.`, delta: '', done: true });
      turn.emit({ type: 'done', reason: 'complete', tokens: { input: 1000, output: 1 } });
    };
    const heard: string[] = [];
    w.claude.script = async (turn) => {
      if (turn.n === 1) await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Draw the cart', role: 'design' }, { project: 'app', brief: 'Draw the receipt', role: 'design' }] });
      else heard.push(turn.text);
    };
    const session = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Make the shop', permission: 'auto', byUser: true });
    const open = () => w.cards(session.id).filter((c) => c.state === 'open');
    await quiet(() => open().length === 1 && partsOf(open()[0]!).length === 2, 'one review of both designs');
    const designers = (await w.sessions()).filter((s) => s.agent === 'codex');
    const cart = designers.find((s) => s.title.includes('cart'))!;
    const receipt = designers.find((s) => s.title.includes('receipt'))!;
    return { hostId: session.id, heard, open, cart, receipt, card: () => w.cards(session.id).at(-1)! };
  }
  const keyOf = (card: Suggestion, name: string) => (card.payload.drawings as Drawing[]).find((d) => d.name === name)!.key;
  const screen = (w: World, hostId: string, card: Suggestion, decision: Record<string, unknown>) => w.runtime.suggestions.answer(hostId, card.id, 'screen', undefined, undefined, JSON.stringify(decision));
  async function approveAll(w: World, hostId: string, card: () => Suggestion, names?: string[]): Promise<void> {
    for (const d of (card().payload.drawings as Drawing[]).filter((x) => x.state !== 'approved' && (!names || names.includes(x.name)))) await screen(w, hostId, card(), { approve: d.key });
  }

  it('two designers in one conversation give one open card with both designers’ screens; a card of one design stays as it was', async () => {
    const w = await world();
    const { hostId, open, cart, receipt, card } = await twoDesigners(w);
    const all = w.cards(hostId);
    // The first designer's card came first, of one design, in the shape it always had; the second joined it, and the card
    // it replaced is kept as a stub: its facts, without the drawings and screenshots the review carries now.
    expect(all[0]!.payload.designers).toBeUndefined();
    expect(all[0]!.payload).toMatchObject({ designerId: expect.any(String), starterId: hostId, shots: [], through: expect.any(String) });
    expect(all[0]!.payload.drawings).toBeUndefined();
    expect(all.slice(0, -1).every((c) => c.state === 'expired')).toBe(true);
    expect(open()).toHaveLength(1);
    const review = card();
    const first = partsOf(review)[0]!.designerId === cart.id ? cart : receipt;
    expect(partsOf(review).map((p) => p.designerId).sort()).toEqual([cart.id, receipt.id].sort());
    expect(review.payload.designerId).toBe(first.id);
    expect(review.about).toBe(first.id);
    expect(drawingsOf(review).map(([name]) => name).sort()).toEqual(['Cart', 'Coupon', 'Receipt', 'Refund']);
    expect(drawingsOf(review).every(([, state]) => state === 'waiting')).toBe(true);
    expect((review.payload.drawings as Drawing[]).map((d) => d.designer).sort()).toEqual([cart.id, cart.id, receipt.id, receipt.id].sort());
    expect((review.payload.shots as unknown[]).length).toBe(8);
    expect(review.title).toBe(`Look at the design: ${first.title} and 1 more`);
    expect(await w.runtime.designs.refusal(hostId, 'build')).toContain('A design is waiting for the user');
  });

  it('a redraw of one design after screens of the other were approved keeps those approvals and comments', async () => {
    const w = await world();
    const { hostId, open, receipt, card } = await twoDesigners(w);
    await screen(w, hostId, card(), { approve: keyOf(card(), 'Cart'), comments: ['Keep the totals bold.'] });
    const before = card().id;
    await w.runtime.reply(receipt.id, 'Add the Tip screen.', {}, { fromAgent: true, from: { sessionId: hostId, title: 'Make the shop' } as never });
    await quiet(() => card().id !== before && open().length === 1, 'the receipt’s new pass joins the review');
    expect(w.cards(hostId).find((c) => c.id === before)).toMatchObject({ state: 'expired' });
    const review = card();
    expect(Object.fromEntries(drawingsOf(review))).toEqual({ Cart: 'approved', Coupon: 'waiting', Receipt: 'waiting', Refund: 'waiting', Tip: 'waiting' });
    expect((review.payload.drawings as Drawing[]).find((d) => d.name === 'Cart')!.comments).toEqual(['Keep the totals bold.']);
    expect(review.payload.draft).toBe(w.cards(hostId).find((c) => c.id === before)!.payload.draft);
  });

  it('a send-back with notes for one design only relays them to it and wakes the other’s starter as approved; the hold lifts once both are approved', async () => {
    const w = await world();
    const { hostId, heard, cart, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card, ['Cart', 'Receipt', 'Refund']);
    const turns = { cart: w.codex.turns.length };
    await w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, JSON.stringify({ revise: { [keyOf(card(), 'Coupon')]: 'Make the code field wider.' }, approve: [] }));
    await w.runtime.suggestions.idle();
    const answered = w.cards(hostId).find((c) => c.state === 'answered')!;
    expect(answered.payload.notes).toEqual({ [cart.id]: expect.stringContaining('- “Coupon”: Make the code field wider.') });
    expect(answered.line).toContain('being redrawn');
    await quiet(() => heard.some((t) => t.includes(`“${cart.title}” (${cart.id}) back with a note`) && t.includes('- “Coupon”: Make the code field wider.')), 'the cart’s starter hears the notes');
    // Only the cart's designer is asked to redraw; the receipt's starter hears its design was approved.
    await quiet(() => heard.some((t) => t.includes('answered “Looks right”: build on it.') && t.includes(receipt.title)), 'the receipt approved at its starter');
    await quiet(() => w.cards(hostId).filter((c) => c.state === 'open').length === 1, 'the cart’s redraw');
    const told = w.codex.turns.slice(turns.cart).map((t) => t.text);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('- “Coupon”: Make the code field wider.');
    expect(told[0]).toContain('Approved, and must not change: “Cart”.');
    expect(heard.some((t) => t.includes(`“${cart.title}” (${cart.id}) and answered “Looks right”`))).toBe(false);
    // The redraw is the cart's alone: the receipt was answered, so the review is of one design again.
    const redraw = card();
    expect(redraw.payload.designers).toBeUndefined();
    expect(redraw.payload.designerId).toBe(cart.id);
    expect(drawingsOf(redraw)).toEqual([['Cart', 'approved'], ['Coupon', 'revised']]);
    expect(await w.runtime.designs.refusal(hostId, 'build')).toContain(cart.title);
    await approveAll(w, hostId, card);
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    await w.runtime.suggestions.idle();
    expect(await w.runtime.designs.refusal(hostId, 'build')).toBeNull();
    expect(await w.runtime.designs.sentBackNote(cart.id)).toContain('Make the code field wider.');
    expect(await w.runtime.designs.sentBackNote(receipt.id)).toBeNull();
  });

  it('Looks right wakes both starters; an approval that reaches only one opens the card again for the other alone', async () => {
    const w = await world();
    const { hostId, heard, cart, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    const woken: string[] = [];
    w.runtime.delegation.wakeForDesignApproval = async (starter, design) => {
      woken.push(design.id);
      if (design.id === receipt.id) throw new Refused('Mac mini did not answer.');
      return real(starter, design);
    };
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    await w.runtime.suggestions.idle();
    expect(card()).toMatchObject({ state: 'open', line: expect.stringContaining('Mac mini did not answer.') });
    expect(partsOf(card()).find((p) => p.designerId === cart.id)).toMatchObject({ signed: true });
    expect(await w.runtime.designs.refusal(hostId, 'build')).toContain(receipt.title);
    woken.length = 0;
    w.runtime.delegation.wakeForDesignApproval = async (starter, design) => {
      woken.push(design.id);
      return real(starter, design);
    };
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    await w.runtime.suggestions.idle();
    expect(woken).toEqual([receipt.id]);
    expect(card()).toMatchObject({ state: 'answered', answer: 'approve' });
    expect(await w.runtime.designs.refusal(hostId, 'build')).toBeNull();
    await quiet(() => [cart.title, receipt.title].every((title) => heard.some((t) => t.includes('answered “Looks right”: build on it.') && t.includes(title))), 'both starters told');
  });

  // Approves the review with the receipt's starter unreachable: the cart's approval is delivered, the card opens again.
  async function cartHeardReceiptNot(w: World, d: Awaited<ReturnType<typeof twoDesigners>>) {
    await approveAll(w, d.hostId, d.card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    w.runtime.delegation.wakeForDesignApproval = async (starter, design) => {
      if (design.id === d.receipt.id) throw new Refused('Mac mini did not answer.');
      return real(starter, design);
    };
    await w.runtime.suggestions.answer(d.hostId, d.card().id, 'approve');
    await w.runtime.suggestions.idle();
    expect(partsOf(d.card()).find((p) => p.designerId === d.cart.id)).toMatchObject({ signed: true });
    await quiet(() => d.heard.some((t) => t.includes('answered “Looks right”: build on it.') && t.includes(d.cart.title)), 'the cart approved at its starter');
    expect(await w.runtime.designs.holdAmong(d.hostId, new Map([[d.cart.id, 0]]))).toBeNull();
  }

  it('putting away a review after an approval reached one starter keeps that design approved and holds only the rest', async () => {
    const w = await world();
    const d = await twoDesigners(w);
    await cartHeardReceiptNot(w, d);
    await w.runtime.suggestions.dismiss(d.hostId, d.card().id);
    await w.runtime.suggestions.idle();
    expect(d.card()).toMatchObject({ state: 'dismissed' });
    expect(await w.runtime.designs.holdAmong(d.hostId, new Map([[d.cart.id, 0]]))).toBeNull();
    expect((await w.runtime.designs.holdAmong(d.hostId, new Map([[d.receipt.id, 0]])))?.designerId).toBe(d.receipt.id);
    expect(await w.runtime.designs.refusal(d.hostId, 'build')).toContain(d.receipt.title);
  });

  it('cancelling a review after an approval reached one starter tells only the other starter it was cancelled', async () => {
    const w = await world();
    const d = await twoDesigners(w);
    await cartHeardReceiptNot(w, d);
    await w.runtime.suggestions.answer(d.hostId, d.card().id, DESIGN_ANSWER.cancel);
    await w.runtime.suggestions.idle();
    await quiet(() => d.heard.some((t) => t.includes('The user cancelled the design review of') && t.includes(d.receipt.title)), 'the receipt’s starter told');
    expect(d.heard.some((t) => t.includes('The user cancelled the design review of') && t.includes(d.cart.title))).toBe(false);
    // Stored, the cancelled card keeps the delivered approval: the cart approved, the receipt withdrawn.
    expect(d.card()).toMatchObject({ state: 'dismissed', payload: expect.objectContaining({ withdrawn: true, cancelled: true }) });
    expect(designFacts([d.card()]).map((f) => [f.designerId, f.state])).toEqual([[d.cart.id, 'approved'], [d.receipt.id, 'withdrawn']]);
    expect(await w.runtime.designs.holdAmong(d.hostId, new Map([[d.cart.id, 0]]))).toBeNull();
    // The cart's designer archived afterwards: its approval is withdrawn with it.
    expect(await w.runtime.archiveSession(d.cart.id)).toBeNull();
    await quiet(() => designFacts([d.card()]).find((f) => f.designerId === d.cart.id)?.state === 'withdrawn', 'the cart withdrawn');
    expect(designFacts([d.card()]).map((f) => [f.designerId, f.state])).toEqual([[d.cart.id, 'withdrawn'], [d.receipt.id, 'withdrawn']]);
  });

  it('withdrawing one designer keeps the other’s screens on the open review and releases only its hold', async () => {
    const w = await world();
    const { hostId, open, cart, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card, ['Receipt', 'Refund']);
    expect(await w.runtime.archiveSession(cart.id)).toBeNull();
    await quiet(() => card().payload.designers === undefined, 'the cart taken off the review');
    expect(open()).toHaveLength(1);
    expect(card().payload.designerId).toBe(receipt.id);
    expect(drawingsOf(card())).toEqual([['Receipt', 'approved'], ['Refund', 'approved']]);
    expect(card().title).toBe(`Look at the design: ${receipt.title}`);
    // The receipt still holds Build until it is answered; the cart holds nothing.
    expect(await w.runtime.designs.refusal(hostId, 'build')).toContain(receipt.title);
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    await w.runtime.suggestions.idle();
    expect(await w.runtime.designs.refusal(hostId, 'build')).toBeNull();
  });

  it('a report carried again from another computer is a no-op on the review; a newer pass of it joins it', async () => {
    const w = await world();
    const { hostId, open, cart, receipt, card } = await twoDesigners(w);
    const review = card();
    // The second designer's pass: the card's own fields are the first's, so only its part says which pass it shows.
    const part = partsOf(review)[1]!;
    expect(part.designerId).not.toBe(review.payload.designerId);
    expect(part.through).toBeTruthy();
    const carried = { ...sanitizeDesignResult({ ...part, shots: [] })!, machine: 'Mac mini' };
    const count = w.cards(hostId).length;
    expect(await w.runtime.designs.received([carried], hostId)).toEqual([{ result: carried, home: { id: hostId, title: 'Make the shop' } }]);
    expect(w.cards(hostId)).toHaveLength(count);
    expect(card().id).toBe(review.id);
    await w.runtime.designs.received([{ ...carried, through: 'a-later-message', live: { kind: 'widget', title: 'Cart' } }], hostId);
    expect(card().id).not.toBe(review.id);
    expect(open()).toHaveLength(1);
    expect(partsOf(card()).map((p) => p.designerId).sort()).toEqual([cart.id, receipt.id].sort());
    expect(drawingsOf(card()).map(([name]) => name).sort()).toEqual(['Cart', 'Coupon', 'Receipt', 'Refund']);
  });

  it('cancelling the review tells both starters and releases both holds', async () => {
    const w = await world();
    const { hostId, heard, cart, receipt, card } = await twoDesigners(w);
    await w.runtime.suggestions.answer(hostId, card().id, DESIGN_ANSWER.cancel);
    await w.runtime.suggestions.idle();
    expect(card()).toMatchObject({ state: 'dismissed', line: 'Design review cancelled: nothing waits on it' });
    expect(await w.runtime.designs.refusal(hostId, 'build')).toBeNull();
    await quiet(() => [cart.title, receipt.title].every((title) => heard.some((t) => t.includes('The user cancelled the design review of') && t.includes(title))), 'both starters told');
  });

  /** A design carried in from another computer for the host (its card raised here, as a report's `design` is). */
  const remote = (hostId: string, n: number, over: Record<string, unknown> = {}) => ({ designerId: `remote-${n}`, starterId: hostId, title: `Draw the map ${n}`, agent: 'codex' as const, designer: 'Astra', model: 'Codex', shots: [], live: null, spend: null, machine: 'Mac mini', through: `remote-${n}-m1`, ...over });
  const openIn = (w: World, hostId: string) => w.cards(hostId).filter((c) => c.state === 'open');

  it('a send-back never approves a design nobody could see: it stays to decide, on the review again, and keeps its hold', async () => {
    const w = await world();
    const { hostId, card, open } = await twoDesigners(w);
    // A third design with neither a screenshot nor a preview joins the review.
    await w.runtime.designs.received([remote(hostId, 1)], hostId);
    await quiet(() => partsOf(card()).length === 3, 'the third design on the review');
    const woken: string[] = [];
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    w.runtime.delegation.wakeForDesignApproval = async (starter, design) => (woken.push(design.id), real(starter, design));
    await approveAll(w, hostId, card, ['Cart', 'Receipt', 'Refund']);
    await w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, JSON.stringify({ revise: { [keyOf(card(), 'Coupon')]: 'Wider.' }, approve: [] }));
    await w.runtime.suggestions.idle();
    const answered = w.cards(hostId).find((c) => c.state === 'answered')!;
    expect(answered.payload.pending).toEqual(['remote-1']);
    expect(answered.line).toContain('“Draw the map 1” still to decide');
    expect(woken).not.toContain('remote-1');
    // It is on the conversation's one open review again, and holds Build.
    await quiet(() => open().length === 1 && open()[0]!.id !== answered.id, 'the review carried on');
    expect(designerIdsOf(open()[0]!.payload)).toContain('remote-1');
    expect(await w.runtime.designs.refusal(hostId, 'build')).toContain('Draw the map 1');
  });

  it('an approval that fails after a newer review was raised here joins that review: never two open reviews', async () => {
    const w = await world();
    const { hostId, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    let fail: (e: Error) => void = () => undefined;
    w.runtime.delegation.wakeForDesignApproval = (starter, design) => (design.id === receipt.id ? new Promise((_, reject) => { fail = reject; }) : real(starter, design));
    const approved = card();
    await w.runtime.suggestions.answer(hostId, approved.id, 'approve');
    // While the approval is on its way, another design arrives: the approved card is answered, so it gets a card of its own.
    await w.runtime.designs.received([remote(hostId, 2, { live: { kind: 'widget', title: 'Map' } })], hostId);
    await quiet(() => openIn(w, hostId).length === 1, 'the new design’s card');
    fail(new Refused('Mac mini did not answer.'));
    await w.runtime.suggestions.idle();
    const open = openIn(w, hostId);
    expect(open).toHaveLength(1);
    expect(designerIdsOf(open[0]!.payload)).toEqual(['remote-2', receipt.id]);
    expect(w.cards(hostId).find((c) => c.id === approved.id)).toMatchObject({ state: 'answered', line: expect.stringContaining('on the review below') });
    // The receipt was never approved: it still holds its work.
    expect(await w.runtime.designs.holdAmong(hostId, new Map([[receipt.id, 0]]))).toMatchObject({ designerId: receipt.id, state: 'open' });
  });

  it('a thirteenth design joins the review like any other, and holds its starter’s Build until it is answered', async () => {
    const w = await world();
    const { hostId, card } = await twoDesigners(w);
    for (let n = 1; n <= 10; n++) await w.runtime.designs.received([remote(hostId, n, { live: { kind: 'widget', title: `Map ${n}` } })], hostId);
    await quiet(() => partsOf(card()).length === 12, 'twelve designs on the review');
    await w.runtime.designs.received([remote(hostId, 11, { live: { kind: 'widget', title: 'Map 11' } })], hostId);
    expect(openIn(w, hostId)).toHaveLength(1);
    expect(partsOf(card()).map((p) => p.designerId)).toContain('remote-11');
    // It holds the work it was started for until it is answered.
    expect(await w.runtime.designs.holdAmong(hostId, new Map([['remote-11', 0]]))).toMatchObject({ designerId: 'remote-11', state: 'open' });
  });

  it('an approval that fails while a large review is open here still joins it: never a second open review', async () => {
    const w = await world();
    const { hostId, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    let fail: (e: Error) => void = () => undefined;
    w.runtime.delegation.wakeForDesignApproval = (starter, design) => (design.id === receipt.id ? new Promise((_, reject) => { fail = reject; }) : real(starter, design));
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    // Twelve more designs arrive while the approval is on its way: one new review holds them all.
    for (let n = 1; n <= 12; n++) await w.runtime.designs.received([remote(hostId, n, { live: { kind: 'widget', title: `Map ${n}` } })], hostId);
    await quiet(() => openIn(w, hostId).length === 1 && partsOf(openIn(w, hostId)[0]!).length === 12, 'the twelve-design review');
    fail(new Refused('Mac mini did not answer.'));
    await w.runtime.suggestions.idle();
    const open = openIn(w, hostId);
    expect(open).toHaveLength(1);
    expect(designerIdsOf(open[0]!.payload)).toHaveLength(13);
    expect(designerIdsOf(open[0]!.payload)).toContain(receipt.id);
  });

  it('each design keeps when its own pass was raised: a design joining does not bring back a hold the user released', async () => {
    const w = await world();
    const { hostId, cart, receipt, card } = await twoDesigners(w);
    const first = w.cards(hostId)[0]!;
    const firstDesigner = first.payload.designerId as string;
    // Its own pass's time, as its first card kept it (stamped as the pass was raised), not the joined card's.
    const own = typeof first.payload.raisedAt === 'number' ? first.payload.raisedAt : first.createdAt;
    expect((card().payload.designers as { designerId: string; raisedAt: number }[]).find((p) => p.designerId === firstDesigner)!.raisedAt).toBe(own);
    expect(own).toBeLessThan(card().createdAt);
    expect([cart.id, receipt.id]).toContain(firstDesigner);
  });

  it('an approval that fails joins an open review raised in the same millisecond: no time comparison decides it', async () => {
    const w = await world();
    const { hostId, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    let fail: (e: Error) => void = () => undefined;
    w.runtime.delegation.wakeForDesignApproval = (starter, design) => (design.id === receipt.id ? new Promise((_, reject) => { fail = reject; }) : real(starter, design));
    const approved = card();
    await w.runtime.suggestions.answer(hostId, approved.id, 'approve');
    await w.runtime.designs.received([remote(hostId, 1, { live: { kind: 'widget', title: 'Map' } })], hostId);
    await quiet(() => openIn(w, hostId).length === 1, 'the new design’s card');
    // The two cards share a millisecond.
    const other = openIn(w, hostId)[0]!;
    w.runtime.suggestions.replace({ ...other, createdAt: approved.createdAt });
    fail(new Refused('Mac mini did not answer.'));
    await w.runtime.suggestions.idle();
    const open = openIn(w, hostId);
    expect(open).toHaveLength(1);
    expect(open[0]!.id).toBe(other.id);
    expect(designerIdsOf(open[0]!.payload)).toEqual(['remote-1', receipt.id]);
  });

  it('a design taken off after an approval reached only the other settles the review approved: no hold, nobody woken twice', async () => {
    const w = await world();
    const { hostId, cart, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    const woken: string[] = [];
    w.runtime.delegation.wakeForDesignApproval = async (starter, design) => {
      woken.push(design.id);
      if (design.id === receipt.id) throw new Refused('Mac mini did not answer.');
      return real(starter, design);
    };
    await w.runtime.suggestions.answer(hostId, card().id, 'approve');
    await w.runtime.suggestions.idle();
    expect(card()).toMatchObject({ state: 'open' });
    expect(partsOf(card()).find((p) => p.designerId === cart.id)).toMatchObject({ signed: true });
    // The receipt's designer goes: what is left was already approved and heard.
    expect(await w.runtime.archiveSession(receipt.id)).toBeNull();
    await quiet(() => card().state === 'answered', 'the review settled');
    expect(card()).toMatchObject({ state: 'answered', answer: DESIGN_ANSWER.approve, payload: expect.objectContaining({ designerId: cart.id, signed: true }) });
    expect(await w.runtime.designs.refusal(hostId, 'build')).toBeNull();
    expect(woken.filter((id) => id === cart.id)).toHaveLength(1);
  });

  it('a renewal keeps the card it replaces as a small stub; the gate, the redraw count and the note sent back still read across it', async () => {
    const w = await world();
    const { hostId, receipt, cart, card, open } = await twoDesigners(w);
    for (const name of ['Tip', 'Total']) {
      const before = card().id;
      await w.runtime.reply(receipt.id, `Add the ${name} screen.`, {}, { fromAgent: true, from: { sessionId: hostId, title: 'Make the shop' } as never });
      await quiet(() => card().id !== before && open().length === 1, `the ${name} pass`);
    }
    const replaced = w.cards(hostId).filter((c) => c.state === 'expired');
    expect(replaced.length).toBeGreaterThanOrEqual(3);
    const size = (c: Suggestion) => JSON.stringify(c.payload).length;
    for (const c of replaced) {
      expect(c.payload.shots).toEqual([]);
      expect(c.payload.drawings).toBeUndefined();
      expect(size(c)).toBeLessThan(size(card()) / 2);
    }
    // The review still holds Build, and each design's pass is read from its part on the stubs and the review.
    expect(await w.runtime.designs.refusal(hostId, 'build')).toContain('A design is waiting for the user');
    await approveAll(w, hostId, card, ['Cart', 'Receipt', 'Refund', 'Tip', 'Total']);
    await w.runtime.suggestions.answer(hostId, card().id, 'return', undefined, undefined, JSON.stringify({ revise: { [keyOf(card(), 'Coupon')]: 'Taller.' }, approve: [] }));
    await quiet(() => open().length === 1 && drawingsOf(card()).some(([name, state]) => name === 'Coupon' && state === 'revised'), 'the cart’s redraw');
    expect(await w.runtime.designs.sentBackNote(cart.id)).toContain('Taller.');
    // One send-back counted for the cart's starter; the limit (2) is not reached.
    expect(await w.runtime.designs.refusal(hostId, 'design')).toBeNull();
  });

  /** An open review raised beside `card` in the same millisecond, holding these designs of it as they stand. */
  async function twin(w: World, hostId: string, card: Suggestion, ids: string[]): Promise<Suggestion> {
    const slices = ids.map((id) => sliceOf(card.payload, id)!);
    const raised = (await w.runtime.suggestions.raise(hostId, ids[0]!, { kind: DESIGN_KIND, ...mergedPayload(slices), draft: designDraftId(card) }))!;
    w.runtime.suggestions.replace({ ...raised, createdAt: card.createdAt });
    return { ...raised, createdAt: card.createdAt };
  }

  it('an approval that fails while an open review of the same moment already shows every failed design: only the delivery is carried, never a reopen', async () => {
    const w = await world();
    const { hostId, cart, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    const waiting: ((e: Error) => void)[] = [];
    w.runtime.delegation.wakeForDesignApproval = (starter, design) => (design.id === receipt.id ? new Promise((_, reject) => { waiting.push(reject); }) : real(starter, design));
    const approved = card();
    await w.runtime.suggestions.answer(hostId, approved.id, 'approve');
    const other = await twin(w, hostId, approved, [cart.id, receipt.id]);
    await quiet(() => waiting.length === 1, 'the receipt’s delivery under way');
    waiting.shift()!(new Refused('Mac mini did not answer.'));
    await w.runtime.suggestions.idle();
    const open = openIn(w, hostId);
    expect(open.map((c) => c.id)).toEqual([other.id]);
    expect(partsOf(open[0]!).map((p) => [p.designerId, (p as { signed?: true }).signed ?? false])).toEqual([[cart.id, true], [receipt.id, false]]);
    expect(w.cards(hostId).find((c) => c.id === approved.id)).toMatchObject({ state: 'answered', line: expect.stringContaining('on the review below') });
  });

  it('an approval that fails after a newer pass was raised and answered reopens nothing: the newer pass is the one that counts', async () => {
    const w = await world();
    const { hostId, cart, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    const waiting: ((e: Error) => void)[] = [];
    w.runtime.delegation.wakeForDesignApproval = (starter, design) => (design.id === receipt.id ? new Promise((_, reject) => { waiting.push(reject); }) : real(starter, design));
    const approved = card();
    await w.runtime.suggestions.answer(hostId, approved.id, 'approve');
    await quiet(() => waiting.length === 1, 'the receipt’s delivery under way');
    // While it is on its way, a newer pass of both designs is raised here and answered (cancelled): none is open now.
    const slices = [cart.id, receipt.id].map((id) => { const slice = sliceOf(approved.payload, id)!; return { ...slice, part: { ...slice.part, pass: slice.part.pass + 1 } }; });
    const newer = (await w.runtime.suggestions.raise(hostId, cart.id, { kind: DESIGN_KIND, ...mergedPayload(slices), draft: designDraftId(approved) }))!;
    await w.runtime.suggestions.answer(hostId, newer.id, DESIGN_ANSWER.cancel);
    await quiet(() => w.cards(hostId).find((c) => c.id === newer.id)?.state === 'dismissed', 'the newer pass answered');
    expect(openIn(w, hostId)).toEqual([]);
    waiting.shift()!(new Refused('Mac mini did not answer.'));
    await w.runtime.suggestions.idle();
    // The superseded card is not put up for another decision.
    expect(openIn(w, hostId)).toEqual([]);
    expect(w.cards(hostId).find((c) => c.id === approved.id)).toMatchObject({ state: 'answered', line: expect.stringContaining('newer pass') });
  });

  it('an approval that fails after a newer preview-only pass, which keeps the same pass number, reopens nothing', async () => {
    const w = await world();
    const { hostId, cart, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    const waiting: ((e: Error) => void)[] = [];
    w.runtime.delegation.wakeForDesignApproval = (starter, design) => (design.id === receipt.id ? new Promise((_, reject) => { waiting.push(reject); }) : real(starter, design));
    const approved = card();
    await w.runtime.suggestions.answer(hostId, approved.id, 'approve');
    await quiet(() => waiting.length === 1, 'the receipt’s delivery under way');
    // The newer pass hands over only a browser preview: no drawings, so its pass number stays where it was; only its
    // `through` (the designer's later message) and when it was raised tell it apart.
    const later = Date.now() + 1000;
    const slices = [cart.id, receipt.id].map((id) => { const slice = sliceOf(approved.payload, id)!; return { part: { ...slice.part, through: `${id}-later`, raisedAt: later, live: { kind: 'browser' as const, url: 'http://localhost:5173/' } }, drawings: [], shots: [], decisions: {} }; });
    const newer = (await w.runtime.suggestions.raise(hostId, cart.id, { kind: DESIGN_KIND, ...mergedPayload(slices), draft: designDraftId(approved) }))!;
    expect(partsOfPayload(newer.payload).map((p) => p.pass)).toEqual(partsOfPayload(approved.payload).map((p) => p.pass));
    await w.runtime.suggestions.answer(hostId, newer.id, DESIGN_ANSWER.cancel);
    await quiet(() => w.cards(hostId).find((c) => c.id === newer.id)?.state === 'dismissed', 'the newer pass answered');
    waiting.shift()!(new Refused('Mac mini did not answer.'));
    await w.runtime.suggestions.idle();
    expect(openIn(w, hostId)).toEqual([]);
    expect(w.cards(hostId).find((c) => c.id === approved.id)).toMatchObject({ state: 'answered', line: expect.stringContaining('newer pass') });
  });

  it('an approval that fails after a newer pass, while an unrelated review is open: the superseded designs are not added to it', async () => {
    const w = await world();
    const { hostId, cart, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    const waiting: ((e: Error) => void)[] = [];
    w.runtime.delegation.wakeForDesignApproval = (starter, design) => (design.id === receipt.id ? new Promise((_, reject) => { waiting.push(reject); }) : real(starter, design));
    const approved = card();
    await w.runtime.suggestions.answer(hostId, approved.id, 'approve');
    await quiet(() => waiting.length === 1, 'the receipt’s delivery under way');
    const later = Date.now() + 1000;
    const slices = [cart.id, receipt.id].map((id) => { const slice = sliceOf(approved.payload, id)!; return { part: { ...slice.part, through: `${id}-later`, raisedAt: later, live: { kind: 'browser' as const, url: 'http://localhost:5173/' } }, drawings: [], shots: [], decisions: {} }; });
    const newer = (await w.runtime.suggestions.raise(hostId, cart.id, { kind: DESIGN_KIND, ...mergedPayload(slices), draft: designDraftId(approved) }))!;
    await w.runtime.suggestions.answer(hostId, newer.id, DESIGN_ANSWER.cancel);
    await quiet(() => w.cards(hostId).find((c) => c.id === newer.id)?.state === 'dismissed', 'the newer pass answered');
    // An unrelated design arrives and is the conversation's open review.
    await w.runtime.designs.received([remote(hostId, 1, { live: { kind: 'widget', title: 'Map' } })], hostId);
    await quiet(() => openIn(w, hostId).length === 1, 'the unrelated review open');
    const other = openIn(w, hostId)[0]!;
    waiting.shift()!(new Refused('Mac mini did not answer.'));
    await w.runtime.suggestions.idle();
    const open = openIn(w, hostId);
    expect(open.map((c) => c.id)).toEqual([other.id]);
    expect(designerIdsOf(open[0]!.payload)).toEqual(['remote-1']);
    expect(w.cards(hostId).find((c) => c.id === approved.id)).toMatchObject({ state: 'answered', line: expect.stringContaining('newer pass') });
  });

  it('an approval that fails after a newer pass of the design with screens reopens the preview-only rest whole: no removed screen is asked for', async () => {
    const w = await world();
    const { hostId, cart, receipt, card } = await twoDesigners(w);
    // The receipt hands over only a browser preview; the cart keeps its screens.
    const start = card();
    const cartSlice = sliceOf(start.payload, cart.id)!;
    const receiptPart = { ...sliceOf(start.payload, receipt.id)!.part, live: { kind: 'browser' as const, url: 'http://localhost:5173/' } };
    const payload = { ...start.payload, ...mergedPayload([cartSlice, { part: receiptPart, drawings: [], shots: [], decisions: {} }]) };
    w.runtime.suggestions.replace({ ...start, payload, ...designCardText(payload)! });
    await approveAll(w, hostId, card);
    const waiting: ((e: Error) => void)[] = [];
    w.runtime.delegation.wakeForDesignApproval = () => new Promise((_, reject) => { waiting.push(reject); });
    const approved = card();
    expect((approved.payload.drawings as Drawing[]).length).toBeGreaterThan(1);
    await w.runtime.suggestions.answer(hostId, approved.id, 'approve');
    await quiet(() => waiting.length === 1, 'the cart’s delivery under way');
    // A newer pass of the cart is raised and answered meanwhile.
    const newer = (await w.runtime.suggestions.raise(hostId, cart.id, { kind: DESIGN_KIND, ...mergedPayload([{ ...cartSlice, part: { ...cartSlice.part, pass: cartSlice.part.pass + 1 } }]), draft: designDraftId(approved) }))!;
    await w.runtime.suggestions.answer(hostId, newer.id, DESIGN_ANSWER.cancel);
    await quiet(() => w.cards(hostId).find((c) => c.id === newer.id)?.state === 'dismissed', 'the newer pass answered');
    waiting.shift()!(new Refused('Mac mini did not answer.'));
    await quiet(() => waiting.length === 1, 'the receipt’s delivery under way');
    waiting.shift()!(new Refused('Mac mini did not answer.'));
    await w.runtime.suggestions.idle();
    // Reopened as the receipt alone: its preview, none of the cart's screens, no list of designs, and its own title.
    const reopened = openIn(w, hostId);
    expect(reopened.map((c) => c.id)).toEqual([approved.id]);
    expect(reopened[0]!.payload.designerId).toBe(receipt.id);
    expect(reopened[0]!.payload.drawings).toBeUndefined();
    expect(reopened[0]!.payload.designers).toBeUndefined();
    expect(reopened[0]!.payload.shots).toEqual([]);
    expect(reopened[0]!.title).not.toContain('more');
    // Looks right is taken now, with no absent screen to approve first.
    w.runtime.delegation.wakeForDesignApproval = async () => undefined;
    await w.runtime.suggestions.answer(hostId, approved.id, 'approve');
    await w.runtime.suggestions.idle();
    expect(w.cards(hostId).find((c) => c.id === approved.id)).toMatchObject({ state: 'answered', answer: 'approve' });
  });

  it('an approval that fails after a newer pass of one of its designs: only the other design is put up again', async () => {
    const w = await world();
    const { hostId, cart, receipt, card } = await twoDesigners(w);
    await approveAll(w, hostId, card);
    const waiting: ((e: Error) => void)[] = [];
    w.runtime.delegation.wakeForDesignApproval = () => new Promise((_, reject) => { waiting.push(reject); });
    const approved = card();
    await w.runtime.suggestions.answer(hostId, approved.id, 'approve');
    await quiet(() => waiting.length === 1, 'the first delivery under way');
    const slice = sliceOf(approved.payload, receipt.id)!;
    const newer = (await w.runtime.suggestions.raise(hostId, receipt.id, { kind: DESIGN_KIND, ...mergedPayload([{ ...slice, part: { ...slice.part, pass: slice.part.pass + 1 } }]), draft: designDraftId(approved) }))!;
    await w.runtime.suggestions.answer(hostId, newer.id, DESIGN_ANSWER.cancel);
    await quiet(() => w.cards(hostId).find((c) => c.id === newer.id)?.state === 'dismissed', 'the newer pass answered');
    waiting.shift()!(new Refused('Mac mini did not answer.'));
    await quiet(() => waiting.length === 1, 'the second delivery under way');
    waiting.shift()!(new Refused('Mac mini did not answer.'));
    await w.runtime.suggestions.idle();
    const open = openIn(w, hostId);
    expect(open.map((c) => c.id)).toEqual([approved.id]);
    // Left with the cart alone, it is a card of that one design again.
    expect(open[0]!.payload.designerId).toBe(cart.id);
    expect(open[0]!.payload.designers).toBeUndefined();
  });

  it('an approval that fails while an open review of the same moment shows some of the failed designs: the rest move onto it, with what was delivered marked', async () => {
    const w = await world();
    const { hostId, cart, receipt, card } = await twoDesigners(w);
    await w.runtime.designs.received([remote(hostId, 1, { live: { kind: 'widget', title: 'Map' } })], hostId);
    await quiet(() => partsOf(card()).length === 3, 'three designs on the review');
    await approveAll(w, hostId, card);
    const real = w.runtime.delegation.wakeForDesignApproval.bind(w.runtime.delegation);
    const waiting: ((e: Error) => void)[] = [];
    w.runtime.delegation.wakeForDesignApproval = (starter, design) => (design.id === cart.id ? real(starter, design) : new Promise((_, reject) => { waiting.push(reject); }));
    const approved = card();
    await w.runtime.suggestions.answer(hostId, approved.id, 'approve');
    const other = await twin(w, hostId, approved, [cart.id, receipt.id]);
    await quiet(() => waiting.length === 1, 'the receipt’s delivery under way');
    waiting.shift()!(new Refused('Mac mini did not answer.'));
    await quiet(() => waiting.length === 1, 'the map’s delivery under way');
    waiting.shift()!(new Refused('Mac mini did not answer.'));
    await w.runtime.suggestions.idle();
    const open = openIn(w, hostId);
    expect(open.map((c) => c.id)).toEqual([other.id]);
    expect(partsOf(open[0]!).map((p) => [p.designerId, (p as { signed?: true }).signed ?? false])).toEqual([[cart.id, true], [receipt.id, false], ['remote-1', false]]);
  });
});
