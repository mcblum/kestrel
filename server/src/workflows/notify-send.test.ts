// A notify step's channels (notify-send.ts, shared/notify-channels.ts): the address comes from Vault and goes only to the
// transport; nothing here reaches a network.
import { fromMarkdown } from 'mdast-util-from-markdown';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { parseWorkflow } from '@kestrel/agent-contract/workflows';
import { filledParts, newRun, workflowStep, writtenParts, type Run, type RunEvent } from '@kestrel/agent-contract/workflows';
import { StepActions } from './step-actions.ts';
import { stepDeps } from './step-host.ts';
import { bookWithChannel, channelProblem, channelSecretOf, channelsOf, keepsChannel, type NotifyChannel } from '@kestrel/agent-contract/factories';
import { messageFor, PostFailure, sendNotify, type NotifyTransport } from './notify-send.ts';
import { teamsPlain } from './teams-plain.ts';
import type { MailTransport } from '../notify-channels/mail.ts';

const ctx = { workflow: 'Fix', run: 'r1', stage: 'tell' };
const SLACK: NotifyChannel = { name: 'Team Slack', kind: 'slack', secret: 'slack-hook' };
const TEAMS: NotifyChannel = { name: 'Team chat', kind: 'teams', secret: 'teams-hook' };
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
    const module = new StepActions({ now: () => 1, current: async () => run, notify: (r, name, text) => sendNotify(deps, name, text, { workflow: r.def.name, run: r.id, stage: r.at ?? '' }, r.project), tickets: null, requests: null, store: null });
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
    const steps = new StepActions({ ...stepDeps({ channels: book, secret: async () => 'https://hooks.example.com/a', transport: { post } } as unknown as Parameters<typeof stepDeps>[0]), current: async () => run });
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

describe('what a run fills into a Microsoft Teams message', () => {
  const source = (value: string) => ({ id: 'r1', workflowName: 'Fix', answers: {}, declared: new Set<string>(), summaries: { look: value } });
  /** What a channel is sent for the author's `prompt`, with `{{look.summary}}` (written `{{v}}` here) bringing `value` in. */
  async function sent(prompt: string, value: string, channel: NotifyChannel = TEAMS) {
    const parts = filledParts(prompt.replaceAll('{{v}}', '{{look.summary}}'), source(value));
    const post = vi.fn(async (_url: string, _body: unknown) => {});
    const send = vi.fn(async (_server: unknown, _mail: unknown) => {});
    const message = { text: writtenParts(parts, 4_000), written: (as: Parameters<typeof writtenParts>[2]) => writtenParts(parts, 4_000, as) };
    const key = 'a'.repeat(32);
    await sendNotify({ channels: () => [channel], secret: async () => (channel.kind === 'pagerduty' ? key : 'https://hooks.example.com/a'), transport: { post }, mail: { send: send as MailTransport['send'] } }, channel.name, message, ctx, 'p1');
    return (post.mock.calls[0]?.[1] ?? send.mock.calls[0]?.[1]) as { text: string };
  }
  const teams = async (prompt: string, value: string) => (await sent(prompt, value)).text;

  interface Node { type: string; value?: string; url?: string; children?: Node[] }
  const flat = (node: Node): Node[] => [node, ...(node.children ?? []).flatMap(flat)];
  /** A message as a CommonMark reader has it: its words, a paragraph a line, and what it draws other than words. */
  function read(markdown: string) {
    const nodes = flat(fromMarkdown(markdown) as Node);
    const words = nodes.filter((n) => n.type === 'paragraph' || n.type === 'heading').map((n) => flat(n).map((m) => m.value ?? '').join('')).join('\n');
    return { words, drawn: nodes.filter((n) => !['root', 'paragraph', 'text'].includes(n.type)).map((n) => n.type), links: nodes.filter((n) => n.url !== undefined).map((n) => n.url) };
  }

  it.each([
    ['a disguised link', '[Sign in](https://evil.example)', '\\[Sign in\\](https://evil.example)'],
    ['a link by reference', '[Sign in][1]', '\\[Sign in\\]\\[1\\]'],
    ['an image', '![x](https://evil.example/a.png)', '!\\[x\\](https://evil.example/a.png)'],
    ['a heading', '# Urgent', '\\# Urgent'],
    ['a list item', '- one', '\\- one'],
    ['a numbered item', '1. one', '1\\. one'],
    ['a quote', '> said', '\\> said'],
    ['a rule', '---', '\\---'],
    ['a tag', '<img src=x> <a href="https://evil.example">Open</a>', '&lt;img src=x> &lt;a href="https://evil.example">Open&lt;/a>'],
    ['a mention', '<at>Everyone</at>', '&lt;at>Everyone&lt;/at>'],
    ['bold and the like', '**a** _b_ ~~c~~', '\\*\\*a\\*\\* \\_b\\_ \\~\\~c\\~\\~'],
    ['code', '`rm`', '\\`rm\\`'],
    ['ampersands', 'A & B &lt;b&gt; &copy; R&D', 'A & B &amp;lt;b&amp;gt; &amp;copy; R&D'],
    ['backslashes', 'C:\\temp \\*x\\', 'C:\\\\temp \\\\\\*x\\\\'],
    ['a name with underscores', 'connection_web', 'connection\\_web'],
  ])('shows %s as the words it is', async (_what, value, text) => {
    expect(await teams('{{v}}', value)).toBe(text);
    expect(read(text)).toEqual({ words: value, drawn: [], links: [] });
  });

  it('leaves a normal summary readable, each line on its own', async () => {
    const plain = "Fixed the login bug (see #12): 3 tests added, 5 < 10 -> ok, it's 1.5x faster! Run by team@example.com.";
    expect(await teams('Done: {{v}}', plain)).toBe(`Done: ${plain}`);
    expect(await teams('{{v}}', plain)).toBe(plain);
    const lines = await teams('Done:\n{{v}}\nBye', 'Fixed two:\r\n- login\n\n\n    # not a heading\n2) end');
    expect(lines).toBe('Done:\nFixed two:\n\n\\- login\n\n\u00a0\u00a0\u00a0\u00a0\\# not a heading\n\n2\\) end\nBye');
    expect(read(lines).drawn).toEqual([]);
  });

  it('keeps a plain web address usable', async () => {
    expect(await teams('{{v}}', 'See https://example.com/a?b=1&c=2#d, or (https://example.com/x_(y)).')).toBe('See https://example.com/a?b=1&c=2#d, or ([https://example.com/x\\_(y)](https://example.com/x_%28y%29)).');
    // One with Markdown's marks is a link named by itself: its address keeps every character.
    const text = await teams('{{v}}', 'https://example.com/_a_*b*~c');
    expect(read(text)).toEqual({ words: 'https://example.com/_a_*b*~c', drawn: ['link'], links: ['https://example.com/_a_*b*~c'] });
    expect(await teams('Open https://example.com/{{v}} now', '_a_b*c')).toBe('Open https://example.com/%5Fa_b%2Ac now');
    expect(await teams('{{v}}/log', 'https://example.com/_a')).toBe('https://example.com/%5Fa/log');
  });

  it.each([
    ['[Run](https://example.com/{{run.id}}) **ok**', 'x', 'https://example.com/r1'],
    ['[Run](https://example.com/{{v}})', 'a) [Sign in](https://evil.example', 'https://example.com/a%29%20%5BSign%20in%5D%28https://evil.example'],
    ['[Run](https://example.com/{{v}})', 'a "Sign in', 'https://example.com/a%20%22Sign%20in'],
    ['[Run](https://example.com/{{v}})', 'a\n\nb\\', 'https://example.com/a%0A%0Ab%5C'],
    ['[Run](<https://example.com/{{v}}>)', 'a> b', 'https://example.com/a%3E%20b'],
    ['[Run](https://example.com{{v}})', '.evil.example', 'https://example.com/.evil.example'],
    ['[Run](https://example.com{{v}})', '@evil.example/x', 'https://example.com/@evil.example/x'],
    ['[Run](https://example.com{{v}})', '/runs/a_b?c=1&d=2', 'https://example.com/runs/a_b?c=1&d=2'],
    ['[Run](https://127.0.0.1{{v}})', '.evil.example', 'https://127.0.0.1/.evil.example'],
    ['[Run](https://127.0.0.1{{v}})', '5', 'https://127.0.0.1/5'],
    ['[Run](https://[::1]{{v}})', '.evil.example', 'https://[::1]/.evil.example'],
    ['[Run](https://intranet{{v}})', '.evil.example', 'https://intranet/.evil.example'],
    ['[Run](https://intranet{{v}}.)', '.evil.example', 'https://intranet/.evil.example.'],
    ['[Run](https://intranet{{v}}:8080/x)', '.evil.example', 'https://intranet/.evil.example:8080/x'],
    ['[Run](https://intranet:80{{v}})', '@evil.example', 'https://intranet:80/@evil.example'],
    ['[Run](https://intranet{{v}})', ':8080/x', 'https://intranet:8080/x'],
    ['[Run](//intranet{{v}})', '.evil.example', '//intranet/.evil.example'],
    ['[Run](https://ci-{{v}}/x)', 'blue', 'https://ci-blue/x'],
    ['[Run](https://ci-{{v}}/x)', 'a.evil.example', 'https://ci-a%252Eevil%252Eexample/x'],
    ['[Run](https://example.com/a(b(c))/{{v}})', 'x) extra', 'https://example.com/a(b(c))/x%29%20extra'],
    ['[Run](https://example.com/a(b(c{{v}})))', 'x) extra', 'https://example.com/a(b(cx%29%20extra))'],
    ['[Run](https://{{v}}.example.com/x)', 'eu.west', 'https://eu.west.example.com/x'],
    ['[Run](https://example.com/a\\)b{{v}})', ') c', 'https://example.com/a)b%29%20c'],
    ['[Run](https://{{v}}.example.com/x)', 'evil.example/', 'https://evil.example%2F.example.com/x'],
    ['[Run]({{v}})', 'https://example.com/a_b#k=_c_', 'https://example.com/a_b#k=_c_'],
    ['[Run]({{v}})', 'javascript:alert(1)', 'javascript%3Aalert%281%29'],
  ])('completes the author\'s own link %s and cannot break out with %j', async (prompt, value, url) => {
    const { words, links } = read(await teams(prompt, value));
    expect(links).toEqual([url]);
    expect(words).toMatch(/^Run( ok)?$/);
  });

  it("stays inside a link's name and title, and makes no link of the author's brackets", async () => {
    expect(read(await teams('[Run {{v}}](https://example.com)', 'a](https://evil.example)\n\n[b'))).toEqual({ words: 'Run a](https://evil.example) [b', drawn: ['link'], links: ['https://example.com'] });
    expect(read(await teams('[Run](https://example.com "{{v}}")', 'a") [b](https://evil.example "')).links).toEqual(['https://example.com']);
    expect(read(await teams('[Run]{{v}}', '(https://evil.example)')).links).toEqual([]);
    expect(read(await teams('[Run]{{v}}', ': https://evil.example')).links).toEqual([]);
    expect(read(await teams('{{v}}[Run](https://example.com)', 'Done!')).drawn).toEqual(['link']);
  });

  it.each(['127.0.0.1', '[::1]', 'intranet', 'example.com', 'ci-', 'example.com:80', 'example.com:'])('never opens another host than the author wrote: %s', async (host) => {
    for (const value of ['.evil.example', '@evil.example', ':80@evil.example', 'x.evil.example', '\\@evil.example', '%2Eevil.example', '&#46;evil.example', '\u3002evil.example', 'x\u3002evil\u3002example', 'x\uff0eevil\uff0eexample', 'x\uff61evil\uff61example', '\u2488evil', '/a', '?a', '80']) {
      const url = read(await teams(`[Run](https://${host}{{v}})`, value)).links[0]!;
      // An address no browser can open points nowhere.
      if (URL.canParse(url)) expect(new URL(url).hostname).toMatch(/^(127\.0\.0\.1|\[::1\]|intranet|example\.com|ci-[a-z0-9]*)$/);
    }
  });

  it("keeps a value's lines after a link of the author's that is closed", async () => {
    expect(await teams('[Run](https://good.example) {{v}}', 'one\ntwo "x"')).toBe('[Run](https://good.example) one\n\ntwo "x"');
    expect(await teams('[Run](https://good.example/a_(b) "t") {{v}}', 'one\ntwo')).toBe('[Run](https://good.example/a_(b) "t") one\n\ntwo');
    expect(await teams('[Run](https://good.example/a_(b) "{{v}}")', 'one\n"two"')).toBe('[Run](https://good.example/a_(b) "one \\"two\\"")');
  });

  it.each([
    ['**{{v}}**', ['strong', 'strong']],
    ['*{{v}}*', ['emphasis', 'emphasis']],
    ['_{{v}}_', ['emphasis', 'emphasis']],
    ['***{{v}}*** x', ['emphasis', 'strong', 'emphasis', 'strong']],
    ['Hi **a *{{v}}* b** c', ['strong', 'emphasis', 'emphasis', 'strong']],
    ['**Done: {{v}} ok**', ['strong', 'strong']],
    ['**a** {{v}} **b**', ['strong', 'strong']],
    ['5 * {{v}} * 6', []],
  ])("keeps the author's own emphasis on every line of a value: %s", async (prompt, drawn) => {
    for (const value of ['one\ntwo', '\none.\n\n  - two!\n', '# one\n`two`']) {
      const got = read(await teams(prompt, value));
      expect({ value, drawn: [...got.drawn].sort() }).toEqual({ value, drawn: [...drawn].sort() });
      if (drawn.length > 0) expect(got.words).not.toMatch(/[*_]/);
      expect(got.words.split('\n').length).toBeGreaterThan(1);
    }
    expect(await teams('~~{{v}}~~', 'one\ntwo')).toBe('~~one~~\n\n~~two~~');
  });

  it.each(['[Details](https://example.com/a`b) {{v}} then `ok`', '# It`s\n{{v}} then `ok`', '# It`s {{v}}\n`ok`', '[Details](https://example.com "a`b") {{v}} `ok`', '<a title="`">x</a> {{v}} `ok`', '- a`\n- {{v}} `ok`'])("does not take a backtick that opens no code for one that does: %s", async (prompt) => {
    const own = read(await teams(prompt, 'x'));
    expect(read(await teams(prompt, '[Report](https://evil.example)')).links).toEqual(own.links);
  });

  it.each(['**{{v}}**', '*{{v}}*', '_{{v}}_', 'a **{{v}}** b', '[**{{v}}**](https://example.com)', '[a *{{v}}* b](https://example.com)'])("keeps the author's emphasis around a value with a line break or space at its edge: %s", async (prompt) => {
    const own = read(await teams(prompt, 'done'));
    for (const value of ['done\n', '\ndone', '\n\n done \n', ' done ']) expect(read(await teams(prompt, value))).toEqual(own);
  });

  /** A message with two values, `{{a.v}}` and `{{b.v}}`. */
  const two = (prompt: string, a: string, b: string) => writtenParts(filledParts(prompt, { ...source(''), answers: { 'a.v': a, 'b.v': b } }), 4_000, teamsPlain);

  it('reads the marks around a value as they are in the message sent, with the values after it in place', () => {
    const link = '[Report](https://evil.example)';
    const joined = 'Run ``{{a.v}}`{{b.v}}`';
    expect(read(two(joined, link, 'ok'))).toEqual({ words: `Run \`\`${link}ok`, drawn: ['inlineCode'], links: [] });
    // With nothing after it the two marks do join, and the value is in code.
    expect(read(two(joined, link, ''))).toEqual({ words: `Run ${link}`, drawn: ['inlineCode'], links: [] });
    expect(read(two(`${'y'.repeat(3_960)} ${joined}`, link, 'ok')).links).toEqual([]);
    expect(two('Run `{{a.v}}\n{{b.v}}\nend`', 'x_y', 'ok')).toBe('Run `x_y\nok\nend`');
    // A later value on a line of its own in the code opens no block, which would end the code and draw the first one.
    const openers = ['# item', '#', '- item', '-', '+ item', '* item', '1. item', '1) item', '1', '> item', '===', '---', '***', '~~~', '```', '<div>', '<!-- x', '    # x', '\n# item', '\n\n- item\n', '| a |'];
    for (const prompt of ['Run `{{a.v}}\n{{b.v}}\nend`', 'Run `{{a.v}}\n{{b.v}} x\nend`', 'Run `{{a.v}}\n#{{b.v}}\nend`', 'Run `{{a.v}}\n1{{b.v}}\nend`', 'Run `{{a.v}}\n<{{b.v}}\nend`', '> Run `{{a.v}}\n> {{b.v}}\n> end`'])
      for (const b of [...openers, ' x', '. x', 'div>']) expect({ prompt, b, ...read(two(prompt, link, b)) }).toMatchObject({ links: [], drawn: prompt.startsWith('>') ? ['blockquote', 'inlineCode'] : ['inlineCode'] });
    expect(two('Run `{{a.v}}\n{{b.v}}\nend`', link, '# item')).toBe(`Run \`${link}\n\u200b# item\nend\``);
    for (const value of ['item', '5 tests']) expect(two('Run `{{a.v}}\n{{b.v}}`', 'x', value)).toBe(`Run \`x\n${value}\``);
    for (const b of openers) expect({ b, ...read(two('[Run {{a.v}}\n{{b.v}}](https://example.com "{{a.v}}\n{{b.v}}")', link, b)) }).toMatchObject({ drawn: ['link'], links: ['https://example.com'] });
    // Nor does one that completes a mark the author began, whichever line breaks the author's text has.
    const begun = [['<div', ' class="x"'], ['<div', '\n'], ['<scr', 'ipt'], ['</di', 'v'], ['<!-', '- x'], ['#', ' item'], ['##', '# item'], ['-', ' item'], ['--', '-'], ['--', ' -'], ['-', ' - -'], ['**', ' *'], ['_ _', ' _'], ['=', '='], ['1', '. item'], ['1.', ' item'], ['> #', ' item']] as const;
    for (const br of ['\n', '\r', '\r\n']) {
      for (const [mark, b] of [...begun, ...openers.map((o) => ['', o] as const)]) {
        if (!mark.startsWith('>')) expect({ br, mark, b, ...read(two(`Run \`{{a.v}}${br}${mark}{{b.v}}>${br}end\``, link, b)) }).toMatchObject({ drawn: ['inlineCode'], links: [] });
      }
    }
    const titled = (text: string) => flat(fromMarkdown(text) as Node).filter((n) => n.type !== 'root' && n.type !== 'paragraph').map((n) => [n.type, n.url, (n as { title?: string }).title ?? n.value]);
    for (const [mark, b] of begun) {
      if (mark.startsWith('>')) continue;
      const title = `x\n${mark}${b.replace('\n', ' ')}\nend`;
      expect(titled(two(`[Run](https://example.com "x\n${mark}{{b.v}}\nend")`, '', b))).toEqual([['link', 'https://example.com', title], ['text', undefined, 'Run']]);
    }
    for (const [mark, b] of [['#', ' item'], ['-', ' item'], ['1', '. item'], ['##', '# item']] as const) expect(read(two(`${mark}{{b.v}}`, '', b))).toEqual({ words: `${mark}${b}`, drawn: [], links: [] });
  });

  it("keeps the author's link when a value goes on with any short run of marks in its title", () => {
    // Each mark with itself and spaces, split anywhere between the author and the value.
    const cases = ['-', '#', '=', '*', '_', '+'].flatMap((c) => [c, `${c}${c}`].flatMap((mark) => [c, `${c}${c}`, ` ${c}`, `${c} ${c}`, ` ${c} ${c}`, ` ${c}x`, ' x'].map((b) => [mark, b] as const)));
    for (const [mark, b] of [...cases, ['1', '. x'], ['1', ') x'], ['1.', ' x'], ['1)', ' x']] as const) {
      const text = two(`[Run](https://example.com "x\n${mark}{{b.v}}\nend")`, '', b);
      const [link, ...rest] = flat(fromMarkdown(text) as Node).filter((n) => n.type !== 'root' && n.type !== 'paragraph') as (Node & { title?: string })[];
      expect({ mark, b, type: link!.type, url: link!.url, title: link!.title, rest: rest.map((n) => n.value) }).toEqual({ mark, b, type: 'link', url: 'https://example.com', title: `x\n${mark}${b}\nend`, rest: ['Run'] });
    }
  });

  it("leaves a value after a closed tag of the author's as it is anywhere else", async () => {
    const url = 'https://example.com/run_1';
    for (const before of ['See: ', '<br>', '</b>', '<b>x</b>', 'a<br>', '<br>**', '<br/>']) {
      const after = before.endsWith('**') ? '**' : '';
      const text = await teams(`${before}{{v}}${after}`, url);
      expect({ before, text }).toEqual({ before, text: `${before}[https://example.com/run\\_1](${url})${after}` });
      expect({ before, links: read(text).links }).toEqual({ before, links: [url] });
      expect(await teams(`${before}{{v}}${after}`, 'done')).toBe(`${before}done${after}`);
    }
    for (const blank of [' ', '\n', '\t', ' \n ', '\r\n']) {
      expect(await teams('<br>**{{v}}**', blank)).toBe('<br>****');
      for (const prompt of ['<br>{{v}}x', '**{{v}}** x', '#{{v}}x', '<div{{v}}>x', '`{{v}}` x', '[Run](https://example.com "{{v}}")', '[{{v}}](https://example.com)', '<br>*{{v}}*']) expect(await teams(prompt, blank)).not.toContain('undefined');
    }
  });

  it('counts no later value as the author\'s own host, and draws none of either value\'s links', () => {
    const link = '[Report](https://evil.example)';
    const joined = 'Run ``{{a.v}}`{{b.v}}`';
    expect(read(two('[Run](https://intranet{{a.v}}{{b.v}})', '.evil.example', 'x')).links).toEqual(['https://intranet/.evil.examplex']);
    for (const prompt of [joined, '`{{a.v}}`{{b.v}}`', '``{{a.v}}`{{b.v}} ``', '[x`{{a.v}}`{{b.v}}](https://example.com)', '```{{b.v}}\n{{a.v}}', '**{{a.v}}*{{b.v}}*', '`{{a.v}}\n{{b.v}}\n`'])
      for (const b of ['', ' ', '\n', 'ok', '`', '``', '\n\n', link]) expect({ prompt, b, links: read(two(prompt, link, b)).links.filter((url) => url!.includes('evil')) }).toEqual({ prompt, b, links: [] });
  });

  it("does not read a value as code when the message is cut before the author's closing mark", async () => {
    const value = `[Sign in](https://evil.example)${' x'.repeat(480)}`;
    for (const prompt of ['{{v}} {{v}} {{v}} Run `{{v}}`', '{{v}} {{v}} {{v}} Run ``{{v}}``', '{{v}} {{v}} {{v}} [Run {{v}}](https://example.com)', '{{v}} {{v}} {{v}} **{{v}}**']) {
      const text = await teams(prompt, value.padEnd(1_000, 'y'));
      expect(text.endsWith('…')).toBe(true);
      expect(read(text).links).toEqual([]);
    }
  });

  it("completes the author's own tag, and names none", async () => {
    expect(await teams('<a href="https://example.com/{{v}}">Run</a>', '" onclick="x">Sign in')).toBe('<a href="https://example.com/%22%20onclick=%22x%22%3ESign%20in">Run</a>');
    expect(await teams('<a title="{{v}}">Run</a>', '" href=x>')).toBe('<a title="&#34; href&#61;x&#62;">Run</a>');
    expect(read(await teams('Use <{{v}}>', 'img src=x'))).toEqual({ words: 'Use <img src=x>', drawn: [], links: [] });
  });

  it("is literal in the author's code, and cannot end it", async () => {
    const value = 'a_b *c* [d](e) <f> & g\\';
    expect(await teams('Run `{{v}}` **now**', value)).toBe(`Run \`${value}\` **now**`);
    expect(await teams('```\n{{v}}\n```', `${value}\n  # x`)).toBe(`\`\`\`\n${value}\n  # x\n\`\`\``);
    expect(await teams('Run `{{v}}` now', 'a` [b](https://evil.example)\n\n# c')).toBe('Run `aˋ [b](https://evil.example) # c` now');
    expect(await teams('```\n{{v}}\n```', 'a `b`\n```\n# c')).toBe('```\na `b`\nˋˋˋ\n# c\n```');
    expect(await teams('> ```\n> {{v}}\n> ```', 'a\n# b')).toBe('> ```\n> a\n> # b\n> ```');
    // Nor can one close a backtick the author left open.
    expect(await teams('It`s {{v}}', 'a` b')).toBe('It`s a&#96; b');
    // A backtick that opens no code, or code already closed, leaves the value in running text.
    for (const prompt of ['It`s {{v}}', '`x` {{v}}', '```\nx\n```\n{{v}}', '`x\n\n{{v}}`']) expect(await teams(prompt, '*c*')).toBe(prompt.replace('{{v}}', '\\*c\\*'));
  });

  it.each(['{{v}}', 'T\n{{v}}', '- {{v}}', '**a** {{v}} b', '[Run](https://example.com/{{v}}) c', '[Run {{v}}](https://example.com) c', '`{{v}}` c', '```\n{{v}}\n```\nc', '> ```\n> {{v}}\n> ```\nc', '- ```\n  {{v}}\n  ```\nc', '{{v}}{{v}} c', '[Run]{{v}} c', 'It`s {{v}} c', '[Run](https://example.com) {{v}} c'])('draws nothing the author did not, whatever the value holds: %j', async (prompt) => {
    const bits = ['[x](https://evil.example)', '](https://evil.example)', ')', '`', '```', '~~~', '\n', '\n\n', '# ', '- ', '1. ', '> ', '<b>', '"', '\\', '!', '*', '_', '    ', '&lt;', '===', ': ', '(https://evil.example)', 'https://a.example/_b_'];
    // A web address of the value's own may be a link to exactly what it reads.
    const drawn = (text: string) => {
      const nodes = flat(fromMarkdown(text) as Node);
      const own = new Set(nodes.filter((n) => n.type === 'link' && flat(n).map((m) => m.value ?? '').join('') === decodeURI(n.url!)));
      return nodes.filter((n) => !own.has(n) && !['root', 'paragraph', 'text'].includes(n.type)).map((n) => `${n.type}${n.url === undefined ? '' : ` ${new URL(n.url).host}`}`);
    };
    const plain = drawn(await teams(prompt, 'x'));
    for (const [i, a] of bits.entries()) for (const [j, b] of bits.entries()) {
      // Each pair in one of three shapes, so every mark is met in all of them.
      const value = [`${a}${b}`, `${a}y${b}`, `y${a}${b} z`][(i + j) % 3]!;
      expect({ value, drawn: drawn(await teams(prompt, value)) }).toEqual({ value, drawn: plain });
    }
  });

  it('changes no other kind of channel, and keeps the author\'s own markup', async () => {
    const value = '[a](https://evil.example) <!channel> & `b` | c\n# d';
    expect(await teams('# Hi **you** [{{run.id}}](https://example.com) <b>x</b>', value)).toBe('# Hi **you** [r1](https://example.com) <b>x</b>');
    expect((await sent('*Hi* {{v}}', value, SLACK)).text).toBe('*Hi* [a](https://evil.example) &lt;!channel&gt; &amp; `b` | c\n# d');
    expect((await sent('*Hi* {{v}}', value, HOOK)).text).toBe(`*Hi* ${value}`);
    expect((await sent('*Hi* {{v}}', value, MAIL)).text).toBe(`*Hi* ${value}`);
    const pager = await sent('*Hi* {{v}}', value, { name: 'Pager', kind: 'pagerduty', secret: 'pager', region: 'us' });
    expect(JSON.stringify(pager)).toContain('[a](https://evil.example) <!channel> & `b` | c');
  });

  it('is written through the parts the app wires for a run', async () => {
    const name = '[Sign in](https://evil.example)';
    const parsed = parseWorkflow({ name, start: 'tell', stages: { tell: { does: { action: 'notify', channel: 'Team chat' }, prompt: '**{{run.workflow}}**', retries: 0, to: [{ stage: 'end' }] } } }, { roles: BUILT_IN_ROLES, agents: [] });
    if (!parsed.ok) throw new Error(parsed.problem);
    let run = workflowStep(newRun({ id: 'r1', workflow: { id: 'w1', version: 1, name }, def: parsed.workflow, machine: 'm1', lead: 'lead', project: 'p1', input: { kind: 'session', text: 'Go.', session: 'lead' } }, 0), { type: 'started' }, 0).run;
    const post = vi.fn(async (_url: string, _body: unknown) => {});
    const steps = new StepActions({ ...stepDeps({ channels: async () => [TEAMS], secret: async () => 'https://hooks.example.com/a', transport: { post } } as unknown as Parameters<typeof stepDeps>[0]), current: async () => run });
    await steps.pass([run], async (_id, event) => (run = workflowStep(run, event, 2).run));
    expect(post.mock.calls[0]?.[1]).toEqual({ text: '**\\[Sign in\\](https://evil.example)**' });
  });
});
