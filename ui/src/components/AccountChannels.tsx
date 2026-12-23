// Settings → Notifications → Account channels (server: notify-channels/service.ts, shared/notify-channels.ts; drawn in
// design/notify-channels/, approved by Matt 2026-12-17): the account's places a workflow's Notify step can send to,
// Kestrel's own first, as one listing with the shared selection; and a channel's own page (Add channel, or edit), whose
// typed fields are a draft saved by the screen's one Save bar. The same list is drawn on Settings → Factories, and its
// pages go back there. Held once in the app store through useResource; asked again when the agents' book (which holds
// the channels) or the workflows change. A typed address or password goes to the server only in the save or the test
// that uses it, and is never held in the store.
import { useContext, useMemo, useState, type ReactNode } from 'react';
import { AlertCircle, ArrowLeft, Pencil, Plus, Send } from 'lucide-react';
import { ready, unavailable, type Sourced } from '@kestrel/agent-contract/core';
import {
  CHANNEL_KIND_LABEL, CHANNEL_KINDS, channelFieldsProblem, INTEGRATION_KEY_PROBLEM, isIntegrationKey, KESTREL_CHANNEL, KESTREL_CHANNEL_KIND, MAIL_DEFAULT_PORT, MAIL_SECURITY,
  MAIL_SECURITY_LABEL, PAGER_REGION_LABEL, PAGER_REGIONS, PAGER_TEST_NOTE, statusText, type ChannelKind, type ChannelRow, type ChannelsView, type ChannelTestResult, type MailSecurity, type NotifyChannel, type PagerRegion,
} from '@kestrel/agent-contract/factories';
import { useResource } from '../data/resources.ts';
import { act, call, putResource, useApp } from '../store.ts';
import { openView } from '../route.ts';
import { toasts } from '../toasts.ts';
import { endTest, failureOf, isTesting, setChannelFailure, startTests, tellTests, useChannelFailures, useTesting, type TestedChannel } from '../notify-channels/channelTests.ts';
import { accountStorageKey } from '../account-storage.ts';
import { guardLeave, useDraft } from '../unsaved.ts';
import { WorkspaceSideContext } from '../workspaceSide.ts';
import { Listing } from './Listing.tsx';
import { ListingActionButton } from './ListingActionButton.tsx';
import { ListingCheckbox, ListingControls, rowClick, useListingSelection } from './ListingSelection.tsx';
import { SettingHeading } from './SettingHelp.tsx';
import { SettingRow } from './SettingRow.tsx';
import '../styles/mcp-servers.css';
import '../styles/notify-channels.css';

export const CHANNELS_PATH = '/api/notify-channels';
/** Where the list is drawn, and so where its pages go back to. */
export type ChannelsHome = 'notifications' | 'factories';

export function asChannels(raw: unknown): Sourced<ChannelsView> {
  const v = raw as Partial<ChannelsView> | null;
  return v && Array.isArray(v.rows) && Array.isArray(v.tests) ? ready(v as ChannelsView) : unavailable('Kestrel could not read the account’s channels.');
}

/** What the list depends on that the server pushes: the channels in the agents' book and the saved workflows. */
const changeKey = (channels: readonly NotifyChannel[] | undefined, workflows: readonly { id: string; version: number }[] | undefined): string =>
  `${JSON.stringify(channels ?? null)}|${(workflows ?? []).map((w) => `${w.id}:${w.version}`).join(',')}`;

export function useChannels(): Sourced<ChannelsView> {
  const key = useApp((s) => changeKey(s.agents?.channels, s.workflows?.workflows));
  return useResource(CHANNELS_PATH, asChannels, key, undefined, true).value;
}

const kindText = (row: ChannelRow): string => (row.kind === 'kestrel' ? KESTREL_CHANNEL_KIND : CHANNEL_KIND_LABEL[row.kind]);
const pagePath = (home: ChannelsHome, name: string): string => `${home}/channel/${name}`;

/** Why a channel's last test failed and what to do, beside it while it is corrected. Not a live region: the toast is what is announced (channelTests.ts). */
function TestFailure({ result }: { result: ChannelTestResult }) {
  return (
    <div className="test-result">
      <AlertCircle size={16} aria-hidden />
      <div>
        <strong>{result.title}</strong>
        {result.detail && <div>{result.detail}</div>}
      </div>
    </div>
  );
}

async function sendTest(body: Record<string, unknown>): Promise<ChannelTestResult | null> {
  const answer = await act(() => call<{ result: ChannelTestResult; view: ChannelsView }>(`${CHANNELS_PATH}/test`, { method: 'POST', body: JSON.stringify(body) }));
  if (!answer) return null;
  putResource(CHANNELS_PATH, ready(answer.view));
  return answer.result;
}

async function saveChannel(name: string, body: { channel: unknown; value?: string }): Promise<boolean> {
  const view = await act(() => call<ChannelsView>(`${CHANNELS_PATH}/${encodeURIComponent(name)}`, { method: 'PUT', body: JSON.stringify(body) }));
  if (!view) return false;
  putResource(CHANNELS_PATH, ready(view));
  return true;
}

/** The Account channels section: heading, the selection bar with search and Send test, and the table. */
export function AccountChannels({ home }: { home: ChannelsHome }) {
  const loaded = useChannels();
  if (loaded.state !== 'ready') return <section className="settings-section channels"><SettingHeading title="Account channels" help={HELP} /><p className="settings-help">{loaded.state === 'loading' ? 'Loading…' : loaded.reason}</p></section>;
  return <ChannelList rows={loaded.value.rows} home={home} />;
}

const HELP = <p className="settings-help">Every factory uses the same list. Choose a channel by name in a Notify step. Before removing a channel, change any workflows that use it. Kestrel is built in. A channel’s address, password or integration key is kept in Vault, and a computer sends with it only once Vault gives it that secret.</p>;

function ChannelList({ rows, home }: { rows: readonly ChannelRow[]; home: ChannelsHome }) {
  const [query, setQuery] = useState('');
  const testing = useTesting();
  const failures = useChannelFailures();
  const [confirming, setConfirming] = useState<readonly string[] | null>(null);
  const shown = useMemo(() => {
    const words = query.trim().toLowerCase();
    return rows.filter((r) => !words || [r.name, kindText(r), r.workflows.join(' '), statusText(r.status)].join(' ').toLowerCase().includes(words));
  }, [rows, query]);
  const selection = useListingSelection(useMemo(() => shown.map((r) => r.name), [shown]), accountStorageKey('kestrel.channels.selection'));
  const picked = shown.filter((r) => selection.picked.has(r.name));
  const removable = picked.filter((r) => !r.builtIn);
  const canTest = picked.length > 0 && picked.every((r) => r.status.ready && !isTesting(testing, r.name));

  const test = async (targets: readonly ChannelRow[]) => {
    if (!startTests(targets.map((r) => r.name))) return;
    targets.forEach((row) => setChannelFailure(row.name, null));
    const tested: TestedChannel[] = [];
    for (const row of targets) {
      const result = await sendTest({ name: row.name });
      setChannelFailure(row.name, result && !result.ok ? result : null);
      tested.push({ name: row.name, kind: row.kind, result });
      endTest(row.name);
    }
    tellTests(tested);
  };
  const remove = async (names: readonly string[]) => {
    setConfirming(null);
    const removed: NotifyChannel[] = [];
    for (const name of names) {
      const answer = await act(() => call<{ view: ChannelsView; removed: NotifyChannel }>(`${CHANNELS_PATH}/${encodeURIComponent(name)}`, { method: 'DELETE' }));
      if (!answer) break;
      putResource(CHANNELS_PATH, ready(answer.view));
      setChannelFailure(name, null);
      removed.push(answer.removed);
    }
    if (!removed.length) return;
    // Its Vault secret stays, so Undo saves the channel back as it was.
    toasts.show(removed.length === 1 ? `Removed ${removed[0]!.name}` : `Removed ${removed.length} channels`, async () => {
      for (const channel of removed) await saveChannel(channel.name, { channel });
    });
  };
  const askRemove = () => {
    const names = removable.map((r) => r.name);
    if (removable.some((r) => r.workflows.length)) setConfirming(names);
    else void remove(names);
  };
  const inUse = confirming ? rows.filter((r) => confirming.includes(r.name) && r.workflows.length) : [];

  return (
    <section className="settings-section channels">
      <SettingHeading title="Account channels" help={HELP}
        action={<button type="button" className="secondary-button small" onClick={() => openView({ kind: 'settings', section: pagePath(home, 'new') })}><Plus aria-hidden />Add channel</button>} />
      <p className="settings-help">{rows.length === 1 ? 'Kestrel is built in. Add email, Slack, Microsoft Teams, PagerDuty or a webhook to use across your account.' : 'Set up a destination once for all your computers. Any workflow can use it in a Notify step.'}{rows.some((r) => r.kind === 'pagerduty') ? ` ${PAGER_TEST_NOTE}` : ''}</p>
      <ListingControls selection={selection} search={{ label: 'Search channels', value: query, onChange: (q) => { setQuery(q); setConfirming(null); } }}>
        <ListingActionButton label="Send test" disabled={!canTest} onClick={() => void test(picked)} menu={{
          label: 'Channel actions', disabled: !picked.length,
          items: [{ id: 'remove', label: 'Remove selected', disabled: !removable.length, ...(removable.length < picked.length ? { hint: 'Kestrel is built in and is not removed.' } : {}) }],
          onPick: askRemove,
        }} />
      </ListingControls>
      {confirming && inUse.length > 0 && (
        <div className="channel-confirm" role="alert">
          <span>{inUse.map((r) => `${r.workflows.join(', ')} ${r.workflows.length === 1 ? 'uses' : 'use'} ${r.name}`).join('; ')}. {inUse.length === 1 && inUse[0]!.workflows.length === 1 ? 'Its' : 'Their'} Notify steps fail until you change them. Remove {confirming.join(', ')}?</span>
          <div className="interaction-card-actions">
            <button type="button" className="secondary-button small" onClick={() => setConfirming(null)}>Cancel</button>
            <button type="button" className="primary-button small" onClick={() => void remove(confirming)}>Remove</button>
          </div>
        </div>
      )}
      {!shown.length ? <p className="settings-help">No channels match your search.</p> : (
        <Listing className="mcp-import-table channel-table">
          <thead><tr><th><span className="visually-hidden">Select</span></th><th>Channel</th><th>Status</th><th>Workflows using this channel</th><th><span className="visually-hidden">Actions</span></th></tr></thead>
          {shown.map((row) => {
            const props = { checked: selection.picked.has(row.name), toggle: selection.toggle };
            const busy = isTesting(testing, row.name);
            const failure = failureOf(failures, row.name);
            return (
              <tbody key={row.name}>
                <tr className={props.checked ? 'selected' : ''} onClick={(e) => rowClick(e, row.name, props)}>
                  <td><ListingCheckbox id={row.name} label={row.name} {...props} /></td>
                  <td><strong>{row.name}</strong><small>{kindText(row)}</small></td>
                  <td><span className={`channel-status${row.status.ready ? '' : ' missing'}`} title={row.status.ready ? undefined : row.status.why}>{statusText(row.status)}</span></td>
                  <td>{row.workflows.length ? row.workflows.join(', ') : <span className="settings-help">None</span>}</td>
                  <td>
                    <div className="channel-actions">
                      {!row.builtIn && <button type="button" className="icon-button" title={`Edit ${row.name}`} aria-label={`Edit ${row.name}`} onClick={() => openView({ kind: 'settings', section: pagePath(home, row.name) })}><Pencil size={15} aria-hidden /></button>}
                      <button type="button" className="secondary-button small" disabled={!row.status.ready || busy} aria-label={`Send test to ${row.name}`} onClick={() => void test([row])}>{busy ? 'Sending…' : 'Send test'}</button>
                    </div>
                  </td>
                </tr>
                {failure && <tr className="channel-result"><td /><td colSpan={4}><TestFailure result={failure} /></td></tr>}
              </tbody>
            );
          })}
        </Listing>
      )}
    </section>
  );
}

/** What the page edits: every field as typed. */
interface Fields {
  name: string;
  kind: ChannelKind;
  to: string;
  from: string;
  host: string;
  user: string;
  port: string;
  security: MailSecurity;
  region: PagerRegion;
}

const BLANK: Fields = { name: '', kind: 'email', to: '', from: '', host: '', user: '', port: String(MAIL_DEFAULT_PORT.starttls), security: 'starttls', region: 'us' };

const fieldsOf = (channel: NotifyChannel | null): Fields => channel ? {
  name: channel.name, kind: channel.kind, to: (channel.to ?? []).join(', '), from: channel.from ?? '', host: channel.host ?? '', user: channel.user ?? '',
  security: channel.security ?? 'starttls', port: String(channel.port ?? MAIL_DEFAULT_PORT[channel.security ?? 'starttls']),
  region: channel.region ?? 'us',
} : BLANK;

/** The draft as the server takes it (its secret's name is the server's to keep). */
function channelOfFields(d: Fields): Record<string, unknown> {
  if (d.kind === 'pagerduty') return { name: d.name.trim(), kind: d.kind, region: d.region };
  if (d.kind !== 'email') return { name: d.name.trim(), kind: d.kind };
  const port = /^[0-9]+$/.test(d.port.trim()) ? Number(d.port.trim()) : Number.NaN;
  return {
    name: d.name.trim(), kind: d.kind, to: d.to.split(',').map((t) => t.trim()).filter(Boolean), from: d.from.trim(), host: d.host.trim(),
    security: d.security, port, ...(d.user.trim() ? { user: d.user.trim() } : {}),
  };
}

const HTTPS = /^https:\/\/[^\s/]+(\/\S*)?$/;

/** What each kind's secret is on the page: its label, its placeholder while there is none, how to get it, and what to say when it is missing or wrong. */
const webhook = (help: string) => ({ label: 'Webhook address', empty: 'Not set · Paste an HTTPS address', help, problem: 'Enter an HTTPS webhook address.', fits: (typed: string) => HTTPS.test(typed.trim()) });
const SECRET: Record<ChannelKind, { label: string; empty: string; help: string; problem: string; fits: (typed: string) => boolean }> = {
  slack: webhook(`Paste the incoming webhook from ${CHANNEL_KIND_LABEL.slack}. Stored in Vault when you save.`),
  teams: webhook(`Paste the incoming webhook from ${CHANNEL_KIND_LABEL.teams}. Stored in Vault when you save.`),
  webhook: webhook('Stored in Vault when you save.'),
  email: { label: 'Password', empty: 'Not set', help: 'Stored in Vault when you save. Use an app password if your provider requires one.', problem: 'Enter the mail password.', fits: () => true },
  pagerduty: { label: 'Integration key', empty: 'Not set · Paste the integration key', help: 'Add an Events API v2 integration to a PagerDuty service and paste its integration key. Stored in Vault when you save.', problem: INTEGRATION_KEY_PROBLEM, fits: (typed) => isIntegrationKey(typed.trim()) },
};

/** Why the page cannot be saved or tested as it is; null when it can. */
function draftProblem(d: Fields, typed: string, original: NotifyChannel | null, rows: readonly ChannelRow[]): string | null {
  const email = d.kind === 'email';
  if (!d.name.trim()) return 'Give the channel a name.';
  if (!original && rows.some((r) => r.name.toLowerCase() === d.name.trim().toLowerCase())) return 'That name is already in use.';
  if (email && !d.host.trim()) return 'Enter the outgoing mail server.';
  const fields = channelFieldsProblem(channelOfFields(d));
  if (fields) return fields;
  if (typed ? !SECRET[d.kind].fits(typed) : !original) return SECRET[d.kind].problem;
  return null;
}

/** Add channel, or a channel's own page, under Settings → Notifications (or Factories, which it goes back to). */
export function ChannelPage({ name, home }: { name: string; home: ChannelsHome }) {
  const loaded = useChannels();
  const side = useContext(WorkspaceSideContext);
  const back = () => guardLeave(() => openView({ kind: 'settings', section: home }), side);
  const backButton = <button type="button" className="secondary-button small mcp-back" onClick={back}><ArrowLeft aria-hidden />Back to {home === 'factories' ? 'Factories' : 'Notifications'}</button>;
  if (loaded.state !== 'ready') return <div className="channel-editor">{backButton}<p className="settings-help">{loaded.state === 'loading' ? 'Loading…' : loaded.reason}</p></div>;
  const rows = loaded.value.rows;
  const row = name === 'new' ? null : rows.find((r) => r.name.toLowerCase() === name.toLowerCase()) ?? null;
  if (name !== 'new' && (!row || row.builtIn)) {
    return <div className="channel-editor">{backButton}<h1>{row ? KESTREL_CHANNEL : 'No such channel'}</h1><p className="settings-help">{row ? 'Kestrel is built in: it tells you in this window and on your phones, as Settings → Notifications says.' : `There is no channel “${name}”. It may have been removed on another computer.`}</p></div>;
  }
  return <ChannelEditor key={row?.name ?? 'new'} original={row?.channel ?? null} status={row?.status ?? null} rows={rows} home={home} backButton={backButton} />;
}

function ChannelEditor({ original, status, rows, home, backButton }: { original: NotifyChannel | null; status: ChannelRow['status'] | null; rows: readonly ChannelRow[]; home: ChannelsHome; backButton: ReactNode }) {
  const initial = useMemo(() => fieldsOf(original), [original]);
  const [d, setD] = useState<Fields>(initial);
  const [typed, setTyped] = useState('');
  // A new channel has no name of its own yet; no saved one is empty.
  const testKey = original?.name ?? '';
  const sending = isTesting(useTesting(), testKey);
  // What a test of the draft came to, once there is one; until then the saved channel's last failure, wherever it was tested from.
  const [draftTest, setDraftTest] = useState<{ failure: ChannelTestResult | null } | null>(null);
  const kept = failureOf(useChannelFailures(), original?.name ?? '');
  const failure = draftTest ? draftTest.failure : kept;
  const email = d.kind === 'email';
  const pager = d.kind === 'pagerduty';
  const changed = typed !== '' || JSON.stringify(d) !== JSON.stringify(initial);
  const problem = draftProblem(d, typed, original, rows);
  const savedName = d.name.trim();
  const anchor = useDraft({
    what: original ? `the channel ${original.name}` : 'the new channel',
    changed,
    problem,
    save: async () => {
      const done = await saveChannel(original?.name ?? savedName, { channel: channelOfFields(d), ...(typed ? { value: typed } : {}) });
      if (done) setChannelFailure(original?.name ?? savedName, null);
      return done;
    },
    saved: () => openView({ kind: 'settings', section: home }),
    discard: () => {
      setD(initial);
      setTyped('');
      setDraftTest(null);
    },
  });
  const change = (patch: Partial<Fields>) => setD((was) => ({ ...was, ...patch }));
  const field = (key: 'name' | 'to' | 'from' | 'host' | 'user' | 'port', label: string, placeholder: string, help?: string) => (
    <SettingRow label={label} htmlFor={`channel-${key}`}>
      <input id={`channel-${key}`} className="form-control" autoFocus={key === 'name' && !original} disabled={key === 'name' && !!original}
        maxLength={key === 'name' ? 60 : undefined} value={d[key]} placeholder={placeholder} spellCheck={false} onChange={(e) => change({ [key]: e.target.value })} />
      {help && <small className="settings-help">{help}</small>}
    </SettingRow>
  );
  const secretPlaceholder = typed ? '' : original ? (status && !status.ready ? `Not on this computer · Enter it again to use it here` : 'Set · Enter a replacement to change it') : SECRET[d.kind].empty;
  const test = async () => {
    if (!startTests([testKey])) return;
    // A test of the channel as it is saved is the list's too; one of a draft is this page's alone.
    const keep = (failed: ChannelTestResult | null) => {
      const saved = original && !changed ? original.name : null;
      setDraftTest(saved === null ? { failure: failed } : null);
      if (saved !== null) setChannelFailure(saved, failed);
    };
    keep(null);
    const result = await sendTest({ channel: channelOfFields(d), ...(typed ? { value: typed } : {}), ...(original ? { original: original.name } : {}) });
    endTest(testKey);
    keep(result && !result.ok ? result : null);
    tellTests([{ name: savedName, kind: d.kind, result }]);
  };
  return (
    <div className="channel-editor">
      <span ref={anchor} className="draft-anchor" />
      {backButton}
      <h1>{original ? 'Edit channel' : 'Add channel'}</h1>
      <div className="settings-meta">Account settings · All computers</div>
      <section className="settings-section">
        {field('name', 'Channel name', 'Release notes', 'Use this name in a workflow’s Notify step.')}
        <SettingRow label="Send via" htmlFor="channel-kind">
          <select className="form-control" id="channel-kind" value={d.kind} disabled={!!original} onChange={(e) => { change({ kind: e.target.value as ChannelKind }); setTyped(''); setDraftTest(null); }}>
            {CHANNEL_KINDS.map((k) => <option key={k} value={k}>{CHANNEL_KIND_LABEL[k]}</option>)}
          </select>
        </SettingRow>
        {email && <>
          {field('to', 'To', 'team@example.org', 'Separate addresses with commas.')}
          {field('from', 'From', 'releases@example.org')}
          {field('host', 'Outgoing mail server', 'smtp.example.org', 'Use the SMTP host from your email provider.')}
        </>}
        {pager && (
          <SettingRow label="Service region" htmlFor="channel-region">
            <select className="form-control" id="channel-region" value={d.region} onChange={(e) => change({ region: e.target.value as PagerRegion })}>
              {PAGER_REGIONS.map((r) => <option key={r} value={r}>{PAGER_REGION_LABEL[r]}</option>)}
            </select>
            <small className="settings-help">Choose EU if your PagerDuty address ends in eu.pagerduty.com.</small>
          </SettingRow>
        )}
        <SettingRow label={SECRET[d.kind].label} htmlFor="channel-secret">
          <input id="channel-secret" className="form-control" autoComplete="new-password" type="password" value={typed} placeholder={secretPlaceholder}
            onChange={(e) => setTyped(e.target.value)} />
          <small className="settings-help">{SECRET[d.kind].help}</small>
        </SettingRow>
        {email && (
          <details>
            <summary>Server settings <span>{d.user.trim() || 'Use From address'} · {MAIL_SECURITY_LABEL[d.security]} · Port {d.port}</span></summary>
            {field('user', 'Username', d.from.trim() || 'Use From address')}
            <SettingRow label="Security" htmlFor="channel-security">
              <select className="form-control" id="channel-security" value={d.security} onChange={(e) => { const security = e.target.value as MailSecurity; change({ security, port: String(MAIL_DEFAULT_PORT[security]) }); }}>
                {MAIL_SECURITY.map((s) => <option key={s} value={s}>{MAIL_SECURITY_LABEL[s]}</option>)}
              </select>
            </SettingRow>
            {field('port', 'Port', String(MAIL_DEFAULT_PORT[d.security]))}
          </details>
        )}
        <div className="channel-test">
          <button type="button" className="secondary-button" disabled={!!problem || sending} onClick={() => void test()}><Send aria-hidden />{sending ? 'Sending…' : 'Send test'}</button>
          <span className="settings-help">{pager ? `Sends a test without saving changes. ${PAGER_TEST_NOTE}` : `Sends a test ${email ? 'to everyone listed above' : 'to this address'} without saving changes.`}</span>
        </div>
        {failure && <TestFailure result={failure} />}
      </section>
    </div>
  );
}
