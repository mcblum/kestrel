// What a failed email send says to a person (mail.ts `mailFailure`), from nodemailer's error codes, never echoing the
// password or the server's reply; and the smtp address an email channel from before the server settings keeps.
import { describe, expect, it } from 'vitest';
import { legacyMailServer, mailFailure } from './mail.ts';

const err = (code: string | undefined, extra: Record<string, unknown> = {}, message = 'boom') => Object.assign(new Error(message), code ? { code } : {}, extra);

describe('mailFailure', () => {
  it('words each kind of failure with what to check', () => {
    expect(mailFailure(err('EAUTH', { responseCode: 535 })).title).toBe('The mail server rejected the sign-in.');
    expect(mailFailure(err('EDNS')).title).toBe('Kestrel could not find the mail server.');
    expect(mailFailure(err('ESOCKET', {}, 'getaddrinfo ENOTFOUND smtp.nowhere.example')).title).toBe('Kestrel could not find the mail server.');
    expect(mailFailure(err('ESOCKET', { cause: { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' } })).title).toBe('The mail server’s certificate could not be trusted.');
    expect(mailFailure(err('ETLS')).title).toBe('Kestrel could not start a secure connection.');
    expect(mailFailure(err('ESOCKET', {}, '1234:error:0A00010B:SSL routines:ssl3_get_record:wrong version number')).title).toBe('Kestrel could not start a secure connection.');
    expect(mailFailure(err('ECONNECTION', {}, 'connect ECONNREFUSED 10.0.0.1:587')).title).toBe('The mail server refused the connection.');
    expect(mailFailure(err('ETIMEDOUT')).title).toBe('The mail server did not answer in time.');
    expect(mailFailure(err('EENVELOPE', { responseCode: 553 })).title).toBe('The mail server refused the sender or a recipient.');
    expect(mailFailure(err('EMESSAGE')).title).toBe('The mail server refused the message.');
    expect(mailFailure(err('ECONNECTION')).title).toBe('Kestrel could not reach the mail server.');
    expect(mailFailure(new Error('what')).title).toBe('The message could not be sent.');
    expect(mailFailure('not an error')).toMatchObject({ ok: false });
    for (const r of [mailFailure(err('EAUTH')), mailFailure(err('ETIMEDOUT'))]) expect(r.detail).toBeTruthy();
  });

  it('never repeats the error’s message, the server’s reply or the password', () => {
    const result = mailFailure(err('EAUTH', { response: '535 Authentication failed for hunter2', responseCode: 535 }, 'Invalid login: 535 hunter2'));
    expect(JSON.stringify(result)).not.toMatch(/hunter2|535|Invalid login/);
  });
});

describe('legacyMailServer', () => {
  it('reads an smtp or smtps address with its sign-in, and nothing else', () => {
    expect(legacyMailServer('smtp://relay%40example.org:p%40ss@mail.example.org:2525', 'from@example.org')).toEqual({ host: 'mail.example.org', port: 2525, security: 'starttls', user: 'relay@example.org', password: 'p@ss' });
    expect(legacyMailServer('smtps://:pw@mail.example.org', 'from@example.org')).toEqual({ host: 'mail.example.org', port: 465, security: 'tls', user: 'from@example.org', password: 'pw' });
    expect(legacyMailServer('https://mail.example.org', 'f@example.org')).toBeNull();
    expect(legacyMailServer('smtp://mail.example.org', 'f@example.org')).toBeNull();
    expect(legacyMailServer('nope', 'f@example.org')).toBeNull();
  });
});
