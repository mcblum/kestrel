// A notify step's channels (notify-send.ts, shared/notify-channels.ts): the address comes from Vault and goes only to the
// transport; nothing here reaches a network.
import { describe, expect, it, vi } from 'vitest';
import { bookWithChannel, channelProblem, channelSecretOf, channelsOf, keepsChannel, type NotifyChannel } from '../shared/notify-channels.ts';
import { messageFor, PostFailure, sendNotify, type NotifyTransport } from './notify-send.ts';
import type { MailTransport } from '../notify-channels/mail.ts';

const ctx = { workflow: 'Fix', run: 'r1', stage: 'tell' };
const SLACK: NotifyChannel = { name: 'Team Slack', kind: 'slack', secret: 'slack-hook' };
const HOOK: NotifyChannel = { name: 'Ops', kind: 'webhook', secret: 'ops-hook' };
const MAIL: NotifyChannel = { name: 'Mail', kind: 'email', secret: 'smtp', to: ['team@example.com'], from: 'kestrel@example.com', host: 'smtp.example.com', security: 'starttls', port: 587 };

function deps(values: Record<string, string>, post: NotifyTransport['post'] = vi.fn(async () => {}), send: MailTransport['send'] = vi.fn(async () => {})) {
  return { channels: () => [SLACK, HOOK, MAIL], secret: vi.fn(async (channel: { secret: string; secretId?: string }) => values[channel.secretId ?? channel.secret]), transport: { post }, mail: { send } };
}

describe('sending a notify step', () => {
  it('tells the user in Kestrel without reading any secret', async () => {
    const d = deps({});
    expect(await sendNotify(d, 'kestrel', 'Done.', ctx, 'p1')).toEqual({ kestrel: true, line: 'Told you in Kestrel' });
    expect(d.secret).not.toHaveBeenCalled();
  });

  it('posts Slack\'s message to the address in its Vault secret, and a webhook\'s with where it came from', async () => {
    const post = vi.fn(async () => {});
    const d = deps({ 'slack-hook': 'https://hooks.example.com/a', 'ops-hook': 'https://ops.example.com/in' }, post);
    expect(await sendNotify(d, 'team slack', 'Done.', ctx, 'p1')).toEqual({ kestrel: false, line: 'Sent to Team Slack' });
    expect(post).toHaveBeenCalledWith('https://hooks.example.com/a', { text: 'Done.' });
    expect(d.secret).toHaveBeenCalledWith(SLACK, 'p1');
    await sendNotify(d, 'Ops', 'Done.', ctx, 'p1');
    expect(post).toHaveBeenLastCalledWith('https://ops.example.com/in', { workflow: 'Fix', run: 'r1', stage: 'tell', text: 'Done.' });
    expect(messageFor('teams', 'x', ctx)).toEqual({ text: 'x' });
  });

  it('sends an email channel through the mail transport with the password from Vault', async () => {
    const send = vi.fn(async () => {});
    const d = deps({ smtp: 'app-password' }, undefined, send);
    expect(await sendNotify(d, 'Mail', 'Done.', ctx, 'p1')).toEqual({ kestrel: false, line: 'Sent to Mail' });
    expect(send).toHaveBeenCalledWith({ host: 'smtp.example.com', port: 587, security: 'starttls', user: 'kestrel@example.com', password: 'app-password' }, { from: 'kestrel@example.com', to: ['team@example.com'], subject: 'Kestrel: Fix', text: 'Done.' });
  });

  it('refuses with the reason: no such channel, no secret, not https, a refused sign-in, or no answer, never naming the address', async () => {
    await expect(sendNotify(deps({}), 'Nowhere', 'x', ctx, null)).rejects.toThrow(/There is no channel "Nowhere"/);
    await expect(sendNotify(deps({}), 'Ops', 'x', ctx, null)).rejects.toThrow(/cannot read/);
    await expect(sendNotify(deps({ 'ops-hook': 'http://ops.example.com' }), 'Ops', 'x', ctx, null)).rejects.toThrow(/https/);
    const refused = deps({ smtp: 'hunter2' }, undefined, async () => { throw Object.assign(new Error('535 hunter2'), { code: 'EAUTH' }); });
    const mailError = await sendNotify(refused, 'Mail', 'x', ctx, null).catch((e: Error) => e);
    expect(String(mailError)).toMatch(/rejected the sign-in/);
    expect(String(mailError)).not.toMatch(/hunter2/);
    const down = deps({ 'ops-hook': 'https://ops.example.com/secret-path' }, async () => { throw new PostFailure(500); });
    const error = await sendNotify(down, 'Ops', 'x', ctx, null).catch((e: Error) => e);
    expect(String(error)).toMatch(/did not accept the message \(it answered 500\)/);
    expect(String(error)).not.toMatch(/secret-path/);
  });
});

describe('the account\'s channels', () => {
  it('holds names only, refuses Kestrel\'s own name and a key shape, and folds names', () => {
    expect(channelProblem(SLACK)).toBeNull();
    expect(channelProblem(MAIL)).toBeNull();
    expect(channelProblem({ ...SLACK, name: 'kestrel' })).toMatch(/Kestrel's own/);
    expect(channelProblem({ ...SLACK, secret: `glpat-${'ABCDEFGHIJK'.repeat(2)}` })).toMatch(/names only/);
    expect(channelProblem({ ...SLACK, to: ['a@example.com'] })).toMatch(/Only an email/);
    expect(channelProblem({ ...MAIL, to: [] })).toMatch(/up to 10/);
    expect(channelProblem({ ...MAIL, port: 70000 })).toMatch(/port/);
    expect(channelProblem({ ...SLACK, host: 'smtp.example.com' })).toMatch(/Only an email/);
    let book = bookWithChannel({}, 'Team Slack', SLACK, 1);
    book = bookWithChannel(book, 'team slack', { ...SLACK, secret: 'other' }, 2);
    expect(channelsOf(book)).toEqual([{ ...SLACK, secret: 'other' }]);
    book = bookWithChannel(book, 'Team Slack', null, 3);
    expect(channelsOf(book)).toEqual([]);
    expect(keepsChannel(null)).toBe(true);
    expect(keepsChannel({ name: 'x' } as never)).toBe(false);
  });
});

describe('which Vault secret a channel sends with (channelSecretOf)', () => {
  const credentials = {
    byId: (id: string) => ({ v1: 'https://hooks.example/own' } as Record<string, string>)[id],
    byName: (name: string) => ({ 'notify-channel-ops': 'https://hooks.example/other' } as Record<string, string>)[name],
  };
  it('reads an owned secret by its id, never by the name it held, and an older channel by name', () => {
    expect(channelSecretOf(credentials, { secret: 'notify-channel-ops', secretId: 'v1' })).toBe('https://hooks.example/own');
    expect(channelSecretOf(credentials, { secret: 'notify-channel-ops', secretId: 'gone' })).toBeUndefined();
    expect(channelSecretOf(credentials, { secret: 'notify-channel-ops' })).toBe('https://hooks.example/other');
  });
});
