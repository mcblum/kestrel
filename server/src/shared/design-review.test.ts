// A design card (issue 145, part 3): which answers it offers from what it can show (Matt, 2026-11-30: nobody signs off
// on what they have not seen), the one check on an answer, the screens it pairs, the spend in words, and what leaves
// this computer with a report.
import { describe, expect, it } from 'vitest';
import { draftGoesOn, nextDraftId, RENEWED_LINE, allApproved, decideScreen, decisionCounts, DESIGN_VERSIONS_MAX, readScreenDecision, screenDecisionRefusal, DESIGN_ANSWER, DESIGN_SHOTS_MAX, designAnswerRefusal, drawingCount, drawingsOfPayload, passDrawings, readDecisions, sendBackText, designButtons, designOut, designShows, isNewPass, KEY_LEFT_OUT, previewWithTheme, sanitizeDesignResult, screensOf, shotsWithin, showingText, spendOf, spendText, variantShown, type DesignDrawing, type DesignResult, type DesignShot } from '@kestrel/agent-contract/shared/design-review';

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
