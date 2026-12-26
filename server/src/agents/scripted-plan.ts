// SCRIPTED (KESTREL_FAKE=1 KESTREL_SCRIPTED_AGENT=1 only): the two turns of a followup's run (docs/designs/kestrel.md,
// "The plan of a followup's run"), so the plan page can be tried by hand. The review proposes a plan of two tracks; the
// session of a box checks its items off one after another, except one that says "leave open", where it ends its turn.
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
    tracks: [first, beside].filter((steps) => steps.length).map((steps) => ({ steps })),
    ...(yours[0] && work[0] ? { waits: [{ item: yours[0].key, after: work[0].key, why: 'Approve once it is prepared' }] } : {}),
  };
}

/** What a box's session checks off, in order: the followup and the items' numbers. Null when the turn is not one. */
export function scriptedBox(text: string): { followup: string; items: number[] } | null {
  const id = /call followup_check with followup ("(?:[^"\\]|\\.)*") and that item's number/.exec(text);
  if (!id) return null;
  const one = /Item number: (\d+)/.exec(text);
  const listed = text.split('\n').find((line) => line.startsWith('[{"item":'));
  const items = one ? [{ item: Number(one[1]), text }] : listed ? (JSON.parse(listed) as { item: number; text: string }[]) : [];
  const stop = items.findIndex((i) => /leave open/i.test(i.text));
  return { followup: JSON.parse(id[1]!) as string, items: (stop < 0 ? items : items.slice(0, stop)).map((i) => i.item) };
}
