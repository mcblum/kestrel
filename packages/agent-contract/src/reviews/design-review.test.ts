// A design card (issue 145, part 3): which answers it offers from what it can show (Matt, 2026-11-30: nobody signs off
// on what they have not seen), the one check on an answer, the screens it pairs, the spend in words, and what leaves
// this computer with a report.
import { describe, expect, it } from 'vitest';
import type { Suggestion } from '../core/suggestions.ts';
import { designerIdsOf, mergedPayload, missingShotsText, partsOfPayload, reviewAnswerRefusal, reviewTitle, sliceOf, withoutDesigner, withParts } from './design-review-parts.ts';
import { approvalCommentCount, approvalCommentsText, draftGoesOn, nextDraftId, RENEWED_LINE, allApproved, decideScreen, decisionCounts, drawingKey, screenDecisionText, screenDrawing, DESIGN_VERSIONS_MAX, readScreenDecision, screenDecisionRefusal, DESIGN_ANSWER, DESIGN_SHOTS_MAX, designAnswerRefusal, drawingCount, drawingsOfPayload, passDrawings, readDecisions, withinShots, sendBackText, designButtons, designOut, designShows, isNewPass, joinedPasses, KEY_LEFT_OUT, previewWithTheme, sanitizeDesignResult, screensOf, shotsWithin, showingText, spendOf, spendText, variantShown, type DesignDrawing, type DesignResult, type DesignShot } from './design-review.ts';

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

  it('pairs files that say their appearance first or in the middle of the name', () => {
    const screens = screensOf([shot('light-field.png', 'Overview → Cluster · light mode'), shot('dark-field.png', 'Overview → Cluster · dark mode'), shot('cluster_dark_wide.png'), shot('cluster_light_wide.png')]);
    expect(screens.map((s) => [s.name, s.variants.map((v) => v.label)])).toEqual([
      ['Overview → Cluster', ['Light', 'Dark']],
      ['cluster wide', ['Light', 'Dark']],
    ]);
  });

  it('pairs by caption when the files do not match, and names the screen without its appearance', () => {
    const screens = screensOf([shot('overview.png', 'Overview Dashboard in light mode · Six computers around Kestrel Connect'), shot('overview-night.png', 'Overview Dashboard in dark mode · Six computers around Kestrel Connect')]);
    expect(screens.map((s) => [s.name, s.variants.map((v) => v.label)])).toEqual([['Overview Dashboard · Six computers around Kestrel Connect', ['Light', 'Dark']]]);
  });

  it('keeps a light or dark word that does not say the appearance, and never pairs two of one appearance', () => {
    expect(screensOf([shot('a-dark.png', 'Dark · Light settings')])[0]?.name).toBe('Dark · Light settings');
    expect(screensOf([shot('highlight.png', 'Highlights')])[0]?.variants[0]?.label).toBe('As drawn');
    expect(screensOf([shot('one-light.png', 'Cart · light mode'), shot('two-light.png', 'Cart · light mode')])).toHaveLength(2);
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

describe('one decision per drawing', () => {
  const three = [shot('empty-light.png', 'Empty · light'), shot('empty-dark.png', 'Empty · dark'), shot('filled-light.png', 'Filled · light'), shot('error-light.png', 'Error · light')];
  const first = passDrawings(three, null);

  it('makes each screen a drawing, light and dark one drawing, all waiting', () => {
    expect(first.drawings.map(({ versions: _v, ...d }) => d)).toEqual([{ key: 'empty', name: 'Empty', state: 'waiting' }, { key: 'filled', name: 'Filled', state: 'waiting' }, { key: 'error', name: 'Error', state: 'waiting' }]);
    expect(first.pass).toBe(1);
    expect(first.drawings[0]!.versions).toEqual([{ pass: 1, shots: [three[0], three[1]] }]);
    expect(first.shots).toHaveLength(4);
  });

  it('reads decisions: a note per drawing to revise, every other approved on the card or with the answer; a plain note is no decisions', () => {
    expect(readDecisions(JSON.stringify({ revise: { error: ' Red. ' }, approve: ['empty', 'filled'] }), first.drawings)).toEqual({ decisions: { empty: 'approved', filled: 'approved', error: { note: 'Red.' } } });
    const onCard = decideScreen(decideScreen(first.drawings, { approve: 'empty' }, 1), { approve: 'filled' }, 1);
    expect(readDecisions(JSON.stringify({ revise: { error: 'Red.' }, whole: ' Calmer. ' }), onCard)).toEqual({ decisions: { empty: 'approved', filled: 'approved', error: { note: 'Red.' } }, whole: 'Calmer.' });
    expect(readDecisions(JSON.stringify({ revise: { error: 'Red.' } }), first.drawings)).toEqual({ problem: '“Empty”, “Filled” are still open: approve each or add a note on each before sending back.' });
    expect(readDecisions('Make it calmer.', first.drawings)).toBeNull();
    // A card of one screen: a note on the whole design is that screen's note (there is nothing else it is about).
    const one = first.drawings.slice(0, 1);
    expect(readDecisions(JSON.stringify({ revise: {}, whole: ' Calmer. ', approve: [] }), one)).toEqual({ decisions: { empty: { note: 'Calmer.' } } });
    // With more than one screen open it still holds the send-back: it names no screen.
    expect(readDecisions(JSON.stringify({ revise: {}, whole: 'Calmer.', approve: [] }), first.drawings)).toMatchObject({ problem: expect.stringContaining('still open') });
    expect(readDecisions('{not json', first.drawings)).toMatchObject({ problem: expect.stringContaining('Answer again') });
    expect(readDecisions(JSON.stringify({ revise: { filled: '' } }), first.drawings)).toMatchObject({ problem: expect.stringContaining('“Filled”') });
  });

  it('words a send-back with each note beside its drawing and the approved ones named', () => {
    const decisions = { empty: 'approved' as const, filled: { note: 'Less padding.' }, error: { note: 'Red.' } };
    const text = sendBackText(first.drawings, decisions);
    expect(text).toContain('Please revise 2 drawings.');
    expect(text).toContain('- “Filled”: Less padding.\n- “Error”: Red.');
    expect(text).toContain('Approved, and must not change: “Empty”. Do not hand it over again.');
    expect(decisionCounts(decisions)).toEqual({ approved: 1, revise: 2 });
    // One drawing: the note alone, as before.
    expect(sendBackText([first.drawings[0]!], { empty: { note: 'Calmer.' } })).toBe('Calmer.');
  });

  it('a redraw replaces only the drawings asked for, which come back revised; approved ones keep their screenshots', () => {
    const decisions = { empty: 'approved' as const, filled: 'approved' as const, error: { note: 'Red.' } };
    const redraw = [shot('error-light.png', 'Error · light')].map((s) => ({ ...s, ref: '/w/2/error-light.png' }));
    const next = passDrawings(redraw, { drawings: first.drawings, decisions, shots: first.shots });
    expect(next.drawings.map((d) => [d.name, d.state, d.revisions ?? 0])).toEqual([['Empty', 'approved', 0], ['Filled', 'approved', 0], ['Error', 'revised', 1]]);
    expect(next.shots.map((s) => s.ref)).toEqual(['/w/empty-light.png', '/w/empty-dark.png', '/w/filled-light.png', '/w/2/error-light.png']);
    expect(drawingCount(next.drawings)).toEqual({ total: 3, revised: 1 });
  });

  // A pass redrawn with its dark picture handed over before the light one, each captioned by its appearance first
  // ("Dark · Failed run"): the card must read back with the names the pass gave its drawings, or the window approves a
  // screen by a key the card does not have, is refused, and moves between the open screens for ever.
  it('a pair redrawn dark first reads back from its card as the drawing it is: each screen approved is recorded, then Looks right', () => {
    const handed = (name: string, caption: string, id: string): DesignShot => ({ ...shot(name, caption), ref: `/w/${id}/${name}`, handed: id });
    const one = passDrawings([handed('failed.png', 'Dark · Failed run', 'm1'), handed('report.png', 'Dark · Report', 'm2'), handed('running.png', 'Dark · Running', 'm3')], null);
    const decisions = { 'dark · failed run': { note: 'Spacing.' }, 'dark · report': { note: 'A sidebar.' }, 'dark · running': 'approved' as const };
    const redraw = [handed('failed.png', 'Dark · Failed run', 'm4'), handed('failed-light.png', 'Light · Failed run', 'm5'), handed('report.png', 'Dark · Report', 'm6'), handed('report-light.png', 'Light · Report', 'm7')];
    const two = passDrawings(redraw, { drawings: one.drawings, decisions, shots: one.shots, pass: 1 });
    expect(two.drawings.map((d) => [d.key, d.state])).toEqual([['dark · failed run', 'revised'], ['dark · report', 'revised'], ['dark · running', 'approved']]);
    // Every screen on the card, as a window or a phone reads it back from the card's own screenshots, is a drawing on it.
    const r = result({ shots: two.shots });
    let drawings = two.drawings;
    const cardNow = () => ({ payload: { ...r, drawings, pass: two.pass } as Record<string, unknown>, buttons: designButtons(designShows(r)) });
    for (const screen of screensOf(two.shots)) {
      const key = screenDrawing(screen, drawings)?.key ?? drawingKey(screen.name);
      expect(screenDecisionRefusal(cardNow(), screenDecisionText({ approve: key }))).toBeNull();
      drawings = decideScreen(drawings, { approve: key }, two.pass);
    }
    expect(drawings.every((d) => d.state === 'approved')).toBe(true);
    expect(designAnswerRefusal(cardNow(), DESIGN_ANSWER.approve, undefined)).toBeNull();
  });

  it('a card stored with a pair in the other order (light first) still finds each screen’s drawing, by its pictures', () => {
    const handed = (name: string, caption: string, id: string): DesignShot => ({ ...shot(name, caption), ref: `/w/${id}`, handed: id });
    const light = handed('failed-light.png', 'Light · Failed run', 'm5');
    const dark = handed('failed.png', 'Dark · Failed run', 'm4');
    const stored: DesignDrawing = { key: 'dark · failed run', name: 'Dark · Failed run', state: 'revised', versions: [{ pass: 2, shots: [light, dark] }] };
    const [screen] = screensOf([light, dark]);
    expect(screen!.name).toBe('Light · Failed run');
    expect(screenDrawing(screen!, [stored])).toBe(stored);
    // A screen of other pictures is not it.
    expect(screenDrawing(screensOf([handed('other-light.png', 'Light · Other', 'm9')])[0]!, [stored])).toBeUndefined();
    // And the next pass still carries it: an approved drawing is kept even though its card names its pair the other way.
    const next = passDrawings([handed('extra.png', 'Extra', 'm10')], { drawings: [{ ...stored, state: 'approved', approved: 2 }], decisions: { 'dark · failed run': 'approved' }, shots: [light, dark], pass: 2 });
    expect(next.drawings.map((d) => [d.key, d.state])).toEqual([['dark · failed run', 'approved'], ['extra', 'waiting']]);
  });

  // Review round 1, finding 3: the redraw of a screen sent back comes in the other appearance order, so its pair is named
  // from the other caption. It is still that drawing, revised, with its note and its history, never a new waiting screen.
  it('a screen sent back and redrawn with its appearances in the other order is still that drawing, revised, with its history', () => {
    const handed = (name: string, caption: string, id: string): DesignShot => ({ ...shot(name, caption), ref: `/w/${id}/${name}`, handed: id });
    const one = passDrawings([handed('failed.png', 'Dark · Failed run', 'm1'), handed('failed-light.png', 'Light · Failed run', 'm2'), handed('report.png', 'Report', 'm3')], null);
    expect(one.drawings.map((d) => d.key)).toEqual(['dark · failed run', 'report']);
    const decisions = { 'dark · failed run': { note: 'Spacing.' }, report: 'approved' as const };
    const two = passDrawings([handed('failed-light.png', 'Light · Failed run', 'm4'), handed('failed.png', 'Dark · Failed run', 'm5')], { drawings: one.drawings, decisions, shots: one.shots, pass: 1 });
    expect(two.drawings.map((d) => [d.key, d.name, d.state, d.note ?? '', d.versions?.length])).toEqual([
      ['dark · failed run', 'Dark · Failed run', 'revised', 'Spacing.', 2],
      ['report', 'Report', 'approved', '', 1],
    ]);
    // The card reads back each screen as its drawing.
    expect(screensOf(two.shots).map((s) => screenDrawing(s, two.drawings)?.key)).toEqual(['dark · failed run', 'report']);
  });

  // Review round 2, finding 4: a redraw whose file matches one drawing's pair but whose name is another drawing's exactly
  // belongs to the one it is named for; each screen handed over is attached to one drawing only.
  it('a screen named for one drawing is never also taken by another drawing through its file', () => {
    const handed = (name: string, caption: string, id: string): DesignShot => ({ ...shot(name, caption), ref: `/w/${id}/${name}`, handed: id });
    const one = passDrawings([handed('a.png', 'Dark · Alpha', 'm1'), handed('a-light.png', 'Light · Alpha', 'm2'), handed('b-light.png', 'Beta', 'm3')], null);
    expect(one.drawings.map((d) => d.key)).toEqual(['dark · alpha', 'beta']);
    const decisions = { 'dark · alpha': { note: 'Spacing.' }, beta: { note: 'Bigger.' } };
    // Beta redrawn into a file of Alpha's pair name: by its name it is Beta's, and Alpha was not redrawn.
    const two = passDrawings([handed('a-dark.png', 'Beta', 'm4')], { drawings: one.drawings, decisions, shots: one.shots, pass: 1 });
    expect(two.drawings.map((d) => [d.key, d.state, d.versions?.length])).toEqual([['beta', 'revised', 2]]);
    expect(two.drawings.filter((d) => d.versions?.at(-1)?.shots.some((x) => x.handed === 'm4'))).toHaveLength(1);
  });

  // Review round 3, finding 5: a file name is reused for an unrelated screen. Its caption names another screen, so it is
  // a new drawing, never a redraw of the one that used the file before, with that one's note and history.
  it('an unrelated screen handed over in a file another drawing used before is a new drawing', () => {
    const handed = (name: string, caption: string, id: string): DesignShot => ({ ...shot(name, caption), ref: `/w/${id}/${name}`, handed: id });
    const one = passDrawings([handed('view-dark.png', 'Dark · Checkout', 'm1')], null);
    const decisions = { 'dark · checkout': { note: 'Bigger total.' } };
    const two = passDrawings([handed('view-dark.png', 'Dark · New report', 'm2')], { drawings: one.drawings, decisions, shots: one.shots, pass: 1 });
    expect(two.drawings.map((d) => [d.key, d.state, d.versions?.length])).toEqual([['dark · new report', 'waiting', 1]]);
  });

  // Review round 4, finding 5 again: only an appearance label is taken out of a name, never a word of the screen's name,
  // and a file is matched only for a drawing that is a light and dark pair.
  it('standalone screens whose names differ only by a theme word inside the name are different drawings', () => {
    const handed = (name: string, caption: string, id: string): DesignShot => ({ ...shot(name, caption), ref: `/w/${id}/${name}`, handed: id });
    const one = passDrawings([handed('view-dark.png', 'Dark · Light settings', 'm1')], null);
    const decisions = { 'dark · light settings': { note: 'Bigger.' } };
    const two = passDrawings([handed('view-dark.png', 'Dark · Dark settings', 'm2')], { drawings: one.drawings, decisions, shots: one.shots, pass: 1 });
    expect(two.drawings.map((d) => [d.key, d.state, d.versions?.length])).toEqual([['dark · dark settings', 'waiting', 1]]);
    // Even under the same name without its label, a lone picture in a reused file is not a redraw of another lone picture.
    const three = passDrawings([handed('view-dark.png', 'Light · Checkout', 'm3')], { drawings: passDrawings([handed('view-dark.png', 'Dark · Checkout', 'm4')], null).drawings, decisions: { 'dark · checkout': { note: 'Total.' } }, shots: [handed('view-dark.png', 'Dark · Checkout', 'm4')], pass: 1 });
    expect(three.drawings.map((d) => [d.key, d.state])).toEqual([['light · checkout', 'waiting']]);
  });

  it('after a plain note, nothing is carried: the new pass is looked at whole', () => {
    const next = passDrawings([shot('form-light.png')], { drawings: first.drawings, decisions: {}, shots: first.shots });
    expect(next.drawings.map((d) => [d.name, d.state])).toEqual([['form', 'waiting']]);
  });

  it('a pass after a card nobody answered keeps every drawing on it, beside the new one (a 12-screen review is never swallowed by one more screen)', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => shot(`screen-${i + 1}-light.png`));
    const open = passDrawings(twelve, null);
    const next = passDrawings([shot('screen-13-light.png')], { drawings: open.drawings, decisions: {}, shots: open.shots, unanswered: true });
    expect(next.drawings).toHaveLength(13);
    expect(next.drawings.at(-1)).toMatchObject({ name: 'screen 13', state: 'waiting' });
    expect(next.shots.map((s) => s.ref)).toEqual([...twelve, shot('screen-13-light.png')].map((s) => s.ref));
  });

  it('after a card nobody answered, a drawing handed over again replaces its pictures and keeps its place; the rest stand as they were', () => {
    const revisedFirst = { ...first, drawings: first.drawings.map((d) => (d.key === 'filled' ? { ...d, state: 'revised' as const, note: 'Less padding.', revisions: 1 } : d)) };
    const again = [{ ...shot('empty-light.png', 'Empty · light'), ref: '/w/2/empty-light.png' }];
    const next = passDrawings(again, { drawings: revisedFirst.drawings, decisions: {}, shots: first.shots, unanswered: true });
    expect(next.drawings.map((d) => [d.name, d.state, d.note ?? ''])).toEqual([['Empty', 'waiting', ''], ['Filled', 'revised', 'Less padding.'], ['Error', 'waiting', '']]);
    expect(next.shots.map((s) => s.ref)).toEqual(['/w/2/empty-light.png', '/w/filled-light.png', '/w/error-light.png']);
  });

  it('an approved card carries its drawings as approved into a later pass', () => {
    const next = passDrawings([shot('extra-light.png')], { drawings: first.drawings, decisions: allApproved(first.drawings), shots: first.shots });
    expect(next.drawings.map((d) => [d.name, d.state])).toEqual([['Empty', 'approved'], ['Filled', 'approved'], ['Error', 'approved'], ['extra', 'waiting']]);
  });

  it('past the screenshot limit the oldest drawings go whole, never a drawing without its pictures', () => {
    const many = Array.from({ length: DESIGN_SHOTS_MAX / 2 + 1 }, (_, i) => [shot(`s${i}-light.png`), shot(`s${i}-dark.png`)]).flat();
    const out = passDrawings(many, null);
    expect(out.shots).toHaveLength(DESIGN_SHOTS_MAX);
    expect(out.drawings).toHaveLength(DESIGN_SHOTS_MAX / 2);
    expect(out.drawings[0]!.name).toBe('s1');
    for (const d of out.drawings) expect(screensOf(out.shots).some((sc) => sc.name === d.name)).toBe(true);
  });

  it('the one cap never splits a light and dark pair, gathered or read back', () => {
    const many = [shot('first-light.png'), ...Array.from({ length: DESIGN_SHOTS_MAX / 2 }, (_, i) => [shot(`s${i}-light.png`), shot(`s${i}-dark.png`)]).flat()];
    expect(many).toHaveLength(DESIGN_SHOTS_MAX + 1);
    const withPair = [shot('first-light.png'), shot('first-dark.png'), ...many.slice(1, -1)];
    expect(withPair).toHaveLength(DESIGN_SHOTS_MAX + 1);
    const kept = shotsWithin(withPair);
    expect(kept.some((s) => s.name.startsWith('first'))).toBe(false);
    expect(kept).toHaveLength(DESIGN_SHOTS_MAX - 1);
    const read = sanitizeDesignResult({ ...result(), shots: withPair })!;
    expect(read.shots.some((s) => s.name.startsWith('first'))).toBe(false);
  });

  it('a design sent back whole with one note: what comes back is revised with that note, under its old name or a new one', () => {
    const whole = { drawings: first.drawings, decisions: {}, shots: first.shots, wholeNote: 'Make the button larger.' };
    const sameName = passDrawings([shot('form-light.png')], whole).drawings;
    expect(sameName).toEqual([expect.objectContaining({ state: 'revised', note: 'Make the button larger.', revisions: 1 })]);
    const renamed = passDrawings([shot('another-light.png')], whole).drawings;
    expect(renamed).toEqual([expect.objectContaining({ state: 'revised', note: 'Make the button larger.', revisions: 1 })]);
    expect(drawingCount(renamed)).toEqual({ total: 1, revised: 1 });
  });

  it('checks a decisions answer on the card the one way', () => {
    const c = { payload: { ...result(), drawings: first.drawings } as Record<string, unknown>, buttons: designButtons('screenshots') };
    expect(designAnswerRefusal(c, DESIGN_ANSWER.sendBack, JSON.stringify({ revise: {}, approve: ['empty', 'filled', 'error'] }))).toContain('Mark at least one drawing');
    expect(designAnswerRefusal(c, DESIGN_ANSWER.sendBack, JSON.stringify({ revise: { error: 'Red.' } }))).toContain('still open');
    expect(designAnswerRefusal(c, DESIGN_ANSWER.sendBack, JSON.stringify({ revise: { error: 'Red.' }, approve: ['empty', 'filled'] }))).toBeNull();
    // Looks right waits for every screen; a card of one screen, and the final pass, keep one click.
    expect(designAnswerRefusal(c, DESIGN_ANSWER.approve)).toBe('Approve each screen first: “Empty”, “Filled”, “Error” are still open.');
    expect(designAnswerRefusal({ ...c, payload: { ...c.payload, drawings: allDecided(first.drawings) } }, DESIGN_ANSWER.approve)).toBeNull();
    expect(designAnswerRefusal({ ...c, payload: { ...c.payload, drawings: [first.drawings[0]] } }, DESIGN_ANSWER.approve)).toBeNull();
    expect(designAnswerRefusal({ payload: { ...c.payload, finalPass: true }, buttons: designButtons('screenshots', false, true) }, DESIGN_ANSWER.approve)).toBeNull();
    expect(allApproved(first.drawings)).toEqual({ empty: 'approved', filled: 'approved', error: 'approved' });
  });
});

const allDecided = (drawings: readonly DesignDrawing[]) => drawings.reduce((ds, d) => decideScreen(ds, { approve: d.key }, 1), [...drawings] as DesignDrawing[]);

describe('a design review across rounds (design/design-review-rounds)', () => {
  const at = (pass: number, name: string, reply?: string): DesignShot => ({ ...shot(name), ref: `/w/${pass}/${name}`, ...(reply ? { reply } : {}) });
  const firstPass = passDrawings([at(1, 'jobs-light.png'), at(1, 'jobs-dark.png'), at(1, 'detail-light.png')], null);

  it('keeps each drawing’s history across three passes: its pictures, what was sent on each version, and the designer’s reply', () => {
    const sent1 = { jobs: { note: 'Show when each job runs next.' }, detail: 'approved' as const };
    const second = passDrawings([at(2, 'jobs-light.png', 'Each row now shows the next run.'), at(2, 'jobs-dark.png')], { ...firstPass, decisions: sent1, pass: 1 });
    expect(second.pass).toBe(2);
    const jobs2 = second.drawings.find((d) => d.key === 'jobs')!;
    expect(jobs2).toMatchObject({ state: 'revised', note: 'Show when each job runs next.' });
    expect(jobs2.versions).toEqual([
      { pass: 1, shots: [at(1, 'jobs-light.png'), at(1, 'jobs-dark.png')], sent: 'Show when each job runs next.' },
      { pass: 2, shots: [at(2, 'jobs-light.png'), at(2, 'jobs-dark.png')], reply: 'Each row now shows the next run.' },
    ]);
    expect(second.drawings.find((d) => d.key === 'detail')).toMatchObject({ state: 'approved', approved: 1, versions: [{ pass: 1 }] });
    // The third pass: sent back again with a note on the whole design too; earlier notes stay on their own versions.
    const third = passDrawings([at(3, 'jobs-light.png', 'Next run is now in its own column.')], { drawings: second.drawings, decisions: { jobs: { note: 'Put it in its own column.' }, detail: 'approved' }, shots: second.shots, pass: 2, whole: 'Tighter rows.' });
    const jobs3 = third.drawings.find((d) => d.key === 'jobs')!;
    expect(jobs3.versions!.map((v) => [v.pass, v.sent ?? '', v.whole ?? '', v.reply ?? ''])).toEqual([
      [1, 'Show when each job runs next.', '', ''],
      [2, 'Put it in its own column.', 'Tighter rows.', 'Each row now shows the next run.'],
      [3, '', '', 'Next run is now in its own column.'],
    ]);
    expect(jobs3.revisions).toBe(2);
    expect(third.pass).toBe(3);
    // The current pictures are only the newest pass's and the approved one's: old versions live in the history alone.
    expect(third.shots.map((s) => s.ref)).toEqual(['/w/3/jobs-light.png', '/w/1/detail-light.png']);
  });

  it('a version handed over again with the same pictures (a report carried twice) is one version, its reply kept once', () => {
    const open = passDrawings([at(2, 'jobs-light.png', 'Added the next run.')], { ...firstPass, decisions: { jobs: { note: 'Next run?' }, detail: 'approved' }, pass: 1 });
    const again = passDrawings([at(2, 'jobs-light.png', 'Added the next run.')], { drawings: open.drawings, decisions: {}, shots: open.shots, pass: open.pass, unanswered: true });
    const jobs = again.drawings.find((d) => d.key === 'jobs')!;
    expect(jobs.versions!.filter((v) => v.reply)).toHaveLength(1);
    expect(jobs.versions).toHaveLength(2);
    expect(jobs).toMatchObject({ state: 'revised', note: 'Next run?' });
  });

  it('keeps at most the newest versions of a drawing', () => {
    let pass = firstPass;
    for (let n = 2; n < DESIGN_VERSIONS_MAX + 4; n++) pass = passDrawings([at(n, 'jobs-light.png')], { drawings: pass.drawings, decisions: { jobs: { note: `Round ${n}.` }, detail: 'approved' }, shots: pass.shots, pass: pass.pass });
    const jobs = pass.drawings.find((d) => d.key === 'jobs')!;
    expect(jobs.versions).toHaveLength(DESIGN_VERSIONS_MAX);
    expect(jobs.versions!.at(-1)!.pass).toBe(DESIGN_VERSIONS_MAX + 3);
    // Read back from a stored card the same way.
    expect(drawingsOfPayload(pass.drawings)[0]!.versions).toHaveLength(DESIGN_VERSIONS_MAX);
  });

  it('approves a screen on its own, records the version, carries it through a later pass, and reopens it back to where it stood', () => {
    const revised = firstPass.drawings.map((d) => (d.key === 'jobs' ? { ...d, state: 'revised' as const, note: 'Next run?' } : d));
    const approved = decideScreen(revised, { approve: 'jobs' }, 1);
    expect(approved[0]).toMatchObject({ state: 'approved', approved: 1, arrived: 'revised' });
    expect(decideScreen(approved, { reopen: 'jobs' }, 1)[0]).toMatchObject({ state: 'revised', note: 'Next run?' });
    expect(decideScreen(approved, { reopen: 'jobs' }, 1)[0]!.approved).toBeUndefined();
    // Stored and read back (a restart), then carried through a pass nobody answered.
    const stored = drawingsOfPayload(JSON.parse(JSON.stringify(approved)));
    expect(stored[0]).toMatchObject({ state: 'approved', approved: 1, arrived: 'revised' });
    const next = passDrawings([at(2, 'run-light.png')], { drawings: stored, decisions: {}, shots: firstPass.shots, pass: 1, unanswered: true });
    expect(next.drawings.map((d) => [d.key, d.state])).toEqual([['jobs', 'approved'], ['detail', 'waiting'], ['run', 'waiting']]);
    // Carried approved from an earlier pass, reopening makes it wait to be looked at again.
    expect(decideScreen([{ key: 'x', name: 'X', state: 'approved' }], { reopen: 'x' }, 2)[0]!.state).toBe('waiting');
  });

  it('checks a screen decision on the card', () => {
    const c = { payload: { ...result(), drawings: firstPass.drawings } as Record<string, unknown>, buttons: designButtons('screenshots') };
    expect(readScreenDecision('{"approve":"jobs"}')).toEqual({ approve: 'jobs' });
    expect(readScreenDecision('jobs')).toBeNull();
    expect(screenDecisionRefusal(c, '{"approve":"jobs"}')).toBeNull();
    expect(screenDecisionRefusal(c, '{"approve":"nope"}')).toContain('no drawing "nope"');
    expect(screenDecisionRefusal({ ...c, payload: { ...c.payload, paused: true } }, '{"approve":"jobs"}')).toContain('cannot be approved');
    expect(screenDecisionRefusal({ ...c, payload: { ...c.payload, drawings: [] } }, '{"approve":"jobs"}')).toContain('no screens');
  });

  it('sends only this round’s words: the whole-design note once, each drawing’s note, and asks for a reply', () => {
    const drawings = allDecided(firstPass.drawings).map((d) => (d.key === 'jobs' ? { ...d, state: 'revised' as const, note: 'An earlier note.' } : d));
    const text = sendBackText(drawings, { jobs: { note: 'Bigger.' }, detail: 'approved' }, 'Calmer overall.');
    expect(text).toContain('On the whole design: Calmer overall.');
    expect(text).toContain('- “jobs”: Bigger.');
    expect(text).not.toContain('An earlier note.');
    expect(text).toContain('with a short reply saying what you changed');
  });

  it('carries a designer’s reply across computers with a key shape left out', () => {
    const KEY_REPLY = 'Used token ' + 'sk-' + 'ant-api03-' + 'abcdefghijklmnopqrstuvwxyz0123456789';
    const out = designOut(result({ shots: [{ ...shot('a-light.png'), reply: KEY_REPLY }] }), 'Mac mini', [{ ...shot('a-light.png'), reply: KEY_REPLY }], 0);
    expect(out.shots[0]!.reply).toBe(KEY_LEFT_OUT);
    expect(sanitizeDesignResult({ ...result(), shots: [{ ...shot('a-light.png'), reply: 'x'.repeat(5000) }] })!.shots[0]!.reply).toHaveLength(1000);
  });
});

describe('which draft a new design card keeps', () => {
  const card = (state: string, more: Record<string, unknown> = {}) => ({ sessionId: 'home', createdAt: 1, state, payload: { designerId: 'd', draft: 'home.d.first' }, ...more });
  it('goes on from an open, put away or renewed card, or an approval still on its way', () => {
    for (const c of [card('open'), card('dismissed'), card('expired', { line: `${RENEWED_LINE}.` }), card('answered', { answer: 'approve', working: true })]) {
      expect(draftGoesOn(c)).toBe(true);
      expect(nextDraftId([c], 'home', 'd', 'new')).toBe('home.d.first');
    }
  });
  it('starts again after Looks right, a send-back, or a card withdrawn for good, and reads only the newest card', () => {
    for (const c of [card('answered', { answer: 'approve' }), card('answered', { answer: 'return' }), card('expired', { line: 'The designer’s session was archived.' })]) {
      expect(draftGoesOn(c)).toBe(false);
      expect(nextDraftId([c], 'home', 'd', 'new')).toBe('home.d.new');
    }
    expect(nextDraftId([card('dismissed'), card('answered', { answer: 'return', createdAt: 2 })], 'home', 'd', 'new')).toBe('home.d.new');
  });
});

describe('joinedPasses', () => {
  const shot = (name: string, handed: string): DesignShot => ({ name, sessionId: 'd1', kind: 'raw', ref: `/w/${name}`, handed });
  const pass = (through: string, shots: DesignShot[], spend: DesignResult['spend']): DesignResult => ({ designerId: 'd1', starterId: 's1', title: 'Checkout', agent: 'claude', designer: 'Claude', model: '', shots, live: null, spend, through });

  it('is what both handed over, the same hand-over once, with the newer facts and both passes\u2019 spend', () => {
    const older = pass('m1', [shot('a.png', 'h1'), shot('b.png', 'h2')], { pass: 10, total: 10 });
    const joined = joinedPasses(older, pass('m2', [shot('b.png', 'h2'), shot('c.png', 'h3')], { pass: 5, total: 15 }));
    expect(joined.shots.map((s) => s.name)).toEqual(['a.png', 'b.png', 'c.png']);
    expect(joined).toMatchObject({ through: 'm2', spend: { pass: 15, total: 15 } });
    expect(joinedPasses(older, older)).toEqual(older);
    expect(sanitizeDesignResult(JSON.parse(JSON.stringify(joined)))).toEqual(joined);
  });

  it('a drawing handed over in both is there once, as last drawn, with and without a card before it', () => {
    const named = (name: string, handed: string, caption: string): DesignShot => ({ ...shot(name, handed), caption });
    const home = [named('home.png', 'h0', 'Home')];
    const joined = joinedPasses(pass('m1', [named('a.png', 'h1', 'Receipt'), named('c.png', 'h2', 'Cart')], null), pass('m2', [named('b.png', 'h3', 'Receipt')], null));
    expect(joined.shots.map((s) => s.name)).toEqual(['c.png', 'b.png']);
    const first = passDrawings(joined.shots, null);
    expect(first.drawings.map((d) => d.key)).toEqual(['cart', 'receipt']);
    const card = passDrawings(home, null);
    const next = passDrawings(joined.shots, { drawings: card.drawings, shots: card.shots, decisions: {}, pass: 1, unanswered: true });
    expect(next.shots.map((s) => s.name)).toEqual(['home.png', 'c.png', 'b.png']);
    expect(next.drawings.map((d) => d.key)).toEqual(['home', 'cart', 'receipt']);
  });

  it('at the cap keeps what was handed over last, a drawing redrawn at the front included, with and without a card before it', () => {
    const page = (n: number, handed = `h${n}`, scheme = 'light') => shot(`page-${n}-${scheme}.png`, handed);
    const singles = Array.from({ length: DESIGN_SHOTS_MAX }, (_, i) => page(i));
    const joined = joinedPasses(pass('m1', singles, null), pass('m2', [page(0, 'again'), page(99, 'new')], null));
    expect(joined.shots).toHaveLength(DESIGN_SHOTS_MAX);
    expect(joined.shots.map((s) => s.handed)).toEqual([...Array.from({ length: DESIGN_SHOTS_MAX - 2 }, (_, i) => `h${i + 2}`), 'again', 'new']);
    // The same onto a card that already shows them all, still to decide.
    const card = passDrawings(singles, null);
    const next = passDrawings([page(0, 'again'), page(99, 'new')], { drawings: card.drawings, shots: card.shots, decisions: {}, pass: 1, unanswered: true });
    expect(new Set(next.shots.map((s) => s.handed))).toEqual(new Set(joined.shots.map((s) => s.handed)));
    // Pairs go whole.
    const pairs = Array.from({ length: DESIGN_SHOTS_MAX / 2 }, (_, i) => [page(i, `l${i}`), page(i, `d${i}`, 'dark')]).flat();
    const both = joinedPasses(pass('m1', pairs, null), pass('m2', [page(0, 'l-again'), page(0, 'd-again', 'dark'), page(99, 'new')], null)).shots.map((s) => s.handed);
    expect(both).toHaveLength(DESIGN_SHOTS_MAX - 1);
    expect(both.slice(0, 2)).toEqual(['l2', 'd2']);
    expect(both.slice(-3)).toEqual(['l-again', 'd-again', 'new']);
  });

  it('keeps the drawings last handed over through any number of waiting passes, each stored and read back', () => {
    const page = (n: number, handed: string) => shot(`page-${n}.png`, handed);
    const stored = (r: DesignResult) => sanitizeDesignResult(JSON.parse(JSON.stringify(r)))!;
    let waiting = pass('m0', Array.from({ length: DESIGN_SHOTS_MAX }, (_, i) => page(i, `h${i}`)), null);
    // The pages by when each was last handed over, the newest last: what must be left is always the last of these.
    let expected = waiting.shots.map((s) => ({ name: s.name, handed: s.handed }));
    // Page 0 redrawn alone, then a new page, then a mix of redrawn and new ones.
    [[0], [99], [1], [100, 0], [2, 101, 102], [99, 3]].forEach((pages, i) => {
      const shots = pages.map((n) => page(n, `p${i}-${n}`));
      waiting = stored(joinedPasses(waiting, pass(`m${i + 1}`, shots, null)));
      expected = [...expected.filter((e) => !shots.some((s) => s.name === e.name)), ...shots.map((s) => ({ name: s.name, handed: s.handed }))].slice(-DESIGN_SHOTS_MAX);
      expect(waiting.shots.map((s) => ({ name: s.name, handed: s.handed }))).toEqual(expected);
    });
  });

  it('keeps a light and dark pair one drawing: redrawn whole, redrawn in one appearance, or drawn one in each pass', () => {
    const [light, dark, dark2, light2] = [shot('receipt-light.png', 'h1'), shot('receipt-dark.png', 'h2'), shot('receipt-dark.png', 'h3'), shot('receipt-light.png', 'h4')];
    const handed = (a: DesignShot[], b: DesignShot[]) => {
      const { shots } = joinedPasses(pass('m1', a, null), pass('m2', b, null));
      expect(passDrawings(shots, null).drawings).toHaveLength(1);
      return shots.map((s) => s.handed);
    };
    expect(handed([light, dark], [dark2, light2])).toEqual(['h3', 'h4']);
    expect(handed([light, dark], [dark2])).toEqual(['h1', 'h3']);
    expect(handed([light], [dark2])).toEqual(['h1', 'h3']);
    expect(handed([shot('receipt.png', 'h5')], [light, dark])).toEqual(['h1', 'h2']);
  });
});

describe('isNewPass', () => {
  const shot: DesignShot = { name: 'a.png', sessionId: 's', kind: 'raw', ref: '/a.png' };
  it('every turn is a pass until the design is signed off', () => {
    expect(isNewPass({ shots: [], live: null }, false)).toBe(true);
  });
  it('after “Looks right”, only a new screenshot or a drawing in the conversation is a pass, never a preview still open', () => {
    expect(isNewPass({ shots: [], live: null }, true)).toBe(false);
    expect(isNewPass({ shots: [], live: { kind: 'browser', url: 'http://localhost:5173' } }, true)).toBe(false);
    expect(isNewPass({ shots: [shot], live: null }, true)).toBe(true);
    expect(isNewPass({ shots: [], live: { kind: 'widget', title: 'Checkout' } }, true)).toBe(true);
  });
});

describe('approved with comments (design/review-comments)', () => {
  const drawings: DesignDrawing[] = [
    { key: 'jobs', name: 'Jobs', state: 'waiting', versions: [{ pass: 1, shots: [] }] },
    { key: 'detail', name: 'Detail', state: 'revised', versions: [{ pass: 2, shots: [] }] },
  ];
  const cardOf = (ds: DesignDrawing[]) => ({ payload: { drawings: ds } as Record<string, unknown>, buttons: designButtons('screenshots') });

  it('approving with comments keeps them on the drawing; approving again replaces them; reopening keeps them; none clears them', () => {
    const one = decideScreen(drawings, { approve: 'detail', comments: ['Bigger.', 'Calmer.'] }, 2);
    expect(one[1]).toMatchObject({ state: 'approved', approved: 2, arrived: 'revised', comments: ['Bigger.', 'Calmer.'] });
    const two = decideScreen(one, { approve: 'detail', comments: ['Calmer.'] }, 2);
    expect(two[1]).toMatchObject({ state: 'approved', approved: 2, comments: ['Calmer.'] });
    const reopened = decideScreen(two, { reopen: 'detail' }, 2);
    expect(reopened[1]).toMatchObject({ state: 'revised', comments: ['Calmer.'] });
    expect(decideScreen(reopened, { reopen: 'detail', comments: [] }, 2)[1]!.comments).toBeUndefined();
    // Approving without comments leaves any there.
    expect(decideScreen(reopened, { approve: 'detail' }, 2)[1]).toMatchObject({ state: 'approved', comments: ['Calmer.'] });
  });

  it('reads comments from a decision and a stored card, made safe', () => {
    expect(readScreenDecision(screenDecisionText({ approve: 'jobs', comments: ['  A.  ', '', 'B.'] }))).toEqual({ approve: 'jobs', comments: ['A.', 'B.'] });
    expect(readScreenDecision('{"reopen":"jobs"}')).toEqual({ reopen: 'jobs' });
    expect(drawingsOfPayload([{ key: 'jobs', name: 'Jobs', state: 'approved', approved: 1, comments: ['A.', 3, ' '] }])[0]!.comments).toEqual(['A.']);
  });

  it('refuses comments that are not words or too long for one note', () => {
    expect(screenDecisionRefusal(cardOf(drawings), '{"approve":"jobs","comments":"A."}')).toContain('did not arrive in a form');
    expect(screenDecisionRefusal(cardOf(drawings), screenDecisionText({ approve: 'jobs', comments: ['x'.repeat(3000), 'y'.repeat(1500)] }))).toContain('“Jobs” are longer together than 4000 characters');
    expect(screenDecisionRefusal(cardOf(drawings), screenDecisionText({ approve: 'jobs', comments: ['Fine.'] }))).toBeNull();
  });

  it('the approval text names each screen beside its comments, and a card of one screen lists them alone', () => {
    const approved = decideScreen(decideScreen(drawings, { approve: 'jobs', comments: ['Denser.'] }, 2), { approve: 'detail', comments: ['Bigger.'] }, 2);
    expect(approvalCommentsText(approved)).toBe('- “Jobs”: Denser.\n- “Detail”: Bigger.');
    expect(approvalCommentCount(approved)).toBe(2);
    expect(approvalCommentsText([{ name: 'Jobs', comments: ['Denser.'] }])).toBe('- Denser.');
    expect(approvalCommentsText(drawings)).toBe('');
  });

  it('a pass after a send-back carries an approved screen’s comments; never into the note to the designer', () => {
    const shot = (name: string): DesignShot => ({ name, sessionId: 'd1', kind: 'raw', ref: `/w/${name}` });
    const first = passDrawings([shot('jobs-light.png'), shot('detail-light.png')], null);
    const decided = decideScreen(first.drawings, { approve: 'jobs', comments: ['Denser.'] }, 1);
    const decisions = { jobs: 'approved' as const, detail: { note: 'Wider.' } };
    expect(sendBackText(decided, decisions)).not.toContain('Denser');
    const next = passDrawings([shot('detail-light.png')], { drawings: decided, decisions, shots: first.shots, pass: 1 });
    expect(next.drawings.map((d) => [d.key, d.state, d.comments ?? []])).toEqual([['jobs', 'approved', ['Denser.']], ['detail', 'revised', []]]);
  });
});

describe('one review of several designs (Matt, 2026-12-21)', () => {
  const sliceFor = (id: string, names: string[], over: Partial<DesignDrawing> = {}) => {
    const shots = names.flatMap((n) => ['light', 'dark'].map((s) => ({ ...shot(`${n.toLowerCase()}-${s}.png`, `${n} · ${s}`), sessionId: 'home', kind: 'attachment' as const, ref: `${id}-${n}-${s}` })));
    const { drawings } = passDrawings(shots, null);
    const { shots: _s, ...facts } = result({ designerId: id, title: `Design ${id}`, through: `${id}-m1` });
    return { part: { ...facts, pass: 1 }, drawings: drawings.map((d) => ({ ...d, ...over })), shots, decisions: {} };
  };

  it('a card of one design keeps the shape it always had', () => {
    const merged = mergedPayload([sliceFor('a', ['Cart'])])!;
    expect(merged.designers).toBeUndefined();
    expect(merged).toMatchObject({ designerId: 'a', pass: 1, through: 'a-m1' });
    expect((merged.drawings as DesignDrawing[]).map((d) => [d.key, d.designer])).toEqual([['cart', undefined]]);
    expect(partsOfPayload(merged).map((p) => p.designerId)).toEqual(['a']);
  });

  it('says which design’s screenshots did not all arrive, whichever stands first', () => {
    const [a, b] = [sliceFor('a', ['Cart']), sliceFor('b', ['Coupon'])];
    const short = { ...b, part: { ...b.part, shotsLeft: 1 } };
    expect(missingShotsText(mergedPayload([a, b])!)).toBe('');
    expect(missingShotsText(mergedPayload([a, short])!)).toBe('1 more of “Design b” could not be brought here.');
    expect(missingShotsText(mergedPayload([short, a])!)).toBe('1 more of “Design b” could not be brought here.');
    expect(missingShotsText(mergedPayload([short])!)).toBe('1 more could not be brought here.');
  });

  it('merges several designs, the first’s keys as they are, and reads each back as a card of its own', () => {
    // Both designs have a screen called "Cart": the second's key is scoped, so neither is mistaken for the other.
    const a = sliceFor('a', ['Cart', 'Coupon'], { state: 'approved', approved: 1, comments: ['Bold totals.'] });
    const b = sliceFor('b', ['Cart']);
    const merged = mergedPayload([a, b])!;
    expect(merged.designerId).toBe('a');
    expect(partsOfPayload(merged).map((p) => [p.designerId, p.through])).toEqual([['a', 'a-m1'], ['b', 'b-m1']]);
    expect((merged.drawings as DesignDrawing[]).map((d) => [d.key, d.designer, d.state])).toEqual([['cart', 'a', 'approved'], ['coupon', 'a', 'approved'], ['cart#b', 'b', 'waiting']]);
    expect((merged.shots as DesignShot[]).map((s) => s.designer)).toEqual(['a', 'a', 'a', 'a', 'b', 'b']);
    // Stored and read back (sanitised as the card's kind does), each design is as it was.
    const stored = JSON.parse(JSON.stringify(merged)) as Record<string, unknown>;
    expect(sliceOf(stored, 'a')).toEqual({ ...a, drawings: drawingsOfPayload(a.drawings), part: { ...a.part, live: null } });
    expect(sliceOf(stored, 'b')!.drawings.map((d) => d.key)).toEqual(['cart']);
    expect(sliceOf(stored, 'b')!.shots.every((s) => s.designer === undefined)).toBe(true);
    expect(designerIdsOf(stored)).toEqual(['a', 'b']);
    expect(reviewTitle(partsOfPayload(stored))).toBe('Design a and 1 more');
  });

  it('caps each design on its own: one design’s pictures never push out another’s still to decide', () => {
    // One screen of A beside 24 screens (48 pictures) of B: A keeps its pictures, and so does every screen of B.
    const b24 = Array.from({ length: 24 }, (_, i) => `Screen ${i}`);
    const merged = mergedPayload([sliceFor('a', ['Cart']), sliceFor('b', b24)])!;
    expect((merged.shots as DesignShot[]).length).toBe(50);
    expect(sliceOf(merged, 'a')!.shots).toHaveLength(2);
    expect(sliceOf(merged, 'a')!.drawings.map((d) => d.name)).toEqual(['Cart']);
    expect(sliceOf(merged, 'b')!.drawings).toHaveLength(24);
    // Stored and read back, every picture is still there (each design within its own cap).
    const stored = JSON.parse(JSON.stringify(merged)) as Record<string, unknown>;
    expect(sanitizeDesignResult(stored)!.shots).toHaveLength(50);
    expect(drawingsOfPayload(stored.drawings)).toHaveLength(25);
  });

  it('a large review keeps every design still to decide whole; only designs whose approval was delivered give up pictures', () => {
    const screens = (n: number) => Array.from({ length: n }, (_, i) => `Screen ${i}`);
    // Thirteen designs of 24 screens each (624 pictures, over the review's budget): the first is approved and signed.
    const slices = Array.from({ length: 13 }, (_, i) => sliceFor(`d${i}`, screens(24)));
    const signed = { ...slices[0]!, part: { ...slices[0]!.part, signed: true as const } };
    const merged = mergedPayload([signed, ...slices.slice(1)])!;
    expect(partsOfPayload(merged)).toHaveLength(13);
    expect(partsOfPayload(merged)[0]).toMatchObject({ designerId: 'd0', signed: true });
    expect(sliceOf(merged, 'd0')!.shots).toEqual([]);
    for (let i = 1; i < 13; i++) expect(sliceOf(merged, `d${i}`)!.shots).toHaveLength(48);
    // Nothing still to decide is ever dropped, however many designs: a review of thirteen pending designs keeps them all.
    const pending = mergedPayload(slices)!;
    expect(partsOfPayload(pending)).toHaveLength(13);
    expect((pending.shots as DesignShot[]).length).toBe(13 * 48);
    expect(sanitizeDesignResult(JSON.parse(JSON.stringify(pending)))!.shots).toHaveLength(13 * 48);
  });

  it('a design over its own cap lets go of its approved screens first, the oldest first, then the oldest still to decide', () => {
    const names = Array.from({ length: 26 }, (_, i) => `Screen ${i}`);
    const shots = names.flatMap((n) => ['light', 'dark'].map((s) => ({ ...shot(`${n.toLowerCase()}-${s}.png`, `${n} · ${s}`), ref: `a-${n}-${s}` })));
    // The last three are approved: they go before any screen still to decide.
    const drawings: DesignDrawing[] = names.map((n, i) => ({ key: drawingKey(n), name: n, state: i >= 23 ? 'approved' : 'waiting' }));
    const kept = withinShots(drawings, shots);
    expect(kept.shots).toHaveLength(DESIGN_SHOTS_MAX);
    expect(kept.drawings.map((d) => d.name)).toEqual([...names.slice(0, 23), 'Screen 25']);
    expect(kept.drawings.every((d) => kept.shots.some((s) => s.ref === `a-${d.name}-light`))).toBe(true);
  });

  it('takes one design off a review, and a review left with one design is a card of that design again', () => {
    const merged = { ...mergedPayload([sliceFor('a', ['Cart']), sliceFor('b', ['Cart'])])!, draft: 'home.a.x' };
    const left = withoutDesigner(merged, 'a')!;
    expect(left).toMatchObject({ designerId: 'b', draft: 'home.a.x' });
    expect(left.designers).toBeUndefined();
    expect((left.drawings as DesignDrawing[]).map((d) => [d.key, d.designer])).toEqual([['cart', undefined]]);
    expect(withoutDesigner(withoutDesigner(merged, 'a')!, 'b')).toBeNull();
  });

  it('refuses Looks right while one design has nothing to show, as a card of its own would', () => {
    const merged = mergedPayload([sliceFor('a', ['Cart']), { ...sliceFor('b', []), part: { ...sliceFor('b', []).part, live: null } }])!;
    const shown = { payload: merged, buttons: designButtons('screenshots') };
    expect(reviewAnswerRefusal(shown, DESIGN_ANSWER.approve, undefined, { phone: true })).toContain('Nothing of “Design b” could be shown here');
    expect(reviewAnswerRefusal({ payload: mergedPayload([sliceFor('a', ['Cart'])])!, buttons: designButtons('screenshots') }, DESIGN_ANSWER.approve)).toBeNull();
  });
});
