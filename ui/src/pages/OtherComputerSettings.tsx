// Settings with another computer of the account picked (worker-nodes.md section 18; design/computer-settings): the
// sections that are that computer's own, read from its offers record through the store (`useComputerOffers`) and each
// change a request it carries out or refuses (`computer.settings.set`). An offline computer shows what it last
// published, read-only, with when that was. Every row of the closed list is changed from here; a secret is shown only
// as set, and a new value for it goes sealed to that computer alone.
import { useId, useState, type ReactNode } from 'react';
import { CloudOff } from 'lucide-react';
import { ENV_VALUE_MAX, SANDBOX_INHERIT_LABEL, type ComputerPublished, type ComputerSettingKey, type EnvRow, type SandboxAllowChange } from '@kestrel/agent-contract/shared/computer-settings';
import { ACCESS_WORDS, type FolderAccess } from '@kestrel/agent-contract/shared/sandbox-allow';
import { START_FROM, START_FROM_LABEL, type StartFrom } from '@kestrel/agent-contract/shared/sticky-controls';
import { SANDBOX_OFF_LABEL } from '@kestrel/server/sandbox-inherit';
import { connectActions, useConnect } from '../connectStore.ts';
import { useComputerOffers } from '../startComputers.ts';
import { act, useApp } from '../store.ts';
import { useDraft } from '../unsaved.ts';
import { SettingHeading } from '../components/SettingHelp.tsx';
import { SettingRow } from '../components/SettingRow.tsx';
import { ScopeHeading } from '../components/ScopeMark.tsx';
import { StorageView } from '../components/StoragePage.tsx';
import { SessionOrderSetting } from '../components/SessionOrderSetting.tsx';
import { WorkerNodeSettingsContainer } from './WorkerNodeSettings.tsx';
import { OtherMcpServers } from '../components/McpServers.tsx';
import type { SettingsComputer } from '../settingsComputer.ts';
import '../styles/computer-settings.css';

export interface OtherComputer {
  computer: SettingsComputer;
  /** What it last published; null when it publishes nothing (a Kestrel before section 18) or nothing is held yet. */
  published: ComputerPublished | null;
  /** When that was published. */
  made: number | null;
  /** Why nothing can be changed now, or null. */
  readOnly: string | null;
  change: (key: ComputerSettingKey, value: unknown) => Promise<boolean>;
}

const dateTime = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** The picked computer's record and how to change it. */
export function useOtherComputer(computer: SettingsComputer): OtherComputer {
  const view = useConnect();
  const status = useComputerOffers([computer.id])(computer.id);
  const made = useApp((s) => s.machineOffers[computer.id]?.made ?? null);
  const choices = status.state === 'ready' ? status.choices : null;
  const published = choices?.computer ?? null;
  const linked = view?.link.state === 'connected';
  const readOnly = !linked ? 'This computer is not connected to Kestrel Connect, so settings elsewhere are read only.'
    : !computer.connected ? `${computer.name} is offline.`
    : status.state === 'unreachable' ? status.reason
    : choices && !published ? `${computer.name} runs a Kestrel that does not publish these settings. Update it to change them from here.`
    : null;
  const change = async (key: ComputerSettingKey, value: unknown) => (await act(async () => {
    await connectActions.setNodeSetting(computer.id, key, value);
    return true;
  })) === true;
  return { computer, published, made, readOnly, change };
}

/** Above every page of an offline computer: read only, and since when. */
export function OfflineNotice({ other }: { other: OtherComputer }) {
  if (other.computer.connected) return null;
  return (
    <div className="computer-notice" role="status">
      <CloudOff aria-hidden />
      <div>
        <strong>{other.computer.name} is offline</strong>
        <p>Computer settings are read only.{other.made !== null ? ` Last seen ${dateTime(other.made)}.` : ' It has not been seen yet.'}</p>
      </div>
    </div>
  );
}

function Note({ other }: { other: OtherComputer }) {
  if (!other.readOnly || !other.computer.connected) return null;
  return <p className="settings-help">{other.readOnly}</p>;
}

function Switch({ label, help, checked, disabled, onChange }: { label: string; help?: string; checked: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  const helpId = useId();
  return (
    <div>
      <label className="tag-rule-switch">
        <input type="checkbox" role="switch" checked={checked} disabled={disabled} aria-describedby={help ? helpId : undefined} onChange={(event) => onChange(event.target.checked)} />
        {label}
      </label>
      {help && <p className="settings-help" id={helpId}>{help}</p>}
    </div>
  );
}

/** A row that cannot be changed from another computer: what it is, and where it is changed. */
function FixedRow({ title, value, why }: { title: string; value: ReactNode; why: string }) {
  return (
    <div className="fixed-row">
      <div>
        <strong>{title}</strong>
        <p className="settings-help">{why}</p>
      </div>
      <span className="fixed-value">{value}</span>
    </div>
  );
}

function Unpublished({ other }: { other: OtherComputer }) {
  return <p className="settings-help">{other.readOnly ?? `${other.computer.name} has not published its settings yet.`}</p>;
}

/** General: a worker node's own page (its actions, status, settings and sessions), or a desktop's rows; then the account's. */
export function OtherGeneral({ other }: { other: OtherComputer }) {
  const { computer, published, readOnly } = other;
  const s = published?.settings;
  const off = readOnly !== null;
  return (
    <>
      <h1>General</h1>
      <OfflineNotice other={other} />
      {computer.kind === 'node' ? (
        <WorkerNodeSettingsContainer nodeId={computer.id} embedded />
      ) : (
        <section className="settings-section">
          <ScopeHeading title="This computer" computer={computer} />
          <Note other={other} />
          {!s ? <Unpublished other={other} /> : (
            <>
              {s.startFrom && (
                <SettingRow label="New sessions start with" htmlFor="other-start-from">
                  <select id="other-start-from" className="form-control" value={s.startFrom} disabled={off} onChange={(event) => void other.change('startFrom', event.target.value as StartFrom)}>
                    {START_FROM.map((choice) => <option key={choice} value={choice}>{START_FROM_LABEL[choice]}</option>)}
                  </select>
                </SettingRow>
              )}
              {s.remoteStarts !== undefined && <Switch label="Other devices may start sessions on this computer" checked={s.remoteStarts} disabled={off} onChange={(on) => void other.change('remoteStarts', on)} />}
              {s.keepAwake !== undefined && <Switch label="Keep this computer awake during a session" checked={s.keepAwake} disabled={off} onChange={(on) => void other.change('keepAwake', on)} />}
              {s.followDesktopVersion !== undefined && <Switch label="Install updates when its sessions are quiet" checked={s.followDesktopVersion} disabled={off} onChange={(on) => void other.change('followDesktopVersion', on)} />}
            </>
          )}
        </section>
      )}
      {s?.crashReports !== undefined && (
        <section className="settings-section">
          <ScopeHeading title="Crash reports" computer={computer} />
          <Switch label="Send crash reports" help="Kestrel's own failures only, never anything from a conversation, a project or a file." checked={s.crashReports} disabled={off} onChange={(on) => void other.change('crashReports', on)} />
        </section>
      )}
      <SessionOrderSetting />
    </>
  );
}

/** Agent setup: which of the MCP servers every project's sessions may use are switched on there. Never a value. */
export function OtherAgentSetup({ other }: { other: OtherComputer }) {
  const mcp = other.published?.settings.mcp;
  return (
    <>
      <SettingHeading level={1} title="Agent setup" help={<p className="settings-help">What every session on {other.computer.name} gets from its agent setup. Add, change, test and remove its servers here; their secret values are kept on {other.computer.name} and never shown.</p>} />
      <OfflineNotice other={other} />
      <section className="settings-section">
        <ScopeHeading title="MCP servers" computer={other.computer} />
        <Note other={other} />
        {other.computer.connected && <OtherMcpServers computer={other.computer} readOnly={other.readOnly} />}
        <SettingHeading title="On by default" help={<p className="settings-help">Which servers every session on {other.computer.name} gets unless its project switches one off.</p>} />
        {!mcp ? <Unpublished other={other} /> : mcp.length === 0 ? <p className="settings-help">No MCP server is set up on {other.computer.name}.</p> : mcp.map((server) => (
          <Switch key={server.name} label={server.name} checked={server.on} disabled={other.readOnly !== null} onChange={(on) => void other.change('mcp', { name: server.name, on })} />
        ))}
      </section>
    </>
  );
}

/** One variable. A secret (`value` null) shows as set and takes a new value, which only that computer ever holds. */
function EnvValue({ row, disabled, onSave }: { row: EnvRow; disabled: boolean; onSave: (value: string | null) => Promise<boolean> }) {
  const id = useId();
  const secret = row.value === null;
  const [draft, setDraft] = useState<string | null>(null);
  const anchor = useDraft({
    what: row.name,
    changed: draft !== null && draft !== row.value && !(secret && draft === ''),
    problem: draft !== null && draft.length > ENV_VALUE_MAX ? `${row.name} is too long to set from here.` : null,
    blocked: disabled,
    save: async () => {
      if (!(await onSave(draft))) return false;
      setDraft(null);
      return true;
    },
    discard: () => setDraft(null),
  });
  return (
    <SettingRow label={row.name} htmlFor={id}>
      <input id={id} className="form-control" type={secret ? 'password' : 'text'} autoComplete="off" placeholder={secret ? 'Set. Type a new value to replace it.' : undefined} value={draft ?? row.value ?? ''} disabled={disabled} onChange={(event) => setDraft(event.target.value)} />
      <button type="button" className="secondary-button small" disabled={disabled} onClick={() => void onSave(null)}>Remove</button>
      <span ref={anchor} className="draft-anchor" />
    </SettingRow>
  );
}

function NewEnvVar({ disabled, onSave }: { disabled: boolean; onSave: (name: string, value: string) => Promise<boolean> }) {
  const id = useId();
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const changed = name !== '' || value !== '';
  const anchor = useDraft({
    what: 'a new variable',
    changed,
    problem: changed && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? 'A variable name is letters, digits and _, not starting with a digit.' : null,
    blocked: disabled,
    save: async () => {
      if (!(await onSave(name, value))) return false;
      setName('');
      setValue('');
      return true;
    },
    discard: () => {
      setName('');
      setValue('');
    },
  });
  return (
    <SettingRow label="Add a variable" htmlFor={id}>
      <input id={id} className="form-control" placeholder="NAME" value={name} disabled={disabled} onChange={(event) => setName(event.target.value)} />
      <input className="form-control" aria-label="Value" placeholder="value" value={value} disabled={disabled} onChange={(event) => setValue(event.target.value)} />
      <span ref={anchor} className="draft-anchor" />
    </SettingRow>
  );
}

/** Environment: the variables every session there gets. A secret shows only as set; a new value goes to that computer alone. */
export function OtherEnvironment({ other }: { other: OtherComputer }) {
  const env = other.published?.settings.env;
  const off = other.readOnly !== null;
  const set = (name: string, value: string | null) => other.change('env', { name, value });
  return (
    <>
      <SettingHeading level={1} title="Environment" help={<p className="settings-help">The variables every session on {other.computer.name} gets. A value that looks like a secret shows only as set: a new one goes sealed to {other.computer.name} alone and is never shown again. A project's own variables are on its Settings tab.</p>} />
      <OfflineNotice other={other} />
      <section className="settings-section">
        <ScopeHeading title="Variables" computer={other.computer} />
        <Note other={other} />
        {!env ? <Unpublished other={other} /> : (
          <>
            {env.length === 0 && <p className="settings-help">No variables are set on {other.computer.name}.</p>}
            {env.map((row) => <EnvValue key={row.name} row={row} disabled={off} onSave={(value) => set(row.name, value)} />)}
            <NewEnvVar disabled={off} onSave={(name, value) => set(name, value)} />
          </>
        )}
      </section>
    </>
  );
}

/** One entry of the always-allowed list to add: a command as typed, or a folder there with its access. */
function NewSandboxEntry({ disabled, onAdd }: { disabled: boolean; onAdd: (change: SandboxAllowChange) => Promise<boolean> }) {
  const commandId = useId();
  const folderId = useId();
  const [command, setCommand] = useState('');
  const [folder, setFolder] = useState('');
  const [access, setAccess] = useState<FolderAccess>('read');
  return (
    <>
      <SettingRow label="Add a command" htmlFor={commandId}>
        <input id={commandId} className="form-control" placeholder="git commit" value={command} disabled={disabled} onChange={(event) => setCommand(event.target.value)} />
        <button type="button" className="secondary-button small" disabled={disabled || !command.trim()} onClick={() => void onAdd({ command }).then((ok) => ok && setCommand(''))}>Add</button>
      </SettingRow>
      <SettingRow label="Add a folder" htmlFor={folderId}>
        <input id={folderId} className="form-control" placeholder="/path/on/that/computer" value={folder} disabled={disabled} onChange={(event) => setFolder(event.target.value)} />
        <select className="form-control" aria-label="Access" value={access} disabled={disabled} onChange={(event) => setAccess(event.target.value as FolderAccess)}>
          {(Object.keys(ACCESS_WORDS) as FolderAccess[]).map((a) => <option key={a} value={a}>{ACCESS_WORDS[a]}</option>)}
        </select>
        <button type="button" className="secondary-button small" disabled={disabled || !folder.trim()} onClick={() => void onAdd({ folder, access }).then((ok) => ok && setFolder(''))}>Add</button>
      </SettingRow>
    </>
  );
}

/** Permissions: the sandbox's always-allowed list and switches and commit signing, changed here like this computer's own. */
export function OtherPermissions({ other }: { other: OtherComputer }) {
  const { computer } = other;
  const s = other.published?.settings;
  const fixed = other.published?.fixed;
  const off = other.readOnly !== null;
  const older = `${computer.name} runs a Kestrel from before this could be changed from another computer. Update it to change it from here.`;
  return (
    <>
      <h1>Permissions</h1>
      <OfflineNotice other={other} />
      <section className="settings-section">
        <ScopeHeading title="Sandbox and signing" computer={computer} />
        <Note other={other} />
        <FixedRow title="Bypass" value="Never from another computer" why={`A security rule: Bypass is chosen only on ${computer.name} itself, never from another device.`} />
        {!s ? <Unpublished other={other} /> : s.sandboxAllow === undefined ? (
          <>
            <FixedRow title="Always allowed outside the sandbox" value={fixed?.sandboxAllowed === 1 ? '1 entry' : `${fixed?.sandboxAllowed ?? 0} entries`} why={older} />
            <FixedRow title={SANDBOX_INHERIT_LABEL} value={fixed?.sandboxInherit ? 'On' : 'Off'} why={older} />
            <FixedRow title={SANDBOX_OFF_LABEL} value={fixed?.sandboxOff ? 'On' : 'Off'} why={older} />
            <FixedRow title="Commit signing" value={fixed?.commitSigning ? 'On' : 'Off'} why={older} />
          </>
        ) : (
          <>
            <SettingHeading title="Always allowed outside the sandbox" help={<p className="settings-help">Commands and folders sessions on {computer.name} may use outside the sandbox without asking.</p>} />
            {s.sandboxAllow.length === 0 && <p className="settings-help">Nothing is always allowed on {computer.name}.</p>}
            {s.sandboxAllow.map((entry) => (
              <SettingRow key={entry.id} label={entry.label}>
                <button type="button" className="secondary-button small" disabled={off} onClick={() => void other.change('sandboxAllow', { remove: entry.id })}>Remove</button>
              </SettingRow>
            ))}
            <NewSandboxEntry disabled={off} onAdd={(change) => other.change('sandboxAllow', change)} />
            {s.sandboxInherit !== undefined && <Switch label={SANDBOX_INHERIT_LABEL} checked={s.sandboxInherit} disabled={off} onChange={(on) => void other.change('sandboxInherit', on)} />}
            {s.sandboxOff !== undefined && <Switch label={SANDBOX_OFF_LABEL} checked={s.sandboxOff} disabled={off} onChange={(on) => void other.change('sandboxOff', on)} />}
            {s.commitSigning !== undefined && <Switch label="Commit signing" help="A confined session may reach the signing agent to sign its commits." checked={s.commitSigning} disabled={off} onChange={(on) => void other.change('commitSigning', on)} />}
          </>
        )}
      </section>
    </>
  );
}

/** Storage of another computer: what it published, Remove asked of it. */
export function OtherStorage({ other }: { other: OtherComputer }) {
  const p = other.published;
  return (
    <>
      <OfflineNotice other={other} />
      <StorageView
        computer={other.computer}
        rows={p ? p.worktrees : null}
        total={p?.worktreesTotal ?? 0}
        disk={p?.disk ?? null}
        readOnly={other.readOnly}
        loading={other.readOnly ?? `${other.computer.name} has not published its worktrees yet.`}
        onRemove={(ids) => connectActions.removeComputerWorktrees(other.computer.id, ids)}
        there={{ artifacts: p?.artifacts, reminder: p?.settings.storageReminder ?? null, setReminder: (next) => other.change('storageReminder', next) }}
      />
    </>
  );
}

/** A section that belongs to each device's window or its sign-ins (Appearance, Shortcuts, Usage). */
export function AtThatComputer({ title, other }: { title: string; other: OtherComputer }) {
  return (
    <>
      <h1>{title}</h1>
      <p className="settings-help">{title} belongs to each device, not to a computer of the account. Pick this computer in the list above to see this device’s.</p>
    </>
  );
}
