// The account's notification channels as Settings → Notifications keeps them (notify-channels/service.ts): saved with
// Factories off, the typed secret into Vault first, a draft tested with what was typed and nothing stored, what a
// computer that cannot read the secret says, which workflows use each channel, removal and its Undo, and Kestrel's own
// test notice. Nothing here reaches a network.
import { describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { AgentsBook } from '../agent-book/book.ts';
import { agentsRoute } from '../agent-book/routes.ts';
import { AgentsService } from '../agent-book/service.ts';
import { bookWithChannel, CHANNELS_MAX } from '@kestrel/agent-contract/factories';
import { notificationsOf, DEFAULT_NOTIFY, CHANNEL_TEST_TITLE } from '@kestrel/factories';
import { channelsRoute } from './routes.ts';
import { ChannelsService, type ChannelVault } from './service.ts';
import type { MailTransport } from './mail.ts';

/** A Vault with this computer in the account: secrets by name, app-wide, readable here unless `unreadable` names one. */
function fakeVault(unreadable: Set<string> = new Set()) {
  const items: { id: string; name: string; revision: number; projects: string[]; value: string; access: string[]; displayName?: string }[] = [];
  const vault: ChannelVault & { items: typeof items } = {
    items,
    async credentials() {
      return {
        byId: (id: string) => { const item = items.find((i) => i.id === id); return item && !unreadable.has(item.name) ? item.value : undefined; },
        byName: (name: string) => (unreadable.has(name) ? undefined : items.find((i) => i.name === name)?.value),
      };
    },
    async view() {
      return { local: 'here', computers: [{ id: 'here' }, { id: 'mini' }], items };
    },
    create: vi.fn(async (d) => {
      items.push({ id: `v${items.length + 1}`, name: d.name, revision: 1, projects: d.projects, value: d.value, access: [...(d.access ?? ['here'])], ...(d.displayName ? { displayName: d.displayName } : {}) });
      return { id: `v${items.length}`, revision: 1 };
    }),
    change: vi.fn(async (id, change) => {
      const item = items.find((i) => i.id === id)!;
      if (item.revision !== change.revision) throw new Error('This secret changed. Refresh Vault and try again.');
      item.value = change.rotate.replacement.value;
      item.access = [...change.rotate.access];
      item.revision += 1;
      return item;
    }),
  };
  return vault;
}

function setup(options: { vault?: ReturnType<typeof fakeVault>; workflows?: { def: { name: string; stages: Record<string, { does: unknown }> } }[]; mail?: MailTransport } = {}) {
  const agents = new AgentsService(new AgentsBook(memoryPersistence()));
  const vault = options.vault ?? fakeVault();
  const post = vi.fn(async () => {});
  const send = vi.fn(async () => {});
  let workflows = options.workflows ?? [];
  const changed: (() => void)[] = [];
  const service = new ChannelsService({
    channels: async () => (await agents.view()).channels,
    checkChannel: (name, channel) => agents.checkChannel(name, channel),
    setChannel: (name, channel) => agents.setChannel(name, channel, { owns: true }),
    workflows: async () => workflows,
    onChange: (listener) => {
      agents.onChange(listener);
      changed.push(listener);
    },
    vault: () => vault,
    transport: { post },
    mail: options.mail ?? { send },
    now: () => 1000,
  });
  const setWorkflows = (next: typeof workflows) => {
    workflows = next;
    changed.forEach((l) => l());
  };
  return { agents, vault, post, send, service, setWorkflows };
}

const SLACK = { name: 'Engineering', kind: 'slack' };
const MAIL = { name: 'On call', kind: 'email', to: ['oncall@example.org', 'lead@example.org'], from: 'kestrel@example.org', host: 'smtp.example.org', security: 'starttls', port: 587 };

describe('saving a channel', () => {
  it('works with Factories off, keeps the typed address in Vault before the channel names it, and never in the channel', async () => {
    const { agents, vault, service } = setup();
    expect((await agents.view()).factories).toBe(false);
    const view = await service.save('Engineering', { channel: SLACK, value: 'https://hooks.slack.example/T1/B2/abc' });
    expect(vault.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'notify-channel-engineering', value: 'https://hooks.slack.example/T1/B2/abc', projects: [] }));
    expect(view.rows.map((r) => [r.name, r.status])).toEqual([['Kestrel', { ready: true }], ['Engineering', { ready: true }]]);
    expect(JSON.stringify((await agents.view()).channels)).not.toContain('hooks.slack');
    // Saving again with a new address replaces the one in Vault; saving with nothing typed keeps it.
    await service.save('engineering', { channel: SLACK, value: 'https://hooks.slack.example/new' });
    expect(vault.change).toHaveBeenCalledWith('v1', { revision: 1, rotate: { replacement: { format: 'Text', value: 'https://hooks.slack.example/new' }, access: ['here', 'mini'] } });
    await service.save('Engineering', { channel: SLACK });
    expect(vault.items).toHaveLength(1);
  });

  it('gives the secret it makes to every computer of the account, and holds its id as the channel’s own', async () => {
    const { agents, vault, service } = setup();
    await service.save('Engineering', { channel: SLACK, value: 'https://hooks.slack.example/T1/B2/abc' });
    expect(vault.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'notify-channel-engineering', access: ['here', 'mini'] }));
    expect(vault.change).not.toHaveBeenCalled();
    expect((await agents.view()).channels).toEqual([{ ...SLACK, secret: 'notify-channel-engineering', secretId: 'v1' }]);
    // Entering it again puts the new value and every computer in one write: no computer is given the old value.
    vault.items[0]!.access = ['here'];
    await service.save('Engineering', { channel: SLACK, value: 'https://hooks.slack.example/again' });
    expect(vault.change).toHaveBeenCalledTimes(1);
    expect(vault.items[0]).toMatchObject({ access: ['here', 'mini'], value: 'https://hooks.slack.example/again' });
    // Saving with nothing typed leaves Vault alone.
    await service.save('Engineering', { channel: SLACK });
    expect(vault.change).toHaveBeenCalledTimes(1);
  });

  it('keeps the old value and access set when the write is refused', async () => {
    const { vault, service } = setup();
    await service.save('Engineering', { channel: SLACK, value: 'https://hooks.slack.example/old' });
    vault.items[0]!.access = ['here'];
    vi.mocked(vault.change).mockRejectedValueOnce(new Error('A selected computer is no longer trusted.'));
    await expect(service.save('Engineering', { channel: SLACK, value: 'https://hooks.slack.example/new' })).rejects.toThrow(/no longer trusted/);
    expect(vault.items[0]).toMatchObject({ value: 'https://hooks.slack.example/old', access: ['here'], revision: 1 });
  });

  it('owns a secret by its id, whatever its name or label in Vault says', async () => {
    const { agents, vault, service } = setup();
    // A secret the user made, even one labelled as a channel's, is never replaced or widened: the channel gets its own.
    vault.items.push({ id: 'mine', name: 'notify-channel-engineering', revision: 1, projects: [], value: 'https://hooks.example/team', access: ['here'], displayName: 'Notify channel: Engineering' });
    await service.save('Engineering', { channel: SLACK, value: 'https://hooks.example/new' });
    expect(vault.items.find((i) => i.id === 'mine')).toMatchObject({ access: ['here'], value: 'https://hooks.example/team', revision: 1 });
    expect((await agents.view()).channels[0]).toMatchObject({ secret: 'notify-channel-engineering-2', secretId: 'v2' });
    // Renamed and relabelled in Vault, the channel's own secret is still its own, and the channel follows its name.
    Object.assign(vault.items[1]!, { name: 'renamed-hook', displayName: undefined });
    await service.save('Engineering', { channel: SLACK, value: 'https://hooks.example/again' });
    expect(vault.items[1]).toMatchObject({ value: 'https://hooks.example/again', access: ['here', 'mini'] });
    expect((await agents.view()).channels[0]).toMatchObject({ secret: 'renamed-hook', secretId: 'v2' });
  });

  it("never touches a secret it named for another channel or one a channel from before shares", async () => {
    const { agents, vault, service } = setup();
    // "Ops!" and "ops" fold to the same name: each gets a secret of its own.
    await service.save('Ops!', { channel: { ...SLACK, name: 'Ops!' }, value: 'https://hooks.example/ops' });
    await service.save('ops', { channel: { ...SLACK, name: 'ops' }, value: 'https://hooks.example/other' });
    expect(vault.items.map((i) => [i.name, i.value])).toEqual([['notify-channel-ops', 'https://hooks.example/ops'], ['notify-channel-ops-2', 'https://hooks.example/other']]);
    // A channel from before names a shared secret and holds no id: entering its address makes it one of its own.
    vault.items.push({ id: 'shared', name: 'team-hook', revision: 1, projects: [], value: 'https://hooks.example/team', access: ['here'] });
    await agents.setChannel('Deploys', { name: 'Deploys', kind: 'slack', secret: 'team-hook' });
    await service.save('Deploys', { channel: { ...SLACK, name: 'Deploys' }, value: 'https://hooks.example/deploys' });
    expect(vault.items.find((i) => i.id === 'shared')).toMatchObject({ access: ['here'], value: 'https://hooks.example/team' });
    expect((await agents.view()).channels.find((c) => c.name === 'Deploys')).toMatchObject({ secret: 'notify-channel-deploys' });
    // A draft cannot claim a secret: an id sent for a saved channel is ignored.
    await service.save('Deploys', { channel: { ...SLACK, name: 'Deploys', secretId: 'shared' } as never, value: 'https://hooks.example/x' });
    expect(vault.items.find((i) => i.id === 'shared')).toMatchObject({ value: 'https://hooks.example/team' });
  });

  it('reads a channel’s own secret by its id, so a rename in Vault or another secret taking the name changes nothing', async () => {
    const { vault, service, post } = setup();
    await service.save('Engineering', { channel: SLACK, value: 'https://hooks.example/own' });
    // Renamed in Vault, and a secret the user made takes the old name.
    vault.items[0]!.name = 'renamed-hook';
    vault.items.push({ id: 'other', name: 'notify-channel-engineering', revision: 1, projects: [], value: 'https://hooks.example/other', access: ['here'] });
    expect((await service.view()).rows[1]).toMatchObject({ name: 'Engineering', status: { ready: true } });
    await service.test({ name: 'Engineering' });
    expect(post).toHaveBeenLastCalledWith('https://hooks.example/own', expect.anything());
    expect(post).not.toHaveBeenCalledWith('https://hooks.example/other', expect.anything());
    // Gone from Vault, it needs its address again: the other secret's name is never used in its place.
    vault.items.splice(0, 1);
    expect((await service.view()).rows[1]).toMatchObject({ status: { ready: false, needs: 'Needs address' } });
  });

  it('never takes a secret id from a draft for a new channel, with a value or without one', async () => {
    const { agents, vault, service } = setup();
    vault.items.push({ id: 'shared', name: 'team-hook', revision: 1, projects: [], value: 'https://hooks.example/team', access: ['here'] });
    const claim = { ...SLACK, name: 'Claim', secret: 'team-hook', secretId: 'shared' } as never;
    // Made with a value: a new secret of its own, the claimed one left as it was.
    await service.save('Claim', { channel: claim, value: 'https://hooks.example/claim' });
    expect(vault.items.find((i) => i.id === 'shared')).toMatchObject({ value: 'https://hooks.example/team', access: ['here'], revision: 1 });
    expect((await agents.view()).channels.find((c) => c.name === 'Claim')).toMatchObject({ secret: 'notify-channel-claim', secretId: 'v2' });
    // Saved without a value (as an Undo would be): the id is not stored, so a later save cannot use it either.
    await service.save('Plant', { channel: { ...SLACK, name: 'Plant', secret: 'team-hook', secretId: 'shared' } as never });
    expect((await agents.view()).channels.find((c) => c.name === 'Plant')).toEqual({ ...SLACK, name: 'Plant', secret: 'team-hook' });
    await service.save('Plant', { channel: { ...SLACK, name: 'Plant' }, value: 'https://hooks.example/plant' });
    expect(vault.items.find((i) => i.id === 'shared')).toMatchObject({ value: 'https://hooks.example/team', access: ['here'], revision: 1 });
    // The older route never stores an id it is sent, and keeps the stored one while the channel names the same secret.
    await agentsRoute(['', 'agent-book', 'channels', 'Plant'], 'PUT', async () => ({ channel: { ...SLACK, name: 'Plant', secret: 'team-hook', secretId: 'shared' } }), agents);
    expect((await agents.view()).channels.find((c) => c.name === 'Plant')).toEqual({ ...SLACK, name: 'Plant', secret: 'team-hook' });
    const own = (await agents.view()).channels.find((c) => c.name === 'Claim')!;
    await agentsRoute(['', 'agent-book', 'channels', 'Claim'], 'PUT', async () => ({ channel: { ...own, secretId: 'shared' } }), agents);
    expect((await agents.view()).channels.find((c) => c.name === 'Claim')).toMatchObject({ secretId: 'v2' });
  });

  it('refuses a new channel with no secret, a webhook address that is not https, Kestrel, a rename and a change of kind', async () => {
    const { service, vault } = setup();
    await expect(service.save('Engineering', { channel: SLACK })).rejects.toThrow('Enter an HTTPS webhook address.');
    await expect(service.save('Engineering', { channel: SLACK, value: 'http://hooks.example' })).rejects.toThrow('Enter an HTTPS webhook address.');
    await expect(service.save('On call', { channel: MAIL })).rejects.toThrow('Enter the mail password.');
    await expect(service.save('Kestrel', { channel: { ...SLACK, name: 'Kestrel' }, value: 'https://x.example' })).rejects.toThrow(/built in/);
    await service.save('Engineering', { channel: SLACK, value: 'https://hooks.example/a' });
    await expect(service.save('Engineering', { channel: { ...SLACK, name: 'Eng' } })).rejects.toThrow(/keeps its name/);
    await expect(service.save('Engineering', { channel: { ...SLACK, kind: 'teams' } })).rejects.toThrow(/keeps how it sends/);
    expect(vault.create).toHaveBeenCalledTimes(1);
  });

  it('saves an email channel with its server settings; the password only in Vault', async () => {
    const { agents, service, vault } = setup();
    await service.save('On call', { channel: MAIL, value: 'app-password-1' });
    expect((await agents.view()).channels).toEqual([{ ...MAIL, secret: 'notify-channel-on-call', secretId: 'v1' }]);
    expect(vault.items[0]!.value).toBe('app-password-1');
  });

  it('is saved by the agents’ book route with Factories off, and a channel saved before stays listed', async () => {
    const { agents, service } = setup();
    // A channel saved before this change, a field of the agents' book, naming a Vault secret the user made.
    await agents.setChannel('Ops', { name: 'Ops', kind: 'webhook', secret: 'ops-hook' });
    await agentsRoute(['', 'agent-book', 'channels', 'Deploy log'], 'PUT', async () => ({ channel: { name: 'Deploy log', kind: 'webhook', secret: 'deploy-hook' } }), agents);
    const view = (await channelsRoute(['', 'notify-channels'], 'GET', async () => ({}), service))!.body as Awaited<ReturnType<ChannelsService['view']>>;
    expect(view.rows.map((r) => r.name)).toEqual(['Kestrel', 'Deploy log', 'Ops']);
  });
});

describe('a PagerDuty channel', () => {
  const PAGER = { name: 'Pager', kind: 'pagerduty', region: 'eu' };
  const KEY = 'abcd1234'.repeat(4);

  it('keeps the integration key in Vault for every computer, and the region in the channel, through a stored round trip', async () => {
    const { agents, vault, service } = setup();
    await service.save('Pager', { channel: PAGER, value: ` ${KEY} ` });
    expect(vault.items[0]).toMatchObject({ name: 'notify-channel-pager', value: KEY, access: ['here', 'mini'] });
    expect((await agents.view()).channels).toEqual([{ ...PAGER, secret: 'notify-channel-pager', secretId: 'v1' }]);
    expect(JSON.stringify([await service.view(), await agents.book.book()])).not.toContain(KEY);
    await service.save('Pager', { channel: { ...PAGER, region: 'us' } });
    expect((await agents.view()).channels[0]).toMatchObject({ region: 'us', secretId: 'v1' });
  });

  it('refuses a key that is not one, no region, and a region on another kind; says what it needs when it cannot be read', async () => {
    const { service } = setup({ vault: fakeVault(new Set(['notify-channel-pager'])) });
    for (const value of [undefined, 'https://hooks.example.org/a', KEY.slice(1), `${KEY}0`]) await expect(service.save('Pager', { channel: PAGER, value })).rejects.toThrow(/integration key: 32 letters and digits/);
    await expect(service.save('Pager', { channel: { name: 'Pager', kind: 'pagerduty' }, value: KEY })).rejects.toThrow(/service region: US or EU/);
    await expect(service.save('Pager', { channel: { ...PAGER, region: 'events.example.org' }, value: KEY })).rejects.toThrow(/service region/);
    await expect(service.save('Engineering', { channel: { ...SLACK, region: 'us' }, value: 'https://hooks.example.org/a' })).rejects.toThrow(/Only a PagerDuty channel/);
    const view = await service.save('Pager', { channel: PAGER, value: KEY });
    expect(view.rows[1]!.status).toMatchObject({ ready: false, needs: 'Needs integration key' });
  });

  it('tests a draft with the key just typed and stores nothing', async () => {
    const { agents, vault, service, post } = setup();
    expect((await service.test({ channel: PAGER, value: KEY })).result.ok).toBe(true);
    expect(post.mock.calls.map(([url, body]: unknown[]) => [url, (body as { event_action: string }).event_action])).toEqual([['https://events.eu.pagerduty.com/v2/enqueue', 'trigger'], ['https://events.eu.pagerduty.com/v2/enqueue', 'resolve']]);
    expect(vault.create).not.toHaveBeenCalled();
    expect((await agents.view()).channels).toEqual([]);
  });
});

it('says where a typed secret was kept when another save takes the last place first', async () => {
  const { agents, vault, service } = setup();
  for (let n = 1; n < CHANNELS_MAX; n++) await agents.setChannel(`Hook ${n}`, { name: `Hook ${n}`, kind: 'webhook', secret: 'hook' });
  const saves = await Promise.allSettled(['First', 'Second'].map((name) => service.save(name, { channel: { name, kind: 'slack' }, value: `https://hooks.example/${name}` })));
  const refused = saves.filter((s) => s.status === 'rejected');
  expect(refused).toHaveLength(1);
  const names = (await agents.view()).channels.map((c) => c.secret);
  const left = vault.items.filter((i) => !names.includes(i.name));
  expect(left).toHaveLength(1);
  const { message } = (refused[0] as PromiseRejectedResult).reason as Error;
  expect(message).toMatch(/at most/);
  expect(message).toContain(`"${left[0]!.name}"`);
  expect(message).toMatch(/Settings → Vault/);
  expect(message).not.toContain('hooks.example');
});

it('puts nothing in Vault for a channel past the account’s limit, and still saves one it has', async () => {
  const { agents, vault, service } = setup();
  for (let n = 0; n < CHANNELS_MAX; n++) await agents.setChannel(`Hook ${n}`, { name: `Hook ${n}`, kind: 'webhook', secret: 'hook' });
  await expect(service.save('Engineering', { channel: SLACK, value: 'https://hooks.example/a' })).rejects.toThrow(/at most/);
  expect(vault.create).not.toHaveBeenCalled();
  await service.save('Hook 0', { channel: { name: 'Hook 0', kind: 'webhook' }, value: 'https://hooks.example/a' });
  expect(vault.create).toHaveBeenCalledTimes(1);
});

describe('a channel of a kind this Kestrel does not know', () => {
  const NEWER = { name: 'Future', kind: 'carrier-pigeon', secret: 'coop', loft: { row: 3 } };

  it('is kept as it is, not listed, and neither replaced nor removed here', async () => {
    const { agents, vault, service } = setup();
    await agents.book.set({ 'ch|future': NEWER });
    await service.save('Engineering', { channel: SLACK, value: 'https://hooks.example/a' });
    expect((await service.view()).rows.map((r) => r.name)).toEqual(['Kestrel', 'Engineering']);
    await expect(service.save('Future', { channel: { ...SLACK, name: 'future' }, value: 'https://hooks.example/b' })).rejects.toThrow(/newer version of Kestrel/);
    // Refused before Vault: only Engineering's secret was ever made or given to another computer.
    expect(vault.create).toHaveBeenCalledTimes(1);
    expect(vault.change).not.toHaveBeenCalled();
    await expect(agents.setChannel('Future', null)).rejects.toThrow(/newer version of Kestrel/);
    expect((await agents.book.book())['ch|future']![1]).toEqual(NEWER);
  });
});

describe('a channel this computer cannot read', () => {
  it('says what it needs and why, and a test says the same instead of failing oddly', async () => {
    const vault = fakeVault(new Set(['notify-channel-on-call']));
    const { service } = setup({ vault });
    const view = await service.save('On call', { channel: MAIL, value: 'pw' });
    const row = view.rows.find((r) => r.name === 'On call')!;
    expect(row.status).toMatchObject({ ready: false, needs: 'Needs password' });
    expect(row.status.ready ? '' : row.status.why).toMatch(/Settings → Vault/);
    const { result } = await service.test({ name: 'On call' });
    expect(result).toMatchObject({ ok: false, title: 'Needs password.' });
  });

  it('marks an email channel from before the server settings ready only when its secret is an smtp address', async () => {
    const vault = fakeVault();
    vault.items.push({ id: 'old', name: 'smtp', revision: 1, projects: [], access: ['here'], value: 'smtps://me%40example.org:pw@mail.example.org' });
    const { agents, service, send } = setup({ vault });
    await agents.setChannel('Old', { name: 'Old', kind: 'email', secret: 'smtp', to: ['a@example.org'], from: 'me@example.org' });
    expect((await service.view()).rows[1]!.status).toEqual({ ready: true });
    await service.test({ name: 'Old' });
    expect(send).toHaveBeenCalledWith({ host: 'mail.example.org', port: 465, security: 'tls', user: 'me@example.org', password: 'pw' }, expect.objectContaining({ to: ['a@example.org'] }));
    vault.items[0]!.value = 'not an address';
    expect((await service.view()).rows[1]!.status).toMatchObject({ ready: false, needs: 'Needs mail server' });
  });
});

describe('Send test', () => {
  it('tests a draft with the values typed, by the step’s own path, and stores nothing', async () => {
    const { service, send, vault, agents } = setup();
    const { result } = await service.test({ channel: { ...MAIL, user: 'relay-user' }, value: 'typed-password' });
    expect(send).toHaveBeenCalledWith({ host: 'smtp.example.org', port: 587, security: 'starttls', user: 'relay-user', password: 'typed-password' }, { from: 'kestrel@example.org', to: MAIL.to, subject: 'Kestrel test message', text: expect.stringContaining('test message') });
    expect(result).toEqual({ ok: true, title: 'Test accepted by the mail server.', detail: 'Missing? Check spam.' });
    expect(vault.create).not.toHaveBeenCalled();
    expect((await agents.view()).channels).toEqual([]);
  });

  it('uses the saved password for a draft of a saved channel when nothing was typed, and words a failure for a person', async () => {
    const auth = Object.assign(new Error('Invalid login: 535 5.7.8 secret-password rejected'), { code: 'EAUTH', responseCode: 535, response: '535 secret-password' });
    const mail: MailTransport = { send: vi.fn(async () => { throw auth; }) };
    const { service } = setup({ mail });
    await service.save('On call', { channel: MAIL, value: 'secret-password' });
    const { result } = await service.test({ channel: { ...MAIL, port: 2525 }, original: 'On call' });
    expect(mail.send).toHaveBeenCalledWith(expect.objectContaining({ port: 2525, password: 'secret-password' }), expect.anything());
    expect(result).toEqual({ ok: false, title: 'The mail server rejected the sign-in.', detail: 'Check the username under Server settings and replace the password. Your provider may require an app password.' });
    expect(JSON.stringify(result)).not.toContain('secret-password');
  });

  it('tests a webhook and says what its answer means, never its address', async () => {
    const { service, post } = setup();
    await service.save('Engineering', { channel: SLACK, value: 'https://hooks.slack.example/T1/secret' });
    expect((await service.test({ name: 'Engineering' })).result).toEqual({ ok: true, title: 'Test accepted.' });
    expect(post).toHaveBeenCalledWith('https://hooks.slack.example/T1/secret', { text: expect.stringContaining('test message') });
    const { PostFailure } = await import('../workflows/notify-send.ts');
    post.mockRejectedValueOnce(new PostFailure(404));
    const failed = (await service.test({ name: 'Engineering' })).result;
    expect(failed).toMatchObject({ ok: false, title: 'Engineering did not find the address.' });
    expect(JSON.stringify(failed)).not.toContain('secret');
  });

  it('tells Kestrel’s own test once through notificationsOf, as a workflow’s notify stage would', async () => {
    const { service } = setup();
    const { result, view } = await service.test({ name: 'Kestrel' });
    expect(result).toEqual({ ok: true, title: 'Test sent.', detail: 'Not shown? Turn on desktop notifications.' });
    expect(view.tests).toHaveLength(1);
    const now = { sessions: [], links: [], pullRequests: new Map(), reviewRequests: { requests: [], unread: [] }, tickets: { tickets: [], unread: [], sources: [], settings: { on: false, off: [], show: 'page' } }, channelTests: view.tests } as unknown as Parameters<typeof notificationsOf>[1];
    const first = notificationsOf({ sessions: null, requests: null, tickets: null, checks: null }, now, DEFAULT_NOTIFY, { focused: false, openSessionId: null });
    expect(first.events).toEqual([expect.objectContaining({ kind: 'workflow', title: CHANNEL_TEST_TITLE })]);
    expect(notificationsOf(first.seen, now, DEFAULT_NOTIFY, { focused: false, openSessionId: null }).events).toEqual([]);
    expect(notificationsOf({ sessions: null, requests: null, tickets: null, checks: null }, now, { ...DEFAULT_NOTIFY, events: { ...DEFAULT_NOTIFY.events, workflow: false } }, { focused: false, openSessionId: null }).events).toEqual([]);
  });
});

describe('which workflows use a channel, and removing one', () => {
  const notify = (channel: string) => ({ does: { action: 'notify', channel } });

  it('lists the saved workflows that name each channel, worked out again when the workflows change', async () => {
    const { service, setWorkflows } = setup({ workflows: [{ def: { name: 'Ship release', stages: { a: notify('engineering'), b: notify('Kestrel') } } }, { def: { name: 'Build and test', stages: { a: notify('Engineering'), b: { does: { role: 'build' } } } } }] });
    await service.save('Engineering', { channel: SLACK, value: 'https://hooks.example/a' });
    let view = await service.view();
    expect(view.rows.map((r) => [r.name, r.workflows])).toEqual([['Kestrel', ['Ship release']], ['Engineering', ['Build and test', 'Ship release']]]);
    setWorkflows([]);
    view = await service.view();
    expect(view.rows[1]!.workflows).toEqual([]);
  });

  it('removes a channel and keeps its Vault secret, so Undo saves it back as it was; Kestrel is never removed', async () => {
    const { agents, service, vault } = setup();
    await service.save('Engineering', { channel: SLACK, value: 'https://hooks.example/a' });
    const { view, removed } = await service.remove('engineering');
    expect(view.rows.map((r) => r.name)).toEqual(['Kestrel']);
    expect(vault.items).toHaveLength(1);
    const back = await service.save(removed.name, { channel: removed });
    expect(back.rows[1]).toMatchObject({ name: 'Engineering', status: { ready: true } });
    // The Undo gets back the secret this server recorded as the channel's own, so entering it again rotates that one.
    expect((await agents.view()).channels[0]).toMatchObject({ secretId: 'v1' });
    await service.save('Engineering', { channel: SLACK, value: 'https://hooks.example/b' });
    expect(vault.items).toHaveLength(1);
    expect(vault.items[0]).toMatchObject({ value: 'https://hooks.example/b' });
    await expect(service.remove('Kestrel')).rejects.toThrow(/built in/);
    await expect(service.remove('Nowhere')).rejects.toThrow(/no channel/);
  });

  it('keeps names only in the book even when restored by hand', async () => {
    const { agents } = setup();
    expect(() => bookWithChannel({}, 'x', null, 1)).not.toThrow();
    await expect(agents.setChannel('Leak', { name: 'Leak', kind: 'webhook', secret: `glpat-${'ABCDEFGHIJK'.repeat(2)}` })).rejects.toThrow(/names only/);
  });
});
