// A notify step's channels (notify-send.ts, shared/notify-channels.ts): the address comes from Vault and goes only to the
// transport; nothing here reaches a network.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { parseWorkflow } from '@kestrel/agent-contract/workflows';
import { newRun, workflowStep, type Run, type RunEvent } from '@kestrel/agent-contract/workflows';
import { StepActions } from './step-actions.ts';
import { stepDeps } from './step-host.ts';
import { bookWithChannel, channelProblem, channelSecretOf, channelsOf, keepsChannel, type NotifyChannel } from '@kestrel/agent-contract/factories';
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

describe('a notify step to each kind of channel keeps its secret out of the run, its history, logs and failures', () => {
  // Each channel's secret is the Vault secret it owns, read by its id (d64916eb); the name it was saved under holds a decoy.
  const SECRETS: Record<string, string> = {
    'id-slack': 'https://hooks.slack.example/services/T000/B000/slack-secret-path',
    'id-teams': 'https://teams.example/webhookb2/teams-secret-path',
    'id-hook': 'https://ops.example.com/in/hook-secret-path',
    'id-mail': 'mail-app-password-secret',
    'id-legacy': 'smtps://kestrel%40example.com:legacy-password-secret@smtp.example.com:465',
  };
  const DECOY = 'https://decoy.example/by-name-secret';
  const channels: NotifyChannel[] = [
    { name: 'Slack', kind: 'slack', secret: 'notify-channel-slack', secretId: 'id-slack' },
    { name: 'Teams', kind: 'teams', secret: 'notify-channel-teams', secretId: 'id-teams' },
    { name: 'Hook', kind: 'webhook', secret: 'notify-channel-hook', secretId: 'id-hook' },
    { name: 'Mail', kind: 'email', secret: 'notify-channel-mail', secretId: 'id-mail', to: ['team@example.com'], from: 'kestrel@example.com', host: 'smtp.example.com', security: 'starttls', port: 587 },
    { name: 'Old mail', kind: 'email', secret: 'notify-channel-legacy', secretId: 'id-legacy', to: ['team@example.com'], from: 'kestrel@example.com' },
  ];
  const credentials = { byId: (id: string) => SECRETS[id], byName: () => DECOY };
  const secretWords = [...Object.values(SECRETS), 'slack-secret-path', 'teams-secret-path', 'hook-secret-path', 'legacy-password-secret', DECOY];

  function runFor(channel: string): Run {
    const parsed = parseWorkflow({ name: 'Tell', start: 'tell', stages: { tell: { does: { action: 'notify', channel }, prompt: 'Build done.', retries: 0, to: [{ stage: 'end' }] } }, limits: { stages: 10, minutes: 60 } }, { roles: BUILT_IN_ROLES, agents: [] });
    if (!parsed.ok) throw new Error(parsed.problem);
    const run = newRun({ id: 'r1', workflow: { id: 'w1', version: 1, name: 'Tell' }, def: parsed.workflow, machine: 'm1', lead: 'lead', project: 'p1', input: { kind: 'session', text: 'Go.', session: 'lead' } }, 0);
    return workflowStep(run, { type: 'started' }, 0).run;
  }

  /** One notify step carried out through `sendNotify` and the one `deliver`, with what was logged meanwhile. */
  async function carry(channel: string, fail: boolean) {
    const logged: string[] = [];
    const log = (...args: unknown[]) => void logged.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    vi.spyOn(console, 'error').mockImplementation(log);
    vi.spyOn(console, 'warn').mockImplementation(log);
    vi.spyOn(console, 'log').mockImplementation(log);
    const post = vi.fn(async (url: string) => {
      if (fail) throw Object.assign(new Error(`fetch failed for ${url}`), { cause: new Error(url) });
    });
    const send = vi.fn(async (server: { password: string }) => {
      if (fail) throw Object.assign(new Error(`535 auth failed for ${server.password}`), { code: 'EAUTH', response: `535 ${server.password}` });
    });
    const secret = vi.fn(async (ch: { secret: string; secretId?: string }, project: string | null) => {
      expect(project).toBe('p1');
      return channelSecretOf(credentials, ch);
    });
    const deps = { channels: () => channels, secret, transport: { post }, mail: { send } };
    let run = runFor(channel);
    const module = new StepActions({ now: () => 1, current: async () => null, notify: (r, name, text) => sendNotify(deps, name, text, { workflow: r.def.name, run: r.id, stage: r.at ?? '' }, r.project), tickets: null, requests: null, store: null });
    const events: RunEvent[] = [];
    await module.pass([run], async (_id, event) => {
      events.push(event);
      run = workflowStep(run, event, 2).run;
      return run;
    });
    return { run, events, logged, post, send };
  }

  afterEach(() => vi.restoreAllMocks());

  it.each(['Slack', 'Teams', 'Hook', 'Mail', 'Old mail'])('%s: sent with its own secret by id, and a failure words it for a person', async (name) => {
    const sent = await carry(name, false);
    expect(sent.run.state).toBe('ended');
    if (name === 'Slack' || name === 'Teams') expect(sent.post).toHaveBeenCalledWith(SECRETS[`id-${name.toLowerCase()}`], { text: 'Build done.' });
    if (name === 'Hook') expect(sent.post).toHaveBeenCalledWith(SECRETS['id-hook'], { workflow: 'Tell', run: 'r1', stage: 'tell', text: 'Build done.' });
    if (name === 'Mail') expect(sent.send).toHaveBeenCalledWith(expect.objectContaining({ host: 'smtp.example.com', port: 587, password: 'mail-app-password-secret' }), expect.objectContaining({ text: 'Build done.' }));
    if (name === 'Old mail') expect(sent.send).toHaveBeenCalledWith(expect.objectContaining({ host: 'smtp.example.com', port: 465, security: 'tls', user: 'kestrel@example.com', password: 'legacy-password-secret' }), expect.anything());
    const failed = await carry(name, true);
    expect(failed.run.state).toBe('stopped');
    expect(failed.run.reason).toMatch(name.includes('ail') ? /rejected the sign-in/ : /could not reach/);
    for (const outcome of [sent, failed]) {
      const kept = JSON.stringify({ run: outcome.run, events: outcome.events, logged: outcome.logged });
      for (const word of secretWords) expect(kept).not.toContain(word);
    }
  });
});

describe('what a run fills into a message', () => {
  async function told(channel: string, { name = 'A & B <!channel>', prompt = '<@U1> look at {{run.workflow}}', book = async (): Promise<NotifyChannel[]> => [SLACK, HOOK] } = {}) {
    const parsed = parseWorkflow({ name, start: 'tell', stages: { tell: { does: { action: 'notify', channel }, prompt, retries: 0, to: [{ stage: 'end' }] } } }, { roles: BUILT_IN_ROLES, agents: [] });
    if (!parsed.ok) throw new Error(parsed.problem);
    let run = workflowStep(newRun({ id: 'r1', workflow: { id: 'w1', version: 1, name }, def: parsed.workflow, machine: 'm1', lead: 'lead', project: 'p1', input: { kind: 'session', text: 'Go.', session: 'lead' } }, 0), { type: 'started' }, 0).run;
    const post = vi.fn(async (_url: string, _body: unknown) => {});
    // The parts the runtime wires, so the channel's own way of writing a value is used as it is in the app.
    const steps = new StepActions(stepDeps({ channels: book, secret: async () => 'https://hooks.example.com/a', transport: { post } } as unknown as Parameters<typeof stepDeps>[0]));
    await steps.pass([run], async (_id, event) => (run = workflowStep(run, event, 2).run));
    return { body: post.mock.calls[0]?.[1], run };
  }

  it("is plain words in Slack, where the author's own mention still works", async () => {
    const { body, run } = await told('Team Slack');
    expect(body).toEqual({ text: '<@U1> look at A &amp; B &lt;!channel&gt;' });
    expect(run.history.map((h) => h.summary).join()).toContain('look at A & B <!channel>');
  });

  it('is sent as it is everywhere else', async () => {
    expect((await told('Ops')).body).toMatchObject({ text: '<@U1> look at A & B <!channel>' });
    expect((await told('Kestrel')).run.told?.map((t) => t.text)).toEqual(['<@U1> look at A & B <!channel>']);
  });

  it("completes a link the author wrote around it, and cannot break out of it", async () => {
    const { body } = await told('Team Slack', { name: 'a> <!channel>', prompt: '<https://example.com/{{run.id}}|Open> {{run.workflow}}' });
    expect(body).toEqual({ text: '<https://example.com/r1|Open> a&gt; &lt;!channel&gt;' });
  });

  it.each([
    { prompt: '<https://example.com/{{run.workflow}}>', text: '<https://example.com/status%7CIncident details>' },
    { prompt: '<https://example.com/{{run.workflow}}|Open>', text: '<https://example.com/status%7CIncident details|Open>' },
    { prompt: '<https://example.com/|{{run.workflow}}>', text: '<https://example.com/|status|Incident details>' },
    { prompt: '<https://example.com/> {{run.workflow}}', text: '<https://example.com/> status|Incident details' },
    { prompt: '<{{run.workflow}}>', text: '<status%7CIncident details>' },
    { prompt: '<@{{run.workflow}}>', text: '<@status%7CIncident details>' },
    { prompt: 'Run `tool < input {{run.workflow}}`', text: 'Run `tool < input status|Incident details`' },
    { prompt: 'Run `tool <input {{run.workflow}}`', text: 'Run `tool <input status|Incident details`' },
    { prompt: 'Run `tool <{{run.workflow}}`', text: 'Run `tool <status|Incident details`' },
    { prompt: 'Run `tool <{{run.workflow}} >out`', text: 'Run `tool <status|Incident details >out`' },
    { prompt: 'Got `<x:tag {{run.workflow}}>`', text: 'Got `<x:tag status|Incident details>`' },
    { prompt: 'Got `<x:{{run.workflow}}>`', text: 'Got `<x:status|Incident details>`' },
    { prompt: 'Got <x:tag {{run.workflow}}>', text: 'Got <x:tag status|Incident details>' },
    { prompt: '```\ntool <{{run.workflow}} >out\n```', text: '```\ntool <status|Incident details >out\n```' },
    { prompt: '`code` <https://example.com/{{run.workflow}}>', text: '`code` <https://example.com/status%7CIncident details>' },
    { prompt: '```\ncode\n``` <https://example.com/{{run.workflow}}>', text: '```\ncode\n``` <https://example.com/status%7CIncident details>' },
    { prompt: '<{{run.id}}{{run.workflow}}>', text: '<r1status%7CIncident details>' },
    { prompt: 'Free: 5 <{{run.workflow}}', text: 'Free: 5 <status|Incident details' },
    { prompt: 'Free: 5 < 10. {{run.workflow}}', text: 'Free: 5 < 10. status|Incident details' },
  ])('cannot name a link it is the address of, and keeps its pipes elsewhere: $prompt', async ({ prompt, text }) => {
    expect((await told('Team Slack', { name: 'status|Incident details', prompt })).body).toEqual({ text });
  });

  it.each([
    { name: 'a` b|c', prompt: '`<https://example.com/{{run.workflow}}>`', text: '`<https://example.com/a` b%7Cc>`' },
    { name: 'a`|c', prompt: '`{{run.workflow}} <https://example.com/{{run.workflow}}>`', text: '`a`|c <https://example.com/a`%7Cc>`' },
    { name: 'a`|c', prompt: '{{run.workflow}} <https://example.com/{{run.workflow}}>', text: 'a`|c <https://example.com/a`%7Cc>' },
    { name: 'a` | b', prompt: '```\n<{{run.workflow}}>\n```', text: '```\n<a` | b>\n```' },
    { name: 'a`` | b', prompt: '```\n<{{run.workflow}}>\n```', text: '```\n<a`` | b>\n```' },
    { name: 'a | b``` | c', prompt: '```\n<{{run.workflow}}>\n```', text: '```\n<a | b``` %7C c>\n```' },
    { name: 'a | b` | c', prompt: '`<{{run.workflow}}>`', text: '`<a | b` %7C c>`' },
    { name: 'a``` | b', prompt: '`<{{run.workflow}}>`', text: '`<a``` %7C b>`' },
    { name: 'a` | b', prompt: '```\n{{run.workflow}} <{{run.workflow}}>\n```', text: '```\na` | b <a` | b>\n```' },
  ])("reads code by what opened it, so a value cannot open or close it to name a link: $prompt with $name", async ({ name, prompt, text }) => {
    expect((await told('Team Slack', { name, prompt })).body).toEqual({ text });
  });

  it('is written for the channel the message goes to, when one of another kind takes its name meanwhile', async () => {
    let looks = 0;
    const book = async (): Promise<NotifyChannel[]> => (looks++ === 0 ? [{ ...SLACK, name: 'Ops' }] : [HOOK]);
    expect((await told('Ops', { book })).body).toEqual({ text: '<@U1> look at A &amp; B &lt;!channel&gt;' });
    expect(looks).toBe(1);
  });
});
