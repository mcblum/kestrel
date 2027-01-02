// The pre-made steps carried out (step-actions.ts): each step does its one thing once per try through the part of Kestrel
// it is given (fakes here: no network, no tracker, no host), answers the engine, and the engine moves the run.
import { describe, expect, it, vi } from 'vitest';
import { Refused } from '@kestrel/agent-contract/core';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { parseWorkflow } from '@kestrel/agent-contract/workflows';
import { endedFailed, newRun, runTold, visitOf, workflowStep, type Run, type RunEvent } from '@kestrel/agent-contract/workflows';
import { endingOf } from '@kestrel/factories';
import { phoneWaitOf } from '../shared/phone-workflows.ts';
import { unseenFailures } from '@kestrel/factories';
import { REQUEST_NOTES_PER_RUN } from '@kestrel/agent-contract/workflows';
import { sendNotify } from './notify-send.ts';
import { stepDeps } from './step-host.ts';
import { attemptOf, hasStepCards, NOT_AGAIN, StepActions, StepDenied, ticketCardStand, type StepDeps, type TicketCardState } from './step-actions.ts';

const known = { roles: BUILT_IN_ROLES, agents: [] };
type Stages = Record<string, Record<string, unknown>>;
const NOW = Date.UTC(2026, 11, 17, 20, 0);

function begin(stages: Stages, start: string, over: Partial<Run> = {}): Run {
  const parsed = parseWorkflow({ name: 'Steps', start, stages, limits: { stages: 30, minutes: 600 } }, known);
  if (!parsed.ok) throw new Error(parsed.problem);
  const run = newRun({ id: 'r1', workflow: { id: 'w1', version: 1, name: 'Steps' }, def: parsed.workflow, machine: 'm1', lead: 'lead', project: 'p1', input: { kind: 'session', text: 'Go.', session: 'lead' }, inFactory: { id: 'f1', name: 'Mine' }, ...over }, NOW);
  return workflowStep(run, { type: 'started' }, NOW).run;
}

/** A module and a run, with the events it sends applied by the engine. */
function harness(deps: Partial<StepDeps>, run: Run) {
  let clock = NOW;
  let current = run;
  const events: RunEvent[] = [];
  const all: StepDeps = { now: () => clock, notify: vi.fn(async () => ({ kestrel: true, line: 'Told you in Kestrel' })), tickets: null, requests: null, store: null, ...deps, current: async () => current };
  const module = new StepActions(all);
  const send = async (_id: string, event: RunEvent) => {
    events.push(event);
    current = workflowStep(current, event, clock).run;
    return current;
  };
  return {
    events,
    run: () => current,
    tick: (ms: number) => void (clock += ms),
    /** An event of the user's (pause, resume, skip, retry), applied by the engine. */
    apply: (event: RunEvent) => void (current = workflowStep(current, event, clock).run),
    pass: async () => {
      if (module.handles(current)) await module.pass([current], send);
    },
  };
}

const toEnd = [{ stage: 'end' }];

describe('notify', () => {
  it('tells the user in Kestrel with the text filled in, kept on the run and told once as news', async () => {
    const h = harness({}, begin({ tell: { does: { action: 'notify', channel: 'Kestrel' }, prompt: 'Run {{run.id}} of {{run.workflow}} is done.', to: toEnd } }, 'tell'));
    await h.pass();
    expect(h.run()).toMatchObject({ state: 'ended', told: [{ stage: 'tell', text: 'Run r1 of Steps is done.' }] });
    expect(runTold(h.run()).map((t) => t.body)).toEqual(['Run r1 of Steps is done.']);
  });

  it('sends to a channel without keeping the text as news, and fails with the reason when it cannot', async () => {
    const notify = vi.fn(async () => ({ kestrel: false, line: 'Sent to Team' }));
    const h = harness({ notify }, begin({ tell: { does: { action: 'notify', channel: 'Team' }, prompt: 'Hello.', to: toEnd } }, 'tell'));
    await h.pass();
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1' }), 'Team', expect.objectContaining({ text: 'Hello.' }), undefined, expect.anything());
    expect(h.run()).toMatchObject({ state: 'ended' });
    expect(h.run().told ?? []).toEqual([]);

    const failing = vi.fn(async () => { throw new Refused('There is no channel "Ops".'); });
    const f = harness({ notify: failing }, begin({ tell: { does: { action: 'notify', channel: 'Ops' }, prompt: 'Hello.', retries: 0, to: toEnd } }, 'tell'));
    await f.pass();
    expect(f.run()).toMatchObject({ state: 'stopped', reason: expect.stringContaining('There is no channel "Ops".') });
  });

  it('never sends text that brought in a key shape', async () => {
    const notify = vi.fn(async () => ({ kestrel: false, line: 'Sent' }));
    const token = `glpat-${'ABCDEFGHIJK'.repeat(2)}`;
    const started = begin({ tell: { does: { action: 'notify', channel: 'Team' }, prompt: 'It said {{build.summary}}', retries: 0, to: toEnd }, build: { does: { role: 'build' }, prompt: 'x', to: [{ stage: 'tell' }] } }, 'build');
    const withSession = workflowStep(started, { type: 'session', stage: 'build', session: 's1' }, NOW).run;
    const run = workflowStep(withSession, { type: 'report', stage: 'build', report: { outcome: 'done', to: 'tell', summary: token, evidence: [] } }, NOW).run;
    expect(run.at).toBe('tell');
    const h = harness({ notify }, run);
    await h.pass();
    expect(notify).not.toHaveBeenCalled();
    expect(h.run().reason).toMatch(/holds a secret/);
  });
});

describe('a field of several lines in a message', () => {
  const LAST = '\nLast: restart pending';
  const long = `${'x'.repeat(2_000 - LAST.length)}${LAST}`;
  const withAnswer = (stages: Stages, start: string): Run => {
    const parsed = parseWorkflow({ name: 'Steps', start, options: [{ id: 'changes', label: 'Changes', kind: 'text', multiline: true }], stages }, known);
    if (!parsed.ok) throw new Error(parsed.problem);
    const run = newRun({ id: 'r1', workflow: { id: 'w1', version: 1, name: 'Steps' }, def: parsed.workflow, machine: 'm1', lead: 'lead', project: 'p1', input: { kind: 'session', text: 'Go.', session: 'lead' }, inFactory: { id: 'f1', name: 'Mine' } }, NOW);
    return workflowStep(run, { type: 'started', options: { changes: long } }, NOW).run;
  };

  it('reaches the channel whole, to its last line at 2,000 characters, as read and as written for it', async () => {
    const post = vi.fn(async () => {});
    const notify: StepDeps['notify'] = async (run, channel, message) =>
      sendNotify({ channels: () => [{ name: 'Team', kind: 'slack', secret: 'hook' }], secret: async () => 'https://hooks.example.com/a', transport: { post } }, channel, message, { workflow: 'Steps', run: run.id, stage: 'tell' }, null);
    const h = harness({ notify }, withAnswer({ tell: { does: { action: 'notify', channel: 'Team' }, prompt: 'Upgrades\n{{changes}}', to: toEnd } }, 'tell'));
    await h.pass();
    expect(post).toHaveBeenCalledWith('https://hooks.example.com/a', { text: `Upgrades\n${long}` });
  });

  it('is whole when a step after a stage sends what the stage handed over', async () => {
    const notify = vi.fn<StepDeps['notify']>(async () => ({ kestrel: false, line: 'Sent to Team' }));
    const stages = { work: { does: { role: 'build' }, prompt: 'x', outputs: [{ id: 'notes', label: 'Notes', kind: 'text', multiline: true }], after: [{ action: 'notify', channel: 'Team', text: '{{this.notes}}' }], to: toEnd } };
    const working = workflowStep(begin(stages, 'work'), { type: 'session', stage: 'work', session: 's1' }, NOW).run;
    const h = harness({ notify }, workflowStep(working, { type: 'report', stage: 'work', report: { outcome: 'done', to: 'end', summary: 'Done.', evidence: [], values: { notes: long } } }, NOW).run);
    await h.pass();
    expect(notify.mock.calls[0]?.[2]).toMatchObject({ text: long });
  });

  it('is whole in a comment on the request too, and cut as before where it is no message', async () => {
    const comment = vi.fn(async () => 'Commented.');
    const h = harness({ requests: { comment, label: vi.fn(async () => '') } }, withAnswer({ note: { does: { action: 'request-comment' }, prompt: '{{changes}}', to: toEnd } }, 'note'));
    await h.pass();
    expect(comment).toHaveBeenCalledWith(expect.anything(), long, expect.anything());

    const write = vi.fn(async () => {});
    const s = harness({ store: { write, read: vi.fn(async () => null) } }, withAnswer({ keep: { does: { action: 'store', collection: 'notes', id: 'one', write: { text: '{{changes}}' } }, to: toEnd } }, 'keep'));
    await s.pass();
    expect(write).toHaveBeenCalledWith('f1', 'notes', 'one', { text: `${'x'.repeat(999)}…` }, expect.anything());
  });
});

describe('a link to what a stage saved', () => {
  const URL_OF = (page: string) => `${page}#artifact/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222`;
  const PAGE = 'https://share.example.test/a/_/open';
  /** A run whose report stage said `summary` and is now at its notify stage. */
  const reported = (summary: string, prompt: string) => {
    const started = begin({ report: { does: { role: 'build' }, prompt: 'x', to: [{ stage: 'tell' }] }, tell: { does: { action: 'notify', channel: 'Team' }, prompt, retries: 0, to: toEnd } }, 'report');
    const working = workflowStep(started, { type: 'session', stage: 'report', session: 's1' }, NOW).run;
    return workflowStep(working, { type: 'report', stage: 'report', report: { outcome: 'done', to: 'tell', summary, evidence: [] } }, NOW).run;
  };
  const PROMPT = '*Daily report*\n{{report.summary}}\n<{{report.artifactUrl}}|Open the full report>';
  /** The parts the server wires, with a channel that keeps what it was sent. */
  const wired = (over: Partial<Parameters<typeof stepDeps>[0]> = {}) => {
    const posted: unknown[] = [];
    const deps = stepDeps({
      channels: async () => [{ name: 'Team', kind: 'slack', secret: 'hook' }],
      secret: async () => 'https://hooks.example.test/x',
      transport: { post: async (_url: string, body: unknown) => void posted.push(body) },
      lastSaved: async () => ({ artifactId: '11111111-1111-4111-8111-111111111111', versionId: '22222222-2222-4222-8222-222222222222', name: 'report.md', keptOff: null, sent: { state: 'held' as const } }),
      openPage: async () => PAGE,
      ...over,
    } as unknown as Parameters<typeof stepDeps>[0]);
    return { posted, deps };
  };

  it('reaches Slack as a clickable link, whole beside the longest summary, which cannot rename or break it', async () => {
    const lastSaved = vi.fn(async () => ({ artifactId: '11111111-1111-4111-8111-111111111111', versionId: '22222222-2222-4222-8222-222222222222', name: 'report.md', keptOff: null, sent: { state: 'held' as const } }));
    const { posted, deps } = wired({ lastSaved });
    const h = harness(deps, reported(`<!channel> *2 of 3* ok & <https://bad.example|here> ${'&'.repeat(3_000)}`, PROMPT));
    await h.pass();
    expect(h.run().state).toBe('ended');
    expect(lastSaved).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1' }), 'report');
    const { text } = posted[0] as { text: string };
    expect(text.startsWith('*Daily report*\n&lt;!channel&gt; *2 of 3* ok &amp; &lt;https://bad.example|here&gt; ')).toBe(true);
    expect(text.endsWith(`…\n<${URL_OF(PAGE)}|Open the full report>`)).toBe(true);
    expect(text.match(/</g)).toHaveLength(1);
  });

  it('sends nothing and says why when the stage saved nothing, what it saved stays here, or no page opens Kestrel', async () => {
    for (const [over, why] of [[{ lastSaved: async () => null }, /has no artifact saved in this run/], [{ lastSaved: async () => ({ artifactId: '11111111-1111-4111-8111-111111111111', versionId: '22222222-2222-4222-8222-222222222222', name: 'report.md', keptOff: 'Project kept off Kestrel Connect', sent: { state: 'pending' as const } }) }, /only on this computer \(Project kept off/], [{ lastSaved: async () => ({ artifactId: '11111111-1111-4111-8111-111111111111', versionId: '22222222-2222-4222-8222-222222222222', name: 'report.md', keptOff: null, sent: { state: 'refused' as const, reason: 'No room there' } }) }, /only on this computer \(No room there/], [{ openPage: async () => null }, /no page that opens Kestrel yet/], [{ openPage: async () => { throw new Refused('Sign in first.'); } }, /Sign in first/]] as const) {
      const { posted, deps } = wired(over);
      const h = harness(deps, reported('Done.', PROMPT));
      await h.pass();
      expect(posted).toEqual([]);
      expect(h.run()).toMatchObject({ state: 'stopped', reason: expect.stringMatching(why) });
    }
  });

  it('never sends a link cut short, and looks nothing up for a text without one', async () => {
    const { posted, deps } = wired();
    const h = harness(deps, reported('s'.repeat(5_000), `${'{{report.summary}} '.repeat(4)}{{report.artifactUrl}}`));
    await h.pass();
    expect(posted).toEqual([]);
    expect(h.run().reason).toMatch(/would cut off a link/);
    // The address fits and the link's name or closing bracket does not: in Slack that is no link either.
    const url = URL_OF(PAGE);
    const pad = 'p'.repeat(4_000 - `<${url}|Open`.length);
    const cut = wired();
    const named = harness(cut.deps, reported('Done.', `${pad}<{{report.artifactUrl}}|Open the full report>`));
    await named.pass();
    expect(cut.posted).toEqual([]);
    expect(named.run().reason).toMatch(/would cut off a link/);
    const openPage = vi.fn(async () => PAGE);
    const plain = wired({ openPage });
    await harness(plain.deps, reported('Done.', '{{report.summary}}')).pass();
    expect(plain.posted).toEqual([{ text: 'Done.' }]);
    expect(openPage).not.toHaveBeenCalled();
  });
});

describe('a field named artifactUrl', () => {
  it('is that field even when nothing was read into it: left empty, with no artifact looked up', async () => {
    const artifactUrl = vi.fn(async () => 'https://example.test/x');
    const notify = vi.fn(async () => ({ kestrel: false, line: 'Sent' }));
    const store = { write: vi.fn(), read: vi.fn(async () => null) };
    const h = harness({ artifactUrl, notify, store }, begin({
      read: { does: { action: 'store', collection: 'reports', id: 'last', read: ['artifactUrl'] }, to: [{ stage: 'tell' }] },
      tell: { does: { action: 'notify', channel: 'Team' }, prompt: 'Status {{read.artifactUrl}}', to: toEnd },
    }, 'read'));
    await h.pass();
    await h.pass();
    expect(h.run().state).toBe('ended');
    expect(notify).toHaveBeenCalledWith(expect.anything(), 'Team', expect.objectContaining({ text: 'Status' }), undefined, expect.anything());
    expect(artifactUrl).not.toHaveBeenCalled();
  });
});

describe('wait', () => {
  it('waits, saying when it resumes, its time not counted, and passes once the time has come', async () => {
    const h = harness({}, begin({ nap: { does: { action: 'wait', minutes: 30 }, to: toEnd } }, 'nap'));
    await h.pass();
    expect(h.run()).toMatchObject({ state: 'waiting', wait: { until: NOW + 30 * 60_000, line: expect.stringMatching(/^Waits until/) } });
    h.tick(10 * 60_000);
    await h.pass();
    expect(h.run().state).toBe('waiting');
    h.tick(21 * 60_000);
    await h.pass();
    expect(h.run().state).toBe('ended');
  });

  it('waits until a time in a zone', async () => {
    const h = harness({}, begin({ nap: { does: { action: 'wait', until: '09:00', zone: 'America/Chicago' }, to: toEnd } }, 'nap'));
    await h.pass();
    expect(h.run().wait).toMatchObject({ until: Date.UTC(2026, 11, 18, 15, 0), line: 'Waits until Fri 18 Dec, 09:00 (America/Chicago).' });
  });
});

describe('store', () => {
  it('writes fields with references filled in, reads fields once into the run, and a condition takes them', async () => {
    const records = new Map<string, Record<string, unknown>>([['seen/all', { state: 'new', count: 2 }]]);
    const write = vi.fn(async (_f: string, c: string, id: string, fields: Record<string, unknown>) => void records.set(`${c}/${id}`, { ...records.get(`${c}/${id}`), ...fields }));
    const store = { write, read: async (_f: string, c: string, id: string) => (records.get(`${c}/${id}`) as never) ?? null };
    const run = begin({
      look: { does: { action: 'store', collection: 'seen', id: 'all', write: { last: '{{run.id}}' }, read: ['state', 'count'] }, to: [{ stage: 'fresh', when: 'New', if: { field: 'look.state', equals: 'new' } }, { stage: 'end', when: 'Old', if: { not: { field: 'look.state', equals: 'new' } } }] },
      fresh: { does: { action: 'notify', channel: 'Kestrel' }, prompt: 'Seen {{look.count}} times.', to: toEnd },
    }, 'look');
    const h = harness({ store }, run);
    await h.pass();
    expect(write).toHaveBeenCalledWith('f1', 'seen', 'all', { last: 'r1' }, 'Run r1 stage look');
    expect(h.run()).toMatchObject({ at: 'fresh', answers: { look: { state: 'new', count: '2' } } });
    expect(h.run().history.find((e) => e.stage === 'look')?.summary ?? JSON.stringify(h.run().history)).toMatch(/Read seen\/all: state = "new"; count = "2"/);
    await h.pass();
    expect(h.run().told?.[0]?.text).toBe('Seen 2 times.');
  });

  it('refuses a run in no factory', async () => {
    const store = { write: vi.fn(), read: vi.fn() };
    const h = harness({ store }, begin({ s: { does: { action: 'store', collection: 'c', id: 'i', read: ['n'] }, retries: 0, to: toEnd } }, 's', { inFactory: null }));
    await h.pass();
    expect(h.run()).toMatchObject({ state: 'stopped', reason: expect.stringContaining('in no factory') });
  });
});

describe('followup', () => {
  const does = { action: 'followup', key: 'daily', title: 'Daily report', collection: 'items' };
  it('brings the factory’s followup up to date and says what it did, and fails with the reason when it cannot', async () => {
    const followup = vi.fn(async () => 'Updated.');
    const h = harness({ followup }, begin({ list: { does, to: toEnd } }, 'list'));
    await h.pass();
    expect(followup).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1' }), 'f1', { key: 'daily', title: 'Daily report', collection: 'items' });
    expect(h.run()).toMatchObject({ state: 'ended' });
    expect(JSON.stringify(h.run().history)).toContain('Updated.');

    const failing = harness({ followup: async () => { throw new Refused('Too many.'); } }, begin({ list: { does, retries: 0, to: toEnd } }, 'list'));
    await failing.pass();
    expect(failing.run()).toMatchObject({ state: 'stopped', reason: expect.stringContaining('Too many.') });

    const nowhere = harness({ followup }, begin({ list: { does, retries: 0, to: toEnd } }, 'list', { inFactory: null }));
    await nowhere.pass();
    expect(nowhere.run().reason).toMatch(/in no factory/);
    expect(followup).toHaveBeenCalledTimes(1);
  });
});

describe('request notes', () => {
  it('comments and labels the run\'s request, at most a few times a run, and fails with the reason when none is open', async () => {
    const comment = vi.fn(async () => 'Commented on the pull request (#7)');
    const label = vi.fn(async () => 'Labelled');
    const h = harness({ requests: { comment, label } }, begin({
      c: { does: { action: 'request-comment' }, prompt: 'Ready: {{run.id}}', to: [{ stage: 'l' }] },
      l: { does: { action: 'request-label', label: 'needs-qa' }, to: toEnd },
    }, 'c'));
    await h.pass();
    await h.pass();
    expect(comment).toHaveBeenCalledWith(expect.anything(), 'Ready: r1', expect.any(Function));
    expect(label).toHaveBeenCalledWith(expect.anything(), 'needs-qa', expect.any(Function));
    expect(h.run()).toMatchObject({ state: 'ended', data: { requestNotes: 2 } });

    const capped = harness({ requests: { comment, label } }, { ...begin({ c: { does: { action: 'request-comment' }, prompt: 'x', retries: 0, to: toEnd } }, 'c'), data: { requestNotes: REQUEST_NOTES_PER_RUN } });
    await capped.pass();
    expect(capped.run().reason).toMatch(/at most 10/);

    const none = harness({ requests: { comment: async () => { throw new Refused('No pull request is open for this run\'s branch'); }, label } }, begin({ c: { does: { action: 'request-comment' }, prompt: 'x', retries: 0, to: toEnd } }, 'c'));
    await none.pass();
    expect(none.run().reason).toMatch(/No pull request is open/);
  });

  it('counts a comment that lands after the user tried the stage again, so retries never go past the limit', async () => {
    let h!: ReturnType<typeof harness>;
    const comment = vi.fn(async (): Promise<string> => 'Commented on the pull request (#7)');
    // At one below the limit, the user presses Try again while the comment is still being written; it lands anyway.
    comment.mockImplementationOnce(async () => {
      h.apply({ type: 'retry' });
      return 'Commented on the pull request (#7)';
    });
    const stages = { c: { does: { action: 'request-comment' }, prompt: 'x', retries: 3, to: toEnd } };
    h = harness({ requests: { comment, label: vi.fn(async () => 'Labelled') } }, { ...begin(stages, 'c'), data: { requestNotes: REQUEST_NOTES_PER_RUN - 1 } });
    await h.pass();
    // The late result moves nothing (its try was replaced) but its write is counted.
    expect(h.events.at(-1)).toMatchObject({ type: 'action', attempt: 'c:1:1', result: { outcome: 'done' } });
    expect(attemptOf(h.run(), 'c')).toBe('c:1:1+1');
    expect(h.run()).toMatchObject({ state: 'running', at: 'c', data: { requestNotes: REQUEST_NOTES_PER_RUN } });
    // The new try finds the limit reached and writes nothing more.
    await h.pass();
    expect(comment).toHaveBeenCalledTimes(1);
    expect(h.run().data.requestNotes).toBe(REQUEST_NOTES_PER_RUN);
    expect(h.events.at(-1)).toMatchObject({ type: 'action', result: { outcome: 'failed', reason: expect.stringMatching(/at most 10/) } });
  });
});

describe('ticket steps', () => {
  const cards = (initial: TicketCardState = { state: 'open' }) => {
    let state: TicketCardState = initial;
    const propose = vi.fn(async (..._args: [Run, string, string, unknown]): Promise<{ card: string } | { done: string; key?: string }> => ({ card: 'home|c1' }));
    return { propose, card: vi.fn(async () => state), set: (s: TicketCardState) => void (state = s) };
  };

  it('asks on the card while the run waits on the user, and records the created key', async () => {
    const t = cards();
    const h = harness({ tickets: t }, begin({ make: { does: { action: 'create-ticket', source: 'jira', in: 'PLAT', title: 'Follow up {{run.id}}' }, prompt: 'Details.', to: toEnd } }, 'make'));
    await h.pass();
    expect(t.propose).toHaveBeenCalledWith(expect.anything(), 'make', 'make:1:1', { change: 'create', source: 'jira', in: 'PLAT', title: 'Follow up r1', body: 'Details.' });
    expect(h.run()).toMatchObject({ state: 'waiting', wait: { tone: 'needs-you' } });
    await h.pass();
    expect(t.propose).toHaveBeenCalledTimes(1);
    t.set({ state: 'answered', line: 'Created PLAT-9', key: 'jira:PLAT-9' });
    await h.pass();
    expect(h.run()).toMatchObject({ state: 'ended', answers: { make: { key: 'jira:PLAT-9' } } });
  });

  it('a card raised just as the run was paused still holds the run when it is resumed, and its answer moves it on', async () => {
    const t = cards();
    let h!: ReturnType<typeof harness>;
    // The user pauses while the card is being raised: the proposal resolves into a paused run.
    t.propose.mockImplementationOnce(async () => {
      h.apply({ type: 'pause' });
      return { card: 'home|c1' };
    });
    h = harness({ tickets: t }, begin({ make: { does: { action: 'create-ticket', source: 'jira', in: 'PLAT', title: 'Follow up' }, prompt: 'Details.', to: toEnd } }, 'make'));
    await h.pass();
    expect(h.run()).toMatchObject({ state: 'paused', data: { steps: { 'make:1:1': { card: 'home|c1' } } } });
    expect(ticketCardStand(h.run(), 'make', 'make:1:1')).toBe('paused');
    // Paused, nothing looks at the card, even answered.
    t.set({ state: 'answered', line: 'Created PLAT-9', key: 'jira:PLAT-9' });
    await h.pass();
    expect(h.run().state).toBe('paused');
    h.apply({ type: 'resume' });
    // Back waiting on its card, not running with a card nobody will look at.
    expect(h.run()).toMatchObject({ state: 'waiting', wait: { tone: 'needs-you' } });
    await h.pass();
    expect(h.run()).toMatchObject({ state: 'ended', answers: { make: { key: 'jira:PLAT-9' } } });
    expect(t.propose).toHaveBeenCalledTimes(1);
  });

  it('a try the user replaced while its card was being raised does not hold the new try: the new try raises its own', async () => {
    const t = cards();
    let h!: ReturnType<typeof harness>;
    // The user presses Try again while the first try is still raising its card.
    t.propose.mockImplementationOnce(async () => {
      h.apply({ type: 'retry' });
      return { card: 'home|old' };
    });
    const stages = { make: { does: { action: 'create-ticket', source: 'jira', in: 'PLAT', title: 'Follow up' }, prompt: 'Details.', retries: 2, to: toEnd } };
    h = harness({ tickets: t }, begin(stages, 'make'));
    await h.pass();
    // The first try's answer names its try: dropped whole, so the run is not left waiting on a card no try looks at.
    expect(h.events.at(-1)).toMatchObject({ type: 'action', attempt: 'make:1:1', result: { outcome: 'waiting' } });
    expect(attemptOf(h.run(), 'make')).toBe('make:1:1+1');
    expect(h.run().state).toBe('running');
    expect(hasStepCards(h.run())).toBe(false);
    expect(ticketCardStand(h.run(), 'make', 'make:1:1')).toBe('gone');
    // The new try raises its own card, waits on it, and its answer moves the run on.
    await h.pass();
    expect(t.propose).toHaveBeenCalledTimes(2);
    expect(t.propose.mock.calls[1]![2]).toBe('make:1:1+1');
    expect(h.run()).toMatchObject({ state: 'waiting', wait: { tone: 'needs-you' }, data: { steps: { 'make:1:1+1': { card: 'home|c1' } } } });
    t.set({ state: 'answered', line: 'Created PLAT-9', key: 'jira:PLAT-9' });
    await h.pass();
    expect(h.run()).toMatchObject({ state: 'ended', answers: { make: { key: 'jira:PLAT-9' } } });
  });

  it('says a card belongs to its run only while the run is at the try that raised it', async () => {
    const t = cards();
    const stages = { make: { does: { action: 'create-ticket', source: 'jira', in: 'PLAT', title: 'Follow up' }, prompt: 'Details.', retries: 2, to: [{ stage: 'after', when: 'Made', on: 'pass' }] }, after: { does: { gate: true }, prompt: 'Go on?', to: [{ stage: 'end', when: 'Yes' }] } };
    const h = harness({ tickets: t }, begin(stages, 'make'));
    await h.pass();
    expect(attemptOf(h.run(), 'make')).toBe('make:1:1');
    expect(ticketCardStand(h.run(), 'make', 'make:1:1')).toBe('live');
    expect(hasStepCards(h.run())).toBe(true);
    // Tried again: the first try's card is left behind, the new try is another attempt.
    h.apply({ type: 'retry' });
    expect(ticketCardStand(h.run(), 'make', 'make:1:1')).toBe('gone');
    expect(attemptOf(h.run(), 'make')).toBe('make:1:1+1');
    expect(ticketCardStand(h.run(), 'make', attemptOf(h.run(), 'make'))).toBe('live');
    // The new try raises a card of its own: it does not take the first try's for its own and sit there.
    await h.pass();
    expect(t.propose).toHaveBeenCalledTimes(2);
    expect(t.propose.mock.calls[1]![2]).toBe('make:1:1+1');
    expect(h.run()).toMatchObject({ state: 'waiting', wait: { tone: 'needs-you' } });
    // Skipped: the run is at another stage, so no card of this one is its to act on.
    h.apply({ type: 'skip' });
    expect(h.run().at).toBe('after');
    expect(ticketCardStand(h.run(), 'make', attemptOf(h.run(), 'make'))).toBe('gone');
    expect(ticketCardStand(null, 'make', 'make:1:1')).toBe('gone');
  });

  it('takes the fail way at once on Deny, and on a standing Don\'t ask again', async () => {
    const t = cards();
    const stages = { move: { does: { action: 'propose-ticket-move', to: 'in-review' }, retries: 2, to: [{ stage: 'end', when: 'Moved', on: 'pass' }, { stage: 'sorry', when: 'Not moved', on: 'fail' }] }, sorry: { does: { action: 'notify', channel: 'Kestrel' }, prompt: 'Not moved.', to: toEnd } };
    const h = harness({ tickets: t }, begin(stages, 'move', { input: { kind: 'ticket' as never, text: 'x', data: { ticket: 'jira:PLAT-1' } } as never }));
    await h.pass();
    expect(t.propose.mock.calls[0]![3]).toEqual({ change: 'in-review', ticket: 'jira:PLAT-1' });
    t.set({ state: 'denied', line: 'Left PLAT-1 as it is' });
    await h.pass();
    expect(h.run().at).toBe('sorry');

    const never = cards();
    never.propose.mockRejectedValue(new StepDenied('The user chose not to be asked.'));
    const n = harness({ tickets: never }, begin(stages, 'move', { input: { kind: 'ticket' as never, text: 'x', data: { ticket: 'jira:PLAT-1' } } as never }));
    await n.pass();
    expect(n.run().at).toBe('sorry');
    expect(never.propose).toHaveBeenCalledTimes(1);
  });

  it('passes at once under a standing Allow always, and fails with the reason when the run has no ticket', async () => {
    const t = cards();
    t.propose.mockResolvedValue({ done: 'Commented on PLAT-1' });
    const h = harness({ tickets: t }, begin({ c: { does: { action: 'ticket-comment', ticket: 'PLAT-1' }, prompt: 'Done.', to: toEnd } }, 'c'));
    await h.pass();
    expect(h.run().state).toBe('ended');

    const none = harness({ tickets: cards() }, begin({ c: { does: { action: 'ticket-comment' }, prompt: 'Done.', retries: 0, to: toEnd } }, 'c'));
    await none.pass();
    expect(none.run().reason).toMatch(/no ticket to act on/);
  });
});

describe('Try again never repeats what a step did outside the run', () => {
  it('does not send a channel\'s message again when Try again was pressed while it was being sent', async () => {
    let h!: ReturnType<typeof harness>;
    const notify = vi.fn(async (): Promise<{ kestrel: boolean; line: string }> => ({ kestrel: false, line: 'Sent to Team' }));
    notify.mockImplementationOnce(async () => {
      h.apply({ type: 'retry' });
      return { kestrel: false, line: 'Sent to Team' };
    });
    h = harness({ notify }, begin({ tell: { does: { action: 'notify', channel: 'Team' }, prompt: 'Hello.', retries: 2, to: toEnd } }, 'tell'));
    await h.pass();
    // The late answer moves nothing (its try was replaced), but what it sent is kept for this visit of the stage.
    expect(h.run()).toMatchObject({ state: 'running', at: 'tell', data: { landed: { [visitOf(h.run(), 'tell')]: 'Sent to Team: Hello.' } } });
    await h.pass();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(h.run().state).toBe('ended');
    expect(h.run().history.at(-1)).toMatchObject({ stage: 'tell', outcome: 'passed', summary: `Sent to Team: Hello. ${NOT_AGAIN}` });
  });

  it('sends Kestrel\'s own notification once: only the try the run acts on keeps it', async () => {
    let h!: ReturnType<typeof harness>;
    const notify = vi.fn(async (): Promise<{ kestrel: boolean; line: string }> => ({ kestrel: true, line: 'Told you in Kestrel' }));
    notify.mockImplementationOnce(async () => {
      h.apply({ type: 'retry' });
      return { kestrel: true, line: 'Told you in Kestrel' };
    });
    h = harness({ notify }, begin({ tell: { does: { action: 'notify', channel: 'Kestrel' }, prompt: 'Hello.', retries: 2, to: toEnd } }, 'tell'));
    await h.pass();
    await h.pass();
    expect(h.run().state).toBe('ended');
    expect(runTold(h.run()).map((t) => t.body)).toEqual(['Hello.']);
  });

  it('sends again when the stage is visited again, once per visit', async () => {
    const notify = vi.fn(async () => ({ kestrel: false, line: 'Sent to Team' }));
    const h = harness({ notify }, begin({
      tell: { does: { action: 'notify', channel: 'Team' }, prompt: 'Hello.', to: [{ stage: 'check' }] },
      check: { does: { gate: true }, prompt: 'Again?', to: [{ stage: 'tell', when: 'Again' }, { stage: 'end', when: 'Done' }] },
    }, 'tell'));
    await h.pass();
    await h.pass();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(h.run()).toMatchObject({ at: 'check', state: 'waiting' });
    h.apply({ type: 'answer', stage: 'check', to: 'tell' });
    expect(h.run()).toMatchObject({ at: 'tell', state: 'running' });
    expect(visitOf(h.run(), 'tell')).toBe('tell:2');
    await h.pass();
    await h.pass();
    expect(notify).toHaveBeenCalledTimes(2);
    expect(h.run().history.filter((l) => l.stage === 'tell' && l.outcome === 'passed').map((l) => l.summary)).toEqual(['Sent to Team: Hello.', 'Sent to Team: Hello.']);
  });

  it('does not write a store record again, whether Try again came during the write or after a read that failed', async () => {
    let h!: ReturnType<typeof harness>;
    const write = vi.fn(async () => undefined);
    write.mockImplementationOnce(async () => void h.apply({ type: 'retry' }));
    const read = vi.fn(async () => ({ n: '1' }));
    const stages = { s: { does: { action: 'store', collection: 'c', id: 'i', write: { n: '1' }, read: ['n'] }, retries: 2, to: toEnd } };
    h = harness({ store: { write, read } }, begin(stages, 's'));
    await h.pass();
    expect(h.run().state).toBe('running');
    await h.pass();
    expect(write).toHaveBeenCalledTimes(1);
    expect(h.run()).toMatchObject({ state: 'ended', answers: { s: { n: '1' } } });

    // The write lands, the read fails: the retry reads again and writes nothing.
    const write2 = vi.fn(async () => undefined);
    const read2 = vi.fn(async (): Promise<Record<string, string> | null> => ({ n: '2' }));
    read2.mockRejectedValueOnce(new Refused('The store could not be read.'));
    const f = harness({ store: { write: write2, read: read2 } }, begin(stages, 's'));
    await f.pass();
    expect(f.run()).toMatchObject({ state: 'running', at: 's' });
    expect(f.run().history.at(-1)).toMatchObject({ outcome: 'failed', summary: 'The store could not be read.' });
    await f.pass();
    expect(write2).toHaveBeenCalledTimes(1);
    expect(read2).toHaveBeenCalledTimes(2);
    expect(f.run()).toMatchObject({ state: 'ended', answers: { s: { n: '2' } } });
  });

  it('does not create a ticket again under a standing Allow always when Try again was pressed while it was being made', async () => {
    let h!: ReturnType<typeof harness>;
    const propose = vi.fn(async (): Promise<{ card: string } | { done: string; key?: string }> => ({ done: 'Created PLAT-10', key: 'jira:PLAT-10' }));
    propose.mockImplementationOnce(async () => {
      h.apply({ type: 'retry' });
      return { done: 'Created PLAT-9', key: 'jira:PLAT-9' };
    });
    h = harness({ tickets: { propose, card: vi.fn() } }, begin({ make: { does: { action: 'create-ticket', source: 'jira', in: 'PLAT', title: 'Follow up' }, prompt: 'x', retries: 2, to: toEnd } }, 'make'));
    await h.pass();
    expect(h.run()).toMatchObject({ state: 'running', at: 'make' });
    await h.pass();
    expect(propose).toHaveBeenCalledTimes(1);
    expect(h.run()).toMatchObject({ state: 'ended', answers: { make: { key: 'jira:PLAT-9' } } });
  });

  it('keeps the first wait time when Try again overtakes the answer that decided it', async () => {
    const h = harness({}, begin({ nap: { does: { action: 'wait', minutes: 30 }, to: toEnd } }, 'nap'));
    const first = h.run();
    // The answer that decided the time arrives after the user already pressed Try again: superseded, its time still stands.
    h.apply({ type: 'retry' });
    h.apply({ type: 'action', stage: 'nap', attempt: attemptOf(first, 'nap'), result: { outcome: 'waiting', wait: { line: 'Waits.', tone: 'working', until: NOW + 30 * 60_000 } } });
    expect(h.run().state).toBe('running');
    h.tick(10 * 60_000);
    await h.pass();
    expect(h.run()).toMatchObject({ state: 'waiting', wait: { until: NOW + 30 * 60_000 } });
  });

  it('keeps the time of a wait under way from before 0.3.1, which has only the run\'s wait', async () => {
    const h = harness({}, begin({ nap: { does: { action: 'wait', minutes: 30 }, to: toEnd } }, 'nap'));
    await h.pass();
    // As a run waiting under 0.3.0 was kept: its wait, and no time decided per visit.
    const { waits: _waits, ...data } = h.run().data;
    const old: Run = { ...h.run(), data };
    const g = harness({}, old);
    g.tick(20 * 60_000);
    g.apply({ type: 'retry' });
    await g.pass();
    expect(g.run()).toMatchObject({ state: 'waiting', wait: { until: NOW + 30 * 60_000 } });
  });

  it('keeps a wait\'s time when Try again is pressed: it does not start the wait over', async () => {
    const h = harness({}, begin({ nap: { does: { action: 'wait', minutes: 30 }, to: toEnd } }, 'nap'));
    await h.pass();
    expect(h.run().wait?.until).toBe(NOW + 30 * 60_000);
    h.tick(20 * 60_000);
    h.apply({ type: 'retry' });
    expect(h.run().state).toBe('running');
    await h.pass();
    expect(h.run()).toMatchObject({ state: 'waiting', wait: { until: NOW + 30 * 60_000 } });
    h.tick(11 * 60_000);
    h.apply({ type: 'retry' });
    await h.pass();
    expect(h.run().state).toBe('ended');
  });
});

describe('a ticket step whose earlier Allow is still changing the tracker', () => {
  it('steps aside without waiting on it, records nothing, and takes the Allow\'s result when woken', async () => {
    let busy = true;
    const propose = vi.fn(async (): Promise<{ card: string } | { done: string; key?: string } | { pending: true }> => (busy ? { pending: true } : { done: 'Created PLAT-9 (Done on an earlier try of this stage, so not done again.)', key: 'jira:PLAT-9' }));
    const h = harness({ tickets: { propose, card: vi.fn() } }, begin({ make: { does: { action: 'create-ticket', source: 'jira', in: 'PLAT', title: 'Follow up' }, prompt: 'x', retries: 2, to: toEnd } }, 'make'));
    await h.pass();
    expect(h.events).toEqual([]);
    expect(h.run()).toMatchObject({ state: 'running', at: 'make' });
    busy = false;
    await h.pass();
    expect(h.run()).toMatchObject({ state: 'ended', answers: { make: { key: 'jira:PLAT-9' } } });
  });
});

describe('a ticket the run made', () => {
  it('is kept on the run, and held again for a later step when Kestrel no longer holds it', async () => {
    const ticket = { key: 'jira:PLAT-9', source: 'jira', tracker: 'Jira', ref: 'PLAT-9', title: 'Follow up', status: { name: 'To Do', category: 'todo' as const }, project: 'Platform', url: '', openedAt: NOW, updatedAt: NOW, sprint: null };
    let holding = true;
    const remember = vi.fn();
    const propose = vi.fn(async (_run: Run, stage: string): Promise<{ card: string } | { done: string; key?: string }> => (stage === 'make' ? { done: 'Created PLAT-9', key: 'jira:PLAT-9' } : { done: 'Commented on PLAT-9' }));
    const h = harness({ tickets: { propose, card: vi.fn(), held: (key) => (holding && key === ticket.key ? ticket : undefined), remember } }, begin({
      make: { does: { action: 'create-ticket', source: 'jira', in: 'PLAT', title: 'Follow up' }, prompt: 'x', to: [{ stage: 'check' }] },
      check: { does: { gate: true }, prompt: 'Go on?', to: [{ stage: 'note', when: 'Yes' }] },
      note: { does: { action: 'ticket-comment' }, prompt: 'Noted.', to: toEnd },
    }, 'make'));
    await h.pass();
    expect(h.run().data.made).toEqual({ 'jira:PLAT-9': ticket });
    // Kestrel restarted and many tickets were made since: it no longer holds this one. The run brings it back.
    holding = false;
    h.apply({ type: 'answer', stage: 'check', to: 'note' });
    await h.pass();
    expect(remember).toHaveBeenCalledWith(ticket);
    expect(propose).toHaveBeenLastCalledWith(expect.anything(), 'note', expect.any(String), { change: 'comment', ticket: 'jira:PLAT-9', body: 'Noted.' });
    expect(h.run().state).toBe('ended');
  });
});

describe('how a step ends its run', () => {
  const failWay = (as?: 'failed') => [{ stage: 'end', when: 'Gave up', on: 'fail', ...(as ? { as } : {}) }, { stage: 'next', when: 'Done', on: 'pass' }];
  const next = { does: { action: 'notify', channel: 'Kestrel' }, prompt: 'Next.', to: toEnd };

  it('takes its fail way only when its tries are used up, and a way to the end "as failed" ends the run as failed', async () => {
    const notify = vi.fn(async () => { throw new Refused('Ops did not answer in time.'); });
    const h = harness({ notify }, begin({ tell: { does: { action: 'notify', channel: 'Ops' }, prompt: 'Hello.', retries: 1, to: failWay('failed') }, next }, 'tell'));
    await h.pass();
    expect(h.run()).toMatchObject({ state: 'running', at: 'tell' });
    await h.pass();
    expect(notify).toHaveBeenCalledTimes(2);
    expect(h.run()).toMatchObject({ state: 'ended', endedAs: 'failed' });
    expect(endedFailed(h.run())).toBe(true);
    expect(endingOf(h.run())).toBe('failed');
  });

  it('never leaves by its fail way when it is done, even when that way is listed first', async () => {
    const h = harness({}, begin({ tell: { does: { action: 'notify', channel: 'Kestrel' }, prompt: 'Hello.', to: failWay('failed') }, next }, 'tell'));
    await h.pass();
    expect(h.run().at).toBe('next');
    await h.pass();
    expect(h.run()).toMatchObject({ state: 'ended' });
    expect(endingOf(h.run())).toBe('done');
  });

  it('fails for good when the user said no on its card: the fail way at once, ending as failed, or the run stops', async () => {
    const t = { propose: vi.fn(async () => ({ card: 'home|c1' })), card: vi.fn(async (): Promise<TicketCardState> => ({ state: 'denied', line: 'Left PLAT-1 as it is' })) };
    const ticket = { input: { kind: 'ticket' as never, text: 'x', data: { ticket: 'jira:PLAT-1' } } as never };
    const h = harness({ tickets: t }, begin({ move: { does: { action: 'propose-ticket-move', to: 'in-review' }, retries: 3, to: failWay('failed') }, next }, 'move', ticket));
    await h.pass();
    await h.pass();
    expect(t.propose).toHaveBeenCalledTimes(1);
    expect(h.run()).toMatchObject({ state: 'ended', endedAs: 'failed' });
    expect(endingOf(h.run())).toBe('failed');

    const t2 = { propose: vi.fn(async () => ({ card: 'home|c1' })), card: vi.fn(async (): Promise<TicketCardState> => ({ state: 'denied', line: 'Left PLAT-1 as it is' })) };
    const s = harness({ tickets: t2 }, begin({ move: { does: { action: 'propose-ticket-move', to: 'in-review' }, retries: 3, to: [{ stage: 'end', when: 'Moved', on: 'pass' }] } }, 'move', ticket));
    await s.pass();
    await s.pass();
    expect(t2.propose).toHaveBeenCalledTimes(1);
    expect(s.run()).toMatchObject({ state: 'stopped', reason: expect.stringContaining('has no way for a failure') });
    expect(endingOf(s.run())).toBe('failed');
  });

  it('waits without counting its time, and a skipped wait takes its pass way, never its fail way', async () => {
    const h = harness({}, begin({ nap: { does: { action: 'wait', minutes: 60 }, to: failWay('failed') }, next }, 'nap'));
    await h.pass();
    expect(h.run().state).toBe('waiting');
    const before = h.run().activeMs;
    h.tick(45 * 60_000);
    h.apply({ type: 'pause' });
    h.apply({ type: 'resume' });
    expect(h.run().activeMs).toBe(before);
    expect(h.run().stages.nap?.tally?.waitMs ?? 45 * 60_000).toBeGreaterThanOrEqual(45 * 60_000);
    h.apply({ type: 'skip' });
    expect(h.run()).toMatchObject({ state: 'running', at: 'next' });
    expect(h.run().history.find((l) => l.stage === 'nap' && l.outcome === 'skipped')).toMatchObject({ to: 'next' });
    // The wait that was skipped does not answer for the stage the run is at now.
    h.tick(30 * 60_000);
    await h.pass();
    expect(h.run()).toMatchObject({ state: 'ended' });
    expect(endingOf(h.run())).toBe('done');
  });
});

describe('what the rest of 0.3.0 makes of a step', () => {
  it('a phone reads a wait as a timer and a ticket card as one, and a step that ended the run as failed is counted red until seen', async () => {
    const h = harness({}, begin({ nap: { does: { action: 'wait', minutes: 30 }, to: toEnd } }, 'nap'));
    await h.pass();
    expect(phoneWaitOf(h.run())).toEqual({ kind: 'timer', needsYou: false, until: NOW + 30 * 60_000 });
    const t = { propose: vi.fn(async () => ({ card: 'home|c1' })), card: vi.fn(async (): Promise<TicketCardState> => ({ state: 'denied', line: 'No ticket was created' })) };
    const c = harness({ tickets: t }, begin({ make: { does: { action: 'create-ticket', source: 'jira', in: 'PLAT', title: 'Follow up' }, prompt: 'x', to: [{ stage: 'end', when: 'Not made', on: 'fail', as: 'failed' }, { stage: 'end', when: 'Made', on: 'pass' }] } }, 'make'));
    await c.pass();
    expect(phoneWaitOf(c.run())).toEqual({ kind: 'ticket-card', needsYou: true });
    await c.pass();
    expect(endingOf(c.run())).toBe('failed');
    expect(unseenFailures([c.run()], {})).toHaveLength(1);
  });
});
