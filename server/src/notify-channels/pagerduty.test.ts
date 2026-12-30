// PagerDuty as a channel (pagerduty.ts; Factories design, section 15, "PagerDuty"): what a notify step and Send test send,
// where, under which dedup key, what a failure says, and that the integration key reaches the transport and nothing
// else. The transport is a fake everywhere: nothing here reaches PagerDuty.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import type { NotifyChannel } from '@kestrel/agent-contract/factories';
import { newRun, parseWorkflow, workflowStep, type Run, type RunEvent } from '@kestrel/agent-contract/workflows';
import { PostFailure, sendNotify, testChannel, type NotifyDeps, type PagerParams } from '../workflows/notify-send.ts';
import { StepActions } from '../workflows/step-actions.ts';
import { defaultDedupKey, PAGER_SUMMARY_MAX } from './pagerduty.ts';

const KEY = 'abcd1234'.repeat(4);
const US = 'https://events.pagerduty.com/v2/enqueue';
const EU = 'https://events.eu.pagerduty.com/v2/enqueue';
const ctx = { workflow: 'Nightly', run: 'r1', stage: 'page' };
const PAGER: NotifyChannel = { name: 'On call', kind: 'pagerduty', secret: 'pd', region: 'us' };
const EUROPE: NotifyChannel = { ...PAGER, name: 'Europe', region: 'eu' };
const OTHERS: NotifyChannel[] = [
  { name: 'Slack', kind: 'slack', secret: 'x' },
  { name: 'Teams', kind: 'teams', secret: 'x' },
  { name: 'Hook', kind: 'webhook', secret: 'x' },
  { name: 'Mail', kind: 'email', secret: 'x', to: ['a@example.org'], from: 'k@example.org', host: 'smtp.example.org' },
];

type Event = { routing_key: string; event_action: string; dedup_key: string; payload?: { summary: string; source: string; severity: string; custom_details: Record<string, string> } };

/** A fake PagerDuty: what it was sent, and how it answers each post in turn (an error thrown, or taken). */
function fake(answers: (Error | null)[] = [], value: string | undefined = KEY) {
  const sent: { url: string; event: Event }[] = [];
  const deps = {
    channels: () => [PAGER, EUROPE, ...OTHERS],
    secret: vi.fn(async (): Promise<string | undefined> => value),
    transport: {
      post: async (url: string, body: unknown) => {
        sent.push({ url, event: body as Event });
        const answer = answers.shift();
        if (answer) throw answer;
      },
    },
    mail: { send: vi.fn(async () => {}) },
  } satisfies NotifyDeps;
  return { deps, sent };
}

/** A run of one or two notify stages, each carried out by the real step module and the real send. */
async function carry(stages: Record<string, unknown>, answers: (Error | null)[] = [], id = 'r1', value?: string) {
  const parsed = parseWorkflow({ name: 'Nightly', start: Object.keys(stages)[0], stages }, { roles: BUILT_IN_ROLES, agents: [] });
  if (!parsed.ok) throw new Error(parsed.problem);
  let run: Run = workflowStep(newRun({ id, workflow: { id: 'w1', version: 1, name: 'Nightly' }, def: parsed.workflow, machine: 'm1', lead: 'lead', project: 'p1', input: { kind: 'session', text: 'Go.', session: 'lead' } }, 0), { type: 'started' }, 0).run;
  const { deps, sent } = fake(answers, value);
  const module = new StepActions({
    now: () => 1, current: async () => run, tickets: null, requests: null, store: null,
    notify: (r, name, text, pager) => sendNotify(deps, name, text, { workflow: r.def.name, run: r.id, stage: r.at ?? '' }, r.project, pager),
  });
  const events: RunEvent[] = [];
  for (let n = 0; n < 10 && module.handles(run); n++) {
    await module.pass([run], async (_id, event) => {
      events.push(event);
      run = workflowStep(run, event, 2).run;
      return run;
    });
  }
  return { run, sent, events };
}
const step = (does: Record<string, unknown>, prompt = 'Disk is full.', more: Record<string, unknown> = {}) => ({ does: { action: 'notify', channel: 'On call', ...does }, prompt, retries: 0, to: [{ stage: 'end' }], ...more });

describe('a notify step on a PagerDuty channel', () => {
  it('triggers by default, at the default severity, under a key of the run and stage', async () => {
    const { deps, sent } = fake();
    expect(await sendNotify(deps, 'on call', 'Disk is full.', ctx, 'p1')).toEqual({ kestrel: false, line: 'Sent to On call' });
    expect(sent).toEqual([{ url: US, event: {
      routing_key: KEY, event_action: 'trigger', dedup_key: 'kestrel/r1/page', client: 'Kestrel',
      payload: { summary: 'Disk is full.', source: 'Kestrel: Nightly', severity: 'error', custom_details: { workflow: 'Nightly', run: 'r1', stage: 'page' } },
    } }]);
  });

  it('sends to the host of the channel’s region, and only to PagerDuty’s', async () => {
    const { deps, sent } = fake();
    await sendNotify(deps, 'Europe', 'x', ctx, null);
    await sendNotify(deps, 'On call', 'x', ctx, null);
    expect(sent.map((s) => s.url)).toEqual([EU, US]);
  });

  it('resolves with the key alone', async () => {
    const { deps, sent } = fake();
    expect((await sendNotify(deps, 'On call', 'Fixed.', ctx, null, { event: 'resolve', dedupKey: 'disk/db1' })).line).toBe('On call accepted the resolve request');
    expect(sent[0]!.event).toEqual({ routing_key: KEY, event_action: 'resolve', dedup_key: 'disk/db1' });
  });

  it('cuts a long text to the summary, whole in the details, and never splits a character', async () => {
    const { deps, sent } = fake();
    const exact = 'a'.repeat(PAGER_SUMMARY_MAX);
    const long = `${'a'.repeat(PAGER_SUMMARY_MAX - 2)}😀${'b'.repeat(500)}`;
    await sendNotify(deps, 'On call', exact, ctx, null);
    await sendNotify(deps, 'On call', long, ctx, null);
    expect(sent[0]!.event.payload).toMatchObject({ summary: exact });
    expect(sent[0]!.event.payload!.custom_details).not.toHaveProperty('text');
    expect(sent[1]!.event.payload!.summary).toBe(`${'a'.repeat(PAGER_SUMMARY_MAX - 2)}…`);
    expect(sent[1]!.event.payload!.custom_details.text).toBe(long);
  });

  it('keeps one key across every try of a stage, so a retry after a lost answer joins the same alert', async () => {
    const { run, sent } = await carry({ page: step({ severity: 'critical' }, 'Down.', { retries: 2 }) }, [new PostFailure(null, true), new PostFailure(503)]);
    expect(run.state).toBe('ended');
    expect(sent.map((s) => [s.event.dedup_key, s.event.payload!.severity])).toEqual(Array(3).fill(['kestrel/r1/page', 'critical']));
  });

  it('gives each run its own alert without a key, and separate runs one alert with a key they share, which a later run resolves', async () => {
    const own = [await carry({ page: step({}) }, [], 'r1'), await carry({ page: step({}) }, [], 'r2')];
    expect(own.map((o) => o.sent[0]!.event.dedup_key)).toEqual(['kestrel/r1/page', 'kestrel/r2/page']);
    const stages = { page: step({ dedupKey: 'nightly/{{run.workflow}}' }) };
    const shared = [await carry(stages, [], 'r1'), await carry(stages, [], 'r2'), await carry({ fixed: step({ event: 'resolve', dedupKey: 'nightly/{{run.workflow}}' }, 'Fixed.') }, [], 'r3')];
    expect(shared.map((o) => [o.sent[0]!.event.event_action, o.sent[0]!.event.dedup_key])).toEqual([['trigger', 'nightly/Nightly'], ['trigger', 'nightly/Nightly'], ['resolve', 'nightly/Nightly']]);
  });

  it('lets a later stage resolve the alert a stage opened with no key of its own', async () => {
    const { sent } = await carry({ page: step({}, 'Down.', { to: [{ stage: 'fixed' }] }), fixed: step({ event: 'resolve', dedupKey: 'kestrel/{{run.id}}/page' }, 'Up.') });
    expect(sent.map((s) => [s.event.event_action, s.event.dedup_key])).toEqual([['trigger', 'kestrel/r1/page'], ['resolve', 'kestrel/r1/page']]);
  });

  it('refuses a key with a gap, one that came out too long, and one that brought in a secret, sending nothing', async () => {
    const read = { does: { action: 'notify', channel: 'On call', dedupKey: 'disk/{{say.summary}}' }, prompt: 'x', retries: 0, to: [{ stage: 'say' }] };
    const say = { does: { role: 'build' }, prompt: 'x', to: [{ stage: 'end' }] };
    const gap = await carry({ page: read, say });
    expect(gap.run.reason).toMatch(/dedup key uses \{\{say\.summary\}\}, which has no value/);
    const run = (summary: string) => {
      const parsed = parseWorkflow({ name: 'N', start: 'page', stages: { page: read, say } }, { roles: BUILT_IN_ROLES, agents: [] });
      if (!parsed.ok) throw new Error(parsed.problem);
      const started = workflowStep(newRun({ id: 'r1', workflow: { id: 'w1', version: 1, name: 'N' }, def: parsed.workflow, machine: 'm1', lead: 'lead', project: 'p1', input: { kind: 'session', text: 'Go.', session: 'lead' } }, 0), { type: 'started' }, 0).run;
      return { ...started, stages: { ...started.stages, say: { ...started.stages.page!, report: { outcome: 'done', to: null, summary, evidence: [] } } } } as Run;
    };
    for (const [summary, words] of [['k'.repeat(300), /305 characters long.*at most 255/], [`glpat-${'ABCDEFGHIJK'.repeat(2)}`, /holds a secret/]] as const) {
      const notify = vi.fn(async () => ({ kestrel: false, line: 'Sent' }));
      const events: RunEvent[] = [];
      const now = run(summary);
      await new StepActions({ now: () => 1, current: async () => now, notify, tickets: null, requests: null, store: null }).pass([now], async (_id, event) => { events.push(event); return null; });
      expect(notify).not.toHaveBeenCalled();
      expect(JSON.stringify(events)).toMatch(words);
    }
  });

  it('keeps a default key within PagerDuty’s limit for the longest run and stage ids', () => {
    expect(defaultDedupKey('r'.repeat(80), 's'.repeat(40)).length).toBeLessThanOrEqual(255);
  });

  it.each(['Kestrel', ...OTHERS.map((c) => c.name)])('refuses the PagerDuty parameters on %s, reading no secret and sending nothing', async (name) => {
    const { deps, sent } = fake();
    for (const pager of [{ event: 'trigger' }, { severity: 'info' }, { dedupKey: 'k' }] as PagerParams[]) {
      await expect(sendNotify(deps, name, 'x', ctx, null, pager)).rejects.toThrow(new RegExp(`"${Object.keys(pager)[0]}" goes only with a PagerDuty channel, and "${name}" is not one`));
    }
    expect(deps.secret).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
    expect(deps.mail.send).not.toHaveBeenCalled();
  });
});

describe('a PagerDuty failure', () => {
  const FAILURES: [string, Error, RegExp][] = [
    ['a rejected key', new PostFailure(400), /PagerDuty rejected the event for On call\. Check the integration key and the service region/],
    ['a forbidden key', new PostFailure(403), /PagerDuty rejected the event/],
    ['rate limiting', new PostFailure(429), /limiting how many events.*few minutes/],
    ['a server error', new PostFailure(502), /PagerDuty had a problem/],
    ['a redirect', new PostFailure(302), /did not accept the event \(it answered 302\)/],
    ['no answer in time', new PostFailure(null, true), /did not answer in time/],
    ['unreachable', Object.assign(new Error(`fetch failed ${KEY}`), { cause: KEY }), /could not reach PagerDuty/],
  ];
  afterEach(() => vi.restoreAllMocks());

  it.each(FAILURES)('%s is worded for a person, stops the stage, and shows the key nowhere', async (_what, error, words) => {
    const logged: string[] = [];
    for (const level of ['error', 'warn', 'log'] as const) vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args.map(String).join(' ')));
    const { run, events, sent } = await carry({ page: step({}) }, [error]);
    expect(run.state).toBe('stopped');
    expect(run.reason).toMatch(words);
    expect(sent[0]!.event.routing_key).toBe(KEY);
    expect(JSON.stringify({ run, events, logged })).not.toContain(KEY);
  });

  it('takes the stage’s fail way once its retries are spent', async () => {
    const { run, sent } = await carry({
      page: step({}, 'Down.', { retries: 1, to: [{ stage: 'end', when: 'Sent', on: 'pass' }, { stage: 'tell', when: 'Not sent', on: 'fail' }] }),
      tell: step({ channel: 'Hook' }),
    }, [new PostFailure(400), new PostFailure(400)], 'r1');
    expect(sent.filter((s) => s.url === US)).toHaveLength(2);
    expect(run.history.map((h) => h.stage)).toContain('tell');
  });

  it('sends nothing for a secret that is not an integration key, one it cannot read, or a text that holds the key', async () => {
    const wrong = fake([], 'https://hooks.example.org/secret-path');
    const error = await sendNotify(wrong.deps, 'On call', 'x', ctx, null).catch(String);
    expect(error).toMatch(/not a PagerDuty integration key/);
    expect(error).not.toContain('secret-path');
    const none = fake();
    none.deps.secret.mockResolvedValue(undefined);
    await expect(sendNotify(none.deps, 'On call', 'x', ctx, null)).rejects.toThrow(/Needs integration key/);
    const leak = fake();
    for (const pager of [{}, { dedupKey: `k-${KEY}` }]) {
      const said = await sendNotify(leak.deps, 'On call', pager.dedupKey ? 'x' : `the key is ${KEY}`, ctx, null, pager).catch(String);
      expect(said).toMatch(/holds the channel’s integration key/);
      expect(said).not.toContain(KEY);
    }
    expect([...wrong.sent, ...none.sent, ...leak.sent]).toEqual([]);
  });

  it.each(['workflow', 'run', 'stage'])('sends nothing when the key is in the %s the alert names', async (field) => {
    const { deps, sent } = fake();
    const said = await sendNotify(deps, 'On call', 'Down.', { ...ctx, [field]: `x ${KEY}` }, null, { dedupKey: 'disk' }).catch(String);
    expect(said).toMatch(/holds the channel’s integration key/);
    expect(said).not.toContain(KEY);
    expect(sent).toEqual([]);
  });
});

describe('Send test on a PagerDuty channel', () => {
  it('triggers at the lowest severity and resolves the same alert, a new one each time', async () => {
    const { deps, sent } = fake();
    expect(await testChannel(deps, EUROPE)).toMatchObject({ ok: true, title: 'Test accepted.', detail: 'No alert? Check the key and region.' });
    await testChannel(deps, EUROPE);
    expect(sent.map((s) => [s.url, s.event.event_action, s.event.payload?.severity])).toEqual([[EU, 'trigger', 'info'], [EU, 'resolve', undefined], [EU, 'trigger', 'info'], [EU, 'resolve', undefined]]);
    expect(sent[0]!.event.dedup_key).toBe(sent[1]!.event.dedup_key);
    expect(sent[0]!.event.dedup_key).not.toBe(sent[2]!.event.dedup_key);
  });

  it('resolves under the key it triggered with, on every try, though the channel’s key was replaced in between', async () => {
    const { deps, sent } = fake([null, new PostFailure(503)]);
    deps.secret.mockResolvedValueOnce(KEY).mockResolvedValue('wxyz9876'.repeat(4));
    expect((await testChannel(deps, PAGER)).ok).toBe(true);
    expect(sent.map((s) => [s.event.event_action, s.event.routing_key])).toEqual([['trigger', KEY], ['resolve', KEY], ['resolve', KEY]]);
  });

  it('sends nothing when this computer could not read the key, even if it can a moment later', async () => {
    const { deps, sent } = fake();
    deps.secret.mockResolvedValueOnce(undefined);
    expect(await testChannel(deps, PAGER)).toMatchObject({ ok: false, title: 'Needs integration key.' });
    expect(sent).toEqual([]);
  });

  it('sends no resolve when PagerDuty refused the alert', async () => {
    const { deps, sent } = fake([new PostFailure(400)]);
    expect(await testChannel(deps, PAGER)).toMatchObject({ ok: false, title: 'PagerDuty rejected the event for On call.' });
    expect(sent).toHaveLength(1);
  });

  it('resolves an alert that may have opened although no answer came', async () => {
    const { deps, sent } = fake([new PostFailure(null, true)]);
    const result = await testChannel(deps, PAGER);
    expect(result).toMatchObject({ ok: false, title: 'PagerDuty did not answer in time.' });
    expect(result.detail).not.toMatch(/resolve it there/);
    expect(sent.map((s) => s.event.event_action)).toEqual(['trigger', 'resolve']);
  });

  it('tries the resolve again, and says what to do when the alert is left open', async () => {
    const again = fake([null, new PostFailure(503)]);
    expect((await testChannel(again.deps, PAGER)).ok).toBe(true);
    expect(again.sent).toHaveLength(3);
    const stuck = fake([null, new PostFailure(429), new PostFailure(429)]);
    const result = await testChannel(stuck.deps, PAGER);
    expect(result).toMatchObject({ ok: false, title: expect.stringMatching(/could not resolve it/), detail: expect.stringMatching(/resolve it there so nobody stays paged/) });
    expect(JSON.stringify(result)).not.toContain(KEY);
  });
});
