// A server's own page (`#/settings/agent-setup/mcp/<name>`) and Add a server (`…/new`, or `…/new/<projectId>` from a
// project's tab), the same on every computer of the account (docs/designs/mcp-servers.md, section 18; drawn in
// design/server-availability): who gets it on the left, what it is on the right. Which computers and projects a saved
// server is for are its own controls, saved at once; what is
// typed is a draft saved by the screen's one Save bar (`useDraft`). Copies that differ are a page of their own
// (McpVersions.tsx) until the user chooses.
import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Trash2, TriangleAlert } from 'lucide-react';
import { classOf, type McpAccountList, type McpAccountServer, type McpComputer, type McpSaved, type McpValuesThere } from '@kestrel/agent-contract/connect';
import { NO_KEYSTORE_NOTE } from '@kestrel/agent-contract/core';
import { PageHeader } from '../pages/PageHeader.tsx';
import { opener, openView } from '../route.ts';
import { act, call, useApp } from '../store.ts';
import { toasts } from '../toasts.ts';
import { useDraft } from '../unsaved.ts';
import { blankProblem, withKnownBlank } from './blank.ts';
import { bodyOf, draftOf, emptyDraft, forHosts, leftOver, leftText, afterRefusal, problemOf, savesOver, shapeOf, withLeft, type Draft, type DraftContext, type Edit } from './draft.ts';
import { notReadyText, serverSection } from './McpServers.tsx';
import { McpVersions } from './McpVersions.tsx';
import { removeServer } from './remove.ts';
import { aboutOf, accessText, everywhere, findServer, joined, refOf, shareable, staysText, toggledProjects } from './rules.ts';
import { AppliesTo } from './AppliesTo.tsx';
import { ServerColumns } from './ServerColumns.tsx';
import { ServerComputers, type Chosen } from './ServerComputers.tsx';
import { ServerFields } from './ServerFields.tsx';
import { sourceProblem } from './sources.ts';
import type { ValueFocus, ValuesProps } from './ServerValues.tsx';
import { movesText, secretNamed, type ValuesByComputer } from './values.ts';
import { heldAccount, MCP_SERVERS_PATH, placeServer, refreshMcp, serverPath, useMcpAccount, useMcpHomes, useMcpStatuses, useMcpValues, useProjectNames, useVaultSecrets } from './useMcp.ts';

const toList = () => openView({ kind: 'settings', section: 'agent-setup' }, false);
const NONE: readonly string[] = [];
const NOTHING_THERE: ReadonlyMap<string, McpValuesThere> = new Map();

/** What was typed for computers a new server could not reach, for the page it then has: by the server's id. */
const carried = new Map<string, { draft: Draft; saved: McpSaved }>();

interface ValuesFor { server: string; list: McpAccountList; hosts: readonly McpComputer[]; there: ValuesByComputer; inventory: ValuesProps['inventory']; projects: 'all' | readonly string[]; local: boolean }

/** What the variables are drawn from, and which one is open. */
function useValues({ server, list, hosts, there, inventory, projects, local }: ValuesFor) {
  const [open, setOpen] = useState<string | null>(null);
  const [focus, setFocus] = useState<ValueFocus | null>(null);
  const onFocused = useCallback(() => setFocus(null), []);
  const me = list.computers.find((c) => c.here)!;
  const vault = inventory.state === 'ready' ? inventory.value : null;
  const context: DraftContext = { me: me.id, nameTaken: (name) => secretNamed(vault, name, projects) !== undefined };
  const props = { server, hosts, there, inventory, projects, solo: !list.shared, several: list.computers.length > 1, canCreate: list.shared && !local, open, onOpen: setOpen, focus, onFocused };
  return { props, context, setOpen, setFocus };
}

/** `name`: the server's name or id, or 'new'; `projectId`: for Add a server to a project. */
export function McpServerPage({ name, projectId = '' }: { name: string; projectId?: string }) {
  const list = useMcpAccount();
  const adding = name === 'new';
  const server = !adding && list.state === 'ready' ? findServer(list.value, name) : null;
  // Versions to choose from are a page of one column.
  const columns = !server || server.versions.length === 1;
  return (
    <div className={columns ? 'mcp-server-page' : undefined}>
      <button type="button" className="link-button mcp-back" {...opener((newTab) => openView({ kind: 'settings', section: 'agent-setup' }, newTab))}>
        <ArrowLeft aria-hidden /> MCP servers
      </button>
      {list.state !== 'ready' ? <p className="settings-help">{notReadyText(list)}</p>
        : adding ? <NewServer list={list.value} projectId={projectId} />
        : !server ? <p className="settings-help">There is no MCP server named {name}.</p>
        : server.versions.length > 1 ? <McpVersions key={server.id} list={list.value} server={server} />
        : <SavedServer key={server.name} list={list.value} server={server} address={name} />}
    </div>
  );
}

function NewServer({ list, projectId }: { list: McpAccountList; projectId: string }) {
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [projects, setProjects] = useState<'all' | readonly string[]>(projectId ? [projectId] : 'all');
  /** Null until the user chooses: a command starts here only, an address everywhere. */
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const nameOf = useProjectNames();
  const { inventory } = useVaultSecrets();
  const me = list.computers.find((c) => c.here)!;
  const keptOff = new Set(list.keptOff);
  const local = projects !== 'all' && projects.some((id) => keptOff.has(id));
  const computers: Chosen = local ? [me.id] : chosen ?? (draft.kind === 'stdio' ? [me.id] : 'all');
  const hosts = list.computers.filter((c) => computers === 'all' || computers.includes(c.id));
  const values = useValues({ server: draft.name.trim() || 'this server', list, hosts, there: NOTHING_THERE, inventory, projects, local });
  const homes = useMcpHomes(list.computers);
  const taken = list.servers.some((s) => s.name === draft.name.trim());
  const changed = added === null && (shapeOf(draft) !== shapeOf(emptyDraft()) || chosen !== null);
  const problem = changed ? problemOf(draft, values.context) ?? (taken ? `There is already a server named ${draft.name.trim()}.` : null) : null;
  const save = async (): Promise<boolean> => {
    const saved = await act(() => call<McpSaved>(MCP_SERVERS_PATH, { method: 'POST', body: JSON.stringify({ ...bodyOf(forHosts(draft, hosts.map((h) => h.id)), me.id), projects, computers }) }));
    if (!saved) return false;
    if (saved.left.length) {
      carried.set(saved.id, { draft: withLeft(saved.server, draft, saved.left), saved });
    }
    await refreshMcp();
    setAdded(saved.server.name);
    return true;
  };
  const discard = () => { setDraft(emptyDraft()); setChosen(null); setProjects(projectId ? [projectId] : 'all'); };
  const anchor = useDraft({ what: 'New MCP server', changed, problem, save, discard });
  // After the draft above has been told it is saved (effects run in order).
  useEffect(() => { if (added) openView({ kind: 'settings', section: serverSection(added) }, false); }, [added]);
  return (
    <>
      <PageHeader title="Add a server" />
      <ServerColumns
        access={<>
          <AppliesTo projects={projects} keptOff={keptOff} onPick={(id) => setProjects(toggledProjects(projects, id))} />
          <ServerComputers list={list} chosen={computers} onChoose={setChosen} name={draft.name || 'the server'} waiting
            stays={local ? staysText({ stays: 'project', versions: [{ projects }] as McpAccountServer['versions'] }, keptOff, me.name, nameOf) : null} />
        </>}
        connection={<>
          <ServerFields draft={draft} onChange={setDraft} fresh list={list} values={values.props} homes={homes} />
          {list.storage === 'file' && <p className="settings-help">{NO_KEYSTORE_NOTE}</p>}
          <span ref={anchor} className="draft-anchor" />
        </>} />
    </>
  );
}

function SavedServer({ list, server, address }: { list: McpAccountList; server: McpAccountServer; address: string }) {
  const version = server.versions[0]!;
  const stored = draftOf(version.server);
  const [edit, setEdit] = useState<Edit | null>(() => { const left = carried.get(server.id); return left ? leftOver(left.saved, left.draft, version) : null; });
  useEffect(() => void carried.delete(server.id), [server.id]);
  const draft = edit?.draft ?? stored;
  const nameOf = useProjectNames();
  const listed = useApp((s) => s.workspace?.projects);
  const listedName = (id: string) => listed?.find((p) => p.id === id)?.name ?? null;
  const { inventory, lookup, share } = useVaultSecrets();
  const ids = version.runsOn.length ? version.runsOn : NONE;
  const statuses = useMcpStatuses(ids);
  const me = list.computers.find((c) => c.here)!;
  // A kind turned into a command runs on this computer only once saved.
  const moved = classOf(draft.kind) !== classOf(version.server.kind);
  const hosts = list.computers.filter((c) => (moved ? c.here : version.runsOn.includes(c.id)));
  const there = useMcpValues(server.id, ids);
  const homes = useMcpHomes(list.computers);
  const values = useValues({ server: server.name, list, hosts, there, inventory, projects: version.everyProject ? 'all' : version.projects, local: server.stays === 'project' });
  const keptOff = new Set(list.keptOff);
  const changed = edit !== null && shapeOf(edit.draft) !== shapeOf(stored);
  const problem = changed ? sourceProblem(draft, hosts, there) ?? problemOf(draft, values.context) ?? blankProblem(version.server, draft, hosts, there) : null;
  const moves = changed ? movesText(version.server, draft, hosts, there) : null;
  const typed = (next: Draft) => setEdit(edit ? { ...edit, draft: next } : { id: version.id, draft: next, over: JSON.stringify(version.server), revision: version.revision });
  const left = changed && edit ? leftText(edit, version, list.computers) : null;

  const save = async (): Promise<boolean> => {
    // One changed, or replaced by another of its name, since this was typed is refused by the server.
    const { id, revision } = savesOver(edit, version);
    const saved = await act(() => call<McpSaved>(serverPath(id), { method: 'PUT', body: JSON.stringify({ ...bodyOf(forHosts(withKnownBlank(version.server, draft, hosts, there), hosts.map((h) => h.id)), me.id), revision }) }));
    if (!saved) {
      // A computer's secret this was to share may be shared by now: read what there is before the next Save (its refusal says so too).
      if (edit && draft.values.some((row) => row.take)) {
        await refreshMcp();
        const list = heldAccount();
        const now = list && findServer(list, id)?.versions[0];
        if (now) setEdit((was) => was && afterRefusal(was, version, now));
      }
      return false;
    }
    await refreshMcp();
    if (saved.left.length) {
      // Saved, and only what is left is a change now: over the server as it is, so the next Save is not refused for this one.
      const held = heldAccount();
      const now = (held && findServer(held, saved.id)?.versions[0]) ?? version;
      setEdit(leftOver(saved, withLeft(saved.server, draft, saved.left), now));
      return false;
    }
    setEdit(null);
    values.setOpen(null);
    return true;
  };
  const anchor = useDraft({ what: `MCP server ${server.name}`, changed, problem, save, discard: () => { setEdit(null); values.setOpen(null); } });

  /** A computer that says a value is missing leads to that variable, open at the computer. */
  const toValue = (key: string, computer: McpComputer) => {
    const row = draft.values.find((v) => v.key.trim() === key);
    if (!row) return;
    values.setOpen(row.id);
    values.setFocus({ key, computer: computer.id });
  };

  /** One project more or fewer. A project off Kestrel Connect makes this computer's own copy, whose page this then is. */
  const pick = async (id: string) => {
    const next = toggledProjects(version.everyProject ? 'all' : version.projects, id);
    await placeServer(server, { projects: next });
    const now = heldAccount();
    if (!now) return;
    const wantsLocal = next !== 'all' && next.some((p) => keptOff.has(p));
    const found = (wantsLocal ? now.servers.find((s) => s.name === server.name && s.stays !== null) : null) ?? findServer(now, address) ?? findServer(now, server.name);
    if (found && findServer(now, address) !== found) openView({ kind: 'settings', section: serverSection(refOf(now, found)) }, false);
  };

  return (
    <>
      <PageHeader title={server.name} line={accessText(list.computers, version.runsOn, (id) => statuses.get(id)?.[server.name])} />
      <ServerColumns
        access={<>
          <AppliesTo projects={version.everyProject ? 'all' : version.projects} keptOff={keptOff} onPick={(id) => void pick(id)} />
          <ServerComputers list={list} chosen={everywhere(version, list.computers) ? 'all' : version.everyComputer ? version.runsOn : version.computers} later={version.everyComputer} name={server.name} id={server.id} waiting={changed}
            about={aboutOf(version, listedName)} statuses={statuses} vault={lookup} stays={staysText(server, keptOff, me.name, nameOf)}
            onChoose={(computers) => void placeServer(server, { computers })}
            onValue={toValue}
            onShare={async (computer) => {
              const items = shareable(statuses.get(computer.id)?.[server.name], computer.id, lookup);
              if (await act(async () => { await share(items.map((i) => i.id), computer.id); return true; })) toasts.show(`Shared ${joined(items.map((i) => i.name))} with ${computer.name}.`);
            }} />
        </>}
        connection={<>
          <ServerFields draft={draft} onChange={typed} list={list} values={values.props} homes={homes} storedKind={version.server.kind} />
          {left && <small className="mcp-warning" role="alert"><TriangleAlert aria-hidden /><span>{left}</span></small>}
          {moves && <small className="mcp-warning"><TriangleAlert aria-hidden /><span>{moves}</span></small>}
          <span ref={anchor} className="draft-anchor" />
        </>} />
      <Remove server={server} everywhere={list.computers.length > 1 && server.stays === null} />
    </>
  );
}

function Remove({ server, everywhere }: { server: McpAccountServer; everywhere: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const remove = async () => {
    if (!(await removeServer(MCP_SERVERS_PATH, server.id, { call, act, say: (text) => toasts.show(text) }))) return;
    await refreshMcp();
    toList();
  };
  return (
    <div className="mcp-server-remove">
      {!confirming ? (
        <button type="button" className="secondary-button small" onClick={() => setConfirming(true)}><Trash2 aria-hidden /> Remove server</button>
      ) : (
        <div className="worktree-confirm" role="group" aria-label={`Remove ${server.name}`}>
          <p>This removes {server.name} from {everywhere ? 'every computer of your account' : 'Kestrel'} and deletes its secret values. It cannot be undone. Sessions already running keep it until they end.</p>
          <button type="button" className="secondary-button small danger" onClick={() => void remove()}>Remove {server.name}</button>
          <button type="button" className="link-button" onClick={() => setConfirming(false)}>Cancel</button>
        </div>
      )}
    </div>
  );
}
