// SCRIPTED (KESTREL_FAKE=1 KESTREL_SCRIPTED_AGENT=1 only): the turns of a followup's run (docs/designs/kestrel.md,
// "The plan of a followup's run"), so its page can be tried by hand. The review proposes a plan of two tracks, with what
// the instructions allow in their own words; the session of a box checks its items off one after another, except one
// that says "leave open", where it ends its turn. An orchestrator asked to "add a track called …:" proposes it, and a
// combining session told "/combined" says its branch is ready. It writes no files and runs no git: that is done by hand.
import type { PlanProposal } from '@kestrel/factories';

interface Listed {
  key: string;
  text: string;
}

/** The items a review was given, or null when the turn is not one. */
function reviewItems(text: string): Listed[] | null {
  if (!/by calling followup_plan once/.test(text)) return null;
  for (const line of text.split('\n')) {
    if (!line.startsWith('{"title":')) continue;
    try {
      const { open } = JSON.parse(line) as { open?: Listed[] };
      if (Array.isArray(open)) return open;
    } catch { /* Not the list. */ }
  }
  return null;
}

/** What the instructions of a review allow: the sentence that says so, as a reviewing agent quotes it. */
function reviewPolicy(text: string): PlanProposal['policy'] {
  const words = /\n---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? '';
  const sentence = (about: RegExp) => words.split(/(?<=[.!?])\s+|\n/).find((s) => about.test(s) && !/\b(not|never|ask|offer|myself)\b/i.test(s))?.replace(/[.!?]$/, '');
  const [open, autopilot, merge] = [sentence(/\bopen\b.*request/i), sentence(/\bautopilot\b/i), sentence(/\bmerge (it|them)\b/i)];
  const orchestrators = /orchestrator (for|per) each track|each track[^.]*orchestrator/i.test(words) ? 'track' : 'run';
  return { orchestrators, combine: orchestrators === 'track' ? 'track' : 'repository', ...(open ? { open } : {}), ...(autopilot ? { autopilot } : {}), ...(merge ? { merge } : {}), ...(/\bmaybe\b/i.test(words) ? { unclear: ['“Maybe” was taken as no.'] } : {}) };
}

/** The track a user's message asks an orchestrator for: its name, then an item on each line. */
export function scriptedTrack(text: string): { name: string; items: { text: string }[] } | null {
  const [first = '', ...lines] = text.trim().split('\n');
  const name = /^add a track called [“"]?([^”":]+)[”"]?:$/i.exec(first.trim())?.[1];
  const items = lines.map((l) => l.replace(/^\s*[-*]\s*/, '').trim()).filter(Boolean).map((t) => ({ text: t }));
  return name && items.length ? { name, items } : null;
}

/** The sample plan for a review's turn: work that starts with "Approve" is the user's, and the last items run beside the rest. */
export function scriptedPlan(text: string): PlanProposal | null {
  const items = reviewItems(text);
  if (!items) return null;
  const yours = items.filter((i) => /^approve\b/i.test(i.text));
  const work = items.filter((i) => !yours.includes(i));
  const half = Math.ceil(work.length / 2);
  const step = (name: string, by: 'session' | 'you', of: readonly Listed[]) => (of.length ? [{ name, by, items: of.map((i) => i.key) }] : []);
  const first = [...step('Prepare the change', 'session', work.slice(0, half)), ...step('Give the go-ahead', 'you', yours)];
  const beside = [...step('Tidy up afterwards', 'session', work.slice(half))];
  return {
    policy: reviewPolicy(text),
    tracks: [first, beside].filter((steps) => steps.length).map((steps) => ({ steps })),
    ...(yours[0] && work[0] ? { waits: [{ item: yours[0].key, after: work[0].key, why: 'Approve once it is prepared' }] } : {}),
  };
}

/** What a box's session checks off, in order: the followup and the items' keys. Null when the turn is not one. */
export function scriptedBox(text: string): { followup: string; items: string[] } | null {
  const id = /call followup_check with followup ("(?:[^"\\]|\\.)*") and that item's key/.exec(text);
  if (!id) return null;
  const one = /Item key: ("(?:[^"\\]|\\.)*")/.exec(text);
  const listed = text.split('\n').find((line) => line.startsWith('[{"key":'));
  const items = one ? [{ key: JSON.parse(one[1]!) as string, text }] : listed ? (JSON.parse(listed) as Listed[]) : [];
  const stop = items.findIndex((i) => /leave open/i.test(i.text));
  return { followup: JSON.parse(id[1]!) as string, items: (stop < 0 ? items : items.slice(0, stop)).map((i) => i.key) };
}
