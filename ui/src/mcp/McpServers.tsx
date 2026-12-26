// The account's MCP servers (docs/designs/mcp-servers.md, section 18; drawn in design/account-mcp): one list in
// Settings → MCP servers whichever computer is picked there, with what other apps have on each, and the ones for a project on its Settings tab. Each row
// opens the server's page, where its computers and projects are chosen; Add a server opens a page too, never a panel.
import { useMemo, useState } from 'react';
import { Plus, Server } from 'lucide-react';
import { KIND_LABEL, type McpAccountList, type McpAccountServer, type McpComputer } from '@kestrel/agent-contract/connect';
import { NO_KEYSTORE_NOTE, type Sourced } from '@kestrel/agent-contract/core';
import { askDialog } from '../components/askDialog.ts';
import { Listing } from '../components/Listing.tsx';
import { ListingActionButton } from '../components/ListingActionButton.tsx';
import { ListingCheckbox, ListingControls, rowClick, useListingSelection } from '../components/ListingSelection.tsx';
import { ScopeMark } from '../components/ScopeMark.tsx';
import { PageHeader } from '../pages/PageHeader.tsx';
import { opener, openView } from '../route.ts';
import { toasts } from '../toasts.ts';
import { call, messageFor, OLDER_SERVER, RESTART_REASON } from '../store.ts';
import '../styles/mcp-servers.css';
import { runMcpRows } from './bulk.ts';
import { deleteServer } from './remove.ts';
import { FoundServers } from './FoundServers.tsx';
import { computersCell, everywhere, joined, matchesSearch, refOf, scopeText, testedText } from './rules.ts';
import { MCP_SERVERS_PATH, placeServer, refreshMcp, refreshStatus, serverPath, useMcpAccount, useMcpStatuses, useProjectNames } from './useMcp.ts';
import { Warning } from './Warning.tsx';

/** The page of one server, or Add a server (for one project when `projectId` is given). */
export const serverSection = (ref: string): string => `agent-setup/mcp/${ref}`;
const addSection = (projectId?: string): string => (projectId ? `agent-setup/mcp/new/${projectId}` : 'agent-setup/mcp/new');
const opens = (section: string) => opener((newTab) => openView({ kind: 'settings', section }, newTab));

export const notReadyText = (list: Exclude<Sourced<unknown>, { state: 'ready' }>): string =>
  (list.state === 'loading' ? 'Loading…' : list.reason === RESTART_REASON ? OLDER_SERVER : list.reason);

/** Settings → MCP servers: the same whichever computer is picked. */
export function McpServersPage() {
  const list = useMcpAccount();
  const shared = list.state === 'ready' && list.value.shared;
  return (
    <>
      <PageHeader
        title="MCP servers"
        actions={<button type="button" className="primary-button small" {...opens(addSection())}><Plus aria-hidden /> Add a server</button>}
        line={shared ? <ScopeMark computer={null} /> : 'Servers on this computer. Every Claude, Codex and OpenCode session gets them when it starts.'}
      />
      {list.state === 'ready' ? <List list={list.value} /> : <p className="settings-help">{notReadyText(list)}</p>}
      {list.state === 'ready' && <FoundServers list={list.value} />}
    </>
  );
}

function List({ list }: { list: McpAccountList }) {
  const nameOf = useProjectNames();
  const ids = useMemo(() => list.computers.map((c) => c.id), [list.computers]);
  const statuses = useMcpStatuses(ids);
  const [query, setQuery] = useState('');
  const shown = useMemo(() => list.servers.filter((s) => matchesSearch(s, query, list.computers, nameOf)), [list, query, nameOf]);
  const selection = useListingSelection(useMemo(() => shown.map((s) => s.id), [shown]));
  const picked = shown.filter((s) => selection.picked.has(s.id));
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string[]>([]);

  async function remove() {
    if (busy || !picked.length) return;
    const from = list.computers.length > 1 ? 'every computer of your account' : 'Kestrel';
    if (!(await askDialog(`Remove ${picked.map((s) => s.name).join(', ')} from ${from}? Their secret values are deleted. This cannot be undone.`, 'Remove servers'))) return;
    setBusy(true);
    setFeedback([]);
    try {
      const left: string[] = [];
      const failures = await runMcpRows(picked, async (server) => {
        const said = await deleteServer(call, MCP_SERVERS_PATH, server.id);
        if (said) left.push(said);
        selection.selectShown([server.id], false);
      });
      await refreshMcp();
      setFeedback([...failures.map(({ row, error }) => `${row.name}: ${messageFor(error)}`), ...left]);
    } finally {
      setBusy(false);
    }
  }

  /** Each server is started or reached on every computer that runs it. */
  async function test() {
    if (busy || !picked.length) return;
    setBusy(true);
    setFeedback([`Testing ${picked.length === 1 ? picked[0]!.name : `${picked.length} servers`}…`]);
    try {
      const lines = await Promise.all(picked.map(async (server) => {
        const hosts = list.computers.filter((c) => server.versions.some((v) => v.runsOn.includes(c.id)));
        return testedText(server.name, await Promise.all(hosts.map(async (computer) => ({ computer, error: await testOn(server, computer) }))));
      }));
      await Promise.all(ids.map(refreshStatus));
      setFeedback(lines);
    } finally {
      setBusy(false);
    }
  }

  const running = picked.filter((s) => s.versions.length === 1 && s.versions[0]!.runsOn.length);
  /** Off on every computer, at once; Undo puts each back where it ran. */
  function turnOff() {
    const before = running.map((server) => ({ server, computers: everywhere(server.versions[0]!, list.computers) ? 'all' as const : server.versions[0]!.runsOn }));
    const several = picked.filter((s) => s.versions.length > 1).map((s) => s.name);
    setFeedback(several.length ? [`${joined(several)} ${several.length > 1 ? 'have' : 'has'} several versions. Choose which to use before turning ${several.length > 1 ? 'them' : 'it'} off.`] : []);
    for (const { server } of before) void placeServer(server, { computers: [] });
    if (before.length) toasts.show(`Turned off ${joined(before.map(({ server }) => server.name))}.`, () => { for (const { server, computers } of before) void placeServer(server, { computers }); });
  }

  return (
    <section className="settings-section wide mcp-servers">
      <h2>In Kestrel</h2>
      <ListingControls selection={selection} label="Select all servers" search={{ value: query, onChange: setQuery, label: 'Search servers' }}>
        <ListingActionButton label="Test selected" disabled={busy || !picked.length} onClick={() => void test()} menu={{
          label: 'More actions for the selected servers',
          disabled: busy || !picked.length,
          items: [{ id: 'off', label: 'Turn off', disabled: !running.length }, { id: 'remove', label: 'Remove', separatorBefore: true }],
          onPick: ({ id }) => { if (id === 'off') turnOff(); else void remove(); },
        }} />
      </ListingControls>
      <Listing className="mcp-import-table mcp-account-table">
        <thead><tr>
          <th scope="col"><span className="visually-hidden">Selected</span></th>
          <th scope="col">Server</th><th scope="col">Run on</th><th scope="col" className="mcp-col-projects">Applies to</th>
        </tr></thead>
        <tbody>{shown.map((server) => {
          const checked = selection.picked.has(server.id);
          const cell = computersCell(server, list.computers, statuses);
          const scope = scopeOf(server, nameOf);
          return (
            <tr key={server.id} className={checked ? 'selected' : undefined} onClick={(event) => rowClick(event, server.id, { checked, toggle: selection.toggle })}>
              <td><ListingCheckbox id={server.id} label={server.name} checked={checked} toggle={selection.toggle} /></td>
              <td>
                <button type="button" className="link-button mcp-edit-server" {...opens(serverSection(refOf(list, server)))}>{server.name}</button>
                <small>{kindText(server)}<span className="mcp-compact-scope"> · {scope}</span></small>
                {server.versions.some((v) => v.server.cannot?.codex) && <small>Not in Codex sessions</small>}
              </td>
              <td>
                {cell.warn ? <Warning>{cell.title}</Warning> : cell.title}
                {cell.detail && <small>{cell.detail}</small>}
              </td>
              <td className="mcp-col-projects">{scope}</td>
            </tr>
          );
        })}</tbody>
      </Listing>
      {!shown.length && <p className="settings-help">{list.servers.length ? 'No matching servers.' : 'No servers yet.'}</p>}
      {feedback.length > 0 && <ul className="settings-help" role="status">{feedback.map((line) => <li key={line}>{line}</li>)}</ul>}
      {list.storage === 'file' && <p className="settings-help">{NO_KEYSTORE_NOTE}</p>}
    </section>
  );
}

/** Why a server did not start or answer on one computer; null when it did. */
async function testOn(server: McpAccountServer, computer: McpComputer): Promise<string | null> {
  try {
    const result = await call<{ ok: boolean; error?: string }>(`${serverPath(server.id)}/test`, { method: 'POST', body: JSON.stringify({ computer: computer.id }) });
    return result.ok ? null : result.error ?? 'It did not start.';
  } catch (error) { return messageFor(error); }
}

const kindText = (server: McpAccountServer): string => [...new Set(server.versions.map((v) => KIND_LABEL[v.server.kind]))].join(' or ');

function scopeOf(server: McpAccountServer, nameOf: (id: string) => string): string {
  const scopes = [...new Set(server.versions.map((v) => scopeText(v, nameOf)))];
  return `${scopes.length > 1 ? 'Differs' : scopes[0]}${server.stays === 'project' ? ' · local only' : ''}`;
}

/** A project's Settings tab: the account's servers that are for this project by name. Those for every project are switched below it. */
export function ProjectMcpServers({ projectId }: { projectId: string }) {
  const list = useMcpAccount();
  if (list.state !== 'ready') return null;
  const own = list.value.servers.filter((s) => s.versions.some((v) => !v.everyProject && v.projects.includes(projectId)));
  const names = (server: McpAccountServer) => (server.versions.length > 1 ? 'Review its versions' : everywhere(server.versions[0]!, list.value.computers) && list.value.shared ? 'All computers'
    : list.value.computers.filter((c) => server.versions[0]!.runsOn.includes(c.id)).map((c) => c.name).join(', ') || 'Off');
  return (
    <div className="mcp-servers">
      <h3 className="setup-heading">This project</h3>
      {own.length === 0 ? <p className="setup-none">No MCP server of Kestrel's is kept to this project.</p> : own.map((server) => (
        <button key={server.id} type="button" className="mcp-server-row" {...opens(serverSection(refOf(list.value, server)))}>
          <Server aria-hidden />
          <span className="mcp-server-text">
            <strong>{server.name}</strong>
            <small>{kindText(server)} · {names(server)}{server.versions.some((v) => v.server.cannot?.codex) && ' · Not in Codex sessions'}</small>
          </span>
        </button>
      ))}
      <div className="mcp-servers-actions">
        <button type="button" className="secondary-button small" {...opens(addSection(projectId))}><Plus aria-hidden /> Add a server to this project</button>
      </div>
    </div>
  );
}
