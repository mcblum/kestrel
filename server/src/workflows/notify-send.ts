// How a message reaches a channel set up in Settings → Notifications → Account channels (shared/notify-channels.ts;
// Factories design, section 15, "Pre-made steps"). One path for a workflow's notify step and for Send test: `deliver`.
// Kestrel's own notification is the run's (its `told`, through `notificationsOf`), and a test of it a notice of its own.
// Every other channel's secret is the Vault secret it names, read here on the computer that sends (or, for a test from
// the channel's page, the value just typed) and passed only to the transport, never written into the run, its history,
// a log, a report or a failure's words. Slack and Microsoft Teams take an incoming webhook's address; a webhook channel is
// any address that takes a JSON POST, which covers every smaller tool; email goes through nodemailer
// (notify-channels/mail.ts); PagerDuty takes an event at one of its own two hosts (notify-channels/pagerduty.ts). The transports are interfaces so tests reach no network.
import { randomUUID } from 'node:crypto';
import { Refused } from '@kestrel/agent-contract/core';
import { PAGER_DEFAULT_SEVERITY, pagerFieldsOf, pagerFieldsRefusal, type StepParams, type WriteValue } from '@kestrel/agent-contract/workflows';
import { CHANNEL_KIND_LABEL, channelNamed, channelStatus, INTEGRATION_KEY_PROBLEM, isIntegrationKey, KESTREL_CHANNEL, MAIL_DEFAULT_PORT, noChannelRefusal, TEST_MESSAGE, testSentResult, type ChannelSecretRef, type ChannelTestResult, type NotifyChannel } from '@kestrel/agent-contract/factories';
import { legacyMailServer, mailFailure, nodemailerTransport, type MailServer, type MailTransport } from '../notify-channels/mail.ts';
import { teamsPlain } from './teams-plain.ts';
import { defaultDedupKey, PAGER_ADDRESS, pagerEvent, pagerFailure, type PagerAct } from '../notify-channels/pagerduty.ts';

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
  /** The step after the stage that sends it, and what its visit's one message is known by, so a receiver can drop a repeat. */
  step?: { id: string; key: string };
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
  /** `unsure`: it may have been taken all the same (no answer, or the service failed while taking it). */
  constructor(readonly channel: NotifyChannel, readonly result: ChannelTestResult, readonly unsure = false) {
    super(`${CHANNEL_KIND_LABEL[channel.kind]} channel "${channel.name}": ${result.title}${result.detail ? ` ${result.detail}` : ''}`);
  }
}

/** What a webhook's failure says to a person, by what it answered; never its address. */
export function postFailure(channel: NotifyChannel, error: unknown): ChannelTestResult {
  const status = error instanceof PostFailure ? error.status : null;
  if (channel.kind === 'pagerduty') return pagerFailure(channel.name, status, error instanceof PostFailure && error.timedOut);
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

/** Text that ends inside the target of a Slack mention or link: `<`, then at once `@`, `#`, `!`, an address's scheme or the value. */
const OPEN_TARGET = /<(?:|(?:[@#!]|[a-z][a-z0-9+.-]*:)[^\s<>|]*)$/i;
/** Text that closes it, on the same line. */
const CLOSES_TARGET = /^[^<>\n]*>/;

/** Where the code that text ends inside began, or -1: a block, which only three backticks close, or a span, which one or the line's end does. */
function openCodeAt(text: string): number {
  let open: { at: number; block: boolean } | null = null;
  for (const { 0: mark, index } of text.matchAll(/```|`|\n/g)) {
    if (open) open = open.block && mark !== '```' ? open : null;
    else if (mark !== '\n') open = { at: index, block: mark === '```' };
  }
  return open?.at ?? -1;
}

/**
 * Words as Slack shows them, never reads them as a mention or a link (`<!channel>`, `<@member>`, `<address|name>`): each
 * starts with one of these. A value the author put inside a mention or link of their own completes it, but cannot give it a
 * name that hides where it goes: a `|` there is encoded, unless the author's own came before it. In the author's code it is
 * literal and stays, up to where a filled-in value closes that code.
 */
export const slackPlain: WriteValue = (value, { before, after, written }) => {
  const inTarget = OPEN_TARGET.test(before) && CLOSES_TARGET.test(after);
  const authorsCode = openCodeAt(before) >= 0;
  // A filled-in `<` is escaped, so the last one written is the author's: it is literal while the code around it stays open.
  const target = written.lastIndexOf('<');
  const isLiteral = (at: number): boolean => {
    const code = openCodeAt(written + value.slice(0, at));
    return authorsCode && code >= 0 && code < target;
  };
  return value.replace(/[&<>|]/g, (mark, at: number) => {
    if (mark === '|') return inTarget && !isLiteral(at) ? '%7C' : mark;
    return mark === '&' ? '&amp;' : mark === '<' ? '&lt;' : '&gt;';
  });
};

/** How each kind that reads markup is written a filled-in value; every other kind takes the words as they are. */
const WRITES: Partial<Record<NotifyChannel['kind'], WriteValue>> = { slack: slackPlain, teams: teamsPlain };

/** A message as words, and the same with what the run filled in written by `as`, for a channel that reads markup. */
export interface NotifyText {
  text: string;
  written(as: WriteValue): string;
}

/** The message a channel kind takes. */
export function messageFor(kind: NotifyChannel['kind'], text: string, ctx: NotifyContext): unknown {
  switch (kind) {
    case 'slack':
      return { text };
    case 'teams':
      return { text };
    default:
      return { workflow: ctx.workflow, run: ctx.run, stage: ctx.stage, ...(ctx.step ? { step: ctx.step.id, key: ctx.step.key } : {}), text };
  }
}

/** What a notify step says beyond its text, for a PagerDuty channel; its dedup key already filled in. */
export type PagerParams = Pick<StepParams, 'event' | 'severity' | 'dedupKey'>;

/** What a message does on PagerDuty: what the step said, else a trigger of the run and stage's own alert. */
const pagerActOf = (params: PagerParams, ctx: NotifyContext): PagerAct => ({
  event: params.event ?? 'trigger',
  severity: params.severity ?? PAGER_DEFAULT_SEVERITY,
  dedupKey: params.dedupKey ?? defaultDedupKey(ctx.run, ctx.stage, ctx.step?.id),
});

/** The one post a channel's message is: its address, checked, and the body its kind takes. */
function postOf(channel: NotifyChannel, value: string, text: string, ctx: NotifyContext, pager: PagerParams): { url: string; body: unknown } {
  if (channel.kind !== 'pagerduty') return { url: addressOf(channel, value), body: messageFor(channel.kind, text, ctx) };
  const key = value.trim();
  if (!isIntegrationKey(key)) throw new ChannelFailure(channel, { ok: false, title: 'The channel’s secret is not a PagerDuty integration key.', detail: INTEGRATION_KEY_PROBLEM });
  const event = pagerEvent(pagerActOf(pager, ctx), text, ctx);
  // The key has no shape of its own to be caught by, so anything that brought it in (the text, which a resolve leaves out,
  // the dedup key, or the workflow's, run's or stage's name) is caught by the key itself, before it is added.
  if (`${text}\n${JSON.stringify(event)}`.includes(key)) throw new ChannelFailure(channel, { ok: false, title: 'What it would send holds the channel’s integration key, so it was not sent.' });
  return { url: PAGER_ADDRESS[channel.region!], body: { routing_key: key, ...event } };
}

export interface NotifyDeps {
  channels(): readonly NotifyChannel[];
  /** A channel's Vault secret's value for a project (`channelSecretOf`); undefined when this computer cannot read it. */
  secret(channel: ChannelSecretRef, project: string | null): Promise<string | undefined>;
  transport: NotifyTransport;
  mail?: MailTransport;
}

/** A channel's address, password or key: `typed` when given, else its Vault secret. Throws when this computer cannot read it. */
async function secretOf(deps: NotifyDeps, channel: NotifyChannel, project: string | null, typed?: string): Promise<string> {
  const value = typed ?? (await deps.secret(channel, project));
  if (value !== undefined) return value;
  const status = channelStatus(channel, false);
  throw new ChannelFailure(channel, { ok: false, title: status.ready ? '' : `${status.needs}.`, detail: status.ready ? undefined : status.why });
}

/**
 * Sends `text` to one channel: the one path of a notify step and of Send test. `typed` is a value just typed on the
 * channel's page, used in place of its Vault secret and kept nowhere. Throws a `ChannelFailure` with the words for a
 * person when it could not send, or when this computer cannot read the channel's secret.
 */
export async function deliver(deps: NotifyDeps, channel: NotifyChannel, message: { subject: string; text: string }, ctx: NotifyContext, project: string | null, typed?: string, pager: PagerParams = {}): Promise<void> {
  const value = await secretOf(deps, channel, project, typed);
  if (channel.kind === 'email') {
    const server = mailServerOf(channel, value);
    try {
      await (deps.mail ?? nodemailerTransport).send(server, { from: channel.from!, to: channel.to!, subject: message.subject, text: message.text });
    } catch (error) {
      throw new ChannelFailure(channel, mailFailure(error));
    }
    return;
  }
  const { url, body } = postOf(channel, value, message.text, ctx, pager);
  try {
    await deps.transport.post(url, body);
  } catch (error) {
    const status = error instanceof PostFailure ? error.status : null;
    throw new ChannelFailure(channel, postFailure(channel, error), status === null || status >= 500);
  }
}

/**
 * Sends a message to the channel named. Answers `kestrel: true` for Kestrel's own notification, which the run keeps and
 * `notificationsOf` tells; throws a Refused, with the reason, for a channel not set up, a secret not readable, or one that
 * did not take it. `pager`: what the step says beyond its text, refused on any channel that is not PagerDuty.
 */
export async function sendNotify(deps: NotifyDeps, name: string, message: string | NotifyText, ctx: NotifyContext, project: string | null, pager: PagerParams = {}): Promise<{ kestrel: boolean; line: string }> {
  const channels = deps.channels();
  const channel = channelNamed(channels, name);
  if (channel === null) throw new Refused(noChannelRefusal(name, channels));
  const fields = pagerFieldsOf(pager);
  if (fields.length > 0 && (channel === KESTREL_CHANNEL || channel.kind !== 'pagerduty')) throw new Refused(pagerFieldsRefusal(fields, channel === KESTREL_CHANNEL ? KESTREL_CHANNEL : channel.name));
  if (channel === KESTREL_CHANNEL) return { kestrel: true, line: 'Told you in Kestrel' };
  // Written for the channel it goes to, from the one look at the book: a channel replaced meanwhile cannot get another kind's text.
  const as = WRITES[channel.kind];
  const text = typeof message === 'string' ? message : as ? message.written(as) : message.text;
  await deliver(deps, channel, { subject: `Kestrel: ${ctx.workflow}`, text }, ctx, project, undefined, pager);
  // PagerDuty answers before it works an event through, and drops a resolve that matches no open alert.
  return { kestrel: false, line: pager.event === 'resolve' ? `${channel.name} accepted the resolve request` : `Sent to ${channel.name}` };
}

/** What a test sends. */
export const TEST_TEXT = 'This is a test message from Kestrel. Workflows that notify this channel will send their messages here.';

/** What a test alert says, which is all a person paged by it reads. */
export const PAGER_TEST_TEXT = `${TEST_MESSAGE}. It resolves itself straight away: there is nothing to do.`;
/** How many times a test's resolve is sent before the user is asked to do it. */
const PAGER_RESOLVE_TRIES = 2;

/**
 * A PagerDuty test: an alert of its own at the lowest severity, resolved at once, so nobody stays paged. One that may
 * have been taken although it failed is resolved too; one PagerDuty took and did not resolve is said, with what to do.
 * The key is read once: a resolve under another key, replaced in between, would leave the alert open.
 */
async function testPager(deps: NotifyDeps, channel: NotifyChannel, typed?: string): Promise<ChannelTestResult> {
  const dedupKey = `kestrel/test/${randomUUID()}`;
  const send = (key: string, pager: PagerParams) => deliver(deps, channel, { subject: TEST_MESSAGE, text: PAGER_TEST_TEXT }, { workflow: 'Test', run: 'test', stage: 'test' }, null, key, { ...pager, dedupKey });
  const resolved = async (key: string): Promise<boolean> => {
    for (let n = 0; n < PAGER_RESOLVE_TRIES; n++) {
      try {
        await send(key, { event: 'resolve' });
        return true;
      } catch (error) {
        if (!(error instanceof ChannelFailure)) throw error;
      }
    }
    return false;
  };
  const byHand = `If “${TEST_MESSAGE}” is open in PagerDuty, resolve it there so nobody stays paged.`;
  let key: string | undefined;
  try {
    key = await secretOf(deps, channel, null, typed);
    await send(key, { event: 'trigger', severity: 'info' });
  } catch (error) {
    if (!(error instanceof ChannelFailure)) throw error;
    if (key === undefined || !error.unsure || (await resolved(key))) return error.result;
    return { ...error.result, detail: `${error.result.detail ?? ''} ${byHand}`.trim() };
  }
  if (await resolved(key)) return testSentResult(channel.kind);
  return { ok: false, title: 'PagerDuty took the test alert, but Kestrel could not resolve it.', detail: byHand };
}

/**
 * Send test: the same `deliver` a notify step uses, with a test message, answering what it came to in a person's words
 * instead of throwing. Kestrel's own channel is answered sent; its notice is the caller's to hold.
 */
export async function testChannel(deps: NotifyDeps, channel: NotifyChannel | typeof KESTREL_CHANNEL, typed?: string): Promise<ChannelTestResult> {
  if (channel === KESTREL_CHANNEL) return testSentResult('kestrel');
  if (channel.kind === 'pagerduty') return testPager(deps, channel, typed);
  try {
    await deliver(deps, channel, { subject: TEST_MESSAGE, text: TEST_TEXT }, { workflow: 'Test', run: 'test', stage: 'test' }, null, typed);
    return testSentResult(channel.kind);
  } catch (error) {
    if (error instanceof ChannelFailure) return error.result;
    throw error;
  }
}
