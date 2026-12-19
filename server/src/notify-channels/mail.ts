// How an email channel sends (shared/notify-channels.ts; Factories design, section 15, "Pre-made steps"): through
// nodemailer's SMTP transport (Matt, 2026-12-17), behind `MailTransport` so tests reach no network. Every wait is
// bounded. What goes wrong is said for a person by one function, `mailFailure`, from nodemailer's error codes and the
// socket's, never with the password, the server's own reply or its transcript.
import { createTransport } from 'nodemailer';
import type { MailSecurity } from '@kestrel/agent-contract/shared/notify-channels';
import type { ChannelTestResult } from '@kestrel/agent-contract/shared/notify-channels';

/** Where and how to sign in. `password` is the Vault secret's value and goes nowhere but the transport. */
export interface MailServer {
  host: string;
  port: number;
  security: MailSecurity;
  user: string;
  password: string;
}

export interface MailMessage {
  from: string;
  to: readonly string[];
  subject: string;
  text: string;
}

/** One message sent. Resolves once the server accepted it; throws nodemailer's error otherwise. */
export interface MailTransport {
  send(server: MailServer, message: MailMessage): Promise<void>;
}

/** How long connecting, the server's greeting and a quiet socket may each take, and the whole send at most. */
export const MAIL_CONNECT_MS = 15_000;
export const MAIL_GREETING_MS = 10_000;
export const MAIL_SOCKET_MS = 20_000;
export const MAIL_SEND_MS = 45_000;

/** nodemailer's SMTP transport, one connection per message, logging nothing. */
export const nodemailerTransport: MailTransport = {
  async send(server, message) {
    const transport = createTransport({
      host: server.host,
      port: server.port,
      secure: server.security === 'tls',
      requireTLS: server.security === 'starttls',
      auth: { user: server.user, pass: server.password },
      connectionTimeout: MAIL_CONNECT_MS,
      greetingTimeout: MAIL_GREETING_MS,
      socketTimeout: MAIL_SOCKET_MS,
      logger: false,
      debug: false,
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        transport.sendMail({ from: message.from, to: [...message.to], subject: message.subject, text: message.text }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })), MAIL_SEND_MS); }),
      ]);
    } finally {
      clearTimeout(timer);
      transport.close();
    }
  },
};

/**
 * The server an email channel saved before its server settings existed names in its secret: an smtp(s) address with its
 * sign-in. Null when the secret is not one.
 */
export function legacyMailServer(value: string, from: string): MailServer | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if ((url.protocol !== 'smtp:' && url.protocol !== 'smtps:') || !url.hostname || !url.password) return null;
  const security: MailSecurity = url.protocol === 'smtps:' ? 'tls' : 'starttls';
  return { host: url.hostname, port: url.port ? Number(url.port) : security === 'tls' ? 465 : 587, security, user: url.username ? decodeURIComponent(url.username) : from, password: decodeURIComponent(url.password) };
}

const CERTIFICATE = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS_CERT/;

/** The codes an error carries: nodemailer's own (`code`), and the socket's under it. */
function codesOf(error: unknown): string[] {
  if (typeof error !== 'object' || error === null) return [];
  const e = error as { code?: unknown; errno?: unknown; cause?: unknown; message?: unknown };
  const codes = [e.code, e.errno].filter((c): c is string => typeof c === 'string');
  // The socket's code is sometimes only in the message ("getaddrinfo ENOTFOUND host"); only the code is taken from it.
  if (typeof e.message === 'string') codes.push(...(e.message.match(/\b(E[A-Z]{3,}|[A-Z_]*CERT[A-Z_]*|SELF_SIGNED[A-Z_]*|UNABLE_TO_VERIFY[A-Z_]*)\b/g) ?? []));
  return [...codes, ...(e.cause ? codesOf(e.cause) : [])];
}

/**
 * What a failed send says to a person: a headline and what to check, by nodemailer's error code (EAUTH, ECONNECTION,
 * ETIMEDOUT, EDNS, ETLS, EENVELOPE, EMESSAGE, ESOCKET) and the socket's under it. Never the error's own message, the
 * server's reply, the password or the transcript.
 */
export function mailFailure(error: unknown): ChannelTestResult {
  const codes = codesOf(error);
  const has = (...wanted: string[]) => codes.some((c) => wanted.includes(c));
  const responseCode = typeof error === 'object' && error !== null && typeof (error as { responseCode?: unknown }).responseCode === 'number' ? (error as { responseCode: number }).responseCode : null;
  if (has('EAUTH') || responseCode === 535 || responseCode === 534)
    return { ok: false, title: 'The mail server rejected the sign-in.', detail: 'Check the username under Server settings and replace the password. Your provider may require an app password.' };
  if (has('ENOTFOUND', 'EAI_AGAIN', 'EDNS'))
    return { ok: false, title: 'Kestrel could not find the mail server.', detail: 'Check the outgoing mail server’s name. Your provider’s help pages list its SMTP host.' };
  if (codes.some((c) => CERTIFICATE.test(c)))
    return { ok: false, title: 'The mail server’s certificate could not be trusted.', detail: 'Check that the outgoing mail server is the name your provider gives, not an address or an alias.' };
  if (has('ETLS') || codes.some((c) => c.startsWith('ERR_SSL')) || (typeof (error as { message?: unknown })?.message === 'string' && /wrong version number|ssl3_get_record|tls/i.test((error as { message: string }).message) && has('ESOCKET', 'ECONNECTION')))
    return { ok: false, title: 'Kestrel could not start a secure connection.', detail: 'Check the security and port under Server settings: STARTTLS usually uses port 587, TLS port 465.' };
  if (has('ECONNREFUSED'))
    return { ok: false, title: 'The mail server refused the connection.', detail: 'Check the port under Server settings. STARTTLS usually uses port 587, TLS port 465.' };
  if (has('ETIMEDOUT', 'ETIMEOUT', 'ECONNRESET'))
    return { ok: false, title: 'The mail server did not answer in time.', detail: 'Check the server and port under Server settings. Some networks block outgoing mail.' };
  if (has('EENVELOPE'))
    return { ok: false, title: 'The mail server refused the sender or a recipient.', detail: 'Check the From and To addresses. Many providers only send from your own address.' };
  if (has('EMESSAGE') || (responseCode !== null && responseCode >= 500))
    return { ok: false, title: 'The mail server refused the message.', detail: 'Check the From address and try again. Your provider may limit what it sends.' };
  if (has('ECONNECTION', 'ESOCKET', 'EHOSTUNREACH', 'ENETUNREACH'))
    return { ok: false, title: 'Kestrel could not reach the mail server.', detail: 'Check the server, security and port under Server settings, and that this computer is online.' };
  return { ok: false, title: 'The message could not be sent.', detail: 'Check the mail server settings and try again.' };
}
