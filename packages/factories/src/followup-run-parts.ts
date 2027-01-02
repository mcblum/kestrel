// The sessions that do the work of a followup's run. They work without the user: what is optional is never put to them, and
// where a part is done is its orchestrator's to decide (docs/designs/kestrel.md, "Sessions of a run work without the user"). Pure.
import { isChildLink, isFoldLink, type Link } from '@kestrel/agent-contract/core';
import { trackOf } from './followup-run-policy.ts';
import type { FollowupRow } from './followups.ts';

export interface RunPart {
  row: FollowupRow;
  /** Who decides for it: its track's own orchestrator when it has one, then the run's session. */
  leads: string[];
}

type PartLink = Pick<Link, 'parentId' | 'childId' | 'kind'> & { id?: string };

/** The track a session of the plan works for; null for the whole run, undefined when the plan did not start it. */
function trackWorkedFor(row: FollowupRow, session: string): string | null | undefined {
  const box = Object.entries(row.plan?.work ?? {}).find(([, tries]) => tries.some((w) => w.kind === 'session' && w.id === session))?.[0];
  if (box !== undefined) return row.plan!.boxes[box]?.track ?? null;
  return row.plan?.combines?.[session]?.track;
}

/**
 * The run a session works for: one its plan started, or one started from the run's sessions, however far below. Null for
 * the run's own session, which speaks with the user, for one the user started from an item or folded in, and for any other.
 */
export function runPartOf(rows: readonly FollowupRow[], links: readonly PartLink[], session: string): RunPart | null {
  const runs = rows.filter((r) => r.runSessionId && !r.followupArchived);
  if (!runs.length || runs.some((r) => r.runSessionId === session)) return null;
  const seen = new Set<string>();
  for (let at: string | undefined = session; at !== undefined && !seen.has(at);) {
    const id: string = at;
    seen.add(id);
    for (const row of runs) {
      const run = row.runSessionId!;
      if (id === run) return { row, leads: [run] };
      // A track's orchestrator decides for what is under it, never for itself.
      if (trackOf(row, id) !== null) return { row, leads: id === session ? [run] : [id, run] };
      const track = trackWorkedFor(row, id);
      if (track === undefined) continue;
      const lead = track === null ? undefined : row.plan!.orchestrators?.[track];
      return { row, leads: lead?.state === 'started' ? [lead.id, run] : [run] };
    }
    at = links.find((l) => l.childId === id && isChildLink(l) && !isFoldLink(l))?.parentId;
  }
  return null;
}

/** What every session of a run is told with its work. */
export const WORKS_WITHOUT_USER = [
  'You work without the user, for the orchestrator of this run. Do not suggest tags, offer followups, propose knowledge or put anything else optional to the user: what is worth keeping goes in your last message, which the orchestrator reads.',
  'Use next_step only for a question, never to report finished work. Only what the user alone can give (a decision, an access, an approval) is asked of them.',
  'If this work belongs in another project, do not ask the user. With no project of your own, call move_to_project: the orchestrator decides. Otherwise end your turn saying which project and why.',
].join(' ');
