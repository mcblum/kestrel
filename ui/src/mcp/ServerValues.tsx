// A server's environment variables or headers (drawn in design/account-mcp/variables.*): one line each, saying what kind
// of value it is and which computers have it, and opening to change it. What is typed is part of the page's draft
// (draft.ts); nothing is replaced, made in Vault or sent to another computer before Save.
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, LockKeyhole, Plus, TriangleAlert, Type } from 'lucide-react';
import type { McpComputer, McpScheme, VaultItem } from '@kestrel/agent-contract/connect';
import type { Sourced } from '@kestrel/agent-contract/core';
import { SettingRow } from '../components/SettingRow.tsx';
import { mcpVaultChoices, type VaultInventory } from '../data/vault-choices.ts';
import { makesSecret, newRow, rowChanged, switched, vaultNameOf, type ValueRow } from './draft.ts';
import { joined } from './rules.ts';
import { hasOwn, mayUse, ownText, replacesText, secretNamed, secretOf, valueKind, valueWords, type ValuesByComputer, type ValueWords } from './values.ts';

/** Where an open row was asked for: the variable by name, and the computer whose value is missing. */
export interface ValueFocus { key: string; computer: string }

export interface ValuesProps {
  rows: readonly ValueRow[];
  onChange: (rows: ValueRow[]) => void;
  header: boolean;
  /** The computers that run the server, and what each has of its own values. */
  hosts: readonly McpComputer[];
  there: ValuesByComputer;
  inventory: Sourced<VaultInventory>;
  projects: 'all' | readonly string[];
  /** No account: a value is this computer's, and there is no Vault. */
  solo: boolean;
  /** Several computers in the account: a new secret starts as one for all of them. */
  several: boolean;
  /** Whether something new may go to Vault for this server: not for a project off Kestrel Connect. */
  canCreate: boolean;
  open: string | null;
  onOpen: (id: string | null) => void;
  focus: ValueFocus | null;
  onFocused: () => void;
}

export function ServerValues(props: ValuesProps) {
  const { rows, onChange, header, hosts, there, inventory, solo, several, canCreate, open, onOpen, focus, onFocused } = props;
  const add = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const noun = header ? 'header' : 'variable';
  const items = inventory.state === 'ready' ? inventory.value.items : null;

  // A computer that says a value is missing leads here: the row is open by now, and its field, or else its line, is reached.
  useEffect(() => {
    if (!focus) return;
    const row = rows.find((r) => r.key.trim() === focus.key);
    const at = row && (list.current?.querySelector<HTMLElement>(`#${CSS.escape(ownFieldId(row.id, focus.computer))}`) ?? list.current?.querySelector<HTMLElement>(`[data-value="${CSS.escape(row.id)}"] > button`));
    at?.focus();
    at?.scrollIntoView({ block: 'nearest' });
    onFocused();
  }, [focus, rows, onFocused]);

  const change = (row: ValueRow) => onChange(rows.map((r) => (r.id === row.id ? row : r)));
  const remove = (row: ValueRow) => {
    onChange(rows.filter((r) => r.id !== row.id));
    onOpen(null);
    add.current?.focus();
  };
  const addRow = () => {
    const row = newRow(!solo && several && canCreate);
    onChange([...rows, row]);
    onOpen(row.id);
  };
  return (
    <SettingRow label={header ? 'Headers' : 'Environment variables'} stacked={rows.length > 0}>
      {rows.length > 0 && <div className="mcp-values" ref={list}>
        {rows.map((row) => {
          const shown = open === row.id;
          const Kind = row.secret ? LockKeyhole : Type;
          return (
            <div className="mcp-value" key={row.id} data-value={row.id}>
              <button type="button" className="mcp-value-line" aria-expanded={shown} onClick={() => onOpen(shown ? null : row.id)}>
                <ChevronRight className="mcp-value-caret" aria-hidden />
                <span className="mcp-value-name">
                  <strong>{row.key.trim() || `New ${noun}`}</strong>
                  <small className="mcp-note"><Kind aria-hidden /><span>{valueKind(row, solo, items)}</span></small>
                </span>
                <Said words={valueWords(row, hosts, there, items)} />
              </button>
              {shown && <ValueEditor {...props} row={row} change={change} remove={() => remove(row)} noun={noun} items={items} />}
            </div>
          );
        })}
      </div>}
      <button type="button" ref={add} className="secondary-button small mcp-value-add" onClick={addRow}><Plus aria-hidden /> Add {noun}</button>
    </SettingRow>
  );
}

const ownFieldId = (row: string, computer: string) => `mcp-own-${row}-${computer}`;

function Said({ words }: { words: ValueWords }) {
  return (
    <span className={`mcp-machine-status ${words.tone}`}>
      {words.tone === 'ready' && <Check aria-hidden />}
      {words.tone === 'warn' && <TriangleAlert aria-hidden />}
      <span>{words.text}</span>
    </span>
  );
}

function Choice({ label, name, items, value, onPick }: { label: string; name: string; items: readonly [string, string]; value: 0 | 1; onPick: (value: 0 | 1) => void }) {
  return (
    <div className="mcp-value-field">
      <span aria-hidden>{label}</span>
      <div className="settings-choices inline" role="radiogroup" aria-label={label}>
        {items.map((text, i) => <label key={text} className="settings-choice"><input type="radio" name={name} checked={value === i} onChange={() => onPick(i as 0 | 1)} />{text}</label>)}
      </div>
    </div>
  );
}

const Warning = ({ children }: { children: React.ReactNode }) => <small className="mcp-warning"><TriangleAlert aria-hidden /><span>{children}</span></small>;

type EditorProps = ValuesProps & { row: ValueRow; change: (row: ValueRow) => void; remove: () => void; noun: string; items: readonly VaultItem[] | null };

function ValueEditor(props: EditorProps) {
  const { row, change, remove, noun, header, hosts, there, solo } = props;
  const pick = (shared: boolean, secret: boolean) => change(switched(row, shared, secret));
  const replaces = replacesText(row, hosts, there, solo);
  const id = `mcp-value-${row.id}`;
  return (
    <div className="mcp-value-editor">
      <label className="mcp-value-field">Name
        <input className="form-control" autoFocus={!row.saved && !row.key} spellCheck={false} placeholder={header ? 'Authorization' : 'API_TOKEN'} value={row.key} onChange={(e) => change({ ...row, key: e.target.value })} />
      </label>
      {(!solo || (row.shared && row.secret)) && <Choice label="Value" name={`${id}-where`} items={['Same on all computers', 'Per computer']} value={row.shared ? 0 : 1} onPick={(i) => pick(i === 0, row.secret)} />}
      {/* Without an account text is simply the server's own; a secret is always this computer's. */}
      <Choice label="Type" name={`${id}-type`} items={['Secret', 'Plain text']} value={row.secret ? 0 : 1} onPick={(i) => pick(solo ? i === 1 : row.shared, i === 0)} />
      {replaces && <Warning>{replaces}</Warning>}
      {row.shared && row.secret && <SharedSecret {...props} />}
      {row.shared && !row.secret && <label className="mcp-value-field">Text value
        <input className="form-control" spellCheck={false} autoComplete="off" placeholder="Enter text" value={row.text} onChange={(e) => change({ ...row, text: e.target.value })} />
      </label>}
      {!row.shared && hosts.map((host) => <OwnValue key={`${host.id}-${row.secret}`} {...props} host={host} />)}
      {!hosts.length && <small className="mcp-note">Choose a computer to run this server{row.shared ? '' : ' to enter its value'}.</small>}
      {!row.shared && row.secret && <small className="mcp-note">{solo ? 'Stored only on this computer.' : 'Each secret stays on its computer.'} You can replace or clear it after saving.</small>}
      {!row.secret && <small className="mcp-note">Anyone who can view these settings can read this value.</small>}
      <div><button type="button" className="link-button" onClick={remove}>{row.saved ? `Remove ${noun}` : 'Cancel'}</button></div>
    </div>
  );
}

/** A secret that is the same everywhere: one of Vault's, or a new one made there on Save. */
function SharedSecret({ row, change, header, hosts, inventory: read, projects, canCreate, items }: EditorProps) {
  const inventory = read.state === 'ready' ? read.value : null;
  const item = items ? secretOf(row, items) : undefined;
  const fresh = makesSecret(row);
  const name = vaultNameOf(row);
  const taken = fresh ? secretNamed(inventory, name, projects) : undefined;
  const choices = mcpVaultChoices(inventory, projects, []).filter((choice) => !row.ref || choice.item.id !== item?.id);
  const listed = row.ref !== null || choices.some((choice) => choice.item.id === row.vaultId);
  const use = (vaultId: string) => change({ ...row, vaultId, ref: null, fresh: '', freshName: '' });
  const label = (i: VaultItem) => (i.displayName && i.displayName !== i.name ? `${i.displayName} (${i.name})` : i.name);
  return <>
    <label className="mcp-value-field">Vault secret
      <select className="form-control" value={row.ref ? 'ref' : row.vaultId} onChange={(e) => { if (e.target.value !== 'ref') use(e.target.value); }}>
        <option value="" disabled={!canCreate}>{canCreate ? 'Create a new secret' : 'Choose a Vault secret'}</option>
        {row.ref && <option value="ref">{item ? label(item) : `${row.ref.name} (unavailable)`}</option>}
        {!listed && row.vaultId && <option value={row.vaultId}>{item ? `${label(item)} (not for these projects)` : read.state === 'loading' ? 'Vault secret' : 'Vault secret (unavailable)'}</option>}
        {choices.map((choice) => <option key={choice.item.id} value={choice.item.id}>{label(choice.item)}</option>)}
      </select>
    </label>
    {fresh && canCreate && <>
      {taken && <Warning>
        Vault already has a secret named {name}, and it is never replaced from here. {inventory && mayUse(inventory, taken, projects) ? 'Use that one, or name the new one something else.' : 'Name the new one something else.'}
      </Warning>}
      {taken && mayUse(inventory, taken, projects) && <div><button type="button" className="secondary-button small" onClick={() => use(taken.id)}>Use {name} from Vault</button></div>}
      {(taken || row.freshName !== '') && <label className="mcp-value-field">Name in Vault
        <input className="form-control" spellCheck={false} placeholder={row.key.trim()} value={row.freshName} onChange={(e) => change({ ...row, freshName: e.target.value })} />
      </label>}
      <label className="mcp-value-field">Secret value
        <input className="form-control" type="password" autoComplete="off" spellCheck={false} placeholder="Enter secret" value={row.fresh} onChange={(e) => change({ ...row, fresh: e.target.value })} />
      </label>
    </>}
    {hosts.length > 0 && (!fresh || (canCreate && !taken)) && <small className="mcp-note">{sharedNote(row, item, name, hosts, fresh)}</small>}
    {header && <label className="mcp-value-field">Header format
      <select className="form-control" value={row.scheme ?? ''} disabled={row.ref !== null && !item} onChange={(e) => change({ ...row, scheme: (e.target.value || null) as McpScheme | null, ...(row.ref && item ? { ref: null, vaultId: item.id } : {}) })}>
        <option value="">Secret only</option>
        {[...new Set<McpScheme>(['Bearer', ...(row.scheme ? [row.scheme] : [])])].map((scheme) => <option key={scheme} value={scheme}>{scheme} ••••••••</option>)}
      </select>
    </label>}
  </>;
}

/** Who has the secret, or will once it is saved. */
function sharedNote(row: ValueRow, item: VaultItem | undefined, name: string, hosts: readonly McpComputer[], fresh: boolean): string {
  const all = joined(hosts.map((h) => h.name));
  if (fresh) return `Will be saved in Vault${name ? ` as ${name}` : ''} and shared with ${all}.`;
  if (!item) return 'This secret is not in Vault for you now. Choose another, or create a new one.';
  if (rowChanged(row)) return `Will be shared with ${all}.`;
  const having = hosts.filter((h) => item.access.includes(h.id)), lacking = hosts.filter((h) => !item.access.includes(h.id));
  return [having.length ? `Shared with ${joined(having.map((h) => h.name))}.` : '', lacking.length ? `Not shared with ${joined(lacking.map((h) => h.name))}. Share it under Session access.` : ''].filter(Boolean).join(' ');
}

const NOT_ASKED: Partial<Record<string, string>> = { offline: 'Offline. Set it when it connects.', older: 'Runs an older Kestrel.', syncing: 'Waiting for it to read the last change.' };

/** One computer's own value: whether it is set, or the field to enter it. */
function OwnValue({ row, change, host, solo, several, there }: EditorProps & { host: McpComputer }) {
  /** Opened to be replaced, or cleared: what an empty field then means. */
  const [doing, setDoing] = useState<'replace' | 'clear' | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const id = ownFieldId(row.id, host.id);
  const typed = row.own[host.id];
  const text = ownText(row, host.id, there);
  const has = hasOwn({ ...row, own: {} }, host, there);
  const state = there.get(host.id)?.state;
  const set = (value: string | null | undefined) => {
    const { [host.id]: _was, ...rest } = row.own;
    change({ ...row, own: value === undefined ? rest : { ...rest, [host.id]: value } });
  };
  const type = (value: string) => {
    if (row.secret) return set(value || (doing === 'clear' ? null : undefined));
    // Text as it is there is no change; an empty field takes away what is there.
    set(value === (text ?? '') ? undefined : value || (has ? null : undefined));
  };
  const start = (what: 'replace' | 'clear') => {
    setDoing(what);
    if (what === 'clear') set(null);
    requestAnimationFrame(() => field.current?.focus());
  };
  const label = solo || !several ? (row.secret ? 'Secret value' : 'Text value') : `${host.name}${host.here ? ' (here)' : ''}`;
  const stored = has === true && typed === undefined && doing !== 'replace' && (row.secret || text === undefined);
  const unasked = has === null && typed === undefined;
  return (
    <div className={`mcp-value-own${solo || !several ? ' alone' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {stored ? <span className="mcp-value-stored">
        <Said words={{ tone: 'ready', text: 'Set' }} />
        <button type="button" className="link-button" aria-label={`Replace the value on ${host.name}`} onClick={() => start('replace')}>Replace</button>
        <button type="button" className="link-button" aria-label={`Clear the value on ${host.name}`} onClick={() => start('clear')}>Clear</button>
      </span> : unasked ? <span className="mcp-machine-status quiet">{NOT_ASKED[state ?? ''] ?? 'Checking…'}</span> : (
        <input id={id} ref={field} className="form-control" type={row.secret ? 'password' : 'text'} autoComplete="off" spellCheck={false}
          placeholder={row.secret ? (has && doing === 'replace' ? 'Leave blank to keep the secret' : 'Enter secret') : 'Enter text'}
          value={typed === undefined ? text ?? '' : typed ?? ''} onChange={(e) => type(e.target.value)} />
      )}
    </div>
  );
}
