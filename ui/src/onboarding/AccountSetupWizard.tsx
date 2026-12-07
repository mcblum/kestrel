import { useState } from 'react';
import { LayoutDashboard, PanelsTopLeft } from 'lucide-react';
import { connectActions, useConnect } from '../connectStore.ts';
import { SidebarAccount } from '../components/SidebarAccount.tsx';
import { ThisComputerJoining } from '../components/KestrelConnectSetting.tsx';
import { ACCOUNT_SETUP_CHOICES, completedChoices, setupNext, type SetupDraft } from './account-setup.ts';
import './account-setup.css';

const titles = [
  'Set up this account on your Mac',
  ...ACCOUNT_SETUP_CHOICES.map(({ title }) => title),
  'Review your choices',
  'You left setup',
  'This account is ready',
];
const descriptions = [
  'Give this account a nickname. On the next pages, you’ll choose which permissions to grant on this Mac.',
  ...ACCOUNT_SETUP_CHOICES.map(({ explanation }) => explanation),
  'Select Next to finish setup and apply these permissions to this Mac.',
  'Your choices were discarded. This Mac shared no settings, accepted no jobs and looked for no projects for this account.',
  'You can change these permissions in Settings → Connections.',
];
const steps = ['Overview', '1 of 3 · Configuration', '2 of 3 · Jobs', '3 of 3 · Projects', 'Review'];

export function AccountSetupWizard({ complete, onComplete, onOverview, onSubmitting }: {
  complete: boolean;
  onComplete(): void;
  onOverview(): void;
  onSubmitting(saving: boolean): void;
}) {
  const view = useConnect();
  const active = view?.accounts?.find(({ active }) => active);
  const [page, setPage] = useState(0);
  const [nickname, setNickname] = useState<string | null>(null);
  const [draft, setDraft] = useState<SetupDraft>({});
  const [saving, setSaving] = useState(false);
  if (!view || view.account.state !== 'signed-in') return null;

  const step = complete ? 6 : page;
  const name = nickname ?? active?.nickname ?? '';
  const decision = ACCOUNT_SETUP_CHOICES[step - 1];
  const needsJoin = step === 4 && view.keys.state !== 'ready';
  const choices = completedChoices(draft);
  const advance = setupNext(step, name, draft, view.keys.state === 'ready');
  const leave = () => {
    setNickname(null);
    setDraft({});
    setPage(5);
  };
  const next = async () => {
    if (!advance) return;
    if (advance.page !== undefined) {
      setPage(advance.page);
    } else {
      setSaving(true);
      onSubmitting(true);
      try {
        if (active && name.trim() !== (active.nickname ?? '') && !await connectActions.setAccountNickname(active.id, name.trim())) return;
        await connectActions.finishSetup(advance.permissions, onComplete);
      } finally {
        setSaving(false);
        onSubmitting(false);
      }
    }
  };

  return <div className="account-setup-shell">
    <header className="account-setup-titlebar">Kestrel</header>
    <aside className="sidebar account-setup-sidebar">
      <small>CONNECTIONS</small>
      <button type="button" className="side-link active" aria-current="page" onClick={complete ? onOverview : undefined}>
        {complete ? <><LayoutDashboard aria-hidden /> Overview</> : <><PanelsTopLeft aria-hidden /> Computer setup</>}
      </button>
      <div className="sidebar-account-footer"><SidebarAccount draftNickname={step > 0 && step < 5 ? name.trim() || undefined : undefined} /></div>
    </aside>
    <div className="account-setup-canvas">
      <div className="account-setup-crumb">Connections　 /　 Set up this computer</div>
      <main className="account-setup">
        <div className="account-setup-context">{step !== 0 && step !== 5 && name.trim() ? `${name.trim()}　·　${view.account.email}` : `Signed in as ${view.account.email}`}</div>
        {step <= 4 && <>
          <div className="account-setup-steps" aria-hidden="true">{steps.map((label, index) => <i key={label} className={index <= step ? 'on' : undefined} />)}</div>
          <small>{steps[step]}</small>
        </>}
        <h1>{titles[step]}</h1>
        <p>{descriptions[step]}</p>
        {step === 0 && <>
          <div className="account-setup-privacy">
            <strong>Encrypted in both directions</strong>
            <p>All content your devices exchange through the server is end-to-end encrypted. Only you can read it on your authorized devices. Even the people who own and operate the server cannot read it.</p>
          </div>
          <label className="account-setup-nickname">
            Account nickname
            <input className="form-control" maxLength={48} placeholder="e.g. Personal" autoComplete="off" value={name} onChange={(event) => setNickname(event.target.value)} />
          </label>
          <small>Shown in your account switcher.</small>
        </>}
        {decision && decision.options.map((option, index) => <label className="account-setup-choice" key={option}>
          <input type="radio" name="account-setup-permission" checked={draft[decision.key] === Boolean(index)} onChange={() => setDraft({ ...draft, [decision.key]: Boolean(index) })} />
          {option}
        </label>)}
        {(step === 4 || step === 6) && <div className="account-setup-summary">
          {ACCOUNT_SETUP_CHOICES.map(({ key, topic, options }) => <div key={key}><b>{topic}</b><span>{options[Number(Boolean((complete ? view.setupPermissions : choices)?.[key]))]}</span></div>)}
        </div>}
        {needsJoin && <ThisComputerJoining view={view} />}
        {step <= 4 && <div className="account-setup-actions">
          <button type="button" className="account-setup-leave" disabled={saving} onClick={leave}>Leave setup</button>
          {step > 0 && <button type="button" className="secondary-button" disabled={saving} onClick={() => setPage(step - 1)}>Back</button>}
          <button type="button" className="primary-button" disabled={saving || !advance} onClick={() => void next()}>
            {step === 0 ? 'Begin setup' : 'Next'}
          </button>
        </div>}
        {step === 5 && <div className="account-setup-actions">
          <button type="button" className="secondary-button" onClick={() => setPage(0)}>Return to overview</button>
        </div>}
      </main>
    </div>
  </div>;
}
