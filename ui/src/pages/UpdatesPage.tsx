import { useEffect, useState, type ReactNode } from 'react';
import { ArrowUpFromLine, History, Laptop, PanelsTopLeft, SquareTerminal, Terminal } from 'lucide-react';
import type { CliRow, UpdatedProvider } from '@kestrel/server/cli-updates';
import { PLATFORM_NAME, platformOf } from '@kestrel/agent-contract/shared/platform';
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
  const feed = view?.compatibility;
  const [platform, arch] = feed?.platform.split('-') ?? [];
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

  function compatibility(row: CliRow) {
    const results = view?.compatibility?.results.filter((result) => result.provider === row.agent) ?? [];
    const others = results.filter((r) => r.version !== row.installed && r.version !== row.available);
    const verified = others.filter((r) => r.status === 'passed').map((r) => r.version);
    return <>{[row.installed, row.available].filter(Boolean).map((version) => {
      const result = results.find((r) => r.version === version);
      if (!result && view?.compatibilityUnavailable && !view.compatibility) return null;
      if (!result) return <p key={version}>{version} · Compatibility has yet to be verified for this release on this platform.</p>;
      const date = new Date(result.testedAt).toLocaleDateString();
      return <p key={version}><strong>{result.status === 'issue' ? 'Compatibility issue' : 'Passed compatibility checks'}</strong>
        {' · '}{version} · {date}. {result.detail}</p>;
    })}
      {verified.length > 0 && <p>Also verified with this release: {verified.join(', ')}.</p>}
      {others.filter((r) => r.status === 'issue').map((r) =>
        <p key={r.version}>Compatibility issue with {r.version}. {r.detail}</p>)}
    </>;
  }

  function provider(row: CliRow) {
    const phase = row.receipt?.phase;
    const updateIssue = row.available && feed?.results.some((result) =>
      result.provider === row.agent && result.version === row.available && result.status === 'issue');
    const status = phase === 'queued' ? row.busy ?? 'Queued for installation'
      : phase === 'installing' ? 'Installing update…'
      : phase === 'checking' ? 'Checking available models…'
      : row.receipt?.reason ?? row.reason ?? row.busy ?? (row.available ? updateIssue ? 'Update available with a known issue' : 'Ready to update' : 'Up to date');
    const action = phase === 'queued' ? command('Cancel queued update', 'cancel', row.agent)
      : phase === 'check-failed' ? command('Retry model check', 'check-models', row.agent)
      : phase === 'installing' || phase === 'checking' || !row.available ? undefined
      : row.busy ? command('Update when idle', 'queue', row.agent)
      : command(updateIssue ? 'Update anyway' : phase === 'failed' ? 'Try again' : 'Update now', 'now', row.agent, phase !== 'failed' && !updateIssue);
    return <Row key={row.agent} icon={<SquareTerminal aria-hidden />} action={action}>
      <strong>{names[row.agent]}</strong>
      <div className="cli-update-version">{row.installed}{row.available ? ` → ${row.available}` : ''}</div>
      <p>{status}</p>
      {compatibility(row)}
    </Row>;
  }

  return <div className="page column cli-updates-page">
    <PageHeader title="Updates" line={view ? <span className="cli-update-computer"><Laptop aria-hidden />{view.computer}{feed && platform && <> · Kestrel {feed.release} · {PLATFORM_NAME[platformOf(platform)]} {arch}</>}{view.checkedAt ? <> · Checked {new Date(view.checkedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</> : null}</span> : undefined}
      actions={view && button('Check for updates', refresh)} />
    {view?.compatibilityUnavailable && <p role="status">Compatibility results could not be refreshed.{view.compatibility ? ' Showing the last downloaded results.' : ''}</p>}
    {error && <p role="alert">{error}</p>}
    {!view && <p>{value.state === 'loading' && window.kestrelShell?.app?.packaged ? 'Checking installed tools…' : 'CLI updates are available in the installed desktop app.'}</p>}
    {awaiting.length > 0 && <Section title="Relaunch required">
      <Row icon={<ArrowUpFromLine aria-hidden />} action={!view?.relaunchBlocked && button('Relaunch Kestrel', () => restart(), true)}>
        <strong>{awaiting.map(({ agent, receipt }) => `${names[agent]} ${receipt?.to}`).join(' and ')} installed</strong>
        <p>Relaunch Kestrel to load the updated CLI and check its models.</p>
        {awaiting.map((row) => <div key={row.agent}>{compatibility(row)}</div>)}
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
        {agent !== 'claude' && compatibility({ agent, installed: receipt?.to ?? 'Unknown' })}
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
        {compatibility(claude)}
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
