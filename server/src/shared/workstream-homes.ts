// Where a workstream and its lead are drawn in the sidebar (Matt, 2026-11-29). Pure, shared with the UI, and the
// rule a phone applies to the state it reads. Nothing is drawn twice:
//   - A workstream is drawn as its lead (workstreams.ts, `workstreamShape`). While it is listed (not archived),
//     its lead is that row and is not drawn under its project or group as well: "a project's sessions are its
//     sessions, but the workstream lead is a different thing listed in a different place". The sessions that hung
//     under the lead in its project's tree are drawn there without it, at the level they would have with it
//     absent. Once the workstream is marked complete (and not pinned) or archived, the lead is drawn under its
//     project again.
//   - There is no pin kind for a workstream: the pin stays on its lead. A pinned session that leads a listed
//     workstream is drawn under PINNED as that workstream (complete or not), and the workstream is not drawn under
//     WORKSTREAMS. Unpinning it puts it back there. A session pinned before it became a lead converts by itself.
//   - A session that is pinned itself and is a member of a pinned workstream is drawn once, inside that workstream's
//     row: no PINNED row of its own and, being pinned, not in its project either.
import type { Workstream } from '@kestrel/agent-contract/model';
import type { PinRef } from '@kestrel/agent-contract/shared/pins';
import { isComplete, leadOf } from '@kestrel/agent-contract/shared/workstreams';

type Listed = Pick<Workstream, 'id' | 'sessionIds' | 'status'>;

export interface WorkstreamHomes {
  /** A pinned lead's session id → the workstream it is drawn as under PINNED. */
  pinnedLeads: ReadonlyMap<string, string>;
  /** The workstreams drawn under PINNED (by their pinned lead), so WORKSTREAMS leaves them out. */
  pinnedWorkstreams: ReadonlySet<string>;
  /** Pinned members of a pinned workstream (not its lead): drawn inside that row, with no PINNED row of their own. */
  absorbed: ReadonlySet<string>;
  /** Sessions not drawn in their project or group because a workstream row draws them: listed leads, and `absorbed`. Their children stay, a level up. */
  lifted: ReadonlySet<string>;
  /** A lifted session → the workstream whose row draws it. */
  drawnBy: ReadonlyMap<string, string>;
}

/**
 * Where workstreams and their leads go, given the pins and the workstreams listed (the state's `workstreams`: not
 * archived, each listing only the sessions in sight, so `leadOf` is the lead in sight). `present` says which
 * sessions are drawn at all; a lead that is not leaves nothing to lift.
 */
export function workstreamHomes(pins: readonly PinRef[], workstreams: readonly Listed[], present: (id: string) => boolean = () => true): WorkstreamHomes {
  const pinned = new Set(pins.flatMap((p) => (p.kind === 'session' ? [p.id] : [])));
  const pinnedLeads = new Map<string, string>();
  const absorbed = new Set<string>();
  const lifted = new Set<string>();
  const drawnBy = new Map<string, string>();
  for (const w of workstreams) {
    const lead = leadOf(w);
    if (lead === null || !present(lead)) continue;
    if (pinned.has(lead)) {
      pinnedLeads.set(lead, w.id);
      for (const id of w.sessionIds) {
        if (id === lead || !pinned.has(id) || !present(id)) continue;
        absorbed.add(id);
        lifted.add(id);
        drawnBy.set(id, w.id);
      }
    } else if (isComplete(w)) continue;
    lifted.add(lead);
    drawnBy.set(lead, w.id);
  }
  return { pinnedLeads, pinnedWorkstreams: new Set(pinnedLeads.values()), absorbed, lifted, drawnBy };
}

/** The workstreams WORKSTREAMS lists: every one given but those drawn under PINNED. The same array when none is. */
export function listedWorkstreams<W extends Pick<Workstream, 'id'>>(all: readonly W[], homes: Pick<WorkstreamHomes, 'pinnedWorkstreams'>): W[] {
  return homes.pinnedWorkstreams.size === 0 ? (all as W[]) : all.filter((w) => !homes.pinnedWorkstreams.has(w.id));
}
