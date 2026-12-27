import { describe, expect, it } from 'vitest';
import { containerOf, parseViewPath, PROJECT_TABS, projectTab, projectTabOf, selectsRow, SETTINGS_SECTIONS, viewPath, type View } from './routes.ts';

const every: View[] = [
  { kind: 'overview' },
  { kind: 'overview', section: 'needs-you' },
  { kind: 'overview', section: 'done' },
  { kind: 'feed' },
  { kind: 'attention' },
  { kind: 'all' },
  { kind: 'all', filter: 'done' },
  { kind: 'unscoped' },
  { kind: 'settings' },
  { kind: 'settings', section: 'agent-setup' },
  { kind: 'settings', section: 'usage' },
  { kind: 'move', sessionId: 's/1', projectId: 'p 2' },
  { kind: 'move', sessionId: 's/1', projectId: 'p 2', groupId: 'g 3' },
  { kind: 'group', id: 'g' },
  { kind: 'project', id: 'p/x' },
  { kind: 'project', id: 'p/x', tab: 'settings' },
  { kind: 'project', id: 'p/x', tab: 'instructions' },
  { kind: 'project', id: 'p/x', tab: 'files' },
  { kind: 'project', id: 'p/x', tab: 'artifacts' },
  { kind: 'bearings', tab: 'followups' },
  { kind: 'followup', id: '["s/1","turn 2"]' },
  { kind: 'artifacts' },
  { kind: 'artifacts', filter: 'removed' },
  { kind: 'artifacts', add: true },
  { kind: 'artifacts', add: true, owner: { kind: 'project', id: 'p/x' } },
  { kind: 'artifacts', add: true, owner: { kind: 'factory', id: 'f 1' } },
  { kind: 'artifact', id: 'a/1' },
  { kind: 'artifact', id: 'a/1', rename: true },
  { kind: 'factories', factory: 'f 1', section: 'artifacts' },
  { kind: 'factories', factory: 'f 1', section: 'data' },
  { kind: 'factories', factory: 'f 1', section: 'data', item: 'checks' },
  { kind: 'factories', factory: 'f 1', section: 'data', item: 'checks', record: '0_5_0-beta_23 a/b' },
  { kind: 'factories', factory: 'f 1', section: 'data', item: 'checks', record: 'edit', edit: true },
  { kind: 'factories', factory: 'f 1', section: 'data', item: 'checks', edit: true },
  { kind: 'factories', factory: 'f 1', section: 'data', edit: true },
  { kind: 'project', id: 'p/x', tab: 'settings', section: 'folders' },
  { kind: 'tag', id: 'needs review' },
  { kind: 'new-project' },
  { kind: 'new-project', from: 'folder' },
  { kind: 'pull-requests' },
  { kind: 'pull-requests', filter: 'draft' },
  { kind: 'code', sessionId: 's/1', messageId: 'm 2', at: 0 },
  { kind: 'code', sessionId: 's/1', messageId: 'm 2', at: 4821 },
  { kind: 'import' },
  { kind: 'import', tab: 'imported' },
  { kind: 'import', tab: 'imported', project: 'none' },
  { kind: 'import', tab: 'imported', project: 'p/x' },
  { kind: 'import', project: 'p/x' },
  { kind: 'factories' },
  { kind: 'factories', agent: 'a 1' },
  { kind: 'factories', page: 'all' },
  { kind: 'factories', page: 'new' },
  { kind: 'factories', page: 'new', way: 'manual' },
  { kind: 'factories', page: 'new', way: 'describe' },
  { kind: 'factories', draft: 's 1' },
  { kind: 'factories', draft: 's 1', review: true },
  { kind: 'factories', factory: 'f 1', section: 'change', item: 'projects' },
  { kind: 'factories', factory: 'f 1' },
  { kind: 'factories', factory: 'f 1', section: 'arrivals' },
  { kind: 'factories', factory: 'f 1', section: 'teams', item: 'github.com/a/b' },
  { kind: 'factories', factory: 'f 1', section: 'move', item: 'r/2' },
  { kind: 'factories', add: 'role' },
  { kind: 'factories', workflow: 'f/1' },
  { kind: 'factories', workflow: 'f/1', tab: 'definition' },
  { kind: 'factories', workflow: 'f/1', stage: 'try-it' },
  { kind: 'factories', workflow: 'f/1', run: 'w 9' },
];

describe('page routes', () => {
  it('lists Usage as a section of its own, right after Agent setup (Matt, 2026-11-27)', () => {
    expect(SETTINGS_SECTIONS.indexOf('usage')).toBe(SETTINGS_SECTIONS.indexOf('agent-setup') + 1);
  });

  it('turns every view into a path and back', () => {
    for (const view of every) expect(parseViewPath(viewPath(view))).toEqual(view);
  });

  it("gives a project's Settings tab its own path, Sessions none", () => {
    expect(viewPath({ kind: 'project', id: 'p1', tab: 'settings' })).toBe('#/project/p1/settings');
    expect(viewPath({ kind: 'project', id: 'p1', tab: 'settings', section: 'agent-setup' })).toBe('#/project/p1/settings/agent-setup');
    expect(parseViewPath('#/project/p1')).toEqual({ kind: 'project', id: 'p1' });
    expect(parseViewPath('#/project/p1/other')).toEqual({ kind: 'project', id: 'p1' });
    expect(parseViewPath('#/project/p1/settings/nowhere')).toEqual({ kind: 'project', id: 'p1', tab: 'settings' });
  });

  it("gives a project's Instructions, Files and Artifacts tabs a path each, and Sessions · Instructions · Files · Artifacts · Agents · Settings is the bar's order", () => {
    expect(PROJECT_TABS).toEqual(['sessions', 'instructions', 'files', 'artifacts', 'agents', 'settings']);
    expect(viewPath(projectTab('p1', 'instructions'))).toBe('#/project/p1/instructions');
    expect(viewPath(projectTab('p1', 'files'))).toBe('#/project/p1/files');
    expect(projectTab('p1', 'sessions')).toEqual({ kind: 'project', id: 'p1' });
    expect(parseViewPath('#/project/p1/files')).toEqual({ kind: 'project', id: 'p1', tab: 'files' });
    expect(projectTabOf(parseViewPath('#/project/p1/instructions'))).toBe('instructions');
    expect(containerOf(projectTab('p1', 'files'))).toEqual({ kind: 'project', id: 'p1' });
  });

  it('Create project and adding several from a folder are one page with two ways in', () => {
    expect(viewPath({ kind: 'new-project', from: 'folder' })).toBe('#/new-project/folder');
    expect(parseViewPath('#/new-project/other')).toEqual({ kind: 'new-project' });
    expect(containerOf({ kind: 'new-project', from: 'folder' })).toEqual({ kind: 'new-project' });
  });

  it('sends the old folders page to Settings → Folders', () => {
    expect(parseViewPath('#/project/p1/folders')).toEqual({ kind: 'project', id: 'p1', tab: 'settings', section: 'folders' });
  });

  it("sends a project's old section of the global Settings to its Settings tab", () => {
    expect(parseViewPath(`#/settings/${encodeURIComponent('project:p 1')}`)).toEqual({ kind: 'project', id: 'p 1', tab: 'settings', section: 'agent-setup' });
    expect(parseViewPath('#/settings/project:')).toEqual({ kind: 'settings', section: 'project:' });
  });

  it("opens the home's old Factories tab as Factory overview, and All runs as its own page (2026-12-11)", () => {
    expect(parseViewPath('#/factories/directory')).toEqual({ kind: 'factories' });
    expect(parseViewPath('#/factories/all')).toEqual({ kind: 'factories', page: 'all' });
  });

  it('makes the Artifacts page one sidebar destination on every tab, and an artifact a tab of its own (kestrel-artifacts.md section 10)', () => {
    expect(containerOf({ kind: 'artifacts', filter: 'removed' })).toEqual({ kind: 'artifacts' });
    expect(containerOf({ kind: 'artifacts', add: true })).toEqual({ kind: 'artifacts' });
    expect(selectsRow({ kind: 'artifacts', filter: 'removed' }, { kind: 'artifacts' })).toBe(true);
    expect(selectsRow({ kind: 'artifact', id: 'a1' }, { kind: 'artifacts' })).toBe(false);
    expect(viewPath({ kind: 'artifact', id: 'a1' })).toBe('#/artifact/a1');
    expect(parseViewPath('#/artifacts/elsewhere')).toEqual({ kind: 'artifacts' });
  });

  it('reads anything unknown as the Overview', () => {
    expect(parseViewPath('#/nowhere')).toEqual({ kind: 'overview' });
    expect(parseViewPath('#/project/')).toEqual({ kind: 'overview' });
    expect(parseViewPath('#/overview/nowhere')).toEqual({ kind: 'overview' });
  });
});

describe('the Pull requests page', () => {
  it('keeps its filter in the path, with none for the default', () => {
    expect(viewPath({ kind: 'pull-requests' })).toBe('#/pull-requests');
    expect(viewPath({ kind: 'pull-requests', filter: 'attention' })).toBe('#/pull-requests/attention');
    expect(parseViewPath('#/pull-requests/nowhere')).toEqual({ kind: 'pull-requests' });
    expect(parseViewPath('#/pull-requests/open')).toEqual({ kind: 'pull-requests' });
  });

  it('is one destination under every filter', () => {
    expect(containerOf({ kind: 'pull-requests', filter: 'ready' })).toEqual({ kind: 'pull-requests' });
    expect(selectsRow({ kind: 'pull-requests', filter: 'finished' }, { kind: 'pull-requests' })).toBe(true);
  });
});

describe('the destination a view belongs to', () => {
  it('is the same project on its Sessions and Settings tabs, so the workspace tab keeps its name', () => {
    expect(containerOf({ kind: 'project', id: 'a', tab: 'settings', section: 'folders' })).toEqual(containerOf({ kind: 'project', id: 'a' }));
    expect(containerOf({ kind: 'group', id: 'g' })).toEqual({ kind: 'group', id: 'g' });
  });

  it('knows which local tab a project view shows', () => {
    expect(projectTabOf({ kind: 'project', id: 'a' })).toBe('sessions');
    expect(projectTabOf({ kind: 'project', id: 'a', tab: 'settings' })).toBe('settings');
    expect(projectTabOf({ kind: 'group', id: 'a' })).toBe('sessions');
  });
});

describe('the sidebar row an open page selects', () => {
  it('selects the row of the same project, group or tag only', () => {
    expect(selectsRow({ kind: 'project', id: 'a' }, { kind: 'project', id: 'a' })).toBe(true);
    expect(selectsRow({ kind: 'project', id: 'a' }, { kind: 'project', id: 'b' })).toBe(false);
    expect(selectsRow({ kind: 'group', id: 'a' }, { kind: 'project', id: 'a' })).toBe(false);
    expect(selectsRow({ kind: 'tag', id: 'x' }, { kind: 'tag', id: 'x' })).toBe(true);
    expect(selectsRow({ kind: 'overview' }, { kind: 'overview' })).toBe(true);
    expect(selectsRow(null, { kind: 'overview' })).toBe(false);
    expect(selectsRow({ kind: 'overview', section: 'unread' }, { kind: 'overview' })).toBe(true);
    expect(containerOf({ kind: 'overview', section: 'unread' })).toEqual({ kind: 'overview' });
  });

  it('keeps a project selected on its Settings tab', () => {
    expect(selectsRow({ kind: 'project', id: 'a', tab: 'settings' }, { kind: 'project', id: 'a' })).toBe(true);
    expect(selectsRow({ kind: 'project', id: 'a', tab: 'settings' }, { kind: 'project', id: 'b' })).toBe(false);
  });
});

describe('the workstream page', () => {
  it('has a path of its own that reads back, and selects its sidebar row', () => {
    expect(viewPath({ kind: 'workstream', id: 'w 1' })).toBe('#/workstream/w%201');
    expect(parseViewPath('#/workstream/w%201')).toEqual({ kind: 'workstream', id: 'w 1' });
    expect(selectsRow({ kind: 'workstream', id: 'w' }, { kind: 'workstream', id: 'w' })).toBe(true);
    expect(selectsRow({ kind: 'workstream', id: 'w' }, { kind: 'workstream', id: 'x' })).toBe(false);
  });
});

describe('the recovery page', () => {
  it('sits under Connections and round-trips; the old pairing page is gone', () => {
    expect(parseViewPath('#/settings/connections/pair')).not.toEqual({ kind: 'settings', section: 'connections/pair' });
    expect(parseViewPath('#/settings/connections/recovery')).toEqual({ kind: 'settings', section: 'connections/recovery' });
    expect(parseViewPath('#/settings/agent-setup/mcp/new')).toEqual({ kind: 'settings', section: 'agent-setup/mcp/new' });
    expect(parseViewPath('#/settings/agent-setup/mcp/new/p1')).toEqual({ kind: 'settings', section: 'agent-setup/mcp/new/p1' });
    expect(parseViewPath('#/settings/agent-setup/mcp/n8n-mcp')).toEqual({ kind: 'settings', section: 'agent-setup/mcp/n8n-mcp' });
    expect(viewPath({ kind: 'settings', section: 'agent-setup/mcp/n8n-mcp' })).toBe('#/settings/agent-setup/mcp/n8n-mcp');
    expect(viewPath({ kind: 'settings', section: 'connections/recovery' })).toBe('#/settings/connections/recovery');
    expect(parseViewPath('#/settings/connections/setup')).toEqual({ kind: 'settings', section: 'connections/setup' });
    expect(viewPath({ kind: 'settings', section: 'connections/setup' })).toBe('#/settings/connections/setup');
  });
});
