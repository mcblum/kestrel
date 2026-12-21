import { Listing } from './Listing.tsx';
// Kestrel's own MCP servers (docs/designs/mcp-servers.md): the list in Settings → Agent setup (the
// default set, "Default: every session", and those kept to one project) and on a project's Settings tab
// ("This project"). Each row opens the server's page; Add a server opens a page too, never a panel.
// The list is held once in the store through useResource; a secret shows only as set or not.
import { useMemo, useState } from 'react';
import type { McpImportChoice, McpServerInfo, ProjectSetup } from '@kestrel/agent-contract/shared/setup';
import { Plus, Server } from 'lucide-react';
import type { McpServerView } from '@kestrel/agent-contract/shared/mcp-servers';
import { KIND_LABEL, mcpSourceKey } from '@kestrel/agent-contract/shared/mcp-servers';
import { NO_KEYSTORE_NOTE } from '@kestrel/agent-contract/shared/protected-files';
import { ready, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import { fetchResource, useResource } from '../data/resources.ts';
import { opener, openView } from '../route.ts';
import { call, messageFor, OLDER_SERVER, putResource, RESTART_REASON } from '../store.ts';
import { SettingHeading } from './SettingHelp.tsx';
import '../styles/mcp-servers.css';
import { useHereProjects } from '../awayProjects.ts';
import { useConnect } from '../connectStore.ts';
import { ListingCheckbox, ListingControls, rowClick, useListingSelection } from './ListingSelection.tsx';
import { ListingActionButton } from './ListingActionButton.tsx';
import { askDialog } from './askDialog.ts';
import { availableName, MCP_ACTIONS, runMcpRows, type McpAction } from '../mcpBulk.ts';
import type { SettingsComputer } from '../settingsComputer.ts';
import { deleteServer } from '../data/mcp-remove.ts';

export const MCP_SERVERS_PATH = '/api/mcp-servers';

export interface McpServerList {
  servers: McpServerView[];
  storage: 'keystore' | 'file';
  /** Another computer's list (`mcp.list`) also names its projects a server may be kept to. */
  projects?: { id: string; name: string }[];
}

export const asServerList = (raw: unknown): Sourced<McpServerList> => ready(raw as McpServerList);

/** Where a computer's list is read and changed: this computer's own routes, or another's through the funnel. */
export const mcpServersPath = (computerId: string | null = null): string => (computerId ? `/api/connect/devices/${encodeURIComponent(computerId)}/mcp-servers` : MCP_SERVERS_PATH);

export function useMcpServers(path: string = MCP_SERVERS_PATH): Sourced<McpServerList> {
  return useResource(path, asServerList).value;
}

/** The page of one server, or Add a server (for one project when `projectId` is given). */
export const serverSection = (name: string): string => `agent-setup/mcp/${name}`;
export const addSection = (projectId?: string): string => (projectId ? `agent-setup/mcp/new/${projectId}` : 'agent-setup/mcp/new');

/** What a server's values lack, in words; null when it has them all. */
export function needsText(server: McpServerView): string | null {
  const missing = [...server.env, ...server.headers].filter((v) => !v.set).map((v) => v.key);
  return missing.length ? `Needs ${missing.join(', ')}` : null;
}

function ServerRow({ server }: { server: McpServerView }) {
  const needs = needsText(server);
  const kind = server.kind === 'stdio' ? `runs ${server.where}` : `${KIND_LABEL[server.kind]} · ${server.where}`;
  return (
    <button type="button" className="mcp-server-row" {...opener((newTab) => openView({ kind: 'settings', section: serverSection(server.name) }, newTab))}>
      <Server aria-hidden />
      <span className="mcp-server-text">
        <strong>{server.name}</strong>
        <small>
          {kind}
          {needs && <span className="mcp-server-needs"> · {needs}</span>}
          {server.cannot?.codex && <span> · not in Codex sessions (SSE only)</span>}
        </small>
      </span>
    </button>
  );
}

function AddButton({ projectId, label }: { projectId?: string; label: string }) {
  return (
    <button type="button" className="secondary-button small" {...opener((newTab) => openView({ kind: 'settings', section: addSection(projectId) }, newTab))}>
      <Plus aria-hidden />
      {label}
    </button>
  );
}

const HELP = (
  <>
    <p className="settings-help">MCP servers set up here are handed to every agent a session runs (Claude, Codex and OpenCode) when it starts. Nothing is written into an agent's own settings. Secret values are kept sealed on this computer and are never shown again after saving.</p>
    <p className="settings-help">A server for every project is in the default set: sessions in every project get it (a project can switch it off for itself below), and so do sessions with no project and reviews of somebody else's pull request. A session another session handed work to or delegated to gets the same servers as the one that started it; one it spawned for an unrelated task gets its own project's. A server for one project is only in that project's sessions.</p>
    <p className="settings-help">Codex speaks only streamable HTTP, so a server that speaks only SSE is left out of Codex sessions.</p>
  </>
);

const importPath = MCP_SERVERS_PATH + '/sources/import';
const setupPath = '/api/setup';
const asChoices = (raw: unknown) => ready(raw as McpImportChoice[]);
const sourceNames = { user: 'Claude Code', local: 'Claude Code', project: '.mcp.json', desktop: 'Claude Desktop', opencode: 'OpenCode', codex: 'Codex', kestrel: 'Kestrel' };

type Defaults = { setup: ProjectSetup; servers: McpServerInfo[] };
const asDefaults = (raw: unknown) => ready(raw as Defaults);

type Row = {
  id: string;
  name: string;
  source: McpServerInfo['scope'];
  kind: McpServerInfo['kind'];
  where: string;
  enabled: boolean | null;
  server?: McpServerView;
  choice?: McpImportChoice;
};

/** Settings → Agent setup. The project's own setup still has its own switches and server list. */
export function McpServersSetting() {
  const list = useMcpServers();
  const connect = useConnect();
  const account = connect?.account.state === 'signed-in' ? connect.account : null;
  const key = account ? connect?.accounts?.find(({ active }) => active)?.id ?? account.email : 'local';
  if (list.state !== 'ready') return <p className="settings-help">{list.state === 'loading' ? 'Loading…' : list.reason === RESTART_REASON ? OLDER_SERVER : list.reason}</p>;
  return <McpDefaults key={key} selectionKey={`kestrel.mcp-selection.${key}`} list={list.value} />;
}

function McpDefaults({ list, selectionKey }: { list: McpServerList; selectionKey: string }) {
  const projects = useHereProjects();
  const { value: sources, refresh } = useResource(importPath, asChoices);
  const { value: defaults } = useResource(setupPath, asDefaults);
  const setup = defaults.state === 'ready' ? defaults.value.setup : null;
  const rows = useMemo((): Row[] => {
    const imported = new Set(list.servers.map(server => server.importedFrom));
    return [
      ...list.servers.filter(server => server.projectId === null).map(server => ({
        ...server, id: server.importedFrom ?? `kestrel:${server.name}`, server, source: 'kestrel' as const,
        enabled: setup?.mcpServers.includes(server.name) ?? false,
      })),
      ...(sources.state === 'ready' ? sources.value.filter(choice => !imported.has(mcpSourceKey(choice, choice.folder))).map(choice => ({
        ...choice, id: mcpSourceKey(choice, choice.folder), source: choice.scope, choice, enabled: null,
      })) : []),
    ];
  }, [list.servers, sources, setup]);
  const ids = useMemo(() => rows.map(row => row.id), [rows]);
  const selection = useListingSelection(ids, selectionKey);
  const selected = rows.filter(row => selection.picked.has(row.id));
  const actionKey = selectionKey.replace('mcp-selection', 'mcp-action');
  const [action, setAction] = useState<McpAction>(() => {
    try {
      const saved = localStorage.getItem(actionKey);
      if (saved && Object.hasOwn(MCP_ACTIONS, saved)) return saved as McpAction;
    } catch { /* Storage may be unavailable. */ }
    return 'Remove';
  });
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ summary: string; errors: string[] } | null>(null);
  const targets = selected.filter(row => MCP_ACTIONS[action].accepts(row.enabled));
  const skipped = selected.length - targets.length;

  async function patchDefaults(body: object) {
    const data = await call<Defaults>(setupPath, { method: 'PATCH', body: JSON.stringify(body) });
    putResource(setupPath, ready(data));
  }

  async function changeDefaults(body: object) {
    setBusy(true);
    setFeedback(null);
    try {
      await patchDefaults(body);
    } catch (error) {
      setFeedback({ summary: 'Could not save session defaults.', errors: [messageFor(error)] });
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    if (busy || !targets.length) return;
    setBusy(true);
    try {
      if (action === 'Remove') {
        const names = targets.map(row => row.name).join(', ');
        if (!(await askDialog(`Remove ${names} from Kestrel?`, 'Remove servers'))) return;
      }
      setFeedback(null);
      const occupied = new Set(list.servers.map(server => server.name));
      const left: string[] = [];
      const failures = await runMcpRows(targets, async row => {
        if (action === 'Import' && row.choice) {
          const { name, scope, folder, nameInKestrel } = row.choice;
          const saved = await call<{ name: string }>(importPath, {
            method: 'POST', body: JSON.stringify({ name, scope, folder, nameInKestrel: availableName(nameInKestrel, occupied) }),
          });
          occupied.add(saved.name);
        } else if (action === 'Remove') {
          const said = await deleteServer(call, MCP_SERVERS_PATH, row.name);
          if (said) left.push(said);
          selection.selectShown([row.id], false);
        } else {
          await patchDefaults({ names: [row.name], enabled: action === 'Enable' });
        }
      });
      await Promise.all([fetchResource(MCP_SERVERS_PATH, asServerList, true), fetchResource(setupPath, asDefaults, true), refresh()]);
      const completed = targets.length - failures.length;
      const verb = { Import: 'Imported', Enable: 'Enabled', Disable: 'Disabled', Remove: 'Removed' }[action];
      setFeedback({
        summary: `${verb} ${completed} of ${targets.length} eligible servers.${skipped ? ` ${skipped} skipped.` : ''}`,
        errors: [...failures.map(({ row, error }) => `${row.name} (${sourceNames[row.source]}): ${messageFor(error)}`), ...left],
      });
    } finally {
      setBusy(false);
    }
  }

  const externalDefaults = defaults.state === 'ready' ? defaults.value.servers.filter(server => server.scope !== 'kestrel') : [];
  return (
    <section className="settings-section wide mcp-servers">
      {setup ? <fieldset className="mcp-session-defaults" disabled={busy}>
        <legend>Session defaults</legend>
        <label><input type="checkbox" checked={setup.loadSettings} onChange={e => void changeDefaults({ loadSettings: e.target.checked })} /> <strong>Claude Code settings</strong> <small>User settings, plus project and local settings in a project.</small></label>
        <label><input type="checkbox" checked={setup.loadSettings} onChange={e => void changeDefaults({ loadSettings: e.target.checked })} /> <strong>Codex project instructions</strong> <small>Instruction files such as AGENTS.md.</small></label>
        <p className="settings-help">These choices turn on and off together.</p>
      </fieldset> : <p className="settings-help">{defaults.state === 'unavailable' ? defaults.reason : 'Loading session defaults…'}</p>}

      <SettingHeading title="MCP servers" help={HELP} />
      <p className="settings-help">Manage shared servers and import configurations found on this computer.</p>
      <ListingControls selection={selection} label="Select all servers">
        <ListingActionButton label={`${action} ${targets.length}`} disabled={busy || !setup || !targets.length} onClick={() => void apply()} menu={{
          label: 'Choose bulk action',
          disabled: busy || !setup || !selected.length,
          items: (Object.keys(MCP_ACTIONS) as McpAction[]).map(name => {
            const eligible = selected.filter(row => MCP_ACTIONS[name].accepts(row.enabled)).length;
            return { id: name, label: `${name} · ${eligible} of ${selected.length}`, ...(eligible ? {} : { hint: "None of the selected servers can take it." }), disabled: !eligible, checked: name === action };
          }),
          onPick: item => {
            const name = item.id as McpAction;
            setAction(name);
            try { localStorage.setItem(actionKey, name); } catch { /* The choice still applies in memory. */ }
          },
        }} />
      </ListingControls>
      <p className="settings-help mcp-action-scope">{MCP_ACTIONS[action].scope}{skipped > 0 && ` ${skipped} skipped.`}</p>
      <Listing className="mcp-import-table">
        <thead><tr>
          <th scope="col"><span className="visually-hidden">Selected</span></th>
          <th scope="col">Server</th><th scope="col">Source</th><th scope="col">By default</th>
        </tr></thead>
        <tbody>{rows.map(row => {
          const checked = selection.picked.has(row.id);
          const detail = <><strong>{row.name}</strong><small>{row.kind === 'stdio' ? 'stdio' : KIND_LABEL[row.kind]} · {row.where}</small>
            {row.server && needsText(row.server) && <small className="mcp-server-needs">{needsText(row.server)}</small>}
            {row.server?.cannot?.codex && <small>SSE is available in Claude and OpenCode.</small>}</>;
          return <tr key={row.id} className={checked ? 'selected' : undefined} onClick={event => rowClick(event, row.id, { checked, toggle: selection.toggle })}>
            <td><ListingCheckbox id={row.id} label={`${row.name} from ${sourceNames[row.source]}${row.choice?.folder ? ` in ${row.choice.folder}` : ''}`} checked={checked} toggle={selection.toggle} /></td>
            <td>{row.server ? <button type="button" className="link-button mcp-edit-server" {...opener(newTab => openView({ kind: 'settings', section: serverSection(row.name) }, newTab))}>{detail}</button> : detail}</td>
            <td>{sourceNames[row.source]}{row.choice?.folder && <small>{row.choice.folder}</small>}</td>
            <td>{row.enabled === null || !setup ? '—' : row.enabled ? '● Enabled' : '○ Disabled'}</td>
          </tr>;
        })}</tbody>
      </Listing>
      <div className="mcp-table-footer">
        <small>Shift-click to select a range.</small>
        <button type="button" className="link-button" disabled={busy} onClick={() => void refresh()}>Rescan</button>
        <AddButton label="Add a server" />
      </div>
      {sources.state !== 'ready' && <p className="settings-help">{sources.state === 'loading' ? 'Looking for servers…' : sources.reason === RESTART_REASON ? OLDER_SERVER : sources.reason}</p>}
      {sources.state === 'ready' && !rows.length && <p className="settings-help">No MCP servers found.</p>}
      {feedback && <div className="settings-help" role="status">
        <p>{feedback.summary}</p>
        {feedback.errors.length > 0 && <ul>{feedback.errors.map((error, index) => <li key={index}>{error}</li>)}</ul>}
      </div>}
      {externalDefaults.length > 0 && <details>
        <summary>Use servers from provider settings</summary>
        <fieldset className="setup-fields" disabled={busy}>
          {externalDefaults.map(server => <label key={server.name} className="setup-row">
            <input type="checkbox" checked={setup?.mcpServers.includes(server.name) ?? false} onChange={event => void changeDefaults({ names: [server.name], enabled: event.target.checked })} />
            <span>{server.name}<small>{sourceNames[server.scope]}</small></span>
          </label>)}
        </fieldset>
      </details>}
      {projects.map(project => {
        const own = list.servers.filter(server => server.projectId === project.id);
        return own.length > 0 && <div key={project.id}>
          <h3 className="setup-heading">{project.name} only</h3>
          {own.map(server => <ServerRow key={server.name} server={server} />)}
        </div>;
      })}
      {list.storage === 'file' && <p className="settings-help">{NO_KEYSTORE_NOTE}</p>}
    </section>
  );
}

/** A project's Settings tab: the servers kept to this project. */
export function ProjectMcpServers({ projectId }: { projectId: string }) {
  const list = useMcpServers();
  if (list.state !== 'ready') return null;
  const own = list.value.servers.filter((s) => s.projectId === projectId);
  return (
    <div className="mcp-servers">
      <h3 className="setup-heading">This project</h3>
      {own.length === 0 ? <p className="setup-none">No MCP server of Kestrel's is kept to this project.</p> : own.map((s) => <ServerRow key={s.name} server={s} />)}
      <div className="mcp-servers-actions">
        <AddButton projectId={projectId} label="Add a server to this project" />
      </div>
    </div>
  );
}

/**
 * Settings → Agent setup with another computer of the account picked: that computer's own MCP servers, read and changed
 * through the funnel (`mcp.list`, `mcp.save`, `mcp.remove`). A secret shows only as set; a server kept to a project
 * that computer keeps off Kestrel Connect is not listed. Each row opens the server's page for that computer.
 */
export function OtherMcpServers({ computer, readOnly }: { computer: SettingsComputer; readOnly: string | null }) {
  const path = mcpServersPath(computer.id);
  const { value: list, refresh } = useResource(path, asServerList);
  const servers = list.state === 'ready' ? list.value.servers : [];
  const ids = useMemo(() => servers.map((server) => server.name), [servers]);
  const selection = useListingSelection(ids, `kestrel.mcp-selection.${computer.id}`);
  const picked = servers.filter((server) => selection.picked.has(server.name));
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string[] | null>(null);
  const projectName = (id: string | null) => (id === null ? 'Every project' : list.state === 'ready' ? (list.value.projects?.find((p) => p.id === id)?.name ?? 'A project') + ' only' : '');
  const open = (section: string) => opener((newTab) => openView({ kind: 'settings', section }, newTab));

  async function remove() {
    if (busy || !picked.length) return;
    if (!(await askDialog(`Remove ${picked.map((s) => s.name).join(', ')} from ${computer.name}? Their secret values there are deleted.`, 'Remove servers'))) return;
    setBusy(true);
    setFeedback(null);
    try {
      const left: string[] = [];
      const failures = await runMcpRows(picked, async (server) => {
        const said = await deleteServer(call, path, server.name);
        if (said) left.push(said);
        selection.selectShown([server.name], false);
      });
      await refresh();
      setFeedback([...failures.map(({ row, error }) => `${row.name}: ${messageFor(error)}`), ...left]);
    } finally {
      setBusy(false);
    }
  }

  if (list.state !== 'ready') return <p className="settings-help">{list.state === 'loading' ? 'Loading…' : list.reason === RESTART_REASON ? OLDER_SERVER : list.reason}</p>;
  return (
    <div className="mcp-servers">
      <p className="settings-help">Kestrel's own servers on {computer.name}. Secret values stay on {computer.name}: bind a value to a Vault secret shared with it, or type it on {computer.name} itself.</p>
      <ListingControls selection={selection} label="Select all servers">
        <ListingActionButton label={`Remove ${picked.length}`} disabled={busy || readOnly !== null || !picked.length} onClick={() => void remove()} />
      </ListingControls>
      <Listing className="mcp-import-table">
        <thead><tr>
          <th scope="col"><span className="visually-hidden">Selected</span></th>
          <th scope="col">Server</th><th scope="col">Applies to</th>
        </tr></thead>
        <tbody>{servers.map((server) => {
          const checked = selection.picked.has(server.name);
          const needs = needsText(server);
          return <tr key={server.name} className={checked ? 'selected' : undefined} onClick={(event) => rowClick(event, server.name, { checked, toggle: selection.toggle })}>
            <td><ListingCheckbox id={server.name} label={server.name} checked={checked} toggle={selection.toggle} /></td>
            <td><button type="button" className="link-button mcp-edit-server" {...open(serverSection(server.name))}>
              <strong>{server.name}</strong><small>{server.kind === 'stdio' ? 'stdio' : KIND_LABEL[server.kind]} · {server.where}</small>
              {needs && <small className="mcp-server-needs">{needs}</small>}
            </button></td>
            <td>{projectName(server.projectId)}</td>
          </tr>;
        })}</tbody>
      </Listing>
      {!servers.length && <p className="settings-help">No MCP server of Kestrel's is set up on {computer.name}.</p>}
      <div className="mcp-table-footer">
        <small>Shift-click to select a range.</small>
        <button type="button" className="secondary-button small" disabled={readOnly !== null} {...open(addSection())}>
          <Plus aria-hidden />
          Add a server
        </button>
      </div>
      {feedback && feedback.length > 0 && <ul className="settings-help" role="status">{feedback.map((line) => <li key={line}>{line}</li>)}</ul>}
      {list.value.storage === 'file' && <p className="settings-help">{NO_KEYSTORE_NOTE}</p>}
    </div>
  );
}
