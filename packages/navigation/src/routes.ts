// Page routes, as stored in a page tab's path (`#/project/x`). Pure and browser-safe: the UI's
// route.ts builds on these, and the sidebar asks `selectsRow` which row the open page belongs to.
import { OVERVIEW_SECTIONS, type OverviewSection } from './overview.ts';
import { DEFAULT_REQUEST_FILTER, isRequestFilter, type RequestFilter } from './pull-request-list.ts';

/** A project page's local tabs, in the order of its top bar. Sessions is the default and has no path of its own. */
export const PROJECT_TABS = ['sessions', 'instructions', 'files', 'artifacts', 'agents', 'settings'] as const;
export type ProjectTab = (typeof PROJECT_TABS)[number];
/** The sections of a project's Settings tab, in menu order; a path selects the visible section. */
export const PROJECT_SECTIONS = ['general', 'folders', 'git', 'actions', 'scripts', 'environment', 'agent-setup'] as const;
export type ProjectSection = (typeof PROJECT_SECTIONS)[number];

/** Settings' sections, in the order of its list (ui SettingsPage draws its list from this). */
export const SETTINGS_SECTIONS = ['general', 'appearance', 'colours', 'notifications', 'shortcuts', 'presets', 'workflow', 'factories', 'bearings', 'agent-setup', 'usage', 'environment', 'permissions', 'git', 'code-reviews', 'tickets', 'connections', 'vault', 'worktrees', 'experimental', 'archived'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
/** Pages under a Settings section that have an address of their own (an MCP server's page is by name, `agent-setup/mcp/<name>`). */
export const SETTINGS_PAGES = ['connections/recovery', 'connections/setup', 'agent-setup/mcp/new', 'notifications/channel/new'] as const;

export type View =
  | { kind: 'updates' }
  /** Kestrel Feed: what waits on the user, then what finished, one post at a time (feed.ts). */
  | { kind: 'feed' }
  | { kind: 'bearings'; threadId?: string; tab?: 'followups' }
  /** The plan of a followup's run (`#/followup/<id>`), reached from the followup. */
  | { kind: 'followup'; id: string }
  /**
   * The Artifacts page (kestrel-artifacts.md, section 10): All (`#/artifacts`) and Removed (`…/removed`), and Add file
   * (`…/add`, or from a project's or factory's Artifacts tab `…/add/project/<id>` and `…/add/factory/<id>`, which it
   * starts in and goes back to).
   */
  | { kind: 'artifacts'; filter?: 'removed'; add?: true; owner?: ArtifactOwner }
  /** One artifact, opened in a tab of the top strip (`#/artifact/<id>`), and its Rename page (`…/rename`). */
  | { kind: 'artifact'; id: string; rename?: true }
  /** A job (`#/jobs/<id>`), its editor (`…/edit`), one occurrence's report (`…/runs/<occurrence>`) and its archived chat read only (`…/chat`). */
  | { kind: 'jobs'; id?: string; edit?: true; run?: string; chat?: true }
  /**
   * The Factories page (docs/designs/factories.md section 3): its tabs (`#/factories`), an agent's page
   * (`#/factories/agents/<id>`), New agent (`#/factories/agents/new`) and Add a role (`#/factories/roles/new`); and a
   * workflow's own page (`#/factories/w/<id>`, its Definition & versions tab `…/definition`), one of its stages opened
   * (`…/stages/<stage id>`) and one run followed through (`…/runs/<run id>`). The factory level (design/factories-studio):
   * Factory overview (`#/factories`) and All runs (`…/all`), the two pages at the top of the level's list, New factory
   * (`…/new`), and one factory's pages (`#/factories/x/<id>`, a section after it, and the item the section opens; under
   * Data the item is a collection, and `record` one record of it, `…/data/<collection>/<record>`, its editor `…/edit`,
   * a new one's `…/data/<collection>/+`, and a new collection's `…/data/+`: `+` is no record's or collection's name).
   * `…/directory`, the Factories tab before the list replaced the tabs (2026-12-11), still opens: as Factory overview,
   * which now carries that list of factories.
   */
  | { kind: 'factories'; agent?: string; add?: 'role'; workflow?: string; tab?: 'definition'; stage?: string; run?: string; chat?: true; page?: FactoriesPage; factory?: string; section?: FactorySection; item?: string; record?: string; edit?: true; way?: NewFactoryWay; draft?: string; review?: true }
  /** The Overview, and one of its sections listed whole (`#/overview/<section>`), which its heading opens. */
  | { kind: 'overview'; section?: OverviewSection }
  | { kind: 'attention' }
  /** The workspace's Pull requests page; `filter` is the chip chosen, kept in the path (none for the default, Open). */
  | { kind: 'pull-requests'; filter?: RequestFilter }
  | { kind: 'all'; filter?: 'done' }
  | { kind: 'unscoped' }
  | { kind: 'settings'; section?: string }
  /** `groupId`: the project's group the session was dropped on, which the new session joins. */
  | { kind: 'move'; sessionId: string; projectId: string; groupId?: string }
  | { kind: 'group'; id: string }
  /** `tab`: the project's Instructions, Files or Settings tab (none: Sessions); `section` the part of Settings to show. */
  | { kind: 'project'; id: string; tab?: Exclude<ProjectTab, 'sessions'>; section?: ProjectSection; agent?: string; role?: string }
  | { kind: 'tag'; id: string }
  /** A workstream's page: what the work is for, its sessions, and what needs the user. */
  | { kind: 'workstream'; id: string }
  /** The Code reviews page: every request the user was asked to review; `filter: 'dismissed'` is the ones they dismissed. */
  | { kind: 'code-reviews'; filter?: 'dismissed' | 'approved' }
  /**
   * The Import page: Found (`#/import`, or opened on one project's sessions, `#/import/project/<id>`) or Imported
   * (`#/import/imported`, or filtered to one project, `#/import/imported/project/<id>`, or to no project with
   * `IMPORT_NO_PROJECT`, which the sidebar's IMPORTED opens).
   */
  | { kind: 'import'; tab?: 'imported'; project?: string }
  /** A request the user was asked to review, by its key (shared/review-requests.ts). */
  | { kind: 'review-request'; id: string }
  /** The Tickets page: open tickets assigned to the user; `filter: 'dismissed'` is the ones they dismissed, `'done'` the held ones they marked done here, `'closed'` the held ones that closed some other way. */
  | { kind: 'tickets'; filter?: 'dismissed' | 'done' | 'closed' }
  /** One ticket, by its key (shared/tickets.ts). */
  | { kind: 'ticket'; id: string }
  /** Create project; `from: 'folder'` is its second way in, several projects from one parent folder. */
  | { kind: 'new-project'; from?: 'folder' }
  /** What's new: this copy's release, or an earlier one by its number. */
  | { kind: 'whats-new'; release?: string }
  /** One code block of a conversation, whole: the message it is in and where its fence starts (shared/code-ref.ts). */
  | { kind: 'code'; sessionId: string; messageId: string; at: number };

export type ProjectView = Extract<View, { kind: 'project' }>;

/** Whose Artifacts tab Add file was opened from: a project's (its id here) or a factory's. */
export type ArtifactOwner = { kind: 'project' | 'factory'; id: string };

export const OVERVIEW_VIEW: View = { kind: 'overview' };

const isOverviewSection = (s: string | undefined): s is OverviewSection => (OVERVIEW_SECTIONS as readonly (string | undefined)[]).includes(s);

/** The Pull requests page with a filter chosen; the default filter is no filter in the path. */
export const pullRequestsView = (filter?: RequestFilter): View => (filter && filter !== DEFAULT_REQUEST_FILTER ? { kind: 'pull-requests', filter } : { kind: 'pull-requests' });

/** One of a project's tabs: Sessions has no `tab`. */
export const projectTab = (id: string, tab: ProjectTab): ProjectView => (tab === 'sessions' ? { kind: 'project', id } : { kind: 'project', id, tab });

/** A project's Settings tab, optionally at one section. */
export const projectSettings = (id: string, section?: ProjectSection): ProjectView => (section ? { kind: 'project', id, tab: 'settings', section } : { kind: 'project', id, tab: 'settings' });

const isSection = (s: string | undefined): s is ProjectSection => (PROJECT_SECTIONS as readonly string[]).includes(s ?? '');

/** Old project settings in the global Settings page (`#/settings/project:<id>`). */
const OLD_PROJECT_SETTINGS = 'project:';

function parseProject(id: string, c: string | undefined, d: string | undefined, e?: string): View {
  // `…/folders` was the folders page (2026-11-15); it is now the Settings tab's Folders section.
  if (c === 'folders') return projectSettings(id, 'folders');
  if (c === 'settings') return projectSettings(id, isSection(d) ? d : undefined);
  if (c === 'agents') return { kind: 'project', id, tab: 'agents', ...(d ? { agent: decodeURIComponent(d) } : {}), ...(d === 'new' && e ? { role: decodeURIComponent(e) } : {}) };
  if (c === 'instructions' || c === 'files' || c === 'artifacts') return projectTab(id, c);
  return { kind: 'project', id };
}

/** The pages at the top of the factory level other than Factory overview (All runs, New factory), by their path's word. */
export const FACTORIES_PAGES = ['all', 'new'] as const;
export type FactoriesPage = (typeof FACTORIES_PAGES)[number];
/** One factory's sections (its list down the left) and the pages they open, by their path's word. */
export const FACTORY_SECTIONS = ['arrivals', 'runs', 'teams', 'workflows', 'artifacts', 'data', 'context', 'arrival', 'address', 'start', 'move', 'change'] as const;
export type FactorySection = (typeof FACTORY_SECTIONS)[number];
/** New factory's two ways (design/new-factory): `#/factories/new/manual` and `…/describe`; `#/factories/new` is the choice. */
export const NEW_FACTORY_WAYS = ['manual', 'describe'] as const;
export type NewFactoryWay = (typeof NEW_FACTORY_WAYS)[number];
const isNewFactoryWay = (v: string | undefined): v is NewFactoryWay => (NEW_FACTORY_WAYS as readonly (string | undefined)[]).includes(v);
const isFactoriesPage = (v: string | undefined): v is FactoriesPage => (FACTORIES_PAGES as readonly (string | undefined)[]).includes(v);
const isFactorySection = (v: string | undefined): v is FactorySection => (FACTORY_SECTIONS as readonly (string | undefined)[]).includes(v);

/** Where a new record's id, or a new collection's name, would be. */
const NEW_RECORD = '+';

/** A Factories page's path, after `#/factories`. */
function parseWorkflows(b: string | undefined, c: string | undefined, d: string | undefined, e: string | undefined, f?: string, g?: string): View {
  if (b === 'new' && isNewFactoryWay(c)) return { kind: 'factories', page: 'new', way: c };
  if (isFactoriesPage(b)) return { kind: 'factories', page: b };
  // A factory drafted by an agent (factories/drafts.ts): its session's page, and its proposal's.
  if (b === 'drafts' && c) return { kind: 'factories', draft: decodeURIComponent(c), ...(d === 'review' ? { review: true as const } : {}) };
  if (b === 'directory') return { kind: 'factories' };
  if (b === 'x' && c) {
    const factory = decodeURIComponent(c);
    if (!isFactorySection(d)) return { kind: 'factories', factory };
    if (d === 'data' && e === NEW_RECORD) return { kind: 'factories', factory, section: d, edit: true };
    return { kind: 'factories', factory, section: d, ...(e ? { item: decodeURIComponent(e) } : {}), ...(d === 'data' && e && f ? f === NEW_RECORD ? { edit: true as const } : { record: decodeURIComponent(f), ...(g === 'edit' ? { edit: true as const } : {}) } : {}) };
  }
  if (b === 'agents' && c) return { kind: 'factories', agent: decodeURIComponent(c) };
  if (b === 'roles' && c === 'new') return { kind: 'factories', add: 'role' };
  // `f` and `workflows` are the paths from before the rename (a factory, a workflow of it), still read.
  if ((b !== 'w' && b !== 'f') || !c) return { kind: 'factories' };
  const workflow = decodeURIComponent(c);
  if (d === 'definition') return { kind: 'factories', workflow, tab: 'definition' };
  if (d === 'stages' && e) return { kind: 'factories', workflow, stage: decodeURIComponent(e) };
  if ((d === 'runs' || d === 'workflows') && e) return { kind: 'factories', workflow, run: decodeURIComponent(e), ...(f === 'chat' ? { chat: true as const } : {}) };
  return { kind: 'factories', workflow };
}

/** The view a path names; anything unknown is the Overview. */
export function parseViewPath(path: string): View {
  const [, a, b, c, d, e, f, g] = path.replace(/^#/, '').split('/');
  const id = b ? decodeURIComponent(b) : '';
  if (a === 'project' && id) return parseProject(id, c, d, e);
  if (a === 'overview' && isOverviewSection(b)) return { kind: 'overview', section: b };
  if (a === 'feed') return { kind: 'feed' };
  if (a === 'updates') return { kind: 'updates' };
  if (a === 'bearings' && b === 'followups') return { kind: 'bearings', tab: 'followups' };
  if (a === 'followup' && id) return { kind: 'followup', id };
  if (a === 'bearings') return id ? { kind: 'bearings', threadId: id } : { kind: 'bearings' };
  if (a === 'artifacts') {
    if (b === 'removed') return { kind: 'artifacts', filter: 'removed' };
    if (b === 'add') return (c === 'project' || c === 'factory') && d ? { kind: 'artifacts', add: true, owner: { kind: c, id: decodeURIComponent(d) } } : { kind: 'artifacts', add: true };
    return { kind: 'artifacts' };
  }
  if (a === 'artifact' && id) return { kind: 'artifact', id, ...(c === 'rename' ? { rename: true as const } : {}) };
  if (a === 'factories') return parseWorkflows(b, c, d, e, f, g);
  if (a === 'jobs' && id && c === 'runs' && d) return { kind: 'jobs', id, run: decodeURIComponent(d), ...(e === 'chat' ? { chat: true as const } : {}) };
  if (a === 'jobs') return id ? { kind: 'jobs', id, ...(c === 'edit' ? { edit: true } : {}) } : { kind: 'jobs' };
  if (a === 'group' && id) return { kind: 'group', id };
  if (a === 'tag' && id) return { kind: 'tag', id };
  if (a === 'workstream' && id) return { kind: 'workstream', id };
  if (a === 'review-request' && id) return { kind: 'review-request', id };
  if (a === 'ticket' && id) return { kind: 'ticket', id };
  if (a === 'tickets') return b === 'dismissed' || b === 'done' || b === 'closed' ? { kind: 'tickets', filter: b } : { kind: 'tickets' };
  if (a === 'settings' && id.startsWith(OLD_PROJECT_SETTINGS) && id.length > OLD_PROJECT_SETTINGS.length) return projectSettings(id.slice(OLD_PROJECT_SETTINGS.length), 'agent-setup');
  // A page under a section: the recovery key (`#/settings/connections/recovery`), Set up this computer (`…/setup`).
  if (a === 'settings' && id === 'connections' && (c === 'recovery' || c === 'setup')) return { kind: 'settings', section: `connections/${c}` };
  // Kestrel's MCP servers: Add a server (`#/settings/agent-setup/mcp/new`, for one project with its id after), and a server's page.
  if (a === 'settings' && id === 'agent-setup' && c === 'mcp' && d) return { kind: 'settings', section: ['agent-setup', 'mcp', decodeURIComponent(d), ...(d === 'new' && e ? [decodeURIComponent(e)] : [])].join('/') };
  // An account channel's page (`#/settings/notifications/channel/<name>`, or `new`), reached from Notifications or Factories.
  if (a === 'settings' && (id === 'notifications' || id === 'factories') && c === 'channel' && d) return { kind: 'settings', section: `${id}/channel/${decodeURIComponent(d)}` };
  if (a === 'settings') return id ? { kind: 'settings', section: id } : { kind: 'settings' };
  if (a === 'move' && id && c) return { kind: 'move', sessionId: id, projectId: decodeURIComponent(c), ...(d ? { groupId: decodeURIComponent(d) } : {}) };
  if (a === 'code' && id && c && /^\d+$/.test(d ?? '')) return { kind: 'code', sessionId: id, messageId: decodeURIComponent(c), at: Number(d) };
  if (a === 'whats-new') return b && /^\d+\.\d+\.\d+$/.test(b) ? { kind: 'whats-new', release: b } : { kind: 'whats-new' };
  if (a === 'new-project') return b === 'folder' ? { kind: 'new-project', from: 'folder' } : { kind: 'new-project' };
  if (a === 'pull-requests') return pullRequestsView(isRequestFilter(b) ? b : undefined);
  if (a === 'import' && b === 'imported') return c === 'project' && d ? { kind: 'import', tab: 'imported', project: decodeURIComponent(d) } : { kind: 'import', tab: 'imported' };
  if (a === 'import') return b === 'project' && c ? { kind: 'import', project: decodeURIComponent(c) } : { kind: 'import' };
  if (a === 'code-reviews') return b === 'dismissed' || b === 'approved' ? { kind: 'code-reviews', filter: b } : { kind: 'code-reviews' };
  if (a === 'all' && b === 'done') return { kind: 'all', filter: 'done' };
  if (a === 'attention' || a === 'all' || a === 'unscoped') return { kind: a };
  return OVERVIEW_VIEW;
}

/** The Import page's project filter for the sessions of no project: what the sidebar's IMPORTED opens its Imported tab on. */
export const IMPORT_NO_PROJECT = 'none';

/** The path of a view, the inverse of `parseViewPath`. */
export function viewPath(view: View): string {
  if (view.kind === 'jobs' && view.id && view.run) return `#/jobs/${encodeURIComponent(view.id)}/runs/${encodeURIComponent(view.run)}${view.chat ? '/chat' : ''}`;
  if (view.kind === 'jobs' && view.id) return `#/jobs/${encodeURIComponent(view.id)}${view.edit ? '/edit' : ''}`;
  if (view.kind === 'factories' && view.agent) return `#/factories/agents/${encodeURIComponent(view.agent)}`;
  if (view.kind === 'factories' && view.add) return '#/factories/roles/new';
  if (view.kind === 'factories' && view.factory) {
    const at = `#/factories/x/${encodeURIComponent(view.factory)}`;
    if (!view.section) return at;
    return `${at}/${view.section}${view.item ? `/${encodeURIComponent(view.item)}${view.record ? `/${encodeURIComponent(view.record)}${view.edit ? '/edit' : ''}` : view.edit ? `/${NEW_RECORD}` : ''}` : view.section === 'data' && view.edit ? `/${NEW_RECORD}` : ''}`;
  }
  if (view.kind === 'factories' && view.draft) return `#/factories/drafts/${encodeURIComponent(view.draft)}${view.review ? '/review' : ''}`;
  if (view.kind === 'factories' && view.page) return `#/factories/${view.page}${view.page === 'new' && view.way ? `/${view.way}` : ''}`;
  if (view.kind === 'factories' && view.workflow) {
    const at = `#/factories/w/${encodeURIComponent(view.workflow)}`;
    if (view.stage) return `${at}/stages/${encodeURIComponent(view.stage)}`;
    if (view.run) return `${at}/runs/${encodeURIComponent(view.run)}${view.chat ? '/chat' : ''}`;
    return view.tab ? `${at}/${view.tab}` : at;
  }
  if (view.kind === 'bearings' && view.tab) return `#/bearings/${view.tab}`;
  if (view.kind === 'bearings' && view.threadId) return `#/bearings/${encodeURIComponent(view.threadId)}`;
  if (view.kind === 'artifacts' && view.add) return `#/artifacts/add${view.owner ? `/${view.owner.kind}/${encodeURIComponent(view.owner.id)}` : ''}`;
  if (view.kind === 'artifacts' && view.filter) return '#/artifacts/removed';
  if (view.kind === 'artifact') return `#/artifact/${encodeURIComponent(view.id)}${view.rename ? '/rename' : ''}`;
  if (view.kind === 'project' && view.tab === 'settings') return `#/project/${encodeURIComponent(view.id)}/settings${view.section ? `/${view.section}` : ''}`;
  if (view.kind === 'project' && view.tab === 'agents' && view.agent) return `#/project/${encodeURIComponent(view.id)}/agents/${encodeURIComponent(view.agent)}${view.agent === 'new' && view.role ? `/${encodeURIComponent(view.role)}` : ''}`;
  if (view.kind === 'project' && view.tab) return `#/project/${encodeURIComponent(view.id)}/${view.tab}`;
  if (view.kind === 'group' || view.kind === 'project' || view.kind === 'tag' || view.kind === 'workstream' || view.kind === 'review-request' || view.kind === 'ticket' || view.kind === 'followup') return `#/${view.kind}/${encodeURIComponent(view.id)}`;
  if (view.kind === 'settings') return view.section ? `#/settings/${view.section.split('/').map(encodeURIComponent).join('/')}` : '#/settings';
  if (view.kind === 'move') return `#/move/${encodeURIComponent(view.sessionId)}/${encodeURIComponent(view.projectId)}${view.groupId ? `/${encodeURIComponent(view.groupId)}` : ''}`;
  if (view.kind === 'code') return `#/code/${encodeURIComponent(view.sessionId)}/${encodeURIComponent(view.messageId)}/${view.at}`;
  if ((view.kind === 'all' || view.kind === 'code-reviews' || view.kind === 'tickets') && view.filter) return `#/${view.kind}/${view.filter}`;
  if (view.kind === 'import' && view.tab === 'imported') return view.project ? `#/import/imported/project/${encodeURIComponent(view.project)}` : '#/import/imported';
  if (view.kind === 'import' && view.project) return `#/import/project/${encodeURIComponent(view.project)}`;
  if (view.kind === 'pull-requests') return view.filter ? `#/pull-requests/${view.filter}` : '#/pull-requests';
  if (view.kind === 'whats-new' && view.release) return `#/whats-new/${view.release}`;
  if (view.kind === 'new-project' && view.from) return `#/new-project/${view.from}`;
  if (view.kind === 'overview') return view.section ? `#/overview/${view.section}` : '#/';
  return `#/${view.kind}`;
}

/**
 * The destination a view belongs to, without its local tab: what names the workspace tab and which
 * sidebar row is selected. A project is the same destination on its Sessions and Settings tabs, the
 * Pull requests and Code reviews pages under every filter.
 */
export function containerOf(view: View): View {
  if (view.kind === 'overview') return OVERVIEW_VIEW;
  if (view.kind === 'bearings') return { kind: 'bearings' };
  if (view.kind === 'artifacts') return { kind: 'artifacts' };
  if (view.kind === 'factories') return { kind: 'factories' };
  if (view.kind === 'all') return { kind: 'all' };
  if (view.kind === 'pull-requests') return { kind: 'pull-requests' };
  if (view.kind === 'code-reviews') return { kind: 'code-reviews' };
  if (view.kind === 'import') return { kind: 'import' };
  if (view.kind === 'tickets') return { kind: 'tickets' };
  if (view.kind === 'new-project') return { kind: 'new-project' };
  if (view.kind === 'whats-new') return { kind: 'whats-new' };
  return view.kind === 'project' ? { kind: 'project', id: view.id } : view;
}

/** The local tab a project view shows. */
export const projectTabOf = (view: View): ProjectTab => (view.kind === 'project' && view.tab ? view.tab : 'sessions');

/** Whether the open page `open` makes the sidebar row for `row` look selected. */
export function selectsRow(open: View | null, row: View): boolean {
  if (!open) return false;
  // A followup's plan belongs to the Followups tab.
  if (row.kind === 'bearings' && open.kind === 'followup') return true;
  if (row.kind === 'jobs' && !row.id) return open.kind === 'jobs';
  const page = containerOf(open);
  if (page.kind !== row.kind) return false;
  return !('id' in row) || ('id' in page && page.id === row.id);
}

/**
 * Whether a path is a page of the app that is the same for everyone: what a release note may link to
 * (`[Open Settings → Git](#/settings/git)`). Pages of one person's own things (a project, a session, a
 * tag) are not; nor is anything the app does not have, which it would show as the Overview.
 */
export function isAppPage(path: string): boolean {
  if (path === OVERVIEW_PATH_ROUTE) return true;
  const view = parseViewPath(path);
  if (view.kind === 'overview' || viewPath(view) !== path) return false;
  if ('id' in view || view.kind === 'move' || view.kind === 'code') return false;
  if (view.kind === 'settings') return view.section === undefined || (SETTINGS_SECTIONS as readonly string[]).includes(view.section) || (SETTINGS_PAGES as readonly string[]).includes(view.section);
  return true;
}
const OVERVIEW_PATH_ROUTE = '#/';

