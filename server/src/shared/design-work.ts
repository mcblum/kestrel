// How Design work is briefed (issue 145; Matt, 2026-11-30: "We need that as part of Kestrel. We can't do
// what we did before because we burned a _ton_ of tokens on a really terrible product that was always going
// to look terrible."). A page went through five Design passes relayed from a written spec and was rejected
// every time; asked directly, with the user's own words, the same model drew it well almost at once. So:
// the user's words go to the designer as they said them, with the intent and what good looks like; only
// the hard rules are constraints; a design is drawn before it is written up; a pass sent back is redrawn.
// One place words it, for the session that delegates and for the designer, for every agent.
// Pure and browser-safe.
import type { Role } from './who-does-what.ts';

/** What a session that may delegate Design work is told about briefing it: one paragraph, the same whatever else is set. */
export function designBriefingText(): string {
  return 'Briefing Design work: pass on what the user said about the look in their own words, quoted, not paraphrased. Say what the part is for and what good looks like. Name only the project\'s hard rules as constraints. Do not hand over a checklist of screens or a written spec to be drawn: a design is drawn before it is written up, and a design doc records what was drawn. When the direction changes or a pass is sent back, have it redrawn from the user\'s words, not patched.';
}

/** What a session doing Design work is told about how to do it, before its brief. */
export function designerText(): string {
  return 'How to do Design work: work from the user\'s words and the intent in the brief, not from a checklist. Draw it first and write it up afterwards. When a pass is sent back, redraw it from the user\'s words rather than patch the last one. Treat as a constraint only what the brief calls a hard rule; the rest is yours to judge.';
}

/** What a session started for a role is told about that kind of work before its brief, or '' when nothing. */
export function roleOpening(role: Role | null | undefined): string {
  return role === 'design' ? designerText() : '';
}

/** A role child's first message: what its role is told, then the brief. */
export function withRoleOpening(role: Role | null | undefined, brief: string): string {
  const opening = roleOpening(role);
  return opening ? `${opening}\n\n${brief}` : brief;
}
