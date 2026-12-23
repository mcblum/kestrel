// How Design work is briefed (issue 145): one wording for the session that delegates it and one for the designer.
import { describe, expect, it } from 'vitest';
import type { DesignResult } from '@kestrel/agent-contract/reviews';
import { buildWaitsRefusal, designAnsweredText, designBriefingText, designerText, lookText, passesStoppedRefusal, roleOpening, SHOW_BEFORE_SIGN_OFF, SHOW_WHAT_YOU_DREW, unsignedLine, userSaidPart, verifierText, verifyBrief, withRoleOpening } from './design-work.ts';
import { guestIntro } from './worktree-guests.ts';
import { NOTHING_TYPED, USER_SAID_END, USER_SAID_HEADING, userSaidOf, userSaidText } from '@kestrel/agent-contract/sessions';
import { ROLES } from '@kestrel/agent-contract';

describe('what a session that delegates Design work is told', () => {
  it('says Kestrel attaches the user’s own messages itself, so the brief adds the intent, the bar and only the hard rules', () => {
    const text = designBriefingText();
    expect(text).toContain('Kestrel attaches the user\'s own messages to a Design part itself, verbatim, so do not repeat, quote or summarize what they said.');
    expect(text).toContain('what good looks like');
    expect(text).toContain('only the project\'s hard rules as constraints');
    expect(text).toContain('Do not hand over a checklist of screens or a written spec to be drawn');
    expect(text).toContain('a design is drawn before it is written up, and a design doc records what was drawn');
    expect(text).toContain('have it redrawn from the user\'s words, not patched');
  });

  it('says the user is shown the result and a Build part waits for their answer', () => {
    expect(designBriefingText()).toContain('a Build part waits for their “Looks right”: Kestrel refuses it until then and tells you when they answer.');
  });

  it('is one paragraph', () => {
    expect(designBriefingText()).not.toContain('\n');
  });
});

describe('what the designer is told', () => {
  it('works from the words and the intent, draws first, redraws when sent back, and takes only hard rules as constraints', () => {
    const text = designerText();
    expect(text).toContain('work from the user\'s words and the intent in the brief, not from a checklist');
    expect(text).toContain('Draw it first and write it up afterwards');
    expect(text).toContain('redraw it from the user\'s words rather than patch the last one');
    expect(text).toContain('only what the brief calls a hard rule');
    expect(text).not.toContain('\n');
  });

  it('ends the part by handing over screenshots in light and dark, the live thing where it can, or why not', () => {
    expect(designerText()).toContain(SHOW_WHAT_YOU_DREW);
    expect(SHOW_WHAT_YOU_DREW).toContain('screenshots in light and dark, each handed over with send_file');
    expect(SHOW_WHAT_YOU_DREW).toContain('Caption each screenshot with a short title for its screen, two to four words');
    expect(SHOW_WHAT_YOU_DREW).toContain('Where you cannot, say exactly why.');
    expect(SHOW_WHAT_YOU_DREW).toContain('theme=light or theme=dark');
  });

  it('opens a Design part’s first message, and no other role’s', () => {
    expect(roleOpening('design')).toBe(designerText());
    for (const role of ROLES.filter((r) => r !== 'design')) expect(roleOpening(role)).toBe('');
    expect(roleOpening(null)).toBe('');
    expect(roleOpening(undefined)).toBe('');
  });

  it('comes before the brief, and leaves any other brief as it was', () => {
    expect(withRoleOpening('design', 'Restyle the inputs.')).toBe(`${designerText()}\n\nRestyle the inputs.`);
    expect(withRoleOpening('build', 'Wire it in.')).toBe('Wire it in.');
    expect(withRoleOpening(null, 'Wire it in.')).toBe('Wire it in.');
  });

  it('puts the user\'s own words between the designer\'s text and the brief, for a Design part only', () => {
    const said = userSaidOf(null, [{ author: 'you', text: 'Make it calmer, like a page in a book.' }]);
    const first = withRoleOpening('design', 'Redraw the settings page.', said);
    expect(first).toBe(`${designerText()}\n\n${userSaidText(said)}\n\nRedraw the settings page.`);
    expect(first.indexOf(USER_SAID_HEADING)).toBeGreaterThan(first.indexOf(designerText()));
    expect(first.indexOf(USER_SAID_END)).toBeLessThan(first.indexOf('Redraw the settings page.'));
    for (const role of ROLES.filter((r) => r !== 'design')) expect(withRoleOpening(role, 'Wire it in.', said)).toBe('Wire it in.');
    expect(userSaidPart(null, said)).toBe('');
  });

  it('after a guest\'s intro instead of the designer\'s text, and says when nobody typed anything', () => {
    expect(withRoleOpening('design', 'Brief.', userSaidOf(null, []), 'Guest intro.')).toBe(`Guest intro.\n\n${USER_SAID_HEADING}\n${NOTHING_TYPED}\n\nBrief.`);
    // A computer from before sent no words: nothing is said about them.
    expect(withRoleOpening('design', 'Brief.', null)).toBe(`${designerText()}\n\nBrief.`);
  });
});

const result = (over: Partial<DesignResult> = {}): DesignResult => ({
  designerId: 'd1',
  title: 'Checkout',
  agent: 'codex',
  designer: 'Astra',
  model: 'gpt-6.2-astra',
  starterId: 's1',
  shots: [
    { name: 'light.png', sessionId: 'd1', kind: 'raw', ref: '/w/light.png' },
    { name: 'dark.png', sessionId: 'd1', kind: 'raw', ref: '/w/dark.png' },
  ],
  live: null,
  spend: { pass: 6100, total: 18420 },
  ...over,
});

describe('what the session a Design part reports to is told', () => {
  it('to look at the screenshots, where the card is, to wait while the check is on, and what the part used', () => {
    expect(lookText(result(), { title: 'Make the checkout' }, true)).toBe(
      'Look at what it drew before you go on: /w/light.png, /w/dark.png. The user is being shown them on a card in “Make the checkout”. Do not build on it until they answer: Kestrel tells you when they do, and a Build part is refused until then. The Design part used 6,100 tokens this pass, 18,420 in all.',
    );
    expect(lookText(result(), { title: 'Make the checkout' }, false)).not.toContain('Do not build');
  });

  it('why there is no screenshot, and that the card is on the computer the work started from when it is not here', () => {
    const none = lookText(result({ shots: [], noScreen: 'Worker node 1 has no screen.' }), null, true);
    expect(none).toContain('It handed over no screenshot to look at (Worker node 1 has no screen.).');
    expect(none).toContain('on a card on the computer this work was started from');
    expect(lookText(result({ shots: [] }), null, false)).toContain('(none was sent with send_file)');
  });

  it('in one bounded line, which designs below are not signed off', () => {
    expect(unsignedLine([])).toBe('');
    expect(unsignedLine(['A', 'B', 'C'])).toBe('Not signed off yet: the user has not answered “Looks right” on the design “A” and “B” and 1 more. Do not report that as done.');
  });

  it('what the user answered, and the refusals that name the card or the passes', () => {
    expect(designAnsweredText('approved', { title: 'Checkout', id: 'd1' })).toContain('answered “Looks right”: build on it.');
    expect(designAnsweredText('approved', { title: 'Checkout', id: 'd1' })).not.toContain('comments');
    expect(designAnsweredText('approved', { title: 'Checkout', id: 'd1', comments: '- “Jobs”: Denser.' })).toMatch(/build on it\. They approved it with these comments, in their own words, for the build .*:\n- “Jobs”: Denser\.$/);
    expect(designAnsweredText('returned', { title: 'Checkout', id: 'd1', note: 'Make it calmer.' })).toMatch(/so do not pass it on\. It is, as it was sent:\nMake it calmer\.$/);
    expect(designAnsweredText('returned', { title: 'Checkout', id: 'd1' })).not.toContain('as it was sent');
    expect(buildWaitsRefusal({ title: 'Checkout', designerId: 'd1' }, 'Make the checkout')).toContain('the card for “Checkout” (d1) in “Make the checkout” has not been answered “Looks right”');
    expect(passesStoppedRefusal(3)).toContain('3 feedback-driven redraws');
  });

  it('in every standing instruction, to show anything visual before asking for sign-off', () => {
    expect(SHOW_BEFORE_SIGN_OFF).toContain('show it to them first');
  });
});

describe('what a verify part is told (Factories, design section 5)', () => {
  it('opens a verify part with how to try, read-only, ending with verify_report', () => {
    const text = verifierText();
    expect(roleOpening('verify')).toBe(text);
    for (const said of ['what was asked for and what was claimed', 'run definition', "project's own instructions", 'browser tools', 'simulator tools', 'one claim', 'Never edit a file', 'Never say works for something you did not operate', 'Call verify_report last']) expect(text).toContain(said);
    expect(withRoleOpening('verify', 'Check it')).toBe(`${text}\n\nCheck it`);
  });

  it('a verify guest is told the same, and nothing of the user\'s words', () => {
    expect(guestIntro({ role: 'r|qa', kind: 'verify' }, 'Build: form')).toContain(verifierText());
    expect(userSaidPart('verify', userSaidOf(undefined, [{ author: 'you', text: 'Make it blue' }]))).toBe('');
  });

  it('is given what was asked for and what the part said it did', () => {
    expect(verifyBrief('Add undo', 'Added undo to the toast.')).toContain('What was asked for:\nAdd undo');
    expect(verifyBrief('', '')).toContain('(no brief was recorded)');
  });
});
