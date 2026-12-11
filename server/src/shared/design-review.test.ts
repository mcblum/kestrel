// A design card (issue 145, part 3): which answers it offers from what it can show (Matt, 2026-11-30: nobody signs off
// on what they have not seen), the one check on an answer, the screens it pairs, the spend in words, and what leaves
// this computer with a report.
import { describe, expect, it } from 'vitest';
import { DESIGN_ANSWER, designAnswerRefusal, designButtons, designOut, designShows, KEY_LEFT_OUT, previewWithTheme, sanitizeDesignResult, screensOf, showingText, spendOf, spendText, variantShown, type DesignResult, type DesignShot } from './design-review.ts';

const shot = (name: string, caption?: string): DesignShot => ({ name, sessionId: 'd1', kind: 'raw', ref: `/w/${name}`, ...(caption ? { caption } : {}) });

const result = (over: Partial<DesignResult> = {}): DesignResult => ({
  designerId: 'd1',
  title: 'Checkout',
  agent: 'codex',
  designer: 'Astra',
  model: 'gpt-6.2-astra',
  starterId: 's1',
  shots: [shot('checkout-light.png'), shot('checkout-dark.png')],
  live: null,
  spend: { pass: 1234, total: 1234 },
  ...over,
});

const ids = (r: DesignResult) => designButtons(designShows(r)).map((b) => [b.id, b.primary === true]);
const card = (r: DesignResult, paused = false) => ({ payload: { ...r, ...(paused ? { paused: true } : {}) } as Record<string, unknown>, buttons: designButtons(designShows(r), paused) });

describe('the answers a design card offers', () => {
  it('with screenshots: Looks right first, then Send back with a note and Talk to the designer', () => {
    expect(ids(result())).toEqual([['approve', true], ['return', false], ['talk', false]]);
    expect(showingText(result())).toBe('Showing 2 screenshots the designer handed over.');
  });

  it('with no screenshot but a live preview: Talk to the designer first, Looks right as a secondary action, Send back', () => {
    const live = result({ shots: [], live: { kind: 'browser', url: 'http://localhost:5173/checkout' } });
    expect(ids(live)).toEqual([['talk', true], ['approve', false], ['return', false]]);
    expect(showingText(live)).toBe('The designer handed over no screenshot. Open its live preview (http://localhost:5173/checkout).');
  });

  it('with neither: no Looks right at all, Talk first, and the card says to open the designer’s session', () => {
    const none = result({ shots: [] });
    expect(ids(none)).toEqual([['talk', true], ['return', false]]);
    expect(showingText(none)).toBe('The designer handed over no screenshot. Open the designer’s session to see it.');
    expect(showingText(result({ shots: [], noScreen: 'Worker node 1 has no screen.' }))).toBe('Worker node 1 has no screen. Open the designer’s session to see it.');
  });

  it('paused, once the send-backs ran out: Talk to the designer only', () => {
    expect(designButtons('screenshots', true).map((b) => b.id)).toEqual(['talk']);
  });
});

describe('an answer, checked the one way for the window, a phone and the server', () => {
  it('refuses Looks right on a card that could show nothing, with the reason', () => {
    expect(designAnswerRefusal(card(result({ shots: [] })), DESIGN_ANSWER.approve)).toBe('Nothing of this design could be shown here, so it cannot be signed off from this card: open the designer’s session to see it, and answer there.');
    expect(designAnswerRefusal(card(result({ shots: [], live: { kind: 'widget', title: 'Checkout' } })), DESIGN_ANSWER.approve)).toBeNull();
    expect(designAnswerRefusal(card(result()), DESIGN_ANSWER.approve)).toBeNull();
  });

  it('wants a note to send back, no longer than the limit, and has nothing but Talk once paused', () => {
    expect(designAnswerRefusal(card(result()), DESIGN_ANSWER.sendBack, '  ')).toBe('Say what should change: a design is sent back with a note.');
    expect(designAnswerRefusal(card(result()), DESIGN_ANSWER.sendBack, 'x'.repeat(4001))).toBe('The note is longer than 4000 characters.');
    expect(designAnswerRefusal(card(result()), DESIGN_ANSWER.sendBack, 'Calmer.')).toBeNull();
    expect(designAnswerRefusal(card(result(), true), DESIGN_ANSWER.approve)).toBe('That design card has no such answer.');
    expect(designAnswerRefusal(card(result(), true), DESIGN_ANSWER.talk)).toBeNull();
  });
});

describe('the screens of a card', () => {
  it('pairs a light and a dark screenshot of the same name, light first, in the order handed over', () => {
    const screens = screensOf([shot('cart-dark.png'), shot('checkout_light.png'), shot('cart-light.png'), shot('checkout_dark.png'), shot('empty.png', 'Empty cart')]);
    expect(screens.map((s) => [s.name, s.variants.map((v) => v.label)])).toEqual([
      ['cart', ['Light', 'Dark']],
      ['checkout', ['Light', 'Dark']],
      ['Empty cart', ['As drawn']],
    ]);
  });

  it('reads the appearance from a caption when the name does not say', () => {
    expect(screensOf([shot('menu-light.png', 'Sidebar account menu · light')])[0]?.name).toBe('Sidebar account menu');
    expect(screensOf([shot('a.png', 'Checkout, dark')]).map((s) => s.variants[0]!.label)).toEqual(['Dark']);
  });
});

describe('the spend', () => {
  it('is tokens, the first pass alone, a later one with the total', () => {
    expect(spendText(spendOf(18420, 0))).toBe('18,420 tokens');
    expect(spendText(spendOf(18420, 12320))).toBe('6,100 tokens this pass, 18,420 in all');
    expect(spendText(null)).toBe('no token count reported');
    expect(spendOf(10, 50)).toEqual({ pass: 10, total: 10 });
  });
});

describe('a result leaving this computer with a report', () => {
  it('leaves out every text with a key shape, names the computer, and counts the screenshots that could not go', () => {
    const key = `gh${'p_'}${'a'.repeat(30)}`;
    const out = designOut(result({ title: `Uses ${key}`, live: { kind: 'browser', url: `http://localhost:5173/?t=${key}` } }), 'Mac mini', [shot(`${key}.png`)], 1);
    expect(out.title).toBe(KEY_LEFT_OUT);
    expect(out.shots[0]!.name).toBe(KEY_LEFT_OUT);
    expect(out.live).toBeNull();
    expect(out).toMatchObject({ machine: 'Mac mini', shotsLeft: 1, designer: 'Astra' });
  });

  it('is read back only whole: a result naming no designer is nothing', () => {
    expect(sanitizeDesignResult(result())).toMatchObject({ designerId: 'd1', shots: [{ name: 'checkout-light.png' }, { name: 'checkout-dark.png' }] });
    expect(sanitizeDesignResult({ ...result(), designerId: 5 })).toBeNull();
    expect(sanitizeDesignResult(null)).toBeNull();
  });

  it('keeps the appearance picked from one screen to the next, and begins with the one Settings names', () => {
    const both = [{ label: 'Light' }, { label: 'Dark' }];
    const one = [{ label: 'As drawn' }];
    expect(variantShown(both, null, 'light')?.label).toBe('Light');
    expect(variantShown(both, null, 'dark')?.label).toBe('Dark');
    expect(variantShown(both, 'Light', 'dark')?.label).toBe('Light');
    expect(variantShown(one, 'Dark', 'dark')?.label).toBe('As drawn');
    expect(variantShown([], 'Dark', 'dark')).toBeUndefined();
  });

  it('says the appearance on show in the live preview address, replacing one already there', () => {
    expect(previewWithTheme('http://localhost:5173/preview.html?state=note&theme=light#top', 'Dark')).toBe('http://localhost:5173/preview.html?state=note&theme=dark#top');
    expect(previewWithTheme('/src/preview/tides/index.html', 'Light')).toBe('/src/preview/tides/index.html?theme=light');
    expect(previewWithTheme('http://localhost:5173/', 'As drawn')).toBe('http://localhost:5173/');
    expect(previewWithTheme('http://localhost:5173/', undefined)).toBe('http://localhost:5173/');
  });
});
