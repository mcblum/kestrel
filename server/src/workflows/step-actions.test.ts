// The pre-made steps carried out (step-actions.ts): each step does its one thing once per try through the part of Kestrel
// it is given (fakes here: no network, no tracker, no host), answers the engine, and the engine moves the run.
import { describe, expect, it, vi } from 'vitest';
import { Refused } from '../refused.ts';
import { BUILT_IN_ROLES } from '../shared/roles.ts';
import { parseWorkflow } from '../shared/workflow.ts';
import { newRun, runTold, workflowStep, type Run, type RunEvent } from '../shared/workflow-run.ts';
import { REQUEST_NOTES_PER_RUN } from '../shared/workflow-steps.ts';
import { attemptOf, hasStepCards, StepActions, StepDenied, ticketCardStand, type StepDeps, type TicketCardState } from './step-actions.ts';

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
  const all: StepDeps = { now: () => clock, notify: vi.fn(async () => ({ kestrel: true, line: 'Told you in Kestrel' })), tickets: null, requests: null, store: null, ...deps };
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
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1' }), 'Team', 'Hello.');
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
    expect(comment).toHaveBeenCalledWith(expect.anything(), 'Ready: r1');
    expect(label).toHaveBeenCalledWith(expect.anything(), 'needs-qa');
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
