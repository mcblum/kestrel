// How Design work is briefed (issue 145; Matt, 2026-11-30: "We need that as part of Kestrel. We can't do
// what we did before because we burned a _ton_ of tokens on a really terrible product that was always going
// to look terrible."). A page went through five Design passes relayed from a written spec and was rejected
// every time; asked directly, with the user's own words, the same model drew it well almost at once. So:
// the user's words go to the designer as they said them, with the intent and what good looks like; only
// the hard rules are constraints; a design is drawn before it is written up; a pass sent back is redrawn.
// One place words it, for the session that delegates and for the designer, for every agent.
// Pure and browser-safe.
import type { Role } from './who-does-what.ts';
import { userSaidText, type UserSaid } from './user-said.ts';
import { spendText, type DesignResult } from './design-review.ts';

/**
 * How a Design part ends (part 3): what it drew put in front of people. Kestrel shows the user what is handed over on
 * one card, and the work is built on only once they answer.
 */
export const SHOW_WHAT_YOU_DREW = 'End the part by putting what you drew in front of people: screenshots in light and dark, each handed over with send_file (taken with browser_screenshot or your own means), and where you can, the live thing too (leave it open in the browser pane, or draw it with show_widget). Where you cannot, say exactly why. Kestrel shows the user what you handed over on a card, and the work goes on from their answer.';

/**
 * Every session's standing instruction, one sentence that never grows (Matt, 2026-11-30: "we should, wherever possible,
 * show screenshots or live components or whatever to the end user before we ask them to sign off").
 */
export const SHOW_BEFORE_SIGN_OFF = 'Before you ask the user to sign off on anything visual, show it to them first: screenshots with send_file, a show_widget, or the live thing.';

/** What a session that may delegate Design work is told about briefing it: one paragraph, the same whatever else is set. */
export function designBriefingText(): string {
  return 'Briefing Design work: Kestrel attaches the user\'s own messages to a Design part itself, verbatim, so do not repeat, quote or summarize what they said. Your brief adds what the part is for, what good looks like, and only the project\'s hard rules as constraints. Do not hand over a checklist of screens or a written spec to be drawn: a design is drawn before it is written up, and a design doc records what was drawn. When the direction changes or a pass is sent back, have it redrawn from the user\'s words, not patched. When a Design part ends, the user is shown what it drew on a card, and unless they switched that check off a Build part waits for their “Looks right”: Kestrel refuses it until then and tells you when they answer.';
}

/** What a session doing Design work is told about how to do it, before its brief. */
export function designerText(): string {
  return `How to do Design work: work from the user's words and the intent in the brief, not from a checklist. Draw it first and write it up afterwards. When a pass is sent back, redraw it from the user's words rather than patch the last one. Treat as a constraint only what the brief calls a hard rule; the rest is yours to judge. ${SHOW_WHAT_YOU_DREW}`;
}

/** What a session started for a role is told about that kind of work before its brief, or '' when nothing. */
export function roleOpening(role: Role | null | undefined): string {
  return role === 'design' ? designerText() : '';
}

/**
 * The user's own words as a role child is shown them (shared/user-said.ts): under "The user said", for a Design part
 * only; '' for any other role, and when the starter carried none (a computer from before sent no words).
 */
export function userSaidPart(role: Role | null | undefined, said: UserSaid | null | undefined): string {
  return role === 'design' && said ? userSaidText(said) : '';
}

/**
 * A role child's first message: what its role is told, the user's own words (a Design part only), then the brief, which
 * comes last and cannot replace or edit them. A guest's opening is its `guestIntro`, which says the role's part itself.
 */
export function withRoleOpening(role: Role | null | undefined, brief: string, said?: UserSaid | null, opening: string = roleOpening(role)): string {
  return [opening, userSaidPart(role, said), brief].filter(Boolean).join('\n\n');
}

// ---- after a Design part's turn (parts 3 to 6) ----------------------------------------------------------------------

/** As many screenshots as a hand-back names one by one. */
const NAMED_SHOTS = 6;

/** Where the screenshots are, for the session handed back to: paths it can open, or where they were carried. */
function shotsWhere(r: DesignResult): string {
  if (r.shots.length === 0) return '';
  const named = r.shots.slice(0, NAMED_SHOTS).map((s) => (s.kind === 'raw' ? s.ref : s.name));
  const more = r.shots.length > NAMED_SHOTS ? ` and ${r.shots.length - NAMED_SHOTS} more` : '';
  return `${named.join(', ')}${more}`;
}

/**
 * What the session a Design part reports to is told about what it drew (Matt: "That needs to propagate back to the
 * human"): look at it, the user is shown it on a card and where, and, while the gate is on, do not build on it until
 * they answer. Added to a guest's hand-back and to a Design child's report. `home`: the session the card is in, or null
 * when it is raised on the computer the work was started from.
 */
export function lookText(r: DesignResult, home: { title: string } | null, gated: boolean): string {
  const where = shotsWhere(r);
  const look = where ? `Look at what it drew before you go on: ${where}.` : `It handed over no screenshot to look at (${r.noScreen ?? (r.shotsLeft && r.machine ? `they are on ${r.machine}` : 'none was sent with send_file')}).`;
  const card = `The user is being shown ${r.shots.length ? 'them' : 'what there is'} on a card ${home ? `in “${home.title}”` : 'on the computer this work was started from'}.`;
  const wait = gated ? ' Do not build on it until they answer: Kestrel tells you when they do, and a Build part is refused until then.' : '';
  return `${look} ${card}${wait} The Design part used ${spendText(r.spend)}.`;
}

/** As many designs as the line below names. */
const NAMED_DESIGNS = 2;

/**
 * One bounded line a session's report to its own starter carries while a design in its subtree has not been answered
 * "Looks right", so no level reports "done" on a design the user has not signed off. '' when there is none.
 */
export function unsignedLine(titles: readonly string[]): string {
  if (titles.length === 0) return '';
  const named = titles.slice(0, NAMED_DESIGNS).map((t) => `“${t.slice(0, 80)}”`).join(' and ');
  const more = titles.length > NAMED_DESIGNS ? ` and ${titles.length - NAMED_DESIGNS} more` : '';
  return `Not signed off yet: the user has not answered “Looks right” on the design ${named}${more}. Do not report that as done.`;
}

/** What the starter S is told when the user answers a design card (delivered as a child's report is). */
export function designAnsweredText(answer: 'approved' | 'returned' | 'paused', d: { title: string; id: string }, passes = 0): string {
  const name = `“${d.title}” (${d.id})`;
  if (answer === 'approved') return `[Kestrel] The user looked at the design ${name} and answered “Looks right”: build on it.`;
  if (answer === 'returned') return `[Kestrel] The user sent the design ${name} back with a note, and its designer is redrawing it from their words. Do not build on it or patch it yourself: you will be told when the new pass is ready.`;
  return `[Kestrel] The user sent the design ${name} back again (${passes} times), so Kestrel started no further pass. Stop: do not start another Design part for it, do not patch it, and do not build on it. The user talks it through with the designer, where their note waits.`;
}

/** What the designer is told before the user's note when its pass is sent back: the note itself follows, as the user's own message. */
export const REDRAW_TEXT = '[Kestrel] The user looked at what you drew and sent it back. Their note follows, in their own words. Redraw it from their words and the intent, not by patching the last pass, and end again by handing over screenshots in light and dark with send_file.';

/** What the designer is told with the user's next message there when the passes stopped: the note waits for them. */
export function heldNoteText(note: string): string {
  return `[Kestrel] The user sent what you drew back again, and Kestrel started no further pass: they will talk it through with you here. Their note, in their own words:\n\n${note}\n\nDo not patch the last pass; redraw only once you agree with them what it should be.`;
}

/** Why a Build part from S is refused while a design waits (part 4). */
export function buildWaitsRefusal(card: { title: string; designerId: string }, homeTitle: string): string {
  return `A design is waiting for the user: the card for “${card.title}” (${card.designerId}) in “${homeTitle}” has not been answered “Looks right”, and nothing is built on a design the user has not signed off. Wait: Kestrel tells you when they answer. (The user can switch this off in Settings → Models & roles → Who does what.)`;
}

/** Why a further Design part from S is refused once the passes stopped (part 5). */
export function passesStoppedRefusal(passes: number): string {
  return `The user has sent this design work back ${passes} times, so Kestrel starts no further Design pass: the user talks it through with the designer first. Stop, and do not patch the design yourself. A message the user types here lets passes start again.`;
}
