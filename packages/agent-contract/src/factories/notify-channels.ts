// The account's notification channels (Matt, 2026-12-17; Factories design, section 15, "Pre-made steps"; drawn in
// design/notify-channels/): Kestrel's own notification, always there and named "Kestrel", and the channels the user sets
// up once for the account in Settings → Notifications → Account channels: Slack, Microsoft Teams, email, PagerDuty, and a
// generic outgoing webhook, which covers every smaller tool that takes a plain JSON message. Workflows are their first user: a
// notify stage names one. A channel is a field of the agents' book (`ch|<name>`), which every computer of the account
// carries whether or not Factories is on, so the list is the account's; it holds names and settings only. Its secret (a
// Slack or Teams incoming-webhook address, a webhook's address, an email server's password, a PagerDuty integration key) is a Kestrel Vault secret
// the channel names, read on the computer that sends and never written into a definition, the book, a log, a report or
// a failure's words. Pure and browser-safe.
import { stampSet, type Fields, type FieldValue } from '../sidebar/arrangement.ts';
import { holdsKey } from '../projects/project-material-record.ts';
import { CHANNEL_NAME_MAX, PAGER_KIND } from '../workflows/workflow-steps.ts';

export const CHANNEL_KINDS = ['slack', 'teams', 'email', PAGER_KIND, 'webhook'] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];
export const CHANNEL_KIND_LABEL: Record<ChannelKind, string> = { slack: 'Slack', teams: 'Microsoft Teams', email: 'Email', pagerduty: 'PagerDuty', webhook: 'Webhook' };
/** What Kestrel's own channel reaches, as its row says. */
export const KESTREL_CHANNEL_KIND = 'Window and phones';

/** How an email channel's connection is secured: STARTTLS on a plain connection (587), or TLS from the start (465). */
export const MAIL_SECURITY = ['starttls', 'tls'] as const;
export type MailSecurity = (typeof MAIL_SECURITY)[number];
export const MAIL_SECURITY_LABEL: Record<MailSecurity, string> = { starttls: 'STARTTLS', tls: 'TLS' };
/** The port each security usually uses, and so the default when it is chosen. */
export const MAIL_DEFAULT_PORT: Record<MailSecurity, number> = { starttls: 587, tls: 465 };

/** The PagerDuty service regions, which take events at different hosts (server: notify-channels/pagerduty.ts). */
export const PAGER_REGIONS = ['us', 'eu'] as const;
export type PagerRegion = (typeof PAGER_REGIONS)[number];
export const PAGER_REGION_LABEL: Record<PagerRegion, string> = { us: 'US', eu: 'EU' };
/** An integration (routing) key: 32 letters and digits. */
export const isIntegrationKey = (value: string): boolean => /^[A-Za-z0-9]{32}$/.test(value);
export const INTEGRATION_KEY_PROBLEM = 'Enter the PagerDuty integration key: 32 letters and digits.';

/** Kestrel's own notification: a channel every account has, which needs no setting up. */
export const KESTREL_CHANNEL = 'Kestrel';
/** Channels an account may set up. */
export const CHANNELS_MAX = 20;
/** An email channel's recipients. */
export const EMAIL_TO_MAX = 10;
/** What a test sends, and an email test's subject. */
export const TEST_MESSAGE = 'Kestrel test message';

export interface NotifyChannel {
  name: string;
  kind: ChannelKind;
  /** The Vault secret that holds its address (an incoming webhook, a webhook), the mail server's password or the PagerDuty integration key. */
  secret: string;
  /**
   * The id of the Vault secret Kestrel made for this channel, which is what makes it the channel's own: only that secret
   * is ever replaced or given to more computers from the channel's page. Absent for a channel from before, or one naming a
   * secret made in Vault; entering the secret again then makes the channel one of its own.
   */
  secretId?: string;
  /** An email channel's recipients and sender. */
  to?: string[];
  from?: string;
  /**
   * An email channel's outgoing server, its security, port and username (the From address when absent). A channel saved
   * before these existed has no host, and its secret is then the server's whole smtp(s) address with its sign-in.
   */
  host?: string;
  security?: MailSecurity;
  port?: number;
  user?: string;
  /** A PagerDuty channel's service region, which decides the host its events go to. */
  region?: PagerRegion;
}

/** A channel as it is drafted on its page, before Kestrel names its secret. */
export type ChannelDraft = Omit<NotifyChannel, 'secret'> & { secret?: string };

const PREFIX = 'ch|';
const EMAIL = /^[^\s@<>,;]{1,64}@[^\s@<>,;]{1,190}$/;
const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;

/** A channel's key in the book: its name, folded, so "Team Slack" and "team slack" are one channel. */
export const channelKey = (name: string): string => `${PREFIX}${name.trim().toLowerCase()}`;
export const isChannelKey = (key: string): boolean => key.startsWith(PREFIX);

/** The Vault secret Kestrel makes for a channel saved from its page. */
export const channelSecretName = (name: string): string => `notify-channel-${name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'channel'}`;

/** Why a channel's own fields cannot be saved (everything but its secret's name); null when they can. */
export function channelFieldsProblem(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return 'Give the channel a name and choose how it sends.';
  const v = value as Record<string, unknown>;
  const name = typeof v.name === 'string' ? v.name.trim() : '';
  if (!name) return 'Give the channel a name.';
  if (name.length > CHANNEL_NAME_MAX) return `A channel's name is at most ${CHANNEL_NAME_MAX} characters.`;
  if (name.toLowerCase() === KESTREL_CHANNEL.toLowerCase()) return '"Kestrel" is Kestrel\'s own notification, which is always there: give the channel another name.';
  if (!(CHANNEL_KINDS as readonly unknown[]).includes(v.kind)) return `A channel is one of: ${CHANNEL_KINDS.map((k) => CHANNEL_KIND_LABEL[k]).join(', ')}.`;
  if (v.kind === 'email') {
    const to = Array.isArray(v.to) ? v.to : [];
    if (to.length === 0 || to.length > EMAIL_TO_MAX || !to.every((t) => typeof t === 'string' && EMAIL.test(t.trim()))) return `Enter up to ${EMAIL_TO_MAX} email addresses separated by commas.`;
    if (typeof v.from !== 'string' || !EMAIL.test(v.from.trim())) return 'Enter the sender’s email address.';
    if (v.host !== undefined && (typeof v.host !== 'string' || !HOST.test(v.host.trim()))) return 'Enter the outgoing mail server.';
    if (v.security !== undefined && !(MAIL_SECURITY as readonly unknown[]).includes(v.security)) return 'Choose STARTTLS or TLS under Server settings.';
    if (v.port !== undefined && !(Number.isInteger(v.port) && (v.port as number) > 0 && (v.port as number) <= 65535)) return 'Check the port under Server settings.';
    if (v.user !== undefined && (typeof v.user !== 'string' || !v.user.trim() || v.user.length > 254)) return 'Check the username under Server settings.';
  } else if (['to', 'from', 'host', 'security', 'port', 'user'].some((k) => v[k] !== undefined)) return 'Only an email channel has addresses and a mail server.';
  if (v.kind === PAGER_KIND) {
    if (!(PAGER_REGIONS as readonly unknown[]).includes(v.region)) return 'Choose the PagerDuty service region: US or EU.';
  } else if (v.region !== undefined) return 'Only a PagerDuty channel has a service region.';
  if (holdsKey(JSON.stringify(value))) return 'A channel holds names only: its address or password goes in its Vault secret.';
  return null;
}

/** Why a channel cannot be saved as it is kept; null when it can. Every refusal is worded here. */
export function channelProblem(value: unknown): string | null {
  const fields = channelFieldsProblem(value);
  if (fields) return fields;
  const v = value as Record<string, unknown>;
  const secret = typeof v.secret === 'string' ? v.secret.trim() : '';
  if (!secret || secret.length > 100) return 'Name the Vault secret that holds its address (Settings → Vault).';
  if (v.secretId !== undefined && !isSecretId(v.secretId)) return 'The channel’s Vault secret is not one Kestrel made. Enter its address again.';
  return null;
}

/** What a channel says of its Vault secret: its name, and its id when the channel owns it. */
export type ChannelSecretRef = Pick<NotifyChannel, 'secret' | 'secretId'>;

/**
 * A channel's secret's value from what this computer can read: by id when the channel owns its secret, so a rename in
 * Vault, or another secret taking the old name, never changes what it sends with; by name for one that owns none. The
 * one rule for status, Send test and a workflow's notify step.
 */
export const channelSecretOf = (credentials: { byId(id: string): string | undefined; byName(name: string): string | undefined }, channel: ChannelSecretRef): string | undefined =>
  channel.secretId !== undefined ? credentials.byId(channel.secretId) : credentials.byName(channel.secret);

/** The shape of a Vault item's id (shared/vault.ts `vaultId`). */
const isSecretId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(value);

/** A channel as it is kept: only its own fields, trimmed. */
export const channelOf = (v: Record<string, unknown>): NotifyChannel => ({
  name: String(v.name).trim(),
  kind: v.kind as ChannelKind,
  secret: String(v.secret).trim(),
  ...(isSecretId(v.secretId) ? { secretId: v.secretId } : {}),
  ...(v.kind === 'email'
    ? {
        to: (v.to as string[]).map((t) => t.trim()),
        from: String(v.from).trim(),
        ...(typeof v.host === 'string' ? { host: v.host.trim(), security: (v.security as MailSecurity | undefined) ?? 'starttls', port: (v.port as number | undefined) ?? MAIL_DEFAULT_PORT[(v.security as MailSecurity | undefined) ?? 'starttls'] } : {}),
        ...(typeof v.user === 'string' && v.user.trim() ? { user: v.user.trim() } : {}),
      }
    : {}),
  ...(v.kind === PAGER_KIND ? { region: v.region as PagerRegion } : {}),
});

/** The account's channels, by name. */
export function channelsOf(book: Fields): NotifyChannel[] {
  return Object.entries(book)
    .filter(([key, [, value]]) => isChannelKey(key) && value !== null && channelProblem(value) === null)
    .map(([, [, value]]) => channelOf(value as Record<string, unknown>))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The longest a stored channel of a kind this Kestrel does not know may be, as JSON. */
const NEWER_CHANNEL_MAX = 8_000;

/**
 * A stored channel of a kind this Kestrel does not know, saved by a newer one on another computer. It is kept and passed
 * on exactly as it is, and never listed, sent to or written over here (a Kestrel from before PagerDuty leaves such a
 * channel out of its own book instead; the other computers keep theirs).
 */
export function isNewerChannel(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.name !== 'string' || !v.name.trim() || typeof v.kind !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(v.kind)) return false;
  const text = JSON.stringify(value);
  return !(CHANNEL_KINDS as readonly string[]).includes(v.kind) && text.length <= NEWER_CHANNEL_MAX && !holdsKey(text);
}

/** Whether a stored channel field is one to keep: a channel that checks, a newer Kestrel's, or a removed one's tombstone. */
export const keepsChannel = (value: FieldValue): boolean => value === null || channelProblem(value) === null || isNewerChannel(value);

/** The book with a channel saved (replacing one of the same name), or with `name` removed when `channel` is null. */
export function bookWithChannel(book: Fields, name: string, channel: NotifyChannel | null, now: number): Fields {
  return stampSet(book, { [channelKey(name)]: channel ? (channelOf(channel as unknown as Record<string, unknown>) as unknown as FieldValue) : null }, now);
}

/** The channel a stage names, or Kestrel's own; null when there is none of that name. */
export function channelNamed(channels: readonly NotifyChannel[], name: string): NotifyChannel | typeof KESTREL_CHANNEL | null {
  const want = name.trim().toLowerCase();
  if (want === KESTREL_CHANNEL.toLowerCase()) return KESTREL_CHANNEL;
  return channels.find((c) => c.name.toLowerCase() === want) ?? null;
}

/** Why a notify stage names no channel there is. */
export const noChannelRefusal = (name: string, channels: readonly NotifyChannel[]): string =>
  `There is no channel "${name}". Set it up in Settings → Notifications → Account channels${channels.length ? `, or name one of: ${[KESTREL_CHANNEL, ...channels.map((c) => c.name)].join(', ')}` : `, or name "${KESTREL_CHANNEL}" for Kestrel's own notification`}.`;

/** Whether a channel is ready to send on this computer, and what it needs when it is not. */
export type ChannelStatus = { ready: true } | { ready: false; needs: string; why: string };

/** What a channel's secret is called on its page: an email server's password, a PagerDuty integration key, or an address. */
export const secretWord = (kind: ChannelKind): string => (kind === 'email' ? 'password' : kind === PAGER_KIND ? 'integration key' : 'address');

/**
 * A channel's status on this computer, from whether this computer can read its Vault secret (`readable`), and for an
 * email channel from before the server settings, whether that secret is an smtp(s) address (`legacyMail`). A secret set
 * on one computer is on the computers Vault gives it to, so "Needs address" here says how to get it here.
 */
export function channelStatus(channel: NotifyChannel, readable: boolean, legacyMail = false): ChannelStatus {
  const word = secretWord(channel.kind);
  if (!readable) return { ready: false, needs: `Needs ${word}`, why: `This computer cannot read the ${word} in the Vault secret “${channel.secret}”. Give this computer access in Settings → Vault, or enter the ${word} again on the channel’s page.` };
  if (channel.kind === 'email' && !channel.host && !legacyMail) return { ready: false, needs: 'Needs mail server', why: 'Enter the outgoing mail server on the channel’s page.' };
  return { ready: true };
}

/** The status's words, as the Status column says it. */
export const statusText = (status: ChannelStatus): string => (status.ready ? 'Ready' : status.needs);

/**
 * Which saved workflows name each channel in a notify stage, by the channel's folded name, each list of workflow names
 * sorted and once. Computed once per change of the workflows (notify-channels/service.ts), never per row.
 */
export function channelUsers(workflows: readonly { def: { name: string; stages: Record<string, { does: unknown }> } }[]): Map<string, string[]> {
  const users = new Map<string, Set<string>>();
  for (const workflow of workflows) {
    for (const stage of Object.values(workflow.def.stages)) {
      const does = stage.does as { action?: unknown; channel?: unknown };
      if (does?.action !== 'notify' || typeof does.channel !== 'string') continue;
      const key = does.channel.trim().toLowerCase();
      users.set(key, (users.get(key) ?? new Set()).add(workflow.def.name));
    }
  }
  return new Map([...users].map(([key, names]) => [key, [...names].sort((a, b) => a.localeCompare(b))]));
}

/** A channel as Settings → Notifications lists it: its settings (never its secret's value), status and users. */
export interface ChannelRow {
  name: string;
  /** Kestrel's own: listed first, testable, never edited or removed. */
  builtIn: boolean;
  kind: ChannelKind | 'kestrel';
  channel: NotifyChannel | null;
  status: ChannelStatus;
  workflows: string[];
}

/** What the channels' route answers: the rows, Kestrel's first, and the Kestrel test notices this computer holds. */
export interface ChannelsView {
  rows: ChannelRow[];
  tests: ChannelTestNotice[];
}

/** A test of Kestrel's own channel, told once by `notificationsOf`, held in memory on the computer that sent it. */
export interface ChannelTestNotice {
  key: string;
  at: number;
}

/** What a test came to, worded for a person: a headline and, where it helps, what to check. */
export type ChannelTestResult = { ok: boolean; title: string; detail?: string };

/** What the page says of testing a PagerDuty channel, before anyone presses it. */
export const PAGER_TEST_NOTE = 'A PagerDuty test opens an alert at the lowest severity and resolves it straight away. It may briefly notify whoever is on call.';

/** What to check when an accepted test does not turn up, by kind of channel: short, since it is told in a toast. */
export function testHint(kind: ChannelKind | 'kestrel'): string | undefined {
  if (kind === 'email') return 'Missing? Check spam.';
  if (kind === PAGER_KIND) return 'No alert? Check the key and region.';
  if (kind === 'kestrel') return 'Not shown? Turn on desktop notifications.';
  return undefined;
}

/** The words of a test that went through, by kind of channel. The toast names the channel before them. */
export function testSentResult(kind: ChannelKind | 'kestrel'): ChannelTestResult {
  const detail = testHint(kind);
  return { ok: true, title: kind === 'kestrel' ? 'Test sent.' : kind === 'email' ? 'Test accepted by the mail server.' : 'Test accepted.', ...(detail ? { detail } : {}) };
}
