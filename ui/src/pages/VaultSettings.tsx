import { useContext, useEffect, useState } from 'react';
import { ChevronRight, FolderGit2, Globe, Laptop, LockKeyhole, Monitor, Server } from 'lucide-react';
import { JSON_SCHEMA, load } from 'js-yaml';
import { ready } from '@kestrel/server/sourced';
import { useResource } from '../data/resources.ts';
import { call, messageFor, useApp } from '../store.ts';
import { guardLeave, useDraft } from '../unsaved.ts';
import { WorkspaceSideContext } from '../workspaceSide.ts';
import '../styles/vault.css';

const PATH = '/api/connect/vault';
type Format = 'Text' | 'JSON' | 'YAML';
interface Item { id: string; name: string; project: string | null; format: Format; revision: number; access: string[] }
interface Computer { id: string; name: string; worker: boolean }
interface Inventory { local: string | null; storage: 'keystore' | 'file'; computers: Computer[]; items: Item[] }
const readInventory = (raw: unknown) => ready(raw as Inventory);

function detect(value: string): Format {
  try { JSON.parse(value); return 'JSON'; } catch {}
  try {
    const parsed = load(value, { schema: JSON_SCHEMA });
    if ((parsed !== null && typeof parsed === 'object') || /^\s*---(?:\s|$)/.test(value)) return 'YAML';
  } catch {}
  return 'Text';
}

const normalized = (value: string) => value.replace(/\r\n?/g, '\n');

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

export function VaultSettings() {
  const projects = useApp((state) => state.workspace?.projects) ?? [];
  const account = useApp((state) => state.connect?.accounts?.find((entry) => entry.active)?.id);
  const switching = useApp((state) => state.connect?.accountSwitching);
  const inventoryPath = switching ? null : account ? `${PATH}?account=${encodeURIComponent(account)}` : PATH;
  const revision = useApp((state) => state.connect?.vaultRevision ?? 0);
  const { value: resource, refresh } = useResource(inventoryPath, readInventory, String(revision), undefined, true);
  const side = useContext(WorkspaceSideContext);
  const inventory = resource.state === 'ready' ? resource.value : undefined;
  const [page, setPage] = useState<'inventory' | 'add' | Item>('inventory');
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [project, setProject] = useState('');
  const [scoped, setScoped] = useState(false);
  const [access, setAccess] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);


  const local = inventory?.local;
  useEffect(() => {
    if (resource.state !== 'ready' && !switching) return;
    setPage('inventory');
    setName('');
    setValue('');
    setAccess([]);
    setSaved(false);
  }, [account, local, switching]);

  const scopeName = (id: string | null) => id === null ? 'App-wide' : projects.find((project) => project.id === id)?.name ?? id;
  const label = (computer: Computer) => computer.id === inventory?.local ? 'This machine' : computer.name;
  const eligible = inventory?.computers ?? [];
  const selected = access.filter((id) => eligible.some((computer) => computer.id === id));
  const home = () => guardLeave(() => { setPage('inventory'); setValue(''); setError(''); }, side);
  const manage = (item: Item) => { setPage(item); setAccess(item.access); setError(''); setSaved(false); };
  const mutate = async (work: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try { await work(); await refresh(); return true; } catch (error) { setError(messageFor(error)); return false; } finally { setBusy(false); }
  };
  const format = value.length <= 16_384 ? detect(value) : 'Text';
  const changed = page === 'add' && Boolean(name || value || scoped);
  const problem = !name.trim() ? 'Enter a secret name.' : !value ? 'Enter a secret value.'
    : value.length > 16_384 ? 'Use at most 16,384 characters.' : scoped && !project ? 'Choose a project.' : null;
  const saveSecret = () => mutate(async () => {
    const item = await call<Item>(PATH, { method: 'POST', body: JSON.stringify({ local, name, value, project: scoped ? project : null, format }) });
    setValue('');
    manage(item);
  });
  const anchor = useDraft({ what: 'New Vault secret', changed, problem: changed ? problem : null, blocked: busy || !local, save: saveSecret,
    discard: () => { setName(''); setValue(''); setScoped(false); setProject(projects[0]?.id ?? ''); } });
  const sections = [...new Set(inventory?.items.map((item) => item.project))].sort((a, b) => a === null ? -1 : b === null ? 1 : scopeName(a).localeCompare(scopeName(b)));

  return <div className="vault-settings">
    <div className="vault-crumb">Settings <ChevronRight /> Workspace {page !== 'inventory' && <><ChevronRight /> <button onClick={home} disabled={busy}>Vault</button></>}</div>
    {error && <p role="alert" className="vault-error">{error}</p>}
    {resource.state === 'unavailable' && <p role="alert" className="vault-error">{resource.reason}</p>}
    {(!inventory?.local || page === 'inventory') ? <>
      <div className="vault-bar"><h1>Vault</h1><button className="primary-button" disabled={!inventory?.local} onClick={() => {
        setName(''); setProject(projects[0]?.id ?? ''); setScoped(false); setError(''); setPage('add');
      }}>Add secret</button></div>
      <p>Your account’s secrets and the machines with access to each one.</p>
      {inventory && !inventory.local && <p>Join your Kestrel account to use Vault.</p>}
      {inventory?.local && !sections.length && <p>No secrets yet.</p>}
      {sections.map((project) => <section key={project ?? ''}>
        <div className="vault-bar vault-section"><h2>{project === null ? <Globe /> : <FolderGit2 />}{scopeName(project)}</h2><small>{project === null ? 'All projects' : 'Project'}</small></div>
        <div className="vault-list">{inventory?.items.filter((item) => item.project === project).map((item) => {
          const machines = eligible.filter((computer) => item.access.includes(computer.id));
          return <button className="vault-record" key={item.id} onClick={() => manage(item)}>
            <strong><LockKeyhole />{item.name}</strong>
            <small>{machines.length > 3 ? `Shared with ${machines.length} machines` : machines.map(label).join(', ') || 'No machine access'}</small>
            <ChevronRight />
          </button>;
        })}</div>
      </section>)}
    </> : page === 'add' ? <>
      <h1>Add secret</h1>
      <p>Choose where this secret can be used. After saving, select the machines that can receive it.</p>
      <form className="vault-fields" onSubmit={(event) => event.preventDefault()}>
        <span ref={anchor} aria-hidden />
        <label>Name<input type="text" required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" placeholder="e.g. Deployment credentials" /></label>
        <label>Value<textarea rows={5} required spellCheck={false} autoComplete="off" autoCapitalize="off" value={normalized(value)} onChange={(event) => setValue(editedValue(value, event.target.value))} onPaste={(event) => {
          const text = event.clipboardData.getData('text/plain');
          if (!text) return;
          event.preventDefault();
          const field = event.currentTarget;
          const start = field.selectionStart;
          setValue(value.slice(0, rawOffset(value, start)) + text + value.slice(rawOffset(value, field.selectionEnd)));
          requestAnimationFrame(() => field.setSelectionRange(start + normalized(text).length, start + normalized(text).length));
        }} placeholder="Paste text, a private key, JSON, or YAML" />
        <span className="vault-bar"><small>Line breaks and indentation are preserved.</small><small aria-live="polite">{value.length > 16_384 ? 'Maximum 16,384 characters' : value.trim() && `Format · ${format}`}</small></span></label>
        <fieldset><legend>Scope</legend><div className="vault-choices">
          <label><input type="radio" checked={!scoped} onChange={() => setScoped(false)} /> App-wide</label>
          <label><input type="radio" checked={scoped} disabled={!projects.length} onChange={() => setScoped(true)} /> Project</label>
        </div></fieldset>
        {scoped && <label>Project<select value={project} onChange={(event) => setProject(event.target.value)}>{projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select></label>}
        <div className="vault-actions"><button className="secondary-button" type="button" onClick={home} disabled={busy}>Cancel</button></div>
      </form>
    </> : <>
      <h1>{page.name}</h1>
      <p className="vault-scope">{page.project === null ? <Globe /> : <FolderGit2 />}{scopeName(page.project)}{page.project !== null && ' project'} · {page.format}</p>
      <div className="vault-bar vault-section"><h2>Machine access</h2><small>{selected.length} of {eligible.length} selected</small></div>
      <p>Select the machines that can receive this secret and future changes.</p>
      <div className="vault-list">{eligible.map((computer) => <label className="vault-device" key={computer.id}>
        <input type="checkbox" disabled={busy} checked={access.includes(computer.id)} onChange={(event) => {
          setAccess(event.target.checked ? [...access, computer.id] : access.filter((id) => id !== computer.id));
          setSaved(false);
        }} />
        <span className="vault-unit">{computer.worker ? <Server /> : computer.id === inventory.local ? <Laptop /> : <Monitor />}</span>
        <span><strong>{label(computer)}</strong><small>{computer.id === inventory.local && computer.name}{computer.worker && (computer.id === inventory.local ? ' · Owner-only file storage' : 'Worker · Owner-only file storage')}{!computer.worker && computer.id === inventory.local && inventory.storage === 'file' && ' · Owner-only file storage'}</small></span>
      </label>)}</div>
      <p className="vault-help">Changes take effect when machines connect. Removing access clears the synced copy on that machine.</p>
      <div className="vault-actions"><button className="secondary-button" onClick={home} disabled={busy}>Cancel</button><button className="primary-button" disabled={busy || (page.access.length === selected.length && page.access.every((id) => selected.includes(id)))} onClick={() => {
        void mutate(async () => {
          await call(PATH + '/' + page.id, { method: 'PUT', body: JSON.stringify({ local, access: selected, revision: page.revision }) });
          setPage({ ...page, access: selected, revision: page.revision + 1 });
          setSaved(true);
        });
      }}>Save access</button></div>
      <p aria-live="polite">{saved && 'Machine access saved.'}</p>
    </>}
  </div>;
}
