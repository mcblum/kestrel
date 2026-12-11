import { InteractionCard } from './InteractionCard.tsx';
import { askDialog } from './askDialog.ts';
// Settings → Connections → Kestrel Connect (design doc kestrel-connect.md, section 9): signed in or
// out, Sign in / Sign out, the one switch (off by default; it saves as it is changed) and the
// link's state. Everything shown is the server's `ConnectView`, read from the store's `connect`
// slice (connectStore.ts); nothing here keeps a copy.
import { useState } from 'react';
import { ExternalLink, ListChecks, LogIn, LogOut, Monitor, Smartphone } from 'lucide-react';
import { DEVICE_KIND_NAME, DEVICE_NAME_MAX, deviceNameOf, isComputerKind, linkText, type ConnectDevice, type ConnectView } from '@kestrel/server/connect';
import { canUpdateNow, nodeUpdateLine } from '@kestrel/server/node-update';
import { connectActions, useConnect } from '../connectStore.ts';
import { useComputerOffers } from '../startComputers.ts';
import { thisComputer } from '../platform.ts';
import { opener, openView, workerNodeSection } from '../route.ts';
import { useDraft } from '../unsaved.ts';
import { SettingSection } from './SettingHelp.tsx';
import { ConnectHeldSetting, ConnectPushSetting } from './ConnectHeldSetting.tsx';
import { ACCOUNT_SETUP_CHOICES } from '../onboarding/account-setup.ts';
import { JoinRequestCard, untilText } from './JoinRequestCard.tsx';

function AccountNickname({ id, nickname, disabled }: { id: string; nickname: string; disabled: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? nickname;
  const changed = draft !== null && draft.trim() !== nickname;
  const anchor = useDraft({
    what: 'Account nickname',
    changed,
    problem: null,
    blocked: disabled,
    save: async () => {
      const saved = await connectActions.setAccountNickname(id, shown.trim());
      if (saved) setDraft((current) => current === draft ? null : current);
      return saved;
    },
    discard: () => setDraft(null),
  });
  return (
    <div className="connect-account-nickname">
      <label htmlFor="connect-account-nickname">Account nickname <small>Optional</small></label>
      <input id="connect-account-nickname" className="form-control" placeholder="Nickname" value={shown} disabled={disabled} onChange={(event) => setDraft(event.target.value)} />
      <span ref={anchor} className="draft-anchor" />
    </div>
  );
}

function Account({ view }: { view: ConnectView }) {
  const { account } = view;
  const pending = view.accountSignIn ?? (account.state === 'signing-in' ? account : null);
  if (pending && account.state !== 'signed-in')
    return (
      <div className="sign-in" role="status">
        <p className="sign-in-note">
          Finish signing in in your browser. <a href={pending.url} target="_blank" rel="noreferrer">Open the sign-in page <ExternalLink aria-hidden /></a>
        </p>
        <button type="button" className="secondary-button small" onClick={() => void connectActions.cancelSignIn()}>
          Cancel
        </button>
      </div>
    );
  const active = view.accounts?.find((entry) => entry.active);
  if (account.state === 'signed-in')
    return (
      <>
        <div className="sign-in">
          <div className="connect-account-identity">
            {active?.nickname ?? account.email}
            {active?.nickname && <small>{account.email}</small>}
          </div>
          <button type="button" className="secondary-button small" disabled={view.accountSwitching} onClick={async () => {
            if (await askDialog(`Sign out of ${account.email}? Your other saved accounts stay on this computer.`, 'Sign out')) void connectActions.signOut();
          }}>
            <LogOut aria-hidden /> Sign out
          </button>
        </div>
        {active && <AccountNickname key={active.id} id={active.id} nickname={active.nickname ?? ''} disabled={Boolean(view.accountSwitching)} />}
      </>
    );
  const reason = account.state === 'signed-out' ? account.reason : null;
  return (
    <div className="sign-in">
      <p className="sign-in-note" role={reason ? 'alert' : undefined}>
        {reason ? `Signed out: ${reason}` : 'Signed out'}
      </p>
      {view.accounts?.length ? <p className="sign-in-note">Choose a saved account from the sidebar to sign in.</p> : (
        <button type="button" className="secondary-button small" onClick={() => void connectActions.signIn()}>
          <LogIn aria-hidden /> Sign in
        </button>
      )}
    </div>
  );
}

const openSetup = opener((newTab) => openView({ kind: 'settings', section: 'connections/setup' }, newTab));

/** Whether another computer of the account could have a set-up record to build this one's list from. */
const canSetUp = (view: ConnectView) => view.setupPermissions?.syncSettings !== false && view.link.state === 'connected' && view.keys.state === 'ready' && view.devices.some((d) => !d.here && isComputerKind(d.kind) && d.inAccount);

/** Right after this computer was let in (onboarding.md 7, step 2): the offer to build its set-up list. */
function SetupOffer({ view }: { view: ConnectView }) {
  const [later, setLater] = useState(false);
  const others = view.devices.filter((d) => !d.here && isComputerKind(d.kind) && d.inAccount).map((d) => d.name);
  if (later || others.length === 0) return null;
  return (
    <InteractionCard title="Set up this computer" icon={<ListChecks />} onExit={() => setLater(true)}><div className="connect-setup-offer">
      <p className="connect-join-title">Set up {thisComputer()} from your other machines?</p>
      <p className="settings-help">Kestrel lists what {others.join(' and ')} {others.length === 1 ? 'has' : 'have'} that {thisComputer()} does not: agents, git, tools, projects, MCP servers and agent settings. No password, token or key is copied; each one is signed in to or entered here.</p>
      <div className="connect-join-actions interaction-card-actions">
        <button type="button" className="secondary-button small" onClick={() => setLater(true)}>
          Not now
        </button>
        <button type="button" className="primary-button small" {...openSetup}>
          <ListChecks aria-hidden /> Build the list
        </button>
      </div>
    </div></InteractionCard>
  );
}

/** Step 8a on this computer: the second code, shown on the device that let it in, typed here. */
function SecondCode({ by, problem, name }: { by: string; problem: string | null; name: string }) {
  const [code, setCode] = useState('');
  return (
    <InteractionCard title="Finish joining" icon={<Monitor />} exitLabel="Cancel joining" onExit={() => void connectActions.cancelJoin()}><div className="connect-join" role="alert">
      <p className="connect-join-title">{by} let {name} in</p>
      <form
        className="connect-join-form"
        onSubmit={(e) => {
          e.preventDefault();
          void connectActions.confirmJoin(code).then((ok) => ok && setCode(''));
        }}
      >
        <label className="settings-help" htmlFor="join-second-code">
          To finish, type the second code {by} shows now
        </label>
        <input id="join-second-code" className="form-control connect-join-input" inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="000 000" value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
        <div className="interaction-card-actions">
          <button type="button" className="secondary-button small" onClick={() => void connectActions.cancelJoin()}>
            Cancel
          </button>
          <button type="submit" className="primary-button small" disabled={code.replace(/\D/g, '').length !== 6}>
            Finish
          </button>
        </div>
      </form>
      {problem ? <p className="settings-help" role="alert">{problem}</p> : <p className="settings-help">If {by} shows no second code, you did not let {name} in there: choose Cancel.</p>}
    </div></InteractionCard>
  );
}

/** This computer asking to be let into the account: the code to type on the other device, then the last check (step 8a). */
export function ThisComputerJoining({ view }: { view: ConnectView }) {
  const joining = view.joining;
  const name = view.computerName;
  const askAgain = (
    <div>
      <button type="button" className="secondary-button small" onClick={() => void connectActions.askToJoin()}>
        Ask again
      </button>
    </div>
  );
  if (joining?.state === 'in')
    return (
      <>
        <p className="settings-help" role="status">{joining.by} let {name} into your account.</p>
        {canSetUp(view) && <SetupOffer view={view} />}
      </>
    );
  if (joining?.state === 'confirm') return <SecondCode by={joining.by} problem={joining.problem} name={name} />;
  if (joining?.state === 'code')
    return (
      <InteractionCard title="Device join code" icon={<Monitor />} exitLabel="Cancel joining" onExit={() => void connectActions.cancelJoin()}><div className="connect-join" role="status">
        {/* Waiting on the other device: the Visualizer's moving line, around this box (styles/working-trace.css). */}
        <span className="working-trace" aria-hidden />
        <p className="connect-join-title">Type this code on {joining.by}</p>
        <code className="connect-join-code">{joining.code}</code>
        <p className="settings-help">Until {untilText(joining.expiresAt)}.</p>
      </div></InteractionCard>
    );
  if (joining?.state === 'asking')
    return (
      <InteractionCard title="Device join request" icon={<Monitor />} exitLabel="Cancel joining" onExit={() => void connectActions.cancelJoin()}><div className="connect-join" role="status">
        <span className="working-trace" aria-hidden />
        <p className="connect-join-title">{name} is asking to join your account</p>
        <p className="settings-help">On your phone or another computer signed in to Kestrel Connect, open the request and choose Let in. It shows a code to type there. The request is open until {untilText(joining.expiresAt)}.</p>
      </div></InteractionCard>
    );
  if (joining?.state === 'ended')
    return (
      <InteractionCard title="Device join result" icon={<Monitor />}><div className="connect-join">
        <p className="settings-help" role="alert">{joining.reason}</p>
        {askAgain}
      </div></InteractionCard>
    );
  if (view.keys.state !== 'locked') return null;
  return (
    <div className="connect-join">
      <p className="settings-help">{name} is not in your account yet. Ask to join, and let it in from a device that is.</p>
      {askAgain}
    </div>
  );
}

const NAME_FIELD = 'connect-computer-name';

/** Why typed text cannot be a device's name, or null. */
function nameProblem(text: string, required: boolean): string | null {
  try {
    return deviceNameOf(text) === null && required ? 'A device needs a name.' : null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const sameName = (text: string, name: string | null): boolean => {
  try {
    return deviceNameOf(text) === name;
  } catch {
    return false;
  }
};

/** This computer's name: a draft saved by the screen's Save bar; empty is the host name. Needs no account. */
function ComputerName({ view }: { view: ConnectView }) {
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? view.givenName ?? '';
  const changed = text !== null && !sameName(text, view.givenName);
  const save = async () => {
    const saved = await connectActions.setName(shown);
    if (saved) setText(null);
    return saved;
  };
  const anchor = useDraft({ what: "This computer's name", changed, problem: nameProblem(shown, false), save, discard: () => setText(null) });
  return (
    <div className="connect-name">
      <label className="settings-help" htmlFor={NAME_FIELD}>
        Name
      </label>
      <input id={NAME_FIELD} className="form-control" maxLength={DEVICE_NAME_MAX} placeholder={view.hostName} value={shown} onChange={(e) => setText(e.target.value)} />
      <span ref={anchor} className="draft-anchor" />
      <p className="settings-help">What your phone and your other computers call this one. Left empty, it is {view.hostName}.</p>
      {view.nameProblem && <p className="settings-help" role="alert">{view.nameProblem}</p>}
    </div>
  );
}

/** Another device's new name, typed in its row: a draft saved by the screen's Save bar. */
function RenameDevice({ device, done }: { device: ConnectDevice; done: () => void }) {
  const [text, setText] = useState(device.name);
  const save = async () => {
    const saved = await connectActions.renameDevice(device.id, text);
    if (saved) done();
    return saved;
  };
  const anchor = useDraft({ what: `The name of ${device.name}`, changed: !sameName(text, device.name), problem: nameProblem(text, true), save, discard: done });
  return (
    <>
      <input className="form-control" aria-label={`New name for ${device.name}`} maxLength={DEVICE_NAME_MAX} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
      <span ref={anchor} className="draft-anchor" />
    </>
  );
}

/** A worker node's line says what it is first ("Worker node, connected now"); a computer's and a phone's are as they were. */
function deviceLine(device: ConnectDevice): string {
  const line = deviceState(device);
  return device.kind === 'node' ? `${DEVICE_KIND_NAME.node}, ${line.charAt(0).toLowerCase()}${line.slice(1)}` : line;
}

function deviceState(device: ConnectDevice): string {
  if (device.here) return device.inAccount ? 'This computer' : 'This computer, not in your account yet';
  if (!device.inAccount) return 'Not let in';
  return device.connected ? 'Connected now' : 'In your account';
}

/**
 * A worker node behind the account's desktops (worker-nodes.md 4.2): its update line, read from its offers record, and
 * Update now while it waits, holds or failed. Nothing when it is on their version.
 */
function NodeUpdate({ device }: { device: ConnectDevice }) {
  const status = useComputerOffers([device.id])(device.id);
  const choices = status.state === 'ready' ? status.choices : null;
  const line = choices ? nodeUpdateLine(device.name, choices.version ?? null, choices.update ?? null) : null;
  if (!line) return null;
  return (
    <>
      <span className="settings-help">{line}</span>
      {canUpdateNow(choices?.update ?? null) && (
        <span>
          <button type="button" className="secondary-button small" aria-label={`Update ${device.name} now`} onClick={() => void connectActions.updateNode(device.id)}>
            Update now
          </button>
        </span>
      )}
    </>
  );
}

function Devices({ view }: { view: ConnectView }) {
  const connected = view.link.state === 'connected';
  const [renamingId, setRenamingId] = useState<string | null>(null);
  return (
    <div className="connect-devices">
      <ThisComputerJoining view={view} />
      {view.requests.length > 0 && (
        <ul className="connect-device-list" aria-label="Devices asking to join">
          {view.requests.map((request) => (
            <JoinRequestCard key={request.id} request={request} as="li" />
          ))}
        </ul>
      )}
      <div className="connect-devices-heading"><h3>Devices</h3><span className="settings-status">{view.devices.length}</span></div>
      {!connected ? (
        <p className="settings-help">Connect {view.computerName} to see the devices of your account.</p>
      ) : (
        <ul className="connect-device-list">
          {view.devices.map((device) => {
            const Icon = device.kind === 'phone' ? Smartphone : Monitor;
            const renaming = renamingId === device.id;
            return (
              <li key={device.id}>
                <Icon className="connect-device-icon" aria-hidden />
                <div className="connect-device-detail">
                  {renaming ? <RenameDevice device={device} done={() => setRenamingId(null)} /> : <span className="connect-device-name">{device.name}</span>}
                  <span className="settings-help">{deviceLine(device)}</span>
                  {device.kind === 'node' && device.inAccount && !device.here && <NodeUpdate device={device} />}
                </div>
                {device.kind !== 'phone' && device.inAccount && (
                  <button type="button" className="secondary-button small" aria-label={`Settings for ${device.name}`} {...opener((newTab) => openView({ kind: 'settings', section: workerNodeSection(device.id) }, newTab))}>
                    Settings
                  </button>
                )}
                {!renaming && (
                  <button type="button" className="secondary-button small" aria-label={`Rename ${device.name}`} onClick={() => (device.here ? document.getElementById(NAME_FIELD)?.focus() : setRenamingId(device.id))}>
                    Rename
                  </button>
                )}
                {!device.here && (
                  <button type="button" className="secondary-button small" aria-label={`Remove ${device.name}`} onClick={() => void connectActions.removeDevice(device.id, device.name)}>
                    Remove
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {connected && view.keys.state === 'ready' && <p className="settings-help">To add your phone or another computer, sign in to Kestrel Connect there. It asks to join, and its request shows here.</p>}
      {canSetUp(view) && view.joining?.state !== 'in' && (
        <div>
          <button type="button" className="secondary-button small" {...openSetup}>
            <ListChecks aria-hidden /> Set up {thisComputer()}
          </button>
        </div>
      )}
    </div>
  );
}

function AccountSetupPermissions({ view }: { view: ConnectView }) {
  const [saving, setSaving] = useState(false);
  return ACCOUNT_SETUP_CHOICES.map(({ key, options, explanation }) => {
    const on = view.setupPermissions![key];
    return <div key={key}>
      <label className="tag-rule-switch">
        <input type="checkbox" role="switch" aria-label={options[1]} checked={on} disabled={saving || view.accountSwitching} onChange={async (event) => {
          setSaving(true);
          try {
            await connectActions.setSetupPermissions({ [key]: event.target.checked });
          } finally {
            setSaving(false);
          }
        }} />
        {options[Number(on)]}
      </label>
      <p className="settings-help">{explanation}</p>
    </div>;
  });
}

function Controls() {
  const view = useConnect();
  if (!view) return <p className="settings-help">Loading…</p>;
  if (view.unavailable) return <p className="settings-help">{view.unavailable}</p>;
  const signedIn = view.account.state === 'signed-in';
  return (
    <>
      <Account view={view} />
      <ComputerName view={view} />
      <label className="tag-rule-switch">
        <input type="checkbox" checked={view.enabled} onChange={(e) => void connectActions.setEnabled(e.target.checked)} />
        Connect {view.computerName} to Kestrel Connect
      </label>
      {view.enabled && signedIn && (
        <p className="settings-help" role="status">
          {linkText(view.link)}
        </p>
      )}
      {view.enabled && !signedIn && view.account.state !== 'signing-in' && <p className="settings-help">Sign in to connect.</p>}
      {signedIn && <Devices view={view} />}
      {signedIn && view.setupPermissions && view.setupFinished && <AccountSetupPermissions view={view} />}
      {signedIn && view.enabled && <ConnectHeldSetting view={view} />}
      {signedIn && view.enabled && <ConnectPushSetting view={view} />}
      {view.storage === 'file' && <p className="settings-help">There is no keychain Kestrel can use on {thisComputer()}, so your sign-in is kept in a file only your user account can read.</p>}
    </>
  );
}

const HELP = (
  <p className="settings-help">
    Kestrel Connect lets your phone reach the sessions on this computer through Kestrel's relay, without opening a port here. This computer dials out only while the switch is on and you are signed in. Your sign-in is kept in this computer's keychain, never in Kestrel's
    database. Off unless you turn it on.
  </p>
);

export function KestrelConnectSetting() {
  return (
    <SettingSection title="Kestrel Connect" help={HELP} className="settings-section connect-feature">
      <p className="connect-intro">Your sessions, on your phone.</p>
      <Controls />
    </SettingSection>
  );
}
