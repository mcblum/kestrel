import { useEffect, useState, type ReactNode } from 'react';
import { ArrowUpFromLine, History, Laptop, PanelsTopLeft, SquareTerminal, Terminal } from 'lucide-react';
import type { CliRow, UpdatedProvider } from '@kestrel/server/cli-updates';
import { awaitingRelaunch, cliAction, cliNames as names, useCliUpdates } from '../cliUpdates.ts';
import { useUpdateState } from '../components/UpdateNotice.tsx';
import { openView } from '../route.ts';
import { PageHeader } from './PageHeader.tsx';
import './updates-page.css';

function Section({ title, children, history = false }: { title: string; children: ReactNode; history?: boolean }) {
  return <section className="cli-update-section">
    <h2>{title}</h2>
    <div className={history ? 'cli-update-history' : 'cli-update-panel'}>{children}</div>
  </section>;
}

function Row({ icon, children, action }: { icon: ReactNode; children: ReactNode; action?: ReactNode }) {
  return <div className="cli-update-row">
    <span className="cli-update-tile">{icon}</span>
    <div className="cli-update-copy">{children}</div>
    {action}
  </div>;
}

export function UpdatesPage() {
  const { value, refresh } = useCliUpdates();
  const appUpdate = useUpdateState();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const view = value.state === 'ready' ? value.value : undefined;
  const startup = view?.startup;
  useEffect(() => {
    if (startup) void cliAction('shown').catch(() => undefined);
  }, [startup]);
  const claude = view?.rows.find((row) => row.agent === 'claude');
  const awaiting = awaitingRelaunch(view);
  const models = view?.rows.filter((row) => row.receipt?.phase === 'models') ?? [];
  const rows = view?.rows.filter(({ agent, receipt }) => receipt
    ? ['queued', 'installing', 'failed', 'checking', 'check-failed'].includes(receipt.phase)
    : agent !== 'claude') ?? [];

  async function run(action: () => Promise<unknown>) {
    setError('');
    setPending(true);
    try { await action(); }
    catch (error) { setError(error instanceof Error ? error.message : 'Kestrel could not complete the update action.'); }
    finally { setPending(false); }
  }

  async function restart(app = false) {
    const shell = window.kestrelShell;
    if (app) await cliAction('prepare-app', 'claude');
    const ok = app ? await shell?.restartToUpdate?.(true) : await shell?.relaunchForCli?.();
    if (!ok) throw new Error('Kestrel could not relaunch safely. Wait for active work to finish and try again.');
  }

  const button = (label: string, action: () => Promise<unknown>, primary = false) =>
    <button type="button" disabled={pending} className={primary ? 'primary-button' : 'secondary-button'} onClick={() => void run(action)}>{label}</button>;
  const command = (label: string, action: string, agent: UpdatedProvider, primary = false) => button(label, () => cliAction(action, agent), primary);

  function provider(row: CliRow) {
    const phase = row.receipt?.phase;
    const status = phase === 'queued' ? row.busy ?? 'Queued for installation'
      : phase === 'installing' ? 'Installing update…'
      : phase === 'checking' ? 'Checking available models…'
      : row.receipt?.reason ?? row.reason ?? row.busy ?? (row.available ? 'Ready to update' : 'Up to date');
    const action = phase === 'queued' ? command('Cancel queued update', 'cancel', row.agent)
      : phase === 'check-failed' ? command('Retry model check', 'check-models', row.agent)
      : phase === 'installing' || phase === 'checking' || !row.available ? undefined
      : row.busy ? command('Update when idle', 'queue', row.agent)
      : command(phase === 'failed' ? 'Try again' : 'Update now', 'now', row.agent, phase !== 'failed');
    return <Row key={row.agent} icon={<SquareTerminal aria-hidden />} action={action}>
      <strong>{names[row.agent]}</strong>
      <div className="cli-update-version">{row.installed}{row.available ? ` → ${row.available}` : ''}</div>
      <p>{status}</p>
    </Row>;
  }

  return <div className="page column cli-updates-page">
    <PageHeader title="Updates" line={view ? <span className="cli-update-computer"><Laptop aria-hidden />{view.computer}{view.checkedAt ? <> · Checked {new Date(view.checkedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</> : null}</span> : undefined}
      actions={view && button('Check for updates', refresh)} />
    {error && <p role="alert">{error}</p>}
    {!view && <p>{value.state === 'loading' && window.kestrelShell?.app?.packaged ? 'Checking installed tools…' : 'CLI updates are available in the installed desktop app.'}</p>}
    {awaiting.length > 0 && <Section title="Relaunch required">
      <Row icon={<ArrowUpFromLine aria-hidden />} action={!view?.relaunchBlocked && button('Relaunch Kestrel', () => restart(), true)}>
        <strong>{awaiting.map(({ agent, receipt }) => `${names[agent]} ${receipt?.to}`).join(' and ')} installed</strong>
        <p>Relaunch Kestrel to load the updated CLI and check its models.</p>
        {view?.relaunchBlocked && <p>{view.relaunchBlocked}</p>}
      </Row>
    </Section>}
    {models.length > 0 && <Section title="Model changes after relaunch">
      {models.map(({ agent, receipt }) => <Row key={agent} icon={<PanelsTopLeft aria-hidden />}
        action={button('Open Models & roles', async () => {
          openView({ kind: 'settings', section: 'presets' });
          await Promise.all(models.map((row) => cliAction('acknowledge', row.agent)));
        }, true)}>
        <strong>{names[agent]} {receipt?.to}</strong>
        {!!receipt?.models?.length && <p>Added {receipt.models.join(', ')}</p>}
        {!!receipt?.removedModels?.length && <p>Removed {receipt.removedModels.join(', ')}</p>}
      </Row>)}
    </Section>}
    {(rows.length > 0 || claude) && <Section title="Available updates">
      {rows.map(provider)}
      {claude && <Row icon={<Terminal aria-hidden />} action={appUpdate?.status === 'ready'
        ? !view?.relaunchBlocked && button('Restart to update Kestrel', () => restart(true), true)
        : window.kestrelShell?.checkAppUpdate && button('Check for Kestrel update', () => window.kestrelShell!.checkAppUpdate!())}>
        <strong>Claude Code</strong>
        <div className="cli-update-version">{claude.installed}</div>
        <p>{appUpdate?.status === 'ready' ? `Kestrel ${appUpdate.version} is ready.` : 'Claude Code updates with the Kestrel app and its paired Agent SDK.'}</p>
        {appUpdate?.status === 'ready' && view?.relaunchBlocked && <p>{view.relaunchBlocked}</p>}
      </Row>}
    </Section>}
    {view && !rows.length && !claude && !awaiting.length && !models.length && <p>No CLI updates available.</p>}
    {view && (awaiting.length > 0 || view.history.length > 0) && <Section title="Update history" history>
      {[...awaiting.flatMap((row) => row.receipt ? [row.receipt] : []), ...view.history].map((receipt) => <div className="cli-update-row" key={`${receipt.agent}-${receipt.at}`}>
        <History aria-hidden />
        <div className="cli-update-copy"><strong>{names[receipt.agent]}</strong> <span className="cli-update-version">{receipt.to}</span>
          <p>{receipt.phase === 'done' ? 'Model check complete · no changes' : 'Installed'}</p>
        </div>
        <time dateTime={new Date(receipt.at).toISOString()}>{new Date(receipt.at).toLocaleDateString()}</time>
      </div>)}
    </Section>}
  </div>;
}
