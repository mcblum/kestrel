// What of this computer's arrangement is the account's, under what names, and how the account's comes back here
// (docs/designs/account-sessions.md, 6.2 "as built"; shared/arrangement.ts has the record and the merge). Pure.
//
// The fields, one per thing arranged:
//   g|<group>                {createdAt, auto}; null once deleted       g|<group>|name, |project, |archived
//   s|<session>|group        the group it is in, null for none           s|<session>|tags, |title
//   s|<session>|archived     true archived in its own right, null not, or set back (shared/account-archive.ts)
//   o|order, o|projects, o|tags, o|workstreams, o|menu, o|mode           the sidebar's orders, each one value
//   menu|<destination>|hidden                                      each top destination independently
//   c|p|<project>, c|t|<tag>, c|w|<workstream>, c|ws                    Settings → Colours
//   d|<request key>          true while a review request is dismissed
//   p|<kind>:<id>, o|pins    the pins (shared/account-pins.ts)
//
// Ids: sessions and groups are UUIDs made once, the same on every computer, so a group is one group everywhere: two
// groups of the same name made on two computers stay two groups (nothing merges by name). A project travels under the
// name every computer draws it by (account-projects.ts): `account|<repository key>`, or `machine|<computer>|<id>` for a
// plain folder; this computer's own project of that repository is its own id here.
//
// Kept off Kestrel Connect stays put: a session of a project kept off (or of no project, when that is kept off) and a
// sidebar have no field; a project kept off has no colour, no place in an order and no pin; a review request of its
// repository no dismissal. A group of a project kept off is cleared on the account (its id alone travels, as cleared),
// and never changed here by what the account says. Text with a key shape in it (a title, a group's name, a tag) is not
// sent; it stays as this computer has it.
import type { Group } from '@kestrel/agent-contract/model';
import { archiveActions, archivedField, ARCHIVES_COMPARED, ownArchiveValue, type ArchiveAction } from './account-archive.ts';
import { awayIdOfFolder, awayIdOfRepo, isAwayProjectId } from '@kestrel/agent-contract/shared/account-projects';
import { BEFORE_THE_ACCOUNT, type FieldValue, type Fields, type SetAt, type Stamped } from '@kestrel/agent-contract/shared/arrangement';
import { sanitizeColours, type ColourSettings } from './colours.ts';
import type { PinRef } from '@kestrel/agent-contract/shared/pins';
import { holdsKey } from '@kestrel/agent-contract/shared/project-material-record';
import type { SessionOrder } from '@kestrel/agent-contract/shared/session-order';
import { MENU_ITEMS, type MenuHidden, type MenuItem } from '@kestrel/agent-contract/shared/sidebar';
import { parseTag, tagKey } from '@kestrel/session-tags';

/** The project id a session with none is kept off under (connect/link/held.ts's `NO_PROJECT`). */
const NO_PROJECT = 'none';
/** The longest title or group name taken from the account. */
const TEXT_MAX = 200;

/** What of this computer the names depend on. */
export interface ArrangementPlaces {
  /** This computer's sessions, archived ones included: the project each is in, and whether it is a sidebar. */
  sessions: readonly { id: string; project: string | null; aside: boolean }[];
  /** This computer's own projects (not another computer's drawn here), archived ones included, with their repository keys. */
  projects: readonly { id: string; repos: readonly string[] }[];
  /** The groups this computer holds: the project each names, if any. */
  groups: readonly { id: string; projectId: string | null }[];
}

/** How this computer's things are named on the account, and back. */
export interface AccountNames {
  /** The name a project travels under; null when it stays here (kept off, or not a project this computer knows). */
  project(id: string): string | null;
  /** A travelling project name as this computer has it: a repository this computer has is its own project's id. */
  projectIn(name: string): string;
  /** A session of this computer's that is not on the account: a sidebar, or kept off. */
  sessionStays(id: string): boolean;
  /** A group of a project kept off. */
  groupStays(id: string): boolean;
  /** A review request of a repository kept off. */
  reviewStays(key: string): boolean;
  /** The name a pin travels under, or null when it stays here. */
  pin(ref: PinRef): string | null;
  /** A pin's travelling name as this computer has it. */
  pinIn(ref: PinRef): string;
}

/** A review request's key is its host, repository and number: the repository, as a project's repository keys name it. */
const reviewRepository = (key: string): string => key.slice(0, key.lastIndexOf('/')).toLowerCase();

export function accountNames(places: ArrangementPlaces, me: string, keptOff: readonly string[]): AccountNames {
  const off = new Set(keptOff);
  const sessions = new Map(places.sessions.map((s) => [s.id, s]));
  const projects = new Map(places.projects.map((p) => [p.id, p]));
  const groups = new Map(places.groups.map((g) => [g.id, g]));
  const byRepo = new Map<string, string>();
  for (const p of places.projects) for (const key of p.repos) if (!byRepo.has(key)) byRepo.set(key, p.id);
  const offRepos = new Set(places.projects.filter((p) => off.has(p.id)).flatMap((p) => p.repos));
  const project = (id: string): string | null => {
    const p = projects.get(id);
    if (!p) return isAwayProjectId(id) ? id : null;
    if (off.has(p.id)) return null;
    return p.repos[0] ? awayIdOfRepo(p.repos[0]) : awayIdOfFolder(me, p.id);
  };
  const projectIn = (name: string): string => {
    if (name.startsWith('account|')) return byRepo.get(name.slice('account|'.length)) ?? name;
    const mine = `machine|${me}|`;
    return name.startsWith(mine) && projects.has(name.slice(mine.length)) ? name.slice(mine.length) : name;
  };
  const sessionStays = (id: string): boolean => {
    const s = sessions.get(id);
    return Boolean(s && (s.aside || off.has(s.project ?? NO_PROJECT)));
  };
  const groupStays = (id: string): boolean => {
    const projectId = groups.get(id)?.projectId;
    return Boolean(projectId && projects.has(projectId) && project(projectId) === null);
  };
  const reviewStays = (key: string): boolean => offRepos.has(reviewRepository(key));
  const pin = (ref: PinRef): string | null => {
    if (ref.kind === 'group') return groupStays(ref.id) ? null : ref.id;
    if (ref.kind === 'review') return reviewStays(ref.id) ? null : ref.id;
    if (ref.kind === 'session') return sessionStays(ref.id) ? null : ref.id;
    return project(ref.id);
  };
  const pinIn = (ref: PinRef): string => (ref.kind === 'project' ? projectIn(ref.id) : ref.id);
  return { project, projectIn, sessionStays, groupStays, reviewStays, pin, pinIn };
}

/** The sidebar's orders that are the account's (shared/sidebar.ts): the rest of the sidebar is this window's. */
export interface SidebarOrders {
  order?: string[];
  projectOrder?: string[];
  tagOrder?: string[];
  workstreamOrder?: string[];
  menuOrder?: string[];
  menuHidden?: MenuHidden;
  sessionOrder?: SessionOrder;
}
export const ORDER_FIELDS = { order: 'o|order', projectOrder: 'o|projects', tagOrder: 'o|tags', workstreamOrder: 'o|workstreams', menuOrder: 'o|menu' } as const;
export const menuHiddenField = (id: MenuItem): string => `menu|${id}|hidden`;
export const MODE_FIELD = 'o|mode';

/** One group as this computer holds it, with whether it is archived. */
export interface LocalGroup extends Omit<Group, 'projectId'> {
  projectId: string | null;
  archived: boolean;
}

/** This computer's arrangement, as it is now. A part that is null is not known here yet and is left alone. */
export interface LocalArrangement {
  groups: readonly LocalGroup[];
  /**
   * This computer's own sessions, archived ones included: `archived` here, and `archivedWith` the top session whose
   * archive took it along (shared/archive.ts, `along`).
   */
  sessions: readonly { id: string; groupId: string | null; tags: readonly string[]; title: string; createdAt: number; markedComplete?: boolean; archived?: boolean; archivedWith?: string }[];
  /**
   * Whether this computer carries out the account's archives of its sessions (a runtime is attached). When not, its
   * sessions' archives are neither stamped nor taken: the field is left as the account has it.
   */
  takesArchives?: boolean;
  orders: SidebarOrders | null;
  colours: ColourSettings | null;
  dismissed: readonly string[] | null;
}

export const groupField = (id: string, field?: 'name' | 'project' | 'archived'): string => (field ? `g|${id}|${field}` : `g|${id}`);
export const sessionField = (id: string, field: 'group' | 'tags' | 'title' | 'complete' | 'archived'): string => (field === 'archived' ? archivedField(id) : `s|${id}|${field}`);
const COLOUR_PROJECT = 'c|p|';
const COLOUR_TAG = 'c|t|';
const COLOUR_WORKSTREAM = 'c|w|';
const COLOURS_ON = 'c|ws';
const DISMISSED = 'd|';

/** The id a `g|` or `s|` field is about. */
const idOf = (key: string): string => key.split('|')[1] ?? '';

/** Every field this computer has now, as it travels: what is kept off is not among them. */
export function fieldsOfLocal(local: LocalArrangement, names: AccountNames): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {};
  for (const g of local.groups) {
    if (names.groupStays(g.id)) {
      out[groupField(g.id)] = null;
      continue;
    }
    out[groupField(g.id)] = { createdAt: g.createdAt, auto: g.auto };
    out[groupField(g.id, 'name')] = g.name;
    out[groupField(g.id, 'project')] = g.projectId ? names.project(g.projectId) : null;
    out[groupField(g.id, 'archived')] = g.archived ? true : null;
  }
  for (const s of local.sessions) {
    if (names.sessionStays(s.id)) continue;
    out[sessionField(s.id, 'group')] = s.groupId;
    out[sessionField(s.id, 'tags')] = s.tags.length > 0 ? [...s.tags] : null;
    out[sessionField(s.id, 'title')] = s.title;
    if (s.markedComplete) out[sessionField(s.id, 'complete')] = true;
    const archived = local.takesArchives ? ownArchiveValue(s) : undefined;
    if (archived !== undefined) out[archivedField(s.id)] = archived;
  }
  // This computer has compared its archives with the book: its own mark, never sent (`sendable`).
  if (local.takesArchives) out[ARCHIVES_COMPARED] = true;
  if (local.orders) {
    const o = local.orders;
    const stays = (id: string) => names.sessionStays(id) || names.groupStays(id);
    if (o.order) out[ORDER_FIELDS.order] = o.order.filter((id) => !stays(id));
    if (o.projectOrder) out[ORDER_FIELDS.projectOrder] = o.projectOrder.flatMap((id) => names.project(id) ?? []);
    for (const key of ['tagOrder', 'workstreamOrder', 'menuOrder'] as const) if (o[key]) out[ORDER_FIELDS[key]] = [...o[key]!];
    for (const id of MENU_ITEMS) {
      const hidden = o.menuHidden?.[id];
      if (hidden !== undefined) out[menuHiddenField(id)] = hidden;
    }
    if (o.sessionOrder) out[MODE_FIELD] = o.sessionOrder;
  }
  if (local.colours) {
    const c = local.colours;
    for (const [id, colour] of Object.entries(c.projects)) {
      const name = names.project(id);
      if (name) out[COLOUR_PROJECT + name] = colour;
    }
    for (const [tag, colour] of Object.entries(c.tags)) out[COLOUR_TAG + tag] = colour;
    for (const [id, colour] of Object.entries(c.workstreams)) out[COLOUR_WORKSTREAM + id] = colour;
    out[COLOURS_ON] = c.workstreamColours;
  }
  if (local.dismissed) for (const key of local.dismissed) if (!names.reviewStays(key)) out[DISMISSED + key] = true;
  return out;
}

/**
 * When a field the book has no entry for got the value this computer has (`stampChanges`): everything, when this
 * computer never knew the account (`book` null); a field of a session or group the book holds no field of at all, when
 * that session or group was made, since every value it has it has had from then (or from moments after, before the
 * first pass found it). A new field of a session or group the book already knows (a first tag, a first group) is a
 * change found now, and so is everything else.
 */
export function setAtOf(local: LocalArrangement, book: Fields | null): SetAt {
  if (book === null) return () => BEFORE_THE_ACCOUNT;
  const known = new Set<string>();
  for (const key of Object.keys(book)) if (key.startsWith('s|') || key.startsWith('g|')) known.add(thingOf(key));
  const made = new Map<string, number>();
  for (const s of local.sessions) made.set(`s|${s.id}`, s.createdAt);
  for (const g of local.groups) made.set(`g|${g.id}`, g.createdAt);
  return (key) => {
    if (!key.startsWith('s|') && !key.startsWith('g|')) return undefined;
    const thing = thingOf(key);
    return known.has(thing) ? undefined : made.get(thing);
  };
}

/** The session or group a `s|` or `g|` field is about, as `s|<id>` or `g|<id>`. */
const thingOf = (key: string): string => key.split('|', 2).join('|');

/** Whether a field is this computer's to clear when it no longer has it: what it holds and is on the account. */
export function ownsField(key: string, local: LocalArrangement, names: AccountNames): boolean {
  // Every computer holds every group of the account: one the book has and this computer does not, it deleted.
  if (key.startsWith('g|')) return true;
  if (key.startsWith('s|')) {
    const id = idOf(key);
    const session = local.sessions.find((s) => s.id === id);
    if (!session || names.sessionStays(id)) return false;
    // An archive is this computer's to clear only while it takes them, and not for a session another's archive took along.
    return key !== archivedField(id) || (Boolean(local.takesArchives) && ownArchiveValue(session) !== undefined);
  }
  if (key.startsWith(COLOUR_PROJECT)) return local.colours !== null && !stayingProjectName(key.slice(COLOUR_PROJECT.length), names);
  if (key.startsWith('c|')) return local.colours !== null;
  if (key.startsWith(DISMISSED)) return local.dismissed !== null && !names.reviewStays(key.slice(DISMISSED.length));
  return false;
}

/** A travelling project name that is this computer's project kept off. */
const stayingProjectName = (name: string, names: AccountNames): boolean => {
  const here = names.projectIn(name);
  return here !== name && names.project(here) === null;
};

const texts = (value: FieldValue): string[] => (typeof value === 'string' ? [value] : Array.isArray(value) ? value.flatMap((v) => texts(v as FieldValue)) : value !== null && typeof value === 'object' ? Object.values(value).flatMap(texts) : []);

/** Whether a field may go into this computer's record: nothing of what stays here, and no text with a key shape in it. */
export function sendable(key: string, stamped: Stamped, names: AccountNames): boolean {
  if (key === ARCHIVES_COMPARED) return false;
  if (key.startsWith('s|') && names.sessionStays(idOf(key))) return false;
  if (key.startsWith(COLOUR_PROJECT) && stayingProjectName(key.slice(COLOUR_PROJECT.length), names)) return false;
  if (key.startsWith(DISMISSED) && names.reviewStays(key.slice(DISMISSED.length))) return false;
  if (key.startsWith('p|session:') && names.sessionStays(key.slice('p|session:'.length))) return false;
  return !texts(stamped[1]).some(holdsKey) && !holdsKey(key);
}

/**
 * The account's fields without what is no longer anything: the fields of a group cleared but the clear itself, and,
 * once it is known which sessions exist (`sessions`), the fields of a session that is nowhere.
 */
export function withoutGone(fields: Fields, sessions: ReadonlySet<string> | null): Fields {
  const entries = Object.entries(fields);
  const kept = entries.filter(([key]) => {
    if (key.startsWith('g|')) {
      const parts = key.split('|');
      return parts.length === 2 || fields[groupField(parts[1]!)]?.[1] !== null;
    }
    if (key.startsWith('s|') && sessions) return sessions.has(idOf(key));
    return true;
  });
  return kept.length === entries.length ? fields : Object.fromEntries(kept);
}

/** What this computer changes to hold the account's arrangement. Every part is null or empty when nothing changes. */
export interface ArrangementPlan {
  /** Groups to make or change to exactly this, and groups to delete. */
  groups: { put: LocalGroup[]; remove: string[] };
  /** This computer's sessions whose group, tags or title change, with only what changes. */
  sessions: { id: string; groupId?: string | null; tags?: string[]; title?: string; markedComplete?: boolean }[];
  orders: SidebarOrders | null;
  colours: ColourSettings | null;
  dismissed: string[] | null;
  /** This computer's sessions archived or restored to hold the account's archives, carried out by the runtime (shared/account-archive.ts). */
  archives: ArchiveAction[];
}

const value = (fields: Fields, key: string): FieldValue | undefined => fields[key]?.[1];
const text = (v: FieldValue | undefined): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, TEXT_MAX) : null);
const strings = (v: FieldValue | undefined): string[] | null => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 300))] : null);
/** JSON with every object's keys sorted, so two maps holding the same compare the same. */
const canonical = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : x));
const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);

/** Tags as the account has them, each a tag (@kestrel/session-tags), once in any case. */
export function tagsOf(v: FieldValue | undefined): string[] | null {
  if (v === null) return [];
  const list = strings(v);
  if (!list) return null;
  const out: string[] = [];
  for (const raw of list) {
    const parsed = parseTag(raw);
    if ('tag' in parsed && !out.some((t) => tagKey(t) === tagKey(parsed.tag))) out.push(parsed.tag);
  }
  return out;
}

/**
 * `shared` in the places such ids held in `local`, an id new to this computer going at the end; an id that stays here
 * (`stays`) keeps its place. The same array when nothing moves.
 */
export function placeShared(local: readonly string[], shared: readonly string[], stays: (id: string) => boolean): string[] {
  const travelling = shared.filter((id) => !stays(id));
  let next = 0;
  const placed: string[] = [];
  for (const id of local) {
    if (stays(id)) placed.push(id);
    else if (next < travelling.length) placed.push(travelling[next++]!);
  }
  return [...placed, ...travelling.slice(next)];
}

function groupsPlan(merged: Fields, local: LocalArrangement, names: AccountNames): { put: LocalGroup[]; remove: string[]; live: Set<string> } {
  const byId = new Map(local.groups.map((g) => [g.id, g]));
  const live = new Set(local.groups.map((g) => g.id));
  const put: LocalGroup[] = [];
  const remove: string[] = [];
  for (const [key, [, v]] of Object.entries(merged)) {
    if (!key.startsWith('g|') || key.split('|').length !== 2) continue;
    const id = idOf(key);
    const here = byId.get(id);
    // A group of a project kept off is this computer's alone.
    if (here && names.groupStays(id)) continue;
    if (v === null) {
      if (here) {
        remove.push(id);
        live.delete(id);
      }
      continue;
    }
    const head = typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, FieldValue>) : {};
    const projectName = value(merged, groupField(id, 'project'));
    const want: LocalGroup = {
      id,
      name: text(value(merged, groupField(id, 'name'))) ?? here?.name ?? 'Group',
      auto: head.auto === true,
      createdAt: typeof head.createdAt === 'number' ? head.createdAt : (here?.createdAt ?? 0),
      projectId: typeof projectName === 'string' ? names.projectIn(projectName) : null,
      archived: value(merged, groupField(id, 'archived')) === true,
    };
    live.add(id);
    const unchanged = here && here.name === want.name && here.auto === want.auto && here.createdAt === want.createdAt && (here.projectId ?? null) === want.projectId && here.archived === want.archived;
    if (!unchanged) put.push(want);
  }
  return { put, remove, live };
}

function ordersPlan(merged: Fields, local: SidebarOrders | null, names: AccountNames): SidebarOrders | null {
  if (!local) return null;
  const next: SidebarOrders = {};
  const order = strings(value(merged, ORDER_FIELDS.order));
  if (order) next.order = placeShared(local.order ?? [], order, (id) => names.sessionStays(id) || names.groupStays(id));
  const projects = strings(value(merged, ORDER_FIELDS.projectOrder));
  if (projects) next.projectOrder = placeShared(local.projectOrder ?? [], projects.map(names.projectIn), (id) => names.project(id) === null);
  for (const key of ['tagOrder', 'workstreamOrder', 'menuOrder'] as const) {
    const list = strings(value(merged, ORDER_FIELDS[key]));
    if (list) next[key] = list;
  }
  const menuHidden = { ...local.menuHidden };
  for (const id of MENU_ITEMS) {
    const hidden = value(merged, menuHiddenField(id));
    if (typeof hidden === 'boolean') menuHidden[id] = hidden;
  }
  if (Object.keys(menuHidden).length) next.menuHidden = menuHidden;
  const mode = value(merged, MODE_FIELD);
  if (mode === 'recent' || mode === 'custom') next.sessionOrder = mode;
  const changed = (Object.keys(next) as (keyof SidebarOrders)[]).filter((k) => !same(next[k], local[k]));
  return changed.length > 0 ? Object.fromEntries(changed.map((k) => [k, next[k]])) : null;
}

function coloursPlan(merged: Fields, local: ColourSettings | null, names: AccountNames): ColourSettings | null {
  if (!local) return null;
  const projects: Record<string, unknown> = Object.fromEntries(Object.entries(local.projects).filter(([id]) => names.project(id) === null));
  const tags: Record<string, unknown> = {};
  const workstreams: Record<string, unknown> = {};
  let any = false;
  for (const [key, [, v]] of Object.entries(merged)) {
    if (!key.startsWith('c|')) continue;
    any = true;
    if (v === null) continue;
    if (key.startsWith(COLOUR_PROJECT)) projects[names.projectIn(key.slice(COLOUR_PROJECT.length))] = v;
    else if (key.startsWith(COLOUR_TAG)) tags[key.slice(COLOUR_TAG.length)] = v;
    else if (key.startsWith(COLOUR_WORKSTREAM)) workstreams[key.slice(COLOUR_WORKSTREAM.length)] = v;
  }
  if (!any) return null;
  const on = value(merged, COLOURS_ON);
  const next = sanitizeColours({ projects, tags, workstreams, workstreamColours: typeof on === 'boolean' ? on : local.workstreamColours });
  return same(next, local) ? null : next;
}

function dismissedPlan(merged: Fields, local: readonly string[] | null, names: AccountNames): string[] | null {
  if (!local) return null;
  let any = false;
  const on = new Set<string>();
  for (const [key, [, v]] of Object.entries(merged)) {
    if (!key.startsWith(DISMISSED)) continue;
    any = true;
    if (v === true) on.add(key.slice(DISMISSED.length));
  }
  if (!any) return null;
  const kept = local.filter((key) => names.reviewStays(key) || on.has(key));
  const next = [...kept, ...[...on].filter((key) => !local.includes(key))];
  return same(next, local) ? null : next;
}

/** What this computer changes to hold the account's arrangement `merged`. */
export function arrangementPlan(merged: Fields, local: LocalArrangement, names: AccountNames): ArrangementPlan {
  const groups = groupsPlan(merged, local, names);
  const sessions: ArrangementPlan['sessions'] = [];
  for (const s of local.sessions) {
    if (names.sessionStays(s.id)) continue;
    const change: ArrangementPlan['sessions'][number] = { id: s.id };
    const group = value(merged, sessionField(s.id, 'group'));
    if (group !== undefined) {
      const groupId = typeof group === 'string' && groups.live.has(group) ? group : null;
      if (groupId !== s.groupId) change.groupId = groupId;
    } else if (s.groupId && !groups.live.has(s.groupId)) change.groupId = null;
    const tags = tagsOf(value(merged, sessionField(s.id, 'tags')));
    if (tags && !same(tags, s.tags)) change.tags = tags;
    const complete = value(merged, sessionField(s.id, 'complete'));
    if (complete !== undefined && (complete === true) !== Boolean(s.markedComplete)) change.markedComplete = complete === true;
    const title = text(value(merged, sessionField(s.id, 'title')));
    if (title && title !== s.title) change.title = title;
    if (Object.keys(change).length > 1) sessions.push(change);
  }
  const archives = local.takesArchives ? archiveActions(merged, local.sessions, names.sessionStays) : [];
  return { groups: { put: groups.put, remove: groups.remove }, sessions, orders: ordersPlan(merged, local.orders, names), colours: coloursPlan(merged, local.colours, names), dismissed: dismissedPlan(merged, local.dismissed, names), archives };
}

export const emptyPlan = (plan: ArrangementPlan): boolean => plan.groups.put.length === 0 && plan.groups.remove.length === 0 && plan.sessions.length === 0 && !plan.orders && !plan.colours && !plan.dismissed && plan.archives.length === 0;

/** How the account arranges a session another computer runs: its group, tags and the title set for it, where it says. */
export function arrangedElsewhere(fields: Fields, sessionId: string): { groupId?: string | null; tags?: string[]; title?: string; markedComplete?: boolean } {
  const out: ReturnType<typeof arrangedElsewhere> = {};
  const complete = value(fields, sessionField(sessionId, 'complete'));
  if (complete !== undefined) out.markedComplete = complete === true;
  const group = value(fields, sessionField(sessionId, 'group'));
  if (group !== undefined) out.groupId = typeof group === 'string' ? group : null;
  const tags = tagsOf(value(fields, sessionField(sessionId, 'tags')));
  if (tags && tags.length > 0) out.tags = tags;
  const title = text(value(fields, sessionField(sessionId, 'title')));
  if (title) out.title = title;
  return out;
}
