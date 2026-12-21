import { ProjectChoicePicker } from '../components/ProjectPicker.tsx';
// Add a server (`#/settings/agent-setup/mcp/new`, or `…/new/<projectId>` from a project's tab) and a
// server's own page (`#/settings/agent-setup/mcp/<name>`): a page in the main canvas, never a panel.
// What is typed is a draft saved by the screen's one Save bar (`useDraft`); this page has no Save
// button. Every environment variable and header is secret unless its switch says otherwise; after
// saving, a secret shows only as set or not set, and typing into it replaces it. Test starts or reaches
// the server once and lists its tools. Remove asks first and cannot be undone: its values are deleted.
//
// With another computer of the account picked in Settings, the same page shows and changes that computer's server
// through the funnel (`mcp.save`, `mcp.remove`, `mcp.test`). A secret value is never typed for another computer: it
// is bound to a Vault secret shared with it, which it resolves itself, or typed on that computer.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, FlaskConical, Plus, Trash2, X } from 'lucide-react';
import { KIND_LABEL, MCP_KINDS, type McpKind, type McpServerView } from '@kestrel/agent-contract/shared/mcp-servers';
import { fetchResource } from '../data/resources.ts';
import { useVaultInventory } from '../data/vault.ts';
import { mcpVaultChoices } from '../data/vault-choices.ts';
import { asServerList, mcpServersPath, serverSection, useMcpServers } from '../components/McpServers.tsx';
import type { SettingsComputer } from '../settingsComputer.ts';
import { SettingRow } from '../components/SettingRow.tsx';
import { SettingHeading } from '../components/SettingHelp.tsx';
import { opener, openView } from '../route.ts';
import { act, call, OLDER_SERVER, RESTART_REASON } from '../store.ts';
import { removeServer } from '../data/mcp-remove.ts';
import { toasts } from '../toasts.ts';
import { useDraft } from '../unsaved.ts';
import { useHereProjects } from '../awayProjects.ts';

interface ValueRow {
  id: number;
  key: string;
  secret: boolean;
  /** Typed this time. For a secret, empty keeps what is stored. */
  value: string;
  /** A secret has a value stored on this computer. */
  set: boolean;
  /** A stored secret to be cleared on save. */
  clear: boolean;
  vaultId: string | null;
  vaultTemplate?: true;
}

interface Draft {
  name: string;
  kind: McpKind;
  command: string;
  /** One argument per line. */
  args: string;
  url: string;
  values: ValueRow[];
  /** '' for every project. */
  projectId: string;
}

let nextRowId = 1;
const row = (over: Partial<ValueRow> = {}): ValueRow => ({ id: nextRowId++, key: '', secret: true, value: '', set: false, clear: false, vaultId: null, ...over });

const emptyDraft = (projectId: string): Draft => ({ name: '', kind: 'http', command: '', args: '', url: '', values: [], projectId });

function draftOf(server: McpServerView): Draft {
  const values = (server.kind === 'stdio' ? server.env : server.headers).map((v) => row({ key: v.key, secret: v.secret,
    value: v.secret ? '' : (v.value ?? ''), set: v.set, vaultId: v.vaultId ?? null, vaultTemplate: v.vaultTemplate }));
  return { name: server.name, kind: server.kind, command: server.command ?? '', args: (server.args ?? []).join('\n'), url: server.url ?? '', values, projectId: server.projectId ?? '' };
}

/** What is sent: the rows as the server takes them, secrets only when typed. */
function bodyOf(draft: Draft): Record<string, unknown> {
  const values = draft.values.map((v) => v.vaultId !== null
    ? { key: v.key.trim(), secret: true, vaultId: v.vaultId }
    : { key: v.key.trim(), secret: v.secret, ...(!v.secret || v.value ? { value: v.value } : {}),
        ...(v.secret && v.clear && !v.value ? { clear: true } : {}), ...(v.secret && v.vaultTemplate ? { vaultTemplate: true } : {}) });
  const base = { name: draft.name.trim(), kind: draft.kind, projectId: draft.projectId || null };
  return draft.kind === 'stdio'
    ? { ...base, command: draft.command.trim(), args: draft.args.split('\n').map((a) => a.trim()).filter(Boolean), env: values }
    : { ...base, url: draft.url.trim(), headers: values };
}

/** Comparable form: what would be saved, without the row ids. */
const shape = (draft: Draft): string => JSON.stringify(bodyOf(draft));

function problemOf(draft: Draft): string | null {
  if (!draft.name.trim()) return 'Give the server a name.';
  if (draft.kind === 'stdio' && !draft.command.trim()) return 'Give the command to run.';
  if (draft.kind !== 'stdio' && !draft.url.trim()) return 'Give the address.';
  if (draft.values.some((v) => !v.key.trim() && (v.value || v.set || v.vaultId !== null))) return 'Each value needs a name.';
  if (draft.values.some((v) => v.vaultId === '')) return 'Choose a Vault secret.';
  return null;
}

const refreshList = (path: string) => fetchResource(path, asServerList, true);
const back = () => openView({ kind: 'settings', section: 'agent-setup' }, false);

function ValueRows({ draft, setDraft, computer }: { draft: Draft; setDraft: (d: Draft) => void; computer: SettingsComputer | null }) {
  const local = draft.kind === 'stdio';
  const { value: resource } = useVaultInventory();
  const inventory = resource.state === 'ready' ? resource.value : null;
  const choices = mcpVaultChoices(inventory, draft.projectId || null, computer?.id);
  const where = computer?.name ?? 'this computer';
  const scope = (ids: string[]) => ids.length ? ids.map((id) => inventory?.projects?.find((project) => project.id === id)?.name ?? 'Unavailable project').join(', ') : 'App-wide';
  const change = (id: number, patch: Partial<ValueRow>) => setDraft({ ...draft, values: draft.values.map((v) => (v.id === id ? { ...v, ...patch } : v)) });
  return (
    <div className="mcp-values">
      {draft.values.length === 0 && <p className="setup-none">None.</p>}
      {draft.values.map((v) => (
        <div className="mcp-value-row" key={v.id}>
          <input className="form-control mcp-value-key" aria-label={local ? 'Variable name' : 'Header name'} placeholder={local ? 'API_TOKEN' : 'Authorization'} spellCheck={false} value={v.key} onChange={(e) => change(v.id, { key: e.target.value })} />
          {v.vaultId !== null ? <select className="form-control mcp-value-value" aria-label={`Vault secret for ${v.key || 'this value'}`}
            value={v.vaultId} onChange={(event) => change(v.id, { vaultId: event.target.value })}>
            <option value="">{choices.length ? 'Choose a Vault secret' : 'No eligible Vault secrets'}</option>
            {v.vaultId && !choices.some(({ item }) => item.id === v.vaultId) && <option value={v.vaultId}>
              {inventory?.items.find(({ id }) => id === v.vaultId)?.name ?? 'Vault secret'} (unavailable)
            </option>}
            {choices.map(({ item, here }) => <option key={item.id} value={item.id}>
              {item.displayName && item.displayName !== item.name ? `${item.displayName} (${item.name})` : item.name} · {scope(item.projects)}
              {here ? '' : ` · not shared with ${where}`}
            </option>)}
          </select> : <input
            className="form-control mcp-value-value"
            aria-label={`Value of ${v.key || 'this value'}`}
            type={v.secret ? 'password' : 'text'}
            autoComplete="off"
            spellCheck={false}
            placeholder={v.secret ? (v.set && !v.clear ? (v.vaultTemplate ? 'Vault template saved. Type to replace it' : computer ? `Set on ${computer.name}` : 'Set. Type to replace it') : computer ? 'Not set. Use a Vault secret or template' : 'Not set') : 'Value'}
            value={v.value}
            onChange={(e) => change(v.id, { value: e.target.value })}
          />}
          {/* Every row keeps the same slots, filled or not, so the columns never move when a row switches to Vault. */}
          <span className="mcp-value-options">
            {v.vaultId === null && <label className="mcp-value-secret" title={`A secret is sealed on ${where} and never shown again`}>
              <input type="checkbox" checked={v.secret} onChange={(e) => change(v.id, { secret: e.target.checked, value: e.target.checked ? '' : v.value })} />
              Secret
            </label>}
            {v.vaultId === null && v.secret && v.set && !v.clear && (
              <button type="button" className="link-button" onClick={() => change(v.id, { clear: true, value: '' })}>
                Clear
              </button>
            )}
          </span>
          <button type="button" className="link-button mcp-value-mode" onClick={() => change(v.id, {
            vaultId: v.vaultId === null ? '' : null, secret: true, value: '', clear: false, set: false, vaultTemplate: undefined,
          })}>{v.vaultId === null ? 'Use Vault secret' : 'Enter value'}</button>
          <button type="button" className="icon-button" aria-label={`Remove ${v.key || 'this value'}`} onClick={() => setDraft({ ...draft, values: draft.values.filter((x) => x.id !== v.id) })}>
            <X aria-hidden />
          </button>
        </div>
      ))}
      <div>
        <button type="button" className="secondary-button small" onClick={() => setDraft({ ...draft, values: [...draft.values, row()] })}>
          <Plus aria-hidden />
          {local ? 'Add a variable' : 'Add a header'}
        </button>
      </div>
    </div>
  );
}

function Editor({ stored, projectId, path, computer, projects }: { stored: McpServerView | null; projectId: string; path: string; computer: SettingsComputer | null; projects: readonly { id: string; name: string; folders?: readonly { path: string }[] }[] }) {
  const initial = useMemo(() => (stored ? draftOf(stored) : emptyDraft(projectId)), [stored, projectId]);
  const [draft, setDraft] = useState(initial);
  useEffect(() => setDraft(initial), [initial]);
  /** A server just added: its page opens once this draft reads as saved, so leaving does not ask. */
  const [added, setAdded] = useState<string | null>(null);
  const changed = added === null && shape(draft) !== shape(initial);
  const problem = changed ? problemOf(draft) : null;
  const save = async (): Promise<boolean> => {
    const body = JSON.stringify(bodyOf(draft));
    const saved = await act(() => (stored ? call<McpServerView>(`${path}/${encodeURIComponent(stored.name)}`, { method: 'PUT', body }) : call<McpServerView>(path, { method: 'POST', body })));
    if (!saved) return false;
    await refreshList(path);
    if (!stored) setAdded(saved.name);
    return true;
  };
  const anchor = useDraft({ what: stored ? `MCP server ${stored.name}` : 'New MCP server', changed, problem, save, discard: () => setDraft(initial) });
  // After the draft above has been told it is saved (effects run in order).
  useEffect(() => {
    if (added) openView({ kind: 'settings', section: serverSection(added) }, false);
  }, [added]);
  const local = draft.kind === 'stdio';
  const id = (part: string) => `mcp-${stored?.name ?? 'new'}-${part}`;
  return (
    <section className="settings-section wide mcp-server-form">
      <SettingRow label="Name" htmlFor={id('name')}>
        <input id={id('name')} className="form-control" spellCheck={false} placeholder="n8n" value={draft.name} disabled={stored !== null} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
      </SettingRow>
      <SettingRow label="Kind">
        <div className="settings-choices" role="radiogroup" aria-label="Kind">
          {MCP_KINDS.map((k) => (
            <label key={k} className="settings-choice">
              <input type="radio" name={id('kind')} checked={draft.kind === k} onChange={() => setDraft({ ...draft, kind: k })} />
              {KIND_LABEL[k]}
            </label>
          ))}
        </div>
      </SettingRow>
      {local ? (
        <>
          <SettingRow label="Command" htmlFor={id('command')}>
            <input id={id('command')} className="form-control" spellCheck={false} placeholder="npx" value={draft.command} onChange={(e) => setDraft({ ...draft, command: e.target.value })} />
          </SettingRow>
          <SettingRow label="Arguments" htmlFor={id('args')} help={<p className="settings-help">One argument per line, as they are passed to the command.</p>}>
            <textarea id={id('args')} className="form-control project-script" rows={3} spellCheck={false} placeholder={'-y\n@acme/notes-mcp'} value={draft.args} onChange={(e) => setDraft({ ...draft, args: e.target.value })} />
          </SettingRow>
          <p className="settings-help">Runs on {computer?.name ?? 'this computer'} as you, started by the session's agent outside its sandbox.</p>
        </>
      ) : (
        <SettingRow label="Address" htmlFor={id('url')}>
          <input id={id('url')} className="form-control" spellCheck={false} placeholder="https://example.com/mcp" value={draft.url} onChange={(e) => setDraft({ ...draft, url: e.target.value })} />
        </SettingRow>
      )}
      {draft.kind === 'sse' && <p className="settings-help">Codex speaks only streamable HTTP, so this server is left out of Codex sessions; Claude and OpenCode sessions get it.</p>}
      <SettingRow label={local ? 'Environment variables' : 'Headers'} stacked help={<p className="settings-help">
        {computer ? <>Choose a Vault secret shared with {computer.name}, which it reads itself. A secret value is never sent to another computer: type one on {computer.name} itself.</> : 'Enter a value or choose a Vault secret.'} You can also type <code>{'{{vault.SECRET_KEY}}'}</code> inside a value
        {!local && <> such as <code>{'Bearer {{vault.SECRET_KEY}}'}</code></>}.
      </p>}>
        <ValueRows draft={draft} setDraft={setDraft} computer={computer} />
      </SettingRow>
      <SettingRow label="Applies to" htmlFor={id('where')}>
        <ProjectChoicePicker id={id('where')} label="Applies to" value={draft.projectId}
          onSelect={projectId => setDraft({ ...draft, projectId })}
          choices={[{ value: '', label: 'Every project (the default set)' },
            ...projects.map(p => ({ value: p.id, label: p.name + ' only', folders: p.folders }))]} />
      </SettingRow>
      {problem && <span className="delegation-limit-problem" role="alert">{problem}</span>}
      <span ref={anchor} className="draft-anchor" />
    </section>
  );
}

type TestState = { state: 'idle' } | { state: 'testing' } | { state: 'done'; tools: { name: string; description?: string }[]; hidden?: number } | { state: 'failed'; error: string };

function TestAndRemove({ server, path, computer }: { server: McpServerView; path: string; computer: SettingsComputer | null }) {
  const [test, setTest] = useState<TestState>({ state: 'idle' });
  const [confirming, setConfirming] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => void (live.current = false);
  }, []);
  const runTest = async () => {
    setTest({ state: 'testing' });
    const answer = await act(() => call<{ ok: true; tools: { name: string; description?: string }[]; hidden?: number } | { ok: false; error: string }>(`${path}/${encodeURIComponent(server.name)}/test`, { method: 'POST' }));
    if (!live.current) return;
    setTest(!answer ? { state: 'idle' } : answer.ok ? { state: 'done', tools: answer.tools, hidden: answer.hidden } : { state: 'failed', error: answer.error });
  };
  const remove = async () => {
    if (!(await removeServer(path, server.name, { call, act, say: (text) => toasts.show(text) }))) return;
    await refreshList(path);
    back();
  };
  return (
    <section className="settings-section wide">
      <SettingHeading title="Test" help={<p className="settings-help">Starts or reaches the server once, as saved, and lists its tools. Save a change first.</p>} />
      <div className="mcp-servers-actions">
        <button type="button" className="secondary-button small" disabled={test.state === 'testing'} onClick={() => void runTest()}>
          <FlaskConical aria-hidden />
          {test.state === 'testing' ? 'Testing…' : 'Test'}
        </button>
      </div>
      {test.state === 'done' && (
        <div className="mcp-test-result">
          <p className="settings-help">
            {test.hidden !== undefined ? `It answered with ${test.hidden} tool${test.hidden === 1 ? '' : 's'}. What a server says stays on ${computer?.name ?? 'that computer'}: Test it there to see their names.` : test.tools.length === 0 ? 'It answered, with no tools.' : `It answered with ${test.tools.length} tool${test.tools.length === 1 ? '' : 's'}:`}
          </p>
          <ul className="mcp-tools">
            {test.tools.map((t) => (
              <li key={t.name}>
                <code>{t.name}</code>
                {t.description && <small> {t.description.split('\n')[0]}</small>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {test.state === 'failed' && <pre className="mcp-test-error" role="alert">{test.error}</pre>}
      <h2 className="mcp-remove-heading">Remove</h2>
      {!confirming ? (
        <div>
          <button type="button" className="secondary-button small danger" onClick={() => setConfirming(true)}>
            <Trash2 aria-hidden />
            Remove {server.name}
          </button>
        </div>
      ) : (
        <div className="worktree-confirm" role="group" aria-label={`Remove ${server.name}`}>
          <p>This removes {server.name} from Kestrel and deletes its secret values from {computer?.name ?? 'this computer'}. It cannot be undone. Sessions already running keep it until they end.</p>
          <button type="button" className="secondary-button small danger" onClick={() => void remove()}>
            Remove {server.name}
          </button>
          <button type="button" className="link-button" onClick={() => setConfirming(false)}>
            Cancel
          </button>
        </div>
      )}
    </section>
  );
}

/** `name`: the server's, or 'new'; `projectId`: for Add a server to a project. */
export function McpServerPage({ name, projectId = '', computer = null }: { name: string; projectId?: string; computer?: SettingsComputer | null }) {
  const path = mcpServersPath(computer?.id ?? null);
  const list = useMcpServers(path);
  const here = useHereProjects();
  const adding = name === 'new';
  const heading = adding ? 'Add a server' : name;
  const backLink = (
    <button type="button" className="secondary-button small mcp-back" {...opener((newTab) => openView({ kind: 'settings', section: 'agent-setup' }, newTab))}>
      <ArrowLeft aria-hidden />
      Back to Agent setup
    </button>
  );
  if (list.state !== 'ready') return <>{backLink}<p className="settings-help">{list.state === 'loading' ? 'Loading…' : list.reason === RESTART_REASON ? OLDER_SERVER : list.reason}</p></>;
  const server = adding ? null : (list.value.servers.find((s) => s.name === name) ?? null);
  return (
    <>
      {backLink}
      <SettingHeading level={1} title={heading} help={<p className="settings-help">An MCP server Kestrel hands to Claude, Codex and OpenCode sessions{computer ? ` on ${computer.name}` : ''} when they start. Changes apply to sessions started from now on.</p>} />
      {!adding && !server ? (
        <p className="settings-help">There is no MCP server named {name}.</p>
      ) : (
        <>
          <Editor key={server?.name ?? 'new'} stored={server} projectId={projectId} path={path} computer={computer} projects={computer ? list.value.projects ?? [] : here} />
          {server && <TestAndRemove server={server} path={path} computer={computer} />}
        </>
      )}
    </>
  );
}
