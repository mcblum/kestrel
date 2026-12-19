// Settings with another computer of the account picked (worker-nodes.md section 18; design/computer-settings): the
// sections that are that computer's own, read from its offers record through the store (`useComputerOffers`) and each
// change a request it carries out or refuses (`computer.settings.set`). An offline computer shows what it last
// published, read-only, with when that was. Rows that are changed only at the computer itself stay and say so; a secret
// is shown only as set.
import { useId, useState, type ReactNode } from 'react';
import { CloudOff } from 'lucide-react';
import { changedOnlyAt, ENV_VALUE_MAX, type ComputerPublished, type ComputerSettingKey, type EnvRow } from '@kestrel/agent-contract/shared/computer-settings';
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
      <SettingHeading level={1} title="Agent setup" help={<p className="settings-help">What every session on {other.computer.name} gets from its agent setup. A server's command, address and secret values are set at {other.computer.name} itself.</p>} />
      <OfflineNotice other={other} />
      <section className="settings-section">
        <ScopeHeading title="MCP servers" computer={other.computer} />
        <Note other={other} />
        {!mcp ? <Unpublished other={other} /> : mcp.length === 0 ? <p className="settings-help">No MCP server is set up on {other.computer.name}.</p> : mcp.map((server) => (
          <Switch key={server.name} label={server.name} checked={server.on} disabled={other.readOnly !== null} onChange={(on) => void other.change('mcp', { name: server.name, on })} />
        ))}
      </section>
    </>
  );
}

function EnvValue({ row, disabled, onSave }: { row: EnvRow; disabled: boolean; onSave: (value: string | null) => Promise<boolean> }) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const anchor = useDraft({
    what: row.name,
    changed: draft !== null && draft !== row.value,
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
      <input id={id} className="form-control" value={draft ?? row.value ?? ''} disabled={disabled} onChange={(event) => setDraft(event.target.value)} />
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

/** Environment: the variables every session there gets. A secret shows only as set, and is set only at the computer. */
export function OtherEnvironment({ other }: { other: OtherComputer }) {
  const env = other.published?.settings.env;
  const off = other.readOnly !== null;
  const set = (name: string, value: string | null) => other.change('env', { name, value });
  return (
    <>
      <SettingHeading level={1} title="Environment" help={<p className="settings-help">The variables every session on {other.computer.name} gets. A value that looks like a secret never leaves {other.computer.name}: it shows as set here and is changed only there. A project's own variables are on its Settings tab.</p>} />
      <OfflineNotice other={other} />
      <section className="settings-section">
        <ScopeHeading title="Variables" computer={other.computer} />
        <Note other={other} />
        {!env ? <Unpublished other={other} /> : (
          <>
            {env.length === 0 && <p className="settings-help">No variables are set on {other.computer.name}.</p>}
            {env.map((row) => row.value === null
              ? <FixedRow key={row.name} title={row.name} value="Set" why={changedOnlyAt(other.computer.name, other.computer.kind)} />
              : <EnvValue key={row.name} row={row} disabled={off} onSave={(value) => set(row.name, value)} />)}
            <NewEnvVar disabled={off} onSave={(name, value) => set(name, value)} />
          </>
        )}
      </section>
    </>
  );
}

/** Permissions: what only the computer itself changes, each row saying so. */
export function OtherPermissions({ other }: { other: OtherComputer }) {
  const { computer } = other;
  const fixed = other.published?.fixed;
  const why = changedOnlyAt(computer.name, computer.kind);
  return (
    <>
      <h1>Permissions</h1>
      <OfflineNotice other={other} />
      <section className="settings-section">
        <ScopeHeading title="Sandbox and signing" computer={computer} />
        <FixedRow title="Bypass" value="Never from here" why={`Bypass is chosen only at ${computer.name}, never from another computer.`} />
        {!fixed ? <Unpublished other={other} /> : (
          <>
            <FixedRow title="Always allowed outside the sandbox" value={fixed.sandboxAllowed === 1 ? '1 entry' : `${fixed.sandboxAllowed} entries`} why={why} />
            <FixedRow title="Sessions started by another session may leave the sandbox as their starter could" value={fixed.sandboxInherit ? 'On' : 'Off'} why={why} />
            <FixedRow title={SANDBOX_OFF_LABEL} value={fixed.sandboxOff ? 'On' : 'Off'} why={why} />
            <FixedRow title="Commit signing" value={fixed.commitSigning ? 'On' : 'Off'} why={why} />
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
      />
    </>
  );
}

/** A section that belongs to a window or its sign-ins, and stays at that computer (Appearance, Notifications, Usage...). */
export function AtThatComputer({ title, other }: { title: string; other: OtherComputer }) {
  return (
    <>
      <h1>{title}</h1>
      <p className="settings-help">{title} is set at {other.computer.name} itself, in its own Settings. Pick this computer in the list above to see yours.</p>
    </>
  );
}
