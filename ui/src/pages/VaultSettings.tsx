import { useContext, useEffect, useId, useRef, useState } from 'react';
import { ChevronRight, Copy, Ellipsis, FolderGit2, Globe, LockKeyhole, Trash2 } from 'lucide-react';
import { JSON_SCHEMA, load } from 'js-yaml';
import type { Sourced } from '@kestrel/agent-contract/shared/sourced';
import type { VaultAgentAccess, VaultItem as Item } from '@kestrel/agent-contract/shared/vault';
import { blockLanguage } from '@kestrel/server/code-guess';
import { tabForKey } from '@kestrel/server/local-tabs';
import { VAULT_PATH as PATH, useVaultInventory, type VaultInventory as Inventory } from '../data/vault.ts';
import { call, messageFor } from '../store.ts';
import { toasts } from '../toasts.ts';
import { guardLeave, useDraft } from '../unsaved.ts';
import { WorkspaceSideContext } from '../workspaceSide.ts';
import { VaultValueField } from './VaultValueField.tsx';
import { DialogShell } from '../components/DialogShell.tsx';
import { TwoLineMenu } from '../components/controls/TwoLineMenu.tsx';
import { SettingRow } from '../components/SettingRow.tsx';
import { PageHeader, PageHeaderTab } from './PageHeader.tsx';
import '../styles/vault.css';

type Format = 'Text' | 'JSON' | 'YAML';
interface Choice { id: string; name: string }
const TABS = ['Value', 'Permissions'] as const;
type Tab = (typeof TABS)[number];
const tabKey = (local: string, id: string) => `kestrel.vault.tab.${local}.${id}`;
const titleOf = (item: Item) => item.displayName ?? item.name;

function VaultTabs({ tab, panel, show, busy }: { tab: Tab; panel: string; show: (tab: Tab, focus?: boolean) => void; busy: boolean }) {
  return <div className="local-tabs" role="tablist" aria-label="Secret sections" onKeyDown={(event) => {
    const next = tabForKey(TABS, tab, event.key);
    if (!next) return;
    event.preventDefault();
    show(next, true);
  }}>
    {TABS.map((name) => <PageHeaderTab key={name} id={`${panel}-${name}`} label={name} selected={name === tab}
      role="tab" aria-selected={name === tab} aria-controls={panel} aria-disabled={busy || undefined} tabIndex={name === tab ? 0 : -1}
      onClick={() => show(name)} />)}
  </div>;
}

function detect(value: string): Format {
  try { JSON.parse(value); return 'JSON'; } catch {}
  try {
    const parsed = load(value, { schema: JSON_SCHEMA });
    if ((parsed !== null && typeof parsed === 'object') || /^\s*---(?:\s|$)/.test(value)) return 'YAML';
  } catch {}
  return 'Text';
}

const normalized = (value: string) => value.replace(/\r\n?/g, '\n');

function valueLanguage(format: Format, draft?: string) {
  if (format === 'JSON') return 'json';
  if (format === 'YAML') return 'yaml';
  const guessed = draft ? blockLanguage(null, draft) : null;
  return guessed === 'json' || guessed === 'yaml' ? guessed : null;
}

// Textareas normalize CR and CRLF. Keep the original pasted bytes outside the DOM.
function rawOffset(value: string, offset: number) {
  let index = 0;
  for (let pos = 0; pos < offset && index < value.length; pos++, index++) {
    if (value[index] === '\r' && value[index + 1] === '\n') index++;
  }
  return index;
}

function editedValue(raw: string, next: string) {
  const before = normalized(raw);
  let start = 0;
  while (start < before.length && start < next.length && before[start] === next[start]) start++;
  let end = 0;
  while (end < before.length - start && end < next.length - start && before[before.length - end - 1] === next[next.length - end - 1]) end++;
  return raw.slice(0, rawOffset(raw, start)) + next.slice(start, next.length - end) + raw.slice(rawOffset(raw, before.length - end));
}

function SecretFields({ name, value, displayName, description, format, replacement, busy, loadingValue = false, setName, setValue, setDisplayName, setDescription }: {
  name: string; value: string; format: Format; replacement: boolean; busy: boolean; loadingValue?: boolean;
  displayName: string; description: string;
  setName: (name: string) => void; setValue: (value: string) => void;
  setDisplayName: (name: string) => void; setDescription: (description: string) => void;
}) {
  const valueId = useId();
  const descriptionId = `${valueId}-description`;
  return <>
    <label>Secret key<input type="text" required disabled={busy} maxLength={100} value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" placeholder="e.g. DEPLOYMENT_TOKEN" /></label>
    <label>Display name <small>(optional)</small><input type="text" disabled={busy} maxLength={100} value={displayName}
      onChange={(event) => setDisplayName(event.target.value)} autoComplete="off" /></label>
    <label>Description <small>(optional)</small><textarea rows={3} disabled={busy} maxLength={500} value={description}
      onChange={(event) => setDescription(event.target.value)} /></label>
    <div>
      <label htmlFor={valueId}>{replacement ? 'Replacement value' : 'Value'}</label>
      <VaultValueField id={valueId} aria-describedby={descriptionId} language={valueLanguage(format, value)} required={!replacement}
        disabled={busy || loadingValue} autoComplete="off" autoCapitalize="off" value={normalized(value)} onChange={(event) => setValue(editedValue(value, event.target.value))} onPaste={(event) => {
        const text = event.clipboardData.getData('text/plain');
        if (!text) return;
        event.preventDefault();
        const field = event.currentTarget;
        const start = field.selectionStart;
        setValue(value.slice(0, rawOffset(value, start)) + text + value.slice(rawOffset(value, field.selectionEnd)));
        requestAnimationFrame(() => field.setSelectionRange(start + normalized(text).length, start + normalized(text).length));
      }} placeholder={loadingValue ? 'Loading secret value…' : 'Paste text, a private key, JSON, or YAML'} />
      <span className="vault-bar"><small id={descriptionId}>{replacement ? 'Leave blank to keep the current value.' : 'Line breaks and indentation are preserved.'}</small>
        <small aria-live="polite">{value.length > 16_384 ? 'Maximum 16,384 characters' : value.trim() && `Format · ${format}`}</small></span>
    </div>
  </>;
}

const toggle = (ids: string[], id: string, checked: boolean) => checked ? [...ids, id] : ids.filter((entry) => entry !== id);
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));

const AGENT_ACCESS_LABEL: Record<VaultAgentAccess, string> = {
  never: 'Never allow agent reads',
  any: 'Any agent on a machine with access',
  projects: 'Agents working in assigned projects',
  approval: 'Ask for approval each time',
};

function AgentAccess({ value, change, disabled }: { value: VaultAgentAccess; change: (value: VaultAgentAccess) => void; disabled: boolean }) {
  return <fieldset disabled={disabled}>
    <legend>Agents</legend>
    <select aria-label="Direct agent access" value={value} onChange={(event) => change(event.target.value as VaultAgentAccess)}>
      {Object.entries(AGENT_ACCESS_LABEL).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select>
    <small>Machine and project access apply to direct reads and MCP bindings. Direct reads give the value to the agent.</small>
  </fieldset>;
}

function Choices({ options, selected, disabled, change }: {
  options: readonly Choice[]; selected: string[]; disabled: boolean; change: (ids: string[]) => void;
}) {
  return <div className="vault-list">{options.map(({ id, name }) => <label className="vault-device" key={id}>
    <input type="checkbox" disabled={disabled} checked={selected.includes(id)} onChange={(event) => change(toggle(selected, id, event.target.checked))} />
    <strong>{name}</strong>
  </label>)}</div>;
}

function ProjectScope({ projects, scoped, selected, busy, setScoped, setSelected }: {
  projects: readonly Choice[]; scoped: boolean; selected: string[]; busy: boolean;
  setScoped: (scoped: boolean) => void; setSelected: (ids: string[]) => void;
}) {
  return <fieldset disabled={busy}><legend>Projects</legend>
    <div className="vault-choices">
      <label><input type="radio" checked={!scoped} onChange={() => setScoped(false)} /> App-wide</label>
      <label><input type="radio" checked={scoped} disabled={!projects.length} onChange={() => setScoped(true)} /> Selected projects</label>
    </div>
    {scoped && <Choices options={projects} selected={selected} disabled={busy} change={setSelected} />}
  </fieldset>;
}

const readValue = (item: Item, local: string, signal?: AbortSignal) =>
  call<{ value: string }>(`${PATH}/${item.id}/reveal`, {
    method: 'POST', body: JSON.stringify({ local, revision: item.revision }), signal,
  });

function SecretValue({ item, local, localName }: { item: Item; local: string; localName: string }) {
  const [value, setValue] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const granted = item.access.includes(local);

  async function reveal() {
    setBusy(true);
    setError('');
    try {
      const result = await readValue(item, local);
      setValue(result.value);
    } catch (error) {
      setError(messageFor(error));
    } finally {
      setBusy(false);
    }
  }

  const hidden = value === null;
  return <section className={`vault-fields vault-secret-value${granted && hidden ? ' vault-secret-masked' : ''}`} aria-busy={busy}>
    <h2>Secret value</h2>
    {granted && hidden && <div className="vault-secret-mask" role="img" aria-label="Secret value hidden">
      <span aria-hidden="true">••••••••••••</span>
    </div>}
    {!granted && <p>{localName} does not have access.</p>}
    {granted && <button className="secondary-button" type="button" disabled={busy} onClick={() => hidden ? void reveal() : setValue(null)}>
      {busy ? 'Revealing…' : hidden ? 'Reveal' : 'Hide'}
    </button>}
    {value !== null && granted && <VaultValueField aria-label="Secret value" readOnly language={valueLanguage(item.format)} value={normalized(value)} />}
    {error && <p role="alert" className="vault-error">{error}</p>}
  </section>;
}

export function VaultSettings() {
  const { value: resource, refresh, account, switching } = useVaultInventory();
  const inventory = resource.state === 'ready' ? resource.value : undefined;
  const key = JSON.stringify([account, inventory?.local, switching]);
  return <VaultPage key={key} resource={resource} refresh={refresh} />;
}

function VaultPage({ resource, refresh }: { resource: Sourced<Inventory>; refresh: () => Promise<void> }) {
  const side = useContext(WorkspaceSideContext);
  const inventory = resource.state === 'ready' ? resource.value : undefined;
  const projects = [...new Map(inventory?.projects?.map((project) => [project.id, project])).values()];
  const [page, setPage] = useState<'inventory' | 'add' | Item>('inventory');
  const [tab, setTab] = useState<Tab>('Value');
  const panel = useId();
  const [name, setName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [description, setDescription] = useState('');
  const [value, setValue] = useState('');
  const [selectedProjects, setSelectedProjects] = useState<string[]>([]);
  const [scoped, setScoped] = useState(false);
  const [access, setAccess] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState<Item | null>(null);
  const [agentAccess, setAgentAccess] = useState<VaultAgentAccess>('never');
  const [originalValue, setOriginalValue] = useState<string | null>(null);
  const [loadingValue, setLoadingValue] = useState(false);
  const loadValue = useRef<AbortController | null>(null);
  useEffect(() => () => loadValue.current?.abort(), []);

  const local = inventory?.local;
  const scopeName = (id: string | null) => id === null ? 'App-wide' : projects.find((project) => project.id === id)?.name ?? 'Unavailable project';
  const eligible = inventory?.computers ?? [];
  const selected = access.filter((id) => eligible.some((computer) => computer.id === id));
  const scope = scoped ? selectedProjects : [];
  const closeEditor = () => {
    loadValue.current?.abort();
    setLoadingValue(false);
    setOriginalValue(null);
    setEditing(false);
    setName('');
    setDisplayName('');
    setDescription('');
    setValue('');
  };
  const openEditor = async (item: Item, local: string) => {
    setName(item.name); setDisplayName(item.displayName ?? ''); setDescription(item.description ?? '');
    setValue(''); setOriginalValue(null); setError(''); setSaved(''); setEditing(true);
    if (!item.access.includes(local)) return;
    const controller = new AbortController();
    loadValue.current = controller;
    setLoadingValue(true);
    try {
      const { value } = await readValue(item, local, controller.signal);
      if (controller.signal.aborted) return;
      setOriginalValue(value);
      setValue(value);
    } catch (error) {
      if (!controller.signal.aborted) setError(messageFor(error));
    } finally {
      if (!controller.signal.aborted) setLoadingValue(false);
    }
  };
  const home = () => guardLeave(() => { setPage('inventory'); closeEditor(); setError(''); }, side);
  const resetPermissions = (item: Item) => {
    setAccess(item.access);
    setSelectedProjects(item.projects);
    setScoped(item.projects.length > 0);
    setAgentAccess(item.agentAccess);
  };
  const setSection = (next: Tab, item?: Item) => {
    setTab(next);
    if (local && item) {
      try { localStorage.setItem(tabKey(local, item.id), next); } catch { /* The tab can still change. */ }
    }
  };
  const showTab = (next: Tab, focus = false) => {
    if (busy) return;
    const show = () => {
      if (next !== tab) {
        if (typeof page === 'object') closeEditor();
        setSection(next, typeof page === 'object' ? page : undefined);
        setError('');
        setSaved('');
      }
      if (focus) requestAnimationFrame(() => document.getElementById(`${panel}-${next}`)?.focus());
    };
    if (page === 'add' || next === tab) show();
    else guardLeave(show, side);
  };
  const manage = (item: Item, initial?: Tab) => {
    let next: Tab = 'Value';
    try { if (local && localStorage.getItem(tabKey(local, item.id)) === 'Permissions') next = 'Permissions'; }
    catch { /* Show the default if local storage is unavailable. */ }
    if (initial) setSection(initial, item);
    else setTab(next);
    setPage(item);
    resetPermissions(item);
    setError('');
    setSaved('');
  };
  const mutate = async (work: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try { await work(); await refresh(); return true; } catch (error) { setError(messageFor(error)); return false; } finally { setBusy(false); }
  };
  const format = value.length <= 16_384 ? detect(value) : 'Text';
  const adding = page === 'add';
  const permissions = tab === 'Permissions' && typeof page === 'object';
  const valueChanged = value !== (originalValue ?? '');
  const changed = adding ? Boolean(name || displayName || description || value || scoped || agentAccess !== 'never') :
    permissions ? !sameSet(page.access, selected) || !sameSet(page.projects, scope) || agentAccess !== page.agentAccess :
    editing && typeof page === 'object' && (name.trim() !== page.name || valueChanged ||
      displayName.trim() !== (page.displayName ?? '') || description.trim() !== (page.description ?? ''));
  const problem = permissions ? scoped && !scope.length ? 'Choose at least one project.' : null :
    !name.trim() ? 'Enter a secret key.' : (adding || valueChanged) && !value ? 'Enter a secret value.'
    : value.length > 16_384 ? 'Use at most 16,384 characters.' : adding && scoped && !scope.length ? 'Choose at least one project.' : null;
  const saveSecret = () => mutate(async () => {
    const item = await call<Item>(PATH, { method: 'POST', body: JSON.stringify({ local, name, value, projects: scope, format, agentAccess,
      displayName: displayName.trim() || undefined, description: description.trim() || undefined }) });
    closeEditor();
    manage(item, 'Permissions');
    toasts.show('Secret saved.');
  });
  const saveEdit = () => typeof page === 'object' ? mutate(async () => {
    const item = await call<Item>(`${PATH}/${page.id}`, { method: 'PUT', body: JSON.stringify({
      local, revision: page.revision, edit: {
        ...(name.trim() !== page.name && { name }),
        ...(valueChanged && { replacement: { value, format } }),
        ...(displayName.trim() !== (page.displayName ?? '') && { displayName: displayName.trim() || null }),
        ...(description.trim() !== (page.description ?? '') && { description: description.trim() || null }),
      },
    }) });
    setPage(item);
    closeEditor();
    toasts.show('Secret saved.');
  }) : Promise.resolve(false);
  const savePermissions = () => typeof page === 'object' ? mutate(async () => {
    await call(`${PATH}/${page.id}`, { method: 'PUT', body: JSON.stringify({
      local, revision: page.revision, access: selected,
      ...(!sameSet(page.projects, scope) && { projects: scope }),
      ...(agentAccess !== page.agentAccess && { agentAccess }),
    }) });
    setPage({ ...page, access: selected, projects: scope, agentAccess, revision: page.revision + 1 });
    setAccess(selected);
    toasts.show('Permissions saved.');
  }) : Promise.resolve(false);
  const anchor = useDraft({ what: adding ? 'New Vault secret' : permissions ? 'Vault permissions' : 'Vault secret', changed, problem: changed ? problem : null,
    blocked: busy || loadingValue || !local, save: adding ? saveSecret : permissions ? savePermissions : saveEdit, discard: () => {
      if (adding) { closeEditor(); setScoped(false); setSelectedProjects([]); setAgentAccess('never'); }
      else if (permissions) { resetPermissions(page); setError(''); }
      else { closeEditor(); setError(''); }
    } });
  const groups = new Map<string | null, Item[]>();
  for (const item of inventory?.items ?? []) {
    for (const id of item.projects.length ? item.projects : [null]) {
      const group = groups.get(id);
      if (group) group.push(item);
      else groups.set(id, [item]);
    }
  }
  const sections = [...groups].sort(([a], [b]) => a === null ? -1 : b === null ? 1 : scopeName(a).localeCompare(scopeName(b)));
  const current = typeof page === 'object' ? inventory?.items.find(({ id }) => id === page.id) : undefined;
  const canReadCurrent = Boolean(local && current?.access.includes(local));
  useEffect(() => {
    if (!editing || canReadCurrent || (originalValue === null && !loadingValue)) return;
    loadValue.current?.abort();
    setLoadingValue(false);
    setOriginalValue(null);
    setValue('');
  }, [canReadCurrent, editing, loadingValue, originalValue]);
  const projectChoices = typeof page === 'object'
    ? [...projects, ...page.projects.filter((id) => !projects.some((project) => project.id === id)).map((id) => ({ id, name: scopeName(id) }))]
    : projects;
  const copySecret = async (item: Item, local: string) => {
    setError('');
    const clipboard = navigator.clipboard;
    if (!clipboard) { setError('The clipboard is unavailable in this window.'); return; }
    const text = readValue(item, local).then(({ value }) => value);
    try {
      if (typeof ClipboardItem !== 'undefined' && clipboard.write) {
        try {
          const data = text.then((value) => new Blob([value], { type: 'text/plain' }));
          void data.catch(() => undefined);
          await clipboard.write([new ClipboardItem({ 'text/plain': data })]);
        } catch {
          await clipboard.writeText(await text);
        }
      } else {
        await clipboard.writeText(await text);
      }
      setSaved('Value copied.');
    } catch (error) { setError(messageFor(error)); }
  };
  const deleteSecret = (item: Item) => mutate(async () => {
    await call(`${PATH}/${item.id}`, { method: 'DELETE', body: JSON.stringify({ local, revision: item.revision }) });
    setDeleting(null);
    closeEditor();
    setPage('inventory');
  });
  const tabs = <VaultTabs tab={tab} panel={panel} show={showTab} busy={busy} />;
  const panelProps = { role: 'tabpanel', id: panel, 'aria-labelledby': `${panel}-${tab}` };
  const fields = <SecretFields name={name} displayName={displayName} description={description} value={value} format={format}
    replacement={editing && originalValue === null && !loadingValue} busy={busy} loadingValue={loadingValue}
    setName={setName} setDisplayName={setDisplayName} setDescription={setDescription} setValue={setValue} />;
  const permissionFields = <>
    <AgentAccess value={agentAccess} change={(next) => { setAgentAccess(next); setSaved(''); }} disabled={busy} />
    <ProjectScope projects={projectChoices} scoped={scoped} selected={selectedProjects} busy={busy}
      setScoped={(next) => { setScoped(next); setSaved(''); }} setSelected={(ids) => { setSelectedProjects(ids); setSaved(''); }} />
    <fieldset className="vault-machines" disabled={busy}><legend>Machines</legend>
      {adding ? <small>Choose machine access after saving the secret.</small> : <>
        <div className="vault-bar"><small>Select machines that can receive this secret.</small><small>{selected.length} of {eligible.length} selected</small></div>
        <Choices options={eligible} selected={access} disabled={busy} change={(ids) => { setAccess(ids); setSaved(''); }} />
        <small>Machines receive changes when they connect. Removing access clears the synced copy.</small>
      </>}
    </fieldset>
  </>;

  return <div className="vault-settings">
    {error && <p role="alert" className="vault-error">{error}</p>}
    {resource.state === 'unavailable' && <p role="alert" className="vault-error">{resource.reason}</p>}
    {(!inventory?.local || page === 'inventory') ? <>
      <div className="vault-bar"><h1>Vault</h1><button className="primary-button" disabled={!inventory?.local} onClick={() => {
        closeEditor(); setSelectedProjects([]); setScoped(false); setAgentAccess('never'); setError(''); setPage('add'); setTab('Value');
      }}>Add secret</button></div>
      <p>Your account’s secrets and the machines with access to each one.</p>
      {inventory && !inventory.local && <p>Join your Kestrel account to use Vault.</p>}
      {inventory?.local && !sections.length && <p>No secrets yet.</p>}
      {sections.map(([project, items]) => <section key={project ?? ''}>
        <div className="vault-bar vault-section"><h2>{project === null ? <Globe /> : <FolderGit2 />}{scopeName(project)}</h2><small>{project === null ? 'All projects' : 'Project'}</small></div>
        <div className="vault-list">{items.map((item) => {
          const machines = eligible.filter((computer) => item.access.includes(computer.id));
          return <button className="vault-record" key={item.id} onClick={() => manage(item)}>
            <strong><LockKeyhole />{titleOf(item)}</strong>
            <small>{machines.map(({ name }) => name).join(', ') || 'No machine access'}</small>
            <ChevronRight />
          </button>;
        })}</div>
      </section>)}
    </> : page === 'add' ? <>
      <PageHeader title="Add secret" views={tabs} />
      <form {...panelProps} className="vault-fields" onSubmit={(event) => event.preventDefault()}>
        <span className="vault-draft-anchor" ref={anchor} aria-hidden />
        {tab === 'Value' ? fields : permissionFields}
        <div className="vault-actions"><button className="secondary-button" type="button" onClick={home} disabled={busy}>Cancel</button></div>
      </form>
    </> : <>
      <PageHeader title={titleOf(page)} views={tabs} actions={<>{tab === 'Value' && !editing && <button className="secondary-button" disabled={busy || !current || current.revision < page.revision} onClick={() => {
        if (!current || !local) return;
        resetPermissions(current);
        setPage(current);
        void openEditor(current, local);
      }}>Edit secret</button>}
        {current && local && <TwoLineMenu label="Secret actions" triggerClassName="secondary-button" triggerIcon={<Ellipsis aria-hidden />}
          disabled={busy} choices={[
            ...(canReadCurrent ? [{ key: 'copy', name: 'Copy value', icon: <Copy aria-hidden />, run: () => void copySecret(current, local) }] : []),
            { key: 'delete', name: 'Delete secret', icon: <Trash2 aria-hidden />, run: () => { setError(''); setDeleting(current); } },
          ]} />}
      </>} />
      <div {...panelProps}>
        {permissions ? <div className="vault-fields"><span className="vault-draft-anchor" ref={anchor} aria-hidden />{permissionFields}</div> :
          editing ? <form className="vault-fields" onSubmit={(event) => event.preventDefault()}>
            <span className="vault-draft-anchor" ref={anchor} aria-hidden />
            {fields}
            <div className="vault-actions"><button className="secondary-button" type="button" disabled={busy} onClick={() => guardLeave(() => {
              closeEditor(); setError('');
            }, side)}>Cancel edit</button></div>
          </form> : <>
            <div className="vault-details">
              <SettingRow label="Secret key"><code>{page.name}</code></SettingRow>
              <SettingRow label="Display name">{page.displayName ?? <small>Not set</small>}</SettingRow>
              <SettingRow label="Description">{page.description ? <span className="vault-description">{page.description}</span> : <small>Not set</small>}</SettingRow>
              <SettingRow label="Format">{page.format}</SettingRow>
            </div>
            {current && current.revision >= page.revision && <SecretValue key={JSON.stringify([current.id, current.revision, current.access.includes(inventory.local)])}
              item={current} local={inventory.local} localName={eligible.find(({ id }) => id === inventory.local)?.name ?? 'The computer running Kestrel'} />}
          </>}
      </div>
      <p aria-live="polite">{saved}</p>
    </>}
    {deleting && <DialogShell icon={<Trash2 aria-hidden />} eyebrow="Vault" title={`Delete ${titleOf(deleting)}?`} busy={busy} danger focusClose
      onClose={() => { setDeleting(null); setError(''); }} actions={
        <button className="pr-merge-confirm" type="button" disabled={busy} onClick={() => void deleteSecret(deleting)}>Delete secret</button>
      }>
      <p>This removes the secret from Vault. Synced copies are removed as machines connect. MCP bindings that use it may need another value.</p>
      {error && <p role="alert">{error}</p>}
    </DialogShell>}
  </div>;
}
