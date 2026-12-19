// How a message reaches a channel set up in Settings → Notifications → Account channels (shared/notify-channels.ts;
// Factories design, section 15, "Pre-made steps"). One path for a workflow's notify step and for Send test: `deliver`.
// Kestrel's own notification is the run's (its `told`, through `notificationsOf`), and a test of it a notice of its own.
// Every other channel's secret is the Vault secret it names, read here on the computer that sends (or, for a test from
// the channel's page, the value just typed) and passed only to the transport, never written into the run, its history,
// a log, a report or a failure's words. Slack and Microsoft Teams take an incoming webhook's address; a webhook channel is
// any address that takes a JSON POST, which covers every smaller tool; email goes through nodemailer
// (notify-channels/mail.ts). The transports are interfaces so tests reach no network.
import { Refused } from '@kestrel/agent-contract/refused';
import { CHANNEL_KIND_LABEL, channelNamed, channelStatus, KESTREL_CHANNEL, MAIL_DEFAULT_PORT, noChannelRefusal, TEST_MESSAGE, testSentResult, type ChannelSecretRef, type ChannelTestResult, type NotifyChannel } from '@kestrel/agent-contract/shared/notify-channels';
import { legacyMailServer, mailFailure, nodemailerTransport, type MailServer, type MailTransport } from '../notify-channels/mail.ts';

/** One JSON POST. Resolves when the address answered 2xx; throws a `PostFailure` otherwise. */
export interface NotifyTransport {
  post(url: string, body: unknown): Promise<void>;
}

/** An address that answered, but not with 2xx; or did not answer (`status` null, `timedOut` when it ran out of time). */
export class PostFailure extends Error {
  constructor(readonly status: number | null, readonly timedOut = false) {
    super(status === null ? (timedOut ? 'it did not answer in time' : 'it could not be reached') : `it answered ${status}`);
  }
}

/** What a channel's message says about where it came from. */
export interface NotifyContext {
  workflow: string;
  run: string;
  stage: string;
}

/** How long a webhook may take to answer. */
export const NOTIFY_TIMEOUT_MS = 15_000;

/** The transport the server uses: Node's fetch, bounded in time, following no redirect (a redirect could leave https). */
export const fetchTransport: NotifyTransport = {
  async post(url, body) {
    let answer: Response;
    try {
      answer = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(NOTIFY_TIMEOUT_MS) });
    } catch (error) {
      throw new PostFailure(null, error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'));
    }
    if (answer.status < 200 || answer.status >= 300) throw new PostFailure(answer.status);
  },
};

/** A channel that could not send: what it came to, worded for a person (`result`), as a refusal of its own. */
export class ChannelFailure extends Refused {
  constructor(readonly channel: NotifyChannel, readonly result: ChannelTestResult) {
    super(`${CHANNEL_KIND_LABEL[channel.kind]} channel "${channel.name}": ${result.title}${result.detail ? ` ${result.detail}` : ''}`);
  }
}

/** What a webhook's failure says to a person, by what it answered; never its address. */
export function postFailure(channel: NotifyChannel, error: unknown): ChannelTestResult {
  const status = error instanceof PostFailure ? error.status : null;
  const paste = channel.kind === 'webhook' ? 'Paste the webhook address again.' : `Paste a new incoming webhook from ${CHANNEL_KIND_LABEL[channel.kind]}.`;
  if (status === 404 || status === 410) return { ok: false, title: `${channel.name} did not find the address.`, detail: `The webhook may have been removed. ${paste}` };
  if (status === 401 || status === 403) return { ok: false, title: `${channel.name} refused the message.`, detail: `The address is not allowed to post. ${paste}` };
  if (status !== null && status >= 300 && status < 400) return { ok: false, title: `${channel.name} answered with a redirect, which Kestrel does not follow.`, detail: 'Use the final https address.' };
  if (status !== null) return { ok: false, title: `${channel.name} did not accept the message (it answered ${status}).`, detail: 'Check the address and try again.' };
  if (error instanceof PostFailure && error.timedOut) return { ok: false, title: `${channel.name} did not answer in time.`, detail: 'Try again in a moment; check that this computer is online.' };
  return { ok: false, title: `Kestrel could not reach ${channel.name}.`, detail: 'Check the address and that this computer is online.' };
}

/** The address a channel's secret holds, checked: https only. */
function addressOf(channel: NotifyChannel, value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new ChannelFailure(channel, { ok: false, title: 'The webhook address is not an address.', detail: 'Paste an HTTPS webhook address.' });
  }
  if (url.protocol !== 'https:') throw new ChannelFailure(channel, { ok: false, title: 'The webhook address must start with https://.', detail: 'Paste an HTTPS webhook address.' });
  return url.toString();
}

/** The server an email channel signs in to, from its settings and its secret's value. */
function mailServerOf(channel: NotifyChannel, value: string): MailServer {
  if (!channel.host) {
    const legacy = legacyMailServer(value, channel.from!);
    if (!legacy) throw new ChannelFailure(channel, { ok: false, title: 'The channel has no outgoing mail server.', detail: 'Enter it on the channel’s page.' });
    return legacy;
  }
  const security = channel.security ?? 'starttls';
  return { host: channel.host, port: channel.port ?? MAIL_DEFAULT_PORT[security], security, user: channel.user ?? channel.from!, password: value };
}

/** The message a channel kind takes. */
export function messageFor(kind: NotifyChannel['kind'], text: string, ctx: NotifyContext): unknown {
  switch (kind) {
    case 'slack':
      return { text };
    case 'teams':
      return { text };
    default:
      return { workflow: ctx.workflow, run: ctx.run, stage: ctx.stage, text };
  }
}

export interface NotifyDeps {
  channels(): readonly NotifyChannel[];
  /** A channel's Vault secret's value for a project (`channelSecretOf`); undefined when this computer cannot read it. */
  secret(channel: ChannelSecretRef, project: string | null): Promise<string | undefined>;
  transport: NotifyTransport;
  mail?: MailTransport;
}

/**
 * Sends `text` to one channel: the one path of a notify step and of Send test. `typed` is a value just typed on the
 * channel's page, used in place of its Vault secret and kept nowhere. Throws a `ChannelFailure` with the words for a
 * person when it could not send, or when this computer cannot read the channel's secret.
 */
export async function deliver(deps: NotifyDeps, channel: NotifyChannel, message: { subject: string; text: string }, ctx: NotifyContext, project: string | null, typed?: string): Promise<void> {
  const value = typed ?? (await deps.secret(channel, project));
  if (value === undefined) {
    const status = channelStatus(channel, false);
    throw new ChannelFailure(channel, { ok: false, title: status.ready ? '' : `${status.needs}.`, detail: status.ready ? undefined : status.why });
  }
  if (channel.kind === 'email') {
    const server = mailServerOf(channel, value);
    try {
      await (deps.mail ?? nodemailerTransport).send(server, { from: channel.from!, to: channel.to!, subject: message.subject, text: message.text });
    } catch (error) {
      throw new ChannelFailure(channel, mailFailure(error));
    }
    return;
  }
  const url = addressOf(channel, value);
  try {
    await deps.transport.post(url, messageFor(channel.kind, message.text, ctx));
  } catch (error) {
    throw new ChannelFailure(channel, postFailure(channel, error));
  }
}

/**
 * Sends `text` to the channel named. Answers `kestrel: true` for Kestrel's own notification, which the run keeps and
 * `notificationsOf` tells; throws a Refused, with the reason, for a channel not set up, a secret not readable, or one that
 * did not take it.
 */
export async function sendNotify(deps: NotifyDeps, name: string, text: string, ctx: NotifyContext, project: string | null): Promise<{ kestrel: boolean; line: string }> {
  const channels = deps.channels();
  const channel = channelNamed(channels, name);
  if (channel === null) throw new Refused(noChannelRefusal(name, channels));
  if (channel === KESTREL_CHANNEL) return { kestrel: true, line: 'Told you in Kestrel' };
  await deliver(deps, channel, { subject: `Kestrel: ${ctx.workflow}`, text }, ctx, project);
  return { kestrel: false, line: `Sent to ${channel.name}` };
}

/** What a test sends. */
export const TEST_TEXT = 'This is a test message from Kestrel. Workflows that notify this channel will send their messages here.';

/**
 * Send test: the same `deliver` a notify step uses, with a test message, answering what it came to in a person's words
 * instead of throwing. Kestrel's own channel is answered sent; its notice is the caller's to hold.
 */
export async function testChannel(deps: NotifyDeps, channel: NotifyChannel | typeof KESTREL_CHANNEL, typed?: string): Promise<ChannelTestResult> {
  if (channel === KESTREL_CHANNEL) return testSentResult(KESTREL_CHANNEL, 'kestrel');
  try {
    await deliver(deps, channel, { subject: TEST_MESSAGE, text: TEST_TEXT }, { workflow: 'Test', run: 'test', stage: 'test' }, null, typed);
    return testSentResult(channel.name, channel.kind, channel.to ?? []);
  } catch (error) {
    if (error instanceof ChannelFailure) return error.result;
    throw error;
  }
}
