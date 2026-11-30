// How Design work is briefed (issue 145): one wording for the session that delegates it and one for the designer.
import { describe, expect, it } from 'vitest';
import { designBriefingText, designerText, roleOpening, withRoleOpening } from './design-work.ts';
import { ROLES } from './who-does-what.ts';

describe('what a session that delegates Design work is told', () => {
  it('asks for the user’s own words quoted, the intent and the bar, only the hard rules, and a redraw, never a spec', () => {
    const text = designBriefingText();
    expect(text).toContain('in their own words, quoted, not paraphrased');
    expect(text).toContain('what good looks like');
    expect(text).toContain('Name only the project\'s hard rules as constraints');
    expect(text).toContain('Do not hand over a checklist of screens or a written spec to be drawn');
    expect(text).toContain('a design is drawn before it is written up, and a design doc records what was drawn');
    expect(text).toContain('have it redrawn from the user\'s words, not patched');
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
});
