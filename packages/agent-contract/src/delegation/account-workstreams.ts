// Workstreams and session trees across the computers of one account (issue 83; docs/designs/account-sessions.md,
// "Workstreams on another computer, as built"). A computer says, in each session's head, how that session was
// started (its link: the parent and the kind) and the workstream it is in, so every other computer can draw the
// session's tree and the workstream as that computer does: the lead's row with the sessions under it in the
// sidebar, the workstream's page, and the session map.
//
// - A head says only what may leave the computer: the link only when its parent's head is published too, and of the
//   workstream only the sessions whose heads are published, and its parts on other computers (each of those computers
//   publishes its own part, or keeps it off, and a part with no head is drawn nowhere). A project kept off Kestrel Connect has no heads, so none
//   of its sessions is referenced. The workstream's name and objective are user text: they travel sealed inside the
//   head, as a session's title does.
// - A workstream is known by its own id. Every head of one of its sessions carries a copy; the copies are merged
//   here and nowhere else (`remoteWorkstreams`): the copy its lead's head carries wins, else the copy carried by the
//   most recently updated head. A workstream this computer holds itself is its own, whatever another computer says.
// - What another computer sends is read through `asHeadLink` and `asHeadWorkstream` and nowhere else.
import type { Link, LinkKind, Workstream, WorkstreamRemoval, WorkstreamStatus } from '../core/model.ts';
import type { AccountHead, Machine } from '../computers/machines.ts';
import { leadOf, shownWorkstreams, WORKSTREAM_NAME_MAX, WORKSTREAM_OBJECTIVE_MAX } from './workstreams.ts';
import { foldIdOf, isChildLink, isWorkflowLink, workflowLinkId } from '../core/tree.ts';
import { isElsewhereLink, type ExpectElsewhere } from './delegate-elsewhere.ts';

/** How a session was started, as its head says it: the session that started it and how. */
export interface HeadLink {
  parentId: string;
  kind: LinkKind;
  foldId?: string;
  workflow?: true;
}

/** A workstream as a head carries it. */
export interface HeadWorkstream {
  id: string;
  name: string;
  objective: string;
  createdAt: number;
  /** Its sessions whose heads are published, in the order they joined (the lead first), then its parts on other computers. */
  sessionIds: string[];
  status: WorkstreamStatus;
  archivedAt: number | null;
  /** The sessions taken out of it by hand (`Workstream.left`); absent when none is. */
  left?: string[];
  /** Each session's last removal (`Workstream.removals`); absent when there was none. */
  removals?: WorkstreamRemoval[];
}

const LINK_KINDS: readonly LinkKind[] = ['handoff', 'delegate', 'fork'];
const MAX_SESSIONS = 200;

const obj = (value: unknown): Record<string, unknown> | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const id = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : null);
const time = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);

/**
 * The link that started `sessionId`, as its head says it: none when it was not started by a session, or its parent's
 * head is not published. A parent on another computer (a delegated start, shared/delegate-elsewhere.ts) is published
 * there, so its link is said.
 */
export function headLinkOf(sessionId: string, links: readonly (Pick<Link, 'parentId' | 'childId' | 'kind'> & { id?: string })[], published: ReadonlySet<string>): HeadLink | null {
  const link = links.find((l) => l.childId === sessionId);
  const foldId = link && foldIdOf(link);
  return link && (published.has(link.parentId) || (link.id !== undefined && isElsewhereLink({ id: link.id }))) ? { parentId: link.parentId, kind: link.kind, ...(foldId ? { foldId } : isWorkflowLink(link) ? { workflow: true } : {}) } : null;
}

/**
 * The workstream `sessionId` is in, as its head says it: of this computer's sessions only those whose heads are
 * published, and those of other computers (`elsewhere`), whose heads those computers publish; so too of the sessions
 * taken out of it. None when it is in none.
 */
export function headWorkstreamOf(sessionId: string, workstreams: readonly Workstream[], published: ReadonlySet<string>, elsewhere: ReadonlySet<string> = new Set()): HeadWorkstream | null {
  const w = workstreams.find((x) => x.sessionIds.includes(sessionId));
  if (!w) return null;
  const named = (s: string) => published.has(s) || elsewhere.has(s);
  const left = (w.left ?? []).filter(named);
  const removals = (w.removals ?? []).filter((r) => named(r.sessionId));
  return { id: w.id, name: w.name, objective: w.objective, createdAt: w.createdAt, sessionIds: w.sessionIds.filter(named), status: w.status ?? 'active', archivedAt: w.archivedAt ?? null, ...(left.length ? { left } : {}), ...(removals.length ? { removals } : {}) };
}

/**
 * The session that delegated to `sessionId` when its link is not drawn on its computer (one of the two is archived, or
 * out of sight with its project or group), so `headLinkOf` says none. Said apart from the link, which the drawing and the
 * account's archive rule go by. `links`: every link kept there. Null when that session's
 * head is not published; one on another computer is published there.
 */
export function hiddenParentOf(sessionId: string, links: readonly Pick<Link, 'id' | 'parentId' | 'childId' | 'kind'>[], published: ReadonlySet<string>): string | null {
  const link = links.find((l) => l.childId === sessionId && isChildLink(l));
  return link && (published.has(link.parentId) || isElsewhereLink(link)) ? link.parentId : null;
}

/** The delegate links the heads say are out of sight (`hiddenParentOf`): for what reaches a whole subtree, never drawn. */
export function hiddenParentLinks(heads: readonly Pick<AccountHead, 'id' | 'hiddenParent'>[], own: ReadonlySet<string>): Link[] {
  return heads.flatMap((h) => (h.hiddenParent && !own.has(h.id) ? [{ id: `account|${h.id}`, parentId: h.hiddenParent, childId: h.id, kind: 'delegate' as const }] : []));
}

/** A head's link as opened, or null when it is not one. */
export function asHeadLink(raw: unknown): HeadLink | null {
  const r = obj(raw);
  const parentId = r && id(r.parentId);
  if (!r || !parentId || !LINK_KINDS.includes(r.kind as LinkKind)) return null;
  const link: HeadLink = { parentId, kind: r.kind as LinkKind };
  if (link.kind === 'delegate') {
    if (id(r.foldId)) link.foldId = String(r.foldId);
    else if (r.workflow === true) link.workflow = true;
  }
  return link;
}

/** A head's workstream as opened, or null when it is not one. */
export function asHeadWorkstream(raw: unknown): HeadWorkstream | null {
  const r = obj(raw);
  const wid = r && id(r.id);
  if (!r || !wid || typeof r.name !== 'string' || !Array.isArray(r.sessionIds)) return null;
  const idsOf = (raw: readonly unknown[]): string[] => [...new Set(raw.flatMap((s) => id(s) ?? []))].slice(0, MAX_SESSIONS);
  const sessionIds = idsOf(r.sessionIds);
  const left = Array.isArray(r.left) ? idsOf(r.left) : [];
  const removals = (Array.isArray(r.removals) ? r.removals : []).slice(-MAX_SESSIONS).flatMap((raw): WorkstreamRemoval[] => {
    const x = obj(raw);
    const sessionId = x && id(x.sessionId);
    const n = x && time(x.n);
    return sessionId && n ? [{ sessionId, n }] : [];
  });
  return {
    id: wid,
    name: r.name.slice(0, WORKSTREAM_NAME_MAX) || 'Workstream',
    objective: typeof r.objective === 'string' ? r.objective.slice(0, WORKSTREAM_OBJECTIVE_MAX) : '',
    createdAt: time(r.createdAt) ?? 0,
    sessionIds,
    status: r.status === 'complete' ? 'complete' : 'active',
    archivedAt: time(r.archivedAt),
    ...(left.length > 0 ? { left } : {}),
    ...(removals.length > 0 ? { removals } : {}),
  };
}

/**
 * The links the other computers' sessions were started by, as their heads say them, for the sessions this
 * computer does not have itself (`own`). Each is known by its child, as a session has one start.
 */
export function remoteLinks(heads: readonly Pick<AccountHead, 'id' | 'link'>[], own: ReadonlySet<string>): Link[] {
  return heads.flatMap((h) => {
    if (!h.link || own.has(h.id)) return [];
    const id = h.link.foldId ? `fold|${h.link.foldId}` : `account|${h.id}`;
    return [{ id: h.link.workflow ? workflowLinkId(id) : id, parentId: h.link.parentId, childId: h.id, kind: h.link.kind }];
  });
}

/**
 * The workstreams the other computers hold, merged by id, for a window to draw beside this computer's own: active
 * ones with the sessions in sight (`shown`), archived ones whole, as `shownWorkstreams` lists this computer's. A
 * workstream whose id this computer holds (`own`) is left out. Each is marked with the computer that holds it.
 */
/** How the account's arrangement says a workstream another computer holds is viewed: what it says laid over the head's copy. */
export type WorkstreamArranged = (id: string) => { name?: string; objective?: string; archived?: boolean; archivedAt?: number };

export function remoteWorkstreams(heads: readonly Pick<AccountHead, 'id' | 'runsOn' | 'updatedAt' | 'workstream'>[], machines: readonly Machine[], own: ReadonlySet<string>, shown: ReadonlySet<string>, arranged?: WorkstreamArranged): { active: Workstream[]; archived: Workstream[] } {
  const best = new Map<string, { copy: HeadWorkstream; runsOn: string; lead: boolean; at: number }>();
  for (const h of heads) {
    const copy = h.workstream;
    if (!copy || own.has(copy.id)) continue;
    const lead = copy.sessionIds[0] === h.id;
    const was = best.get(copy.id);
    // The lead's copy wins; else the copy of the head updated last (one computer's copies differ only while an upload is under way).
    if (was && ((was.lead && !lead) || (was.lead === lead && was.at >= h.updatedAt))) continue;
    best.set(copy.id, { copy, runsOn: h.runsOn, lead, at: h.updatedAt });
  }
  const all = [...best.values()]
    .sort((a, b) => a.copy.createdAt - b.copy.createdAt || a.copy.id.localeCompare(b.copy.id))
    .map(({ copy, runsOn }): Workstream => {
      const machine = machines.find((m) => m.id === runsOn);
      // Its name, objective and archive set from here or another computer, before its holder took them (Matt, 2026-12-20).
      const said = arranged?.(copy.id) ?? {};
      const view = {
        ...copy,
        ...(said.name !== undefined ? { name: said.name } : {}),
        ...(said.objective !== undefined ? { objective: said.objective } : {}),
        ...(said.archived !== undefined ? { archivedAt: said.archived ? (copy.archivedAt ?? said.archivedAt ?? 0) : null } : {}),
      };
      return { ...view, heldOn: { id: runsOn, name: machine?.name ?? 'another computer' } };
    });
  return shownWorkstreams(all, shown);
}

/**
 * Each workstream with the sessions its parts on other computers started, a reviewer say, wherever those run. A
 * session started by a member joins the workstream (`delegateWorkstream`), but a part's computer does not hold the
 * workstream its starter is in, so it cannot say so: the account's view does. What the holder's own sessions started is
 * the holder's to say, one taken out by hand (`left`) stays out, and a session in another workstream stays in that one. `runsOn` is the
 * computer a session in sight runs on, null for this one, and undefined for a session not in sight. A workstream that
 * gains nothing keeps its identity.
 */
export function withPartsBelow(workstreams: readonly Workstream[], links: readonly Link[], runsOn: (id: string) => string | null | undefined): Workstream[] {
  const started = new Map<string, string[]>();
  for (const l of links) if (isChildLink(l)) started.set(l.parentId, [...(started.get(l.parentId) ?? []), l.childId]);
  const taken = new Set(workstreams.flatMap((w) => w.sessionIds));
  return workstreams.map((w) => {
    const holder = w.heldOn?.id ?? null;
    const members = [...w.sessionIds];
    // Grows as it is walked: what a session that joined here started joins too.
    for (const member of members) {
      const on = runsOn(member);
      if (on === undefined || on === holder) continue;
      for (const child of started.get(member) ?? []) {
        if (taken.has(child) || w.left?.includes(child) || runsOn(child) === undefined) continue;
        taken.add(child);
        members.push(child);
      }
    }
    return members.length > w.sessionIds.length ? { ...w, sessionIds: members } : w;
  });
}

/**
 * One workstream for each session, whichever computer draws it. A part on another computer that splits its own work
 * across projects makes a workstream there, since that computer may not know yet of the one the part is in; so two
 * computers can each hold a workstream naming the part. The one the part was given its work in stands, and the part's
 * own is drawn as the piece of it that it is: left out, with its sessions in the one that stands (`into` says which).
 * Nothing stored changes, so once the part is taken out it leads its own again. Of two that both name a session under
 * their leads, the older keeps it. Every rule reads the workstreams alone, never which computer asks, so all agree.
 * Workstreams of one computer are never reconciled with each other: its tables hold a session once.
 */
export function oneWorkstreamEach(workstreams: readonly Workstream[]): { workstreams: Workstream[]; into: ReadonlyMap<string, string> } {
  const into = new Map<string, string>();
  if (!workstreams.some((w) => w.heldOn)) return { workstreams: [...workstreams], into };
  const holder = (w: Workstream) => w.heldOn?.id ?? null;
  const oldestFirst = [...workstreams].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
  const under = new Map<string, Workstream[]>();
  for (const w of oldestFirst) for (const id of w.sessionIds.slice(1)) under.set(id, [...(under.get(id) ?? []), w]);
  /** The workstream another computer holds that names this one's lead as a part. */
  const outer = (w: Workstream) => under.get(leadOf(w) ?? '')?.find((x) => x.id !== w.id && holder(x) !== holder(w));
  for (const w of oldestFirst) {
    const seen = new Set([w.id]);
    let at = w;
    for (let up = outer(at); up; up = outer(at)) {
      // Each names the other's lead: the oldest of them stands.
      if (seen.has(up.id)) {
        at = oldestFirst.find((x) => seen.has(x.id))!;
        break;
      }
      seen.add(up.id);
      at = up;
    }
    if (at.id !== w.id) into.set(w.id, at.id);
  }
  const standing = oldestFirst.filter((w) => !into.has(w.id));
  const keeps = new Map<string, Workstream>();
  for (const w of standing) keeps.set(leadOf(w) ?? '', w);
  for (const w of standing) for (const id of w.sessionIds) if (!keeps.has(id)) keeps.set(id, w);
  const joined = new Map<string, string[]>();
  for (const w of oldestFirst) {
    const root = into.get(w.id);
    if (root) for (const id of w.sessionIds) {
      const home = standing.find((x) => x.id === root)!;
      if (keeps.has(id) || home.left?.includes(id)) continue;
      keeps.set(id, home);
      joined.set(root, [...(joined.get(root) ?? []), id]);
    }
  }
  return {
    workstreams: workstreams.flatMap((w) => {
      if (into.has(w.id)) return [];
      const own = w.sessionIds.filter((id) => { const k = keeps.get(id)!; return k.id === w.id || holder(k) === holder(w); });
      const more = joined.get(w.id) ?? [];
      return [own.length === w.sessionIds.length && more.length === 0 ? w : { ...w, sessionIds: [...own, ...more] }];
    }),
    into,
  };
}

/** The number of a workstream's last removal, 0 before any: what a wait declared now has seen (`ExpectElsewhere.removalsSeen`). */
export const lastRemoval = (w: Pick<Workstream, 'removals'> | undefined): number => Math.max(0, ...(w?.removals ?? []).map((r) => r.n));

/**
 * Of the waits this computer's sessions declared on sessions elsewhere (`expects`), those that ended because one of the
 * two was taken out of the workstream by hand, or left with one that was. Only the computer a wait was declared on can end
 * it, and the workstream may be held on another, whose heads say who was taken out: by a removal numbered after the wait
 * was declared, also when Undo put the session back before this computer read of either, or still out now (`left`), with
 * what it started that the holder did not know of. One whose sessions are merely out of sight here, or not read yet, stands.
 */
export function waitsTakenOut(expects: readonly ExpectElsewhere[], workstreams: readonly Workstream[], links: readonly Link[]): ExpectElsewhere[] {
  const waits = expects.filter((e) => e.as === 'waiter' && e.workstreamId);
  if (waits.length === 0) return [];
  const parentOf = new Map(links.filter(isChildLink).map((l) => [l.childId, l.parentId]));
  const isOut = (w: Workstream, id: string): boolean => {
    const seen = new Set<string>();
    for (let at: string | undefined = id; at && !seen.has(at) && !w.sessionIds.includes(at); at = parentOf.get(at)) {
      if (w.left?.includes(at)) return true;
      seen.add(at);
    }
    return false;
  };
  return waits.filter((e) => {
    const declaredIn = workstreams.find((x) => x.id === e.workstreamId);
    if (declaredIn?.removals?.some((r) => r.n > (e.removalsSeen ?? 0) && (r.sessionId === e.whoId || r.sessionId === e.targetId))) return true;
    if (workstreams.some((w) => w.sessionIds.includes(e.whoId) && w.sessionIds.includes(e.targetId))) return false;
    return declaredIn !== undefined && (isOut(declaredIn, e.whoId) || isOut(declaredIn, e.targetId));
  });
}
