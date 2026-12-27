// The other computers' sessions, put beside this computer's own for a window to draw
// (docs/designs/account-sessions.md, sections 9.1 and 10). Pure: `Workspace.view()` reads the replica
// and calls this once per change.
//
// - A remote session is filed as its own machine filed it: that status travels in its head, with the
//   git evidence only that machine has. Nothing here guesses.
// - Its project is this computer's project of the same repository when there is one (matched by
//   repository key, for display only). A project no folder of this computer is, is listed with its
//   sessions and marked `away`.
// - Every project another computer has is listed (its record, shared/account-projects.ts), once per
//   repository: two computers' clones are one project. A plain folder is listed as its computer's only.
// - A remote session's tree and workstream are as its machine says them in its head (issue 83,
//   shared/account-workstreams.ts): its start link joins `links`, so the sidebar, a workstream's page and the
//   session map draw its tree, and the workstreams other computers hold are listed beside this computer's own,
//   each marked with the computer that holds it. What a workstream's part on another computer started, its reviewer
//   say, is in the workstream too (`withPartsBelow`), and a session two computers' workstreams name is in one, the same on
//   every computer (`oneWorkstreamEach`).
// - A remote session is arranged as the account arranges it (shared/account-arrangement.ts): its group, its tags and
//   the title set for it come from the account's fields this computer holds (`arranged`), changed from any device.
// - Whether a remote session is archived is the account's (shared/account-archive.ts, `accountArchive`): its archive
//   field where the account says one, else what its computer says, and a session under an archived one goes with it.
// - Objects this computer already had keep their identity, so a row that did not change is not redrawn.
import type { Project, SessionView, WorkspaceState } from '@kestrel/agent-contract/core';
import { awayIdOfFolder, awayIdOfRepo, type AccountProject } from '@kestrel/agent-contract/connect';
import { isArchived, visibleWorkstreams, oneWorkstreamEach, remoteLinks, remoteWorkstreams, withPartsBelow } from '@kestrel/agent-contract/delegation';
import { arrangedElsewhere, arrangedProject, arrangedWorkstream } from './shared/account-arrangement.ts';
import { accountArchive, type ArchiveFact } from '@kestrel/agent-contract/sidebar';
import { ACCOUNT_ARCHIVE_LISTED_MAX, refusalsOf, type AccountArchiveView } from '@kestrel/agent-contract/sidebar';
import { archivedField, stampSet, type Fields } from '@kestrel/agent-contract/sidebar';
import type { AccountHead, Machine } from '@kestrel/agent-contract/computers';
import { listedNowhere } from './filing.ts';
import { buildTree, type SessionWait } from '@kestrel/agent-contract/core';
import { visibleWaits } from '@kestrel/agent-contract/sessions';

const NO_TAGS: readonly string[] = [];

/** One rule says whether each remote session is archived, from the account's fields, the heads and how they were started. */
export function archivedOnAccountOf(heads: readonly AccountHead[], own: ReadonlySet<string>, arranged: Fields | null): (id: string) => boolean {
  const facts = new Map<string, ArchiveFact>(heads.map((h) => [h.id, { archived: Boolean(h.archived), on: h.runsOn, ...(h.archivedWith ? { archivedWith: h.archivedWith } : {}), ...(h.archivedWithContainer ? { withContainer: true } : {}) }]));
  return accountArchive(arranged, facts, remoteLinks(heads, own));
}

/** The sessions of other computers that archiving `id` on the account would take out of sight, itself among them: the plan a window asks about, and the write's own. */
export function takenOnAccount(id: string, heads: readonly AccountHead[], own: ReadonlySet<string>, book: Fields, at: number): string[] {
  const before = archivedOnAccountOf(heads, own, book);
  const after = archivedOnAccountOf(heads, own, stampSet(book, { [archivedField(id)]: true }, at));
  return heads.filter((h) => !own.has(h.id) && !before(h.id) && after(h.id)).map((h) => h.id);
}

/**
 * What a phone draws the account's archives by (shared/archive-refusal.ts, `AccountArchiveView`): of the sessions other
 * computers run, those the account draws archived that their computer lists in sight, and those it draws not archived
 * that their computer lists archived, by the same rule the view draws them by; and every set-back `view` carries. `own`:
 * this computer's sessions, which are never listed (their computer is this one).
 */
export function accountArchiveView(view: Pick<WorkspaceState, 'sessions' | 'archived'>, heads: readonly AccountHead[], own: ReadonlySet<string>, arranged: Fields | null): AccountArchiveView {
  const drawn = archivedOnAccountOf(heads, own, arranged);
  const archived: string[] = [];
  const restored: string[] = [];
  for (const head of heads) {
    if (own.has(head.id)) continue;
    const onAccount = drawn(head.id);
    if (onAccount && !head.archived && archived.length < ACCOUNT_ARCHIVE_LISTED_MAX) archived.push(head.id);
    if (!onAccount && head.archived && restored.length < ACCOUNT_ARCHIVE_LISTED_MAX) restored.push(head.id);
  }
  return { archived, restored, refused: refusalsOf(view).slice(0, ACCOUNT_ARCHIVE_LISTED_MAX) };
}

/**
 * The id a project only another computer has is listed under: by its repository when it has one, so two machines' clones are one project.
 * No `:` in it: a page's panes are known by `project:<id>` (shared/scope.ts).
 */
export function awayProjectId(head: Pick<AccountHead, 'runsOn' | 'project' | 'repos'>): string | null {
  if (!head.project) return null;
  return head.repos[0] ? awayIdOfRepo(head.repos[0]) : awayIdOfFolder(head.runsOn, head.project.id);
}

function viewOf(head: AccountHead, projectId: string | null, arranged: ReturnType<typeof arrangedElsewhere>): SessionView {
  return {
    id: head.id,
    title: arranged.title ?? head.title,
    agent: head.agent,
    state: head.state,
    note: head.note,
    ...(head.openCards ? { openCards: head.openCards } : {}),
    ...(head.pendingInputIds ? { pendingInputIds: head.pendingInputIds } : {}),
    ...(head.lastReply ? { lastReply: head.lastReply } : {}),
    startedIn: projectId,
    startedFolderId: null,
    landedIn: head.filing === 'landed' ? projectId : null,
    worktreePath: null,
    branch: head.branch,
    worktreeDiscarded: false,
    ...(arranged.markedComplete ? { markedComplete: true } : {}),
    groupId: arranged.groupId ?? null,
    createdAt: head.createdAt,
    updatedAt: head.updatedAt,
    lastActivityAt: head.lastActivityAt,
    ...(head.completedAt !== undefined ? { completedAt: head.completedAt } : {}),
    ...(head.stopped ? { stopped: true } : {}),
    ...(head.review ? { review: head.review } : {}),
    ...(head.guide ? { purpose: head.guide } : {}),
    ...(head.scheduledWorkspace ? { purpose: 'scheduled-workspace' as const } : {}),
    ...(head.jobRun ? { jobRun: head.jobRun } : {}),
    ...(head.ranBy ? { ranBy: head.ranBy } : {}),
    ...(head.hostId ? { hostId: head.hostId } : {}),
    // A sidebar of a session there: drawn in its pane beside that session, and listed nowhere, as one here is.
    ...(head.aside ? { aside: head.aside } : {}),
    runsOn: head.runsOn,
    filing: { projectId: head.filing === 'unscoped' ? null : projectId, status: head.aside ? 'hidden' : projectId === null && head.filing !== 'hidden' ? 'unscoped' : head.filing, discarded: false },
    folderId: null,
    tags: arranged.tags ?? NO_TAGS,
    request: head.request,
    ...(head.requestRef ? { requestRef: head.requestRef } : {}),
  };
}

type Elsewhere = NonNullable<Project['elsewhere']>;

/**
 * The computer a project only others have is carried out on from here: the first that holds it (in the order the view
 * lists them) among `reachable`, the account's other computers; null when none of them is.
 */
export function holderOf(project: Pick<Project, 'elsewhere'>, reachable: readonly Pick<Machine, 'id'>[]): Elsewhere['machines'][number] | null {
  const ids = new Set(reachable.map((m) => m.id));
  return project.elsewhere?.machines.find((m) => ids.has(m.id)) ?? null;
}

/**
 * The projects this computer lists but has no folder of, by the id each is listed under, and where each
 * repository key is listed. One per repository: every computer's record of a repository joins the same one.
 */
class AwayProjects {
  readonly byId = new Map<string, Project & { elsewhere: Elsewhere }>();
  private readonly byKey = new Map<string, string>();

  find(repos: readonly string[]): string | undefined {
    return repos.map((k) => this.byKey.get(k)).find((id) => id !== undefined);
  }

  /** Adds what one computer says of a project: its name (the first said wins), the computer with its id for the project, its repositories, its folders. */
  add(id: string, name: string, machine: Elsewhere['machines'][number] | null, repos: readonly string[], folders: Elsewhere['folders']): void {
    const was = this.byId.get(id);
    const machines = was?.elsewhere.machines ?? [];
    const elsewhere: Elsewhere = {
      machines: machine && !machines.some((m) => m.id === machine.id) ? [...machines, machine] : machines,
      repos: [...new Set([...(was?.elsewhere.repos ?? []), ...repos])],
      folders: was && was.elsewhere.folders.length > 0 ? was.elsewhere.folders : folders,
    };
    this.byId.set(id, { id, name: was?.name || name || 'Project', folders: [], defaultFolderId: null, away: true, elsewhere });
    for (const key of repos) if (!this.byKey.has(key)) this.byKey.set(key, id);
  }
}

/**
 * `state` with the sessions of `heads` added, and every project another computer has that this one does
 * not (`projects`, from their records), with its sessions if any and with none if none. `keys` are this
 * computer's projects' repository keys. `waits` are all this computer keeps, shown by the members drawn here. With no head and no project it is `state` itself.
 *
 * A computer that has not updated sends no project records: a project of its is still listed from its
 * sessions' heads, as before.
 */
export function withRemote(state: WorkspaceState, heads: readonly AccountHead[], machines: readonly Machine[], keys: ReadonlyMap<string, readonly string[]>, projects: readonly AccountProject[] = [], arranged: Fields | null = null, waits: readonly SessionWait[] = state.waits ?? []): WorkspaceState {
  if (heads.length === 0 && projects.length === 0) return state;
  const own = new Set([...state.sessions, ...state.archived.sessions].map((s) => s.id));
  const byKey = new Map<string, string>();
  // An archived project still claims its repository: its sessions from elsewhere stay out of sight with it.
  const hiddenProjects = new Set(state.archived.projects.map((p) => p.id));
  for (const project of [...state.projects, ...state.archived.projects]) for (const key of keys.get(project.id) ?? []) if (!byKey.has(key)) byKey.set(key, project.id);
  const local = (repos: readonly string[]) => repos.map((k) => byKey.get(k)).find((id) => id !== undefined);

  const away = new AwayProjects();
  // This computer's projects that other computers have too, and their ids there: where New session may also start them.
  const alsoOn = new Map<string, NonNullable<Project['alsoOn']>>();
  // Records in a stable order, so which computer's name a shared project takes does not change between pushes.
  for (const p of [...projects].sort((a, b) => a.machine.name.localeCompare(b.machine.name) || a.id.localeCompare(b.id))) {
    const mine = local(p.repos);
    if (mine !== undefined) {
      const there = alsoOn.get(mine) ?? [];
      if (!there.some((m) => m.id === p.machine.id)) alsoOn.set(mine, [...there, { id: p.machine.id, name: p.machine.name, projectId: p.id }]);
      continue;
    }
    const id = away.find(p.repos) ?? (p.repos[0] ? awayIdOfRepo(p.repos[0]) : awayIdOfFolder(p.machine.id, p.id));
    away.add(id, p.name, { ...p.machine, projectId: p.id }, p.repos, p.folders);
  }

  const remote: SessionView[] = [];
  const remoteArchived: SessionView[] = [];
  // A group in sight holds it; in an archived group it is out of sight with the group; any other group is none.
  const groupsShown = new Set(state.groups.map((g) => g.id));
  const groupsArchived = new Set(state.archived.groups.map((g) => g.id));
  const archivedOnAccount = archivedOnAccountOf(heads, own, arranged);
  for (const head of heads) {
    // A session this computer has is its own, whatever another machine says.
    if (own.has(head.id)) continue;
    const here = local(head.repos);
    if (here && hiddenProjects.has(here)) continue;
    // A plain folder's sessions go under `machine|<computer>|<project>`, the id its record is listed under too.
    const projectId = here ?? away.find(head.repos) ?? awayProjectId(head);
    const machine = machines.find((m) => m.id === head.runsOn);
    if (!here && projectId && head.project) away.add(projectId, head.project.name, machine ? { ...machine, projectId: head.project.id } : null, head.repos, []);
    const said = arranged ? arrangedElsewhere(arranged, head.id) : {};
    const inArchivedGroup = said.groupId ? groupsArchived.has(said.groupId) : false;
    const groupId = said.groupId && (groupsShown.has(said.groupId) || inArchivedGroup) ? said.groupId : null;
    (archivedOnAccount(head.id) || inArchivedGroup ? remoteArchived : remote).push(viewOf(head, projectId, { ...said, groupId }));
  }
  // A project only another computer has is named and archived as the account says (`arrangedProject`): renamed or
  // archived from any computer. An archived one is out of sight with its sessions, as this computer's own are.
  const awayShown: Project[] = [];
  const awayArchived: Project[] = [];
  for (const project of away.byId.values()) {
    const said = arranged ? arrangedProject(arranged, project.id) : {};
    const drawn = said.name && said.name !== project.name ? { ...project, name: said.name } : project;
    (said.archived ? awayArchived : awayShown).push(drawn);
  }
  if (awayArchived.length > 0) {
    const gone = new Set(awayArchived.map((p) => p.id));
    const inSight = (s: SessionView) => !s.startedIn || !gone.has(s.startedIn);
    remote.splice(0, remote.length, ...remote.filter(inSight));
    remoteArchived.splice(0, remoteArchived.length, ...remoteArchived.filter(inSight));
  }
  if (remote.length === 0 && remoteArchived.length === 0 && away.byId.size === 0 && alsoOn.size === 0) return state;
  const sessions = remote.length > 0 ? [...state.sessions, ...remote] : state.sessions;
  const inGroup = (groupId: string | null) => sessions.filter((s) => s.groupId === groupId && !listedNowhere(s)).map((s) => s.id);
  // Every list a remote session joined is drawn again: the sessions with no group, and each group one is in.
  const regrouped = [...new Set(remote.flatMap((s) => (s.groupId ? [s.groupId] : [])))];
  const ownProjects = alsoOn.size > 0 ? state.projects.map((p) => (alsoOn.has(p.id) ? { ...p, alsoOn: alsoOn.get(p.id)! } : p)) : state.projects;
  const listed = new Set([...remote, ...remoteArchived].map((s) => s.id));
  const shownHeads = heads.filter((h) => listed.has(h.id));
  // As this computer's own: a session out of sight is no one's child or parent in the drawing.
  const hiddenIds = new Set(remoteArchived.map((s) => s.id));
  const extraLinks = remoteLinks(shownHeads, own).filter((l) => !hiddenIds.has(l.childId) && !hiddenIds.has(l.parentId));
  const links = extraLinks.length > 0 ? [...state.links, ...extraLinks] : state.links;
  const ownWorkstreams = new Set([...state.workstreams, ...state.archivedWorkstreams].map((w) => w.id));
  const elsewhere = remoteWorkstreams(shownHeads, machines, ownWorkstreams, new Set(sessions.map((s) => s.id)), arranged ? (id) => arrangedWorkstream(arranged, id) : undefined);
  // Archived ones with the rest: which workstream a session is in does not change when that one is put away.
  const one = oneWorkstreamEach([...state.workstreams, ...elsewhere.active, ...state.archivedWorkstreams, ...elsewhere.archived]);
  const computerOf = new Map(sessions.map((s) => [s.id, s.runsOn ?? null]));
  const workstreams = withPartsBelow(one.workstreams, links, (id) => computerOf.get(id));
  // A wait declared in a workstream drawn as a piece of another is shown there.
  const declared = waits.map((w) => (one.into.has(w.workstreamId) ? { ...w, workstreamId: one.into.get(w.workstreamId)! } : w));
  return {
    ...state,
    projects: awayShown.length > 0 ? [...ownProjects, ...awayShown] : ownProjects,
    sessions,
    links,
    trees: remote.length > 0 ? { ...state.trees, ungrouped: buildTree(inGroup(null), links), ...Object.fromEntries(regrouped.map((g) => [g, buildTree(inGroup(g), links)])) } : state.trees,
    // An active one lists the sessions in sight only, also those that joined it from another (`shownWorkstreams`).
    workstreams: visibleWorkstreams(workstreams.filter((w) => !isArchived(w)), new Set(computerOf.keys())),
    archivedWorkstreams: workstreams.filter(isArchived),
    waits: visibleWaits(declared, workstreams),
    ...(remoteArchived.length > 0 || awayArchived.length > 0 ? { archived: { ...state.archived, sessions: remoteArchived.length > 0 ? [...state.archived.sessions, ...remoteArchived] : state.archived.sessions, projects: awayArchived.length > 0 ? [...state.archived.projects, ...awayArchived] : state.archived.projects } } : {}),
    machines: machines.filter((m) => remote.some((s) => s.runsOn === m.id) || remoteArchived.some((s) => s.runsOn === m.id)),
  };
}
